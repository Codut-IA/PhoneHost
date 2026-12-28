"""Configuração da loja, administração e conciliação de pedidos da Vereda."""
import hashlib
import hmac
import json
import re
import secrets
import time
from http.cookies import SimpleCookie

import mercadopago_ph as mp
import termos


class Problem(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message


def reject(status, message):
    raise Problem(status, message)


def token_hash(value):
    return hashlib.sha256(value.encode()).hexdigest()


def setup(c, pix, recipient):
    c.executescript("""
        CREATE TABLE IF NOT EXISTS shop(
            id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER, settings TEXT);
        CREATE TABLE IF NOT EXISTS managers(
            id INTEGER PRIMARY KEY CHECK(id=1), secret TEXT, session TEXT, expires INTEGER);
        CREATE TABLE IF NOT EXISTS withdrawals(
            id TEXT PRIMARY KEY REFERENCES orders(id), requested INTEGER, response TEXT, answered INTEGER);
    """)
    c.execute("BEGIN IMMEDIATE")
    termos.setup(c)
    c.execute("""CREATE TABLE IF NOT EXISTS support_requests(
                 id TEXT PRIMARY KEY, uid INTEGER NOT NULL REFERENCES users,
                 topic TEXT NOT NULL, message TEXT NOT NULL, created INTEGER NOT NULL,
                 response TEXT, answered INTEGER)""")
    c.execute("CREATE INDEX IF NOT EXISTS support_uid ON support_requests(uid, created)")
    c.execute("""CREATE TABLE IF NOT EXISTS payment_review(
                 payment TEXT PRIMARY KEY, id TEXT NOT NULL REFERENCES orders,
                 reason TEXT NOT NULL, created INTEGER NOT NULL, resolved INTEGER)""")
    c.execute("CREATE INDEX IF NOT EXISTS review_order ON payment_review(id)")
    columns = {row[1] for row in c.execute("PRAGMA table_info(orders)")}
    for name, specification in (
        ("amount", "INTEGER NOT NULL DEFAULT 500"), ("closed", "INTEGER"),
        ("pix_key", "TEXT"), ("pix_owner", "TEXT"), ("contract", "TEXT"),
    ):
        if name not in columns:
            c.execute(f"ALTER TABLE orders ADD COLUMN {name} {specification}")
    if "closed" not in columns:
        c.execute("DROP INDEX IF EXISTS pending")
    c.execute("CREATE UNIQUE INDEX IF NOT EXISTS pending ON orders(uid) WHERE paid IS NULL AND closed IS NULL")
    if pix and recipient:
        c.execute("""UPDATE orders SET pix_key=?,pix_owner=?
                     WHERE paid IS NULL AND closed IS NULL AND pix_key IS NULL
                     AND NOT EXISTS(SELECT 1 FROM withdrawals w WHERE w.id=orders.id)
                     AND NOT EXISTS(SELECT 1 FROM payment_review p WHERE p.id=orders.id)
                     AND NOT EXISTS(SELECT 1 FROM mp_orders m WHERE m.id=orders.id)""",
                  (pix, recipient))
    initial = dict(price=500, automatic=mp.ready(), manual=bool(pix and recipient and not mp.TOKEN),
                   pix=pix, recipient=recipient, donations=False, giftKey="", giftRecipient="",
                   supplier="", document="", address="", email="", notice="",
                   maintenance="Manutenção diária em horário de menor movimento. Podem ocorrer interrupções breves.")
    c.execute("INSERT OR IGNORE INTO shop VALUES (1,1,?)", (json.dumps(initial),))
    c.commit()


def settings(c):
    row = c.execute("SELECT revision,settings FROM shop WHERE id=1").fetchone()
    return dict(json.loads(row["settings"]), revision=row["revision"])


def public(config):
    info = {k: config[k] for k in ("revision", "price", "notice", "maintenance",
                                  "supplier", "document", "email", "address")}
    identified = all(info[k] for k in ("supplier", "document", "email", "address"))
    info["terms"] = termos.VERSION
    info["manual"] = bool(identified and config["manual"] and config["pix"] and config["recipient"])
    info["automatic"] = bool(identified and config["automatic"] and mp.ready())
    if identified and config["donations"] and config["giftKey"] and config["giftRecipient"]:
        info["donation"] = dict(key=config["giftKey"], recipient=config["giftRecipient"])
    return info


SECTIONS = {
    "loja": ("price", "manual", "pix", "recipient", "automatic"),
    "fornecedor": ("supplier", "document", "email", "address"),
    "apoio": ("donations", "giftKey", "giftRecipient"),
    "avisos": ("maintenance", "notice"),
}


def save_settings(c, data):
    config = settings(c)
    if data.get("revision") != config["revision"]:
        reject(409, "Configuração alterada em outra sessão. Recarregue antes de salvar.")
    config.pop("revision")
    # O formulário antigo ainda envia a configuração inteira. No painel novo,
    # apenas os campos da seção escolhida podem ser alterados.
    section = data.get("section")
    if "section" in data and (not isinstance(section, str) or section not in SECTIONS):
        reject(400, "Seção inválida.")
    for key in SECTIONS[section] if section else config:
        previous = config[key]
        value = data.get(key)
        if type(value) is not type(previous):
            reject(400, "Preencha os campos da configuração.")
        if isinstance(value, str):
            value = value.strip()
            if len(value) > (400 if key in ("maintenance", "notice", "address") else 160):
                reject(400, "Reduza o tamanho do texto.")
        config[key] = value
    if not 100 <= config["price"] <= 999999:
        reject(400, "Use um preço de R$ 1,00 a R$ 9.999,99.")
    if not config["maintenance"]:
        reject(400, "Informe a janela ou as condições da manutenção diária.")
    if config["email"] and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", config["email"]):
        reject(400, "Informe um e-mail válido.")
    if config["document"] and not re.fullmatch(r"\d{11}|[A-Za-z0-9]{12}\d{2}", re.sub(r"[./\s-]", "", config["document"])):
        reject(400, "Confira o CPF ou CNPJ do fornecedor.")
    if section in (None, "loja") and config["automatic"] and not mp.ready():
        reject(409, "Conclua a configuração do Mercado Pago no servidor.")
    if config["manual"] and not (config["pix"] and config["recipient"]):
        reject(400, "Informe chave Pix e titular para vendas.")
    if config["donations"] and not (config["giftKey"] and config["giftRecipient"]):
        reject(400, "Informe a chave Pix e o titular para doações.")
    needs_identity = (section in (None, "fornecedor", "loja") and (config["automatic"] or config["manual"])
                      or section in (None, "fornecedor", "apoio") and config["donations"])
    if needs_identity and not all(
            config[k] for k in ("supplier", "document", "address", "email")):
        reject(400, "Complete a identificação pública do fornecedor antes de ativar os recebimentos.")
    c.execute("UPDATE shop SET settings=?, revision=revision+1 WHERE id=1", (json.dumps(config),))


def new_key(c):
    secret = secrets.token_urlsafe(32)
    c.execute("INSERT OR REPLACE INTO managers(id,secret) VALUES(1,?)", (token_hash(secret),))
    return secret


def confirm_pix(c, order, reference, week):
    if not isinstance(reference, str) or not 6 <= len(reference.strip()) <= 128:
        reject(400, "Informe a referência bancária da transferência.")
    reference = reference.strip()
    if reference.lower().startswith("mp:"):
        reject(400, "Referência reservada ao Mercado Pago.")
    row = c.execute("""SELECT o.uid,o.paid,o.closed,o.reference,m.id AS mp FROM orders o
                       LEFT JOIN mp_orders m ON o.id=m.id WHERE o.id=?""", (order,)).fetchone()
    if not row:
        reject(404, "Pedido não encontrado.")
    if row["closed"] or c.execute("SELECT 1 FROM withdrawals WHERE id=?", (order,)).fetchone():
        reject(409, "Existe uma solicitação de cancelamento para este pedido.")
    if row["mp"]:
        reject(409, "A confirmação deste pedido depende do Mercado Pago.")
    if row["paid"]:
        if row["reference"] == reference:
            return
        reject(409, "Pedido já confirmado com outra referência.")
    if c.execute("SELECT 1 FROM orders WHERE reference=?", (reference,)).fetchone():
        reject(409, "Transação já utilizada.")
    now = int(time.time())
    c.execute("UPDATE orders SET paid=?,reference=? WHERE id=?", (now, reference, order))
    c.execute("UPDATE users SET expires=max(expires,?)+? WHERE id=?", (now, week, row["uid"]))


def checkout(c, row):
    if not mp.ready():
        reject(503, "O checkout está temporariamente indisponível.")
    if row["checkout"]:
        return {"checkout": mp.checkout_url(row["checkout"])}
    c.commit()
    link = mp.checkout(row["id"], row["amount"])
    c.execute("UPDATE mp_orders SET checkout=coalesce(checkout,?) WHERE id=?", (link, row["id"]))
    saved = c.execute("""SELECT m.checkout FROM mp_orders m JOIN orders o ON m.id=o.id
                         WHERE m.id=? AND o.paid IS NULL AND o.closed IS NULL
                         AND NOT EXISTS(SELECT 1 FROM withdrawals WHERE id=o.id)""", (row["id"],)).fetchone()
    if not saved:
        reject(409, "Pedido já atualizado. Confira o histórico.")
    return {"checkout": saved["checkout"]}


def check_acceptance(data):
    if data.get("accepted") is not True:
        reject(400, "Leia e aceite os termos antes de continuar.")
    if data.get("terms") != termos.VERSION:
        reject(409, "Os termos foram atualizados. Recarregue a página e confira a nova versão.")


def buy(c, uid, data, now):
    existing = c.execute("""SELECT o.id,o.amount,m.id AS mp,m.checkout,w.requested FROM orders o
                            LEFT JOIN mp_orders m ON o.id=m.id LEFT JOIN withdrawals w ON w.id=o.id
                            WHERE o.uid=? AND o.paid IS NULL AND o.closed IS NULL""", (uid,)).fetchone()
    if existing:
        if c.execute("SELECT 1 FROM payment_review WHERE id=?", (existing["id"],)).fetchone():
            reject(409, "Pagamento em conferência. Consulte o atendimento antes de pagar.")
        if existing["requested"]:
            reject(409, "Aguarde a resposta ao pedido de cancelamento.")
        if data.get("id") and data["id"] != existing["id"]:
            reject(409, "Confira seu pedido pendente.")
        return checkout(c, existing) if existing["mp"] else {"id": existing["id"]}
    if data.get("id"):
        reject(409, "Pedido já atualizado. Confira o histórico.")
    config = settings(c)
    offer = public(config)
    if data.get("revision") != offer["revision"] or data.get("amount") != offer["price"]:
        reject(409, "A oferta mudou. Reabra o resumo e confira o valor.")
    method = data.get("method")
    if method not in ("automatic", "manual") or not offer[method]:
        reject(409, "Forma de pagamento indisponível.")
    check_acceptance(data)
    oid = secrets.token_hex(8)
    manual = method == "manual"
    contract = {k: offer[k] for k in ("supplier", "document", "address", "email", "maintenance")}
    contract["version"] = termos.VERSION
    contract["accepted"] = now
    c.execute("""INSERT INTO orders(id,uid,created,amount,pix_key,pix_owner,contract)
                 VALUES(?,?,?,?,?,?,?)""",
              (oid, uid, now, offer["price"], config["pix"] if manual else None,
               config["recipient"] if manual else None, json.dumps(contract)))
    if manual:
        return {"id": oid}
    c.execute("INSERT INTO mp_orders(id) VALUES(?)", (oid,))
    return checkout(c, dict(id=oid, amount=offer["price"], checkout=None))


def cancel(c, uid, oid, now, request=False):
    order = c.execute("""SELECT o.paid,m.id AS mp FROM orders o LEFT JOIN mp_orders m ON o.id=m.id
                         WHERE o.uid=? AND o.id=?""", (uid, oid)).fetchone()
    if not order:
        reject(404, "Pedido não encontrado.")
    if request or order["paid"] or order["mp"] or c.execute("SELECT 1 FROM withdrawals WHERE id=?", (oid,)).fetchone():
        c.execute("INSERT OR IGNORE INTO withdrawals(id,requested) VALUES(?,?)", (oid, now))
        return {"requested": True}
    # Encerrar um Pix não pago conserva o histórico e libera uma nova compra.
    c.execute("UPDATE orders SET closed=? WHERE uid=? AND id=? AND paid IS NULL AND closed IS NULL",
              (now, uid, oid))
    return {"closed": True}


def verify_manager_key(c, manager, data, now):
    c.execute("DELETE FROM attempts WHERE key='admin' AND since<?", (now - 300,))
    count = c.execute("SELECT count FROM attempts WHERE key='admin'").fetchone()
    if count and count[0] >= 10:
        reject(429, "Aguarde cinco minutos para tentar novamente.")
    secret = data.get("key")
    if not isinstance(secret, str) or not hmac.compare_digest(token_hash(secret), manager["secret"]):
        c.execute("""INSERT INTO attempts VALUES('admin',?,1)
                     ON CONFLICT(key) DO UPDATE SET count=count+1""", (now,))
        c.commit()
        reject(403, "Confira a chave administrativa e tente novamente.")
    c.execute("DELETE FROM attempts WHERE key='admin'")

def open_ticket(c, uid, data, now):
    topic = data.get("topic")
    message = data.get("message")
    ticket = data.get("id")
    if topic not in ("Privacidade", "Conta e acesso", "Compra e pagamento", "Reclamação"):
        reject(400, "Escolha o assunto do atendimento.")
    if not isinstance(message, str) or not 1 <= len(message.strip()) <= 1000:
        reject(400, "Escreva uma mensagem de até 1.000 caracteres.")
    if not isinstance(ticket, str) or not re.fullmatch(r"[0-9a-f]{32}", ticket):
        reject(400, "Protocolo inválido.")
    existing = c.execute("SELECT uid,topic,message FROM support_requests WHERE id=?", (ticket,)).fetchone()
    if existing:
        if existing["uid"] != uid or existing["message"] != message.strip() or existing["topic"] != topic:
            reject(409, "A solicitação foi alterada. Atualize o atendimento antes de enviar.")
        return {"id": ticket}
    recent = c.execute("SELECT count(*) FROM support_requests WHERE uid=? AND created>?", (uid,now-600))
    if recent.fetchone()[0] >= 5:
        reject(429, "Aguarde dez minutos ou use o e-mail de atendimento em Sobre nós.")
    c.execute("INSERT INTO support_requests(id,uid,topic,message,created) VALUES(?,?,?,?,?)",
              (ticket, uid, topic, message.strip(), now))
    return {"id": ticket}


def dashboard(c, seconds):
    config = settings(c)
    offer = public(config)
    # A mesma projeção usada em /api/shop, incluindo os bloqueios de venda.
    counts = c.execute("""
        SELECT (SELECT count(*) FROM users) AS accounts,
               (SELECT count(*) FROM users WHERE expires>?) AS active,
               (SELECT count(*) FROM orders) AS orders,
               (SELECT count(*) FROM orders o WHERE o.paid IS NULL AND o.closed IS NULL
                AND NOT EXISTS(SELECT 1 FROM withdrawals w WHERE w.id=o.id)
                AND NOT EXISTS(SELECT 1 FROM payment_review p WHERE p.id=o.id AND p.resolved IS NULL)) AS pending,
               (SELECT count(*) FROM withdrawals WHERE answered IS NULL) AS cancellations,
               (SELECT count(*) FROM support_requests WHERE answered IS NULL) AS tickets,
               (SELECT count(*) FROM payment_review WHERE resolved IS NULL) AS reviews
    """, (int(time.time()),)).fetchone()
    # Somente a data e o valor originais do pedido pago. A fila de revisão
    # pode conter vários registros por pedido e não entra como JOIN na soma.
    now = int(time.time())
    sales = c.execute("""
        SELECT count(*) AS paid, coalesce(sum(o.amount),0) AS gross,
               coalesce(sum(CASE WHEN m.id IS NOT NULL THEN o.amount ELSE 0 END),0) AS automatic,
               coalesce(sum(CASE WHEN o.paid > ? THEN o.amount ELSE 0 END),0) AS week,
               count(DISTINCT o.uid) AS buyers
        FROM orders o LEFT JOIN mp_orders m ON m.id=o.id
        WHERE o.paid > ? AND o.paid <= ?
    """, (now - 7*86400, now - 30*86400, now)).fetchone()
    return dict(settings=config, offer=offer, counts=dict(counts), sales=dict(sales), mpReady=mp.ready(),
                testMode=mp.TEST, sessionSeconds=seconds)


def queue(c, data):
    """Consulta paginada só para a sessão administrativa. SQL fixo por fila."""
    queue_name = data.get("queue")
    page = data.get("page", 1)
    search = data.get("search", "")
    status = data.get("status", "all")
    if (type(page) is not int or not 1 <= page <= 100000000 or
            not isinstance(search, str) or len(search) > 64 or not isinstance(status, str)):
        reject(400, "Confira os filtros de busca.")
    params = {"query": search.strip().lower()}
    filters = {"all": "1"}
    if queue_name in ("vendas", "atendimento"):
        columns = """o.id,o.created,o.amount,o.paid,o.closed,u.login,m.id AS mp,
                     w.requested,w.response,w.answered,
                     EXISTS(SELECT 1 FROM payment_review p WHERE p.id=o.id AND p.resolved IS NULL) AS review"""
        source = """orders o JOIN users u ON u.id=o.uid
                    LEFT JOIN mp_orders m ON m.id=o.id LEFT JOIN withdrawals w ON w.id=o.id"""
        search_by = "instr(u.login,:query) OR instr(o.id,:query)"
        if queue_name == "vendas":
            filters.update(pending="o.paid IS NULL AND o.closed IS NULL AND w.id IS NULL AND NOT review",
                           paid="o.paid IS NOT NULL", closed="o.closed IS NOT NULL")
            sort = "o.created DESC, o.rowid DESC"
        else:
            filters = {"all": "w.id IS NOT NULL", "pending": "w.id IS NOT NULL AND w.answered IS NULL",
                       "answered": "w.answered IS NOT NULL"}
            sort = "w.answered IS NULL DESC, w.requested DESC, w.rowid DESC"
    elif queue_name == "suporte":
        columns = "s.id,s.topic,s.message,s.created,s.answered,s.response,u.login"
        source = "support_requests s JOIN users u ON u.id=s.uid"
        filters.update(pending="s.answered IS NULL", answered="s.answered IS NOT NULL")
        search_by = "instr(u.login,:query) OR instr(s.id,:query)"
        sort = "s.answered IS NULL DESC, s.created DESC, s.rowid DESC"
    elif queue_name == "revisao":
        columns = "p.id,p.payment,p.reason,p.created,u.login,o.amount"
        source = "payment_review p JOIN orders o ON p.id=o.id JOIN users u ON u.id=o.uid"
        filters = {"all": "p.resolved IS NULL"}
        search_by = "instr(u.login,:query) OR instr(p.id,:query) OR instr(p.payment,:query)"
        sort = "p.created DESC, p.rowid DESC"
    else:
        reject(400, "Fila inválida.")
    if status not in filters:
        reject(400, "Filtro inválido.")
    sql = f"SELECT {columns} FROM {source} WHERE ({filters[status]}) AND ({search_by})"
    total = c.execute(f"SELECT count(*) FROM ({sql})", params).fetchone()[0]
    size = 10
    page = min(page, max(1, (total + size - 1) // size))
    params["offset"] = (page - 1) * size
    rows = c.execute(f"{sql} ORDER BY {sort} LIMIT {size} OFFSET :offset", params)
    return dict(items=[dict(row) for row in rows], page=page, size=size, total=total)


def admin(c, action, data, env, headers, week, secure):
    now = int(time.time())
    manager = c.execute("SELECT * FROM managers WHERE id=1").fetchone()
    attrs = "; Path=/api/admin; HttpOnly; SameSite=Strict" + ("; Secure" if secure else "")
    if action == "admin/login":
        if not manager:
            reject(503, "Acesso administrativo ainda não configurado.")
        verify_manager_key(c, manager, data, now)
        token = secrets.token_urlsafe(32)
        c.execute("UPDATE managers SET session=?,expires=?", (token_hash(token), now+1800))
        headers.append(("Set-Cookie", "vereda_admin="+token+"; Max-Age=1800"+attrs))
    else:
        jar = SimpleCookie()
        jar.load(env.get("HTTP_COOKIE", ""))
        cookie = jar.get("vereda_admin")
        if not (manager and cookie and manager["session"] and manager["expires"] > now
                and hmac.compare_digest(manager["session"], token_hash(cookie.value))):
            reject(401, "Entre na administração.")
        if action == "admin/logout":
            c.execute("UPDATE managers SET session=NULL, expires=NULL")
            headers.append(("Set-Cookie", "vereda_admin=; Max-Age=0"+attrs))
            return {}
        if action == "admin/queue":
            return queue(c, data)
        if action in ("admin/checkout", "admin/save", "admin/confirm", "admin/answer", "admin/respond", "admin/resolve"):
            verify_manager_key(c, manager, data, now)
        if action == "admin/save":
            save_settings(c, data)
        elif action == "admin/confirm":
            confirm_pix(c, data.get("id"), data.get("reference"), week)
        elif action in ("admin/answer", "admin/respond"):
            response = data.get("response")
            if not isinstance(response, str) or not 1 <= len(response.strip()) <= 500:
                reject(400, "Escreva uma resposta de até 500 caracteres.")
            table = "withdrawals" if action == "admin/answer" else "support_requests"
            result = c.execute(f"UPDATE {table} SET response=?,answered=? WHERE id=? AND answered IS NULL",
                               (response.strip(), now, data.get("id")))
            if not result.rowcount:
                reject(409, "Solicitação já atendida ou indisponível.")
            if action == "admin/answer":
                c.execute("UPDATE orders SET closed=? WHERE id=? AND paid IS NULL", (now, data["id"]))
        elif action == "admin/resolve":
            payment = data.get("payment")
            review = c.execute("SELECT id FROM payment_review WHERE payment=? AND resolved IS NULL AND reason=?",
                               (payment, data.get("reason"))).fetchone()
            if not review:
                reject(409, "Atualize a lista antes de concluir a conferência.")
            c.execute("UPDATE payment_review SET resolved=? WHERE payment=?", (now, payment))
            c.execute("UPDATE orders SET closed=? WHERE id=? AND paid IS NULL", (now, review["id"]))
        elif action == "admin/checkout":
            row = c.execute("""SELECT o.id,o.amount,m.checkout FROM orders o
                               JOIN mp_orders m ON m.id=o.id WHERE o.id=? AND o.paid IS NULL AND o.closed IS NULL
                               AND NOT EXISTS(SELECT 1 FROM payment_review WHERE id=o.id)
                               AND NOT EXISTS(SELECT 1 FROM withdrawals WHERE id=o.id)""",
                            (data.get("id"),)).fetchone()
            if not row:
                reject(409, "Escolha um pedido pendente do Mercado Pago.")
            return checkout(c, row)
        elif action not in ("admin/state", "admin/dashboard"):
            reject(404, "Ação desconhecida.")
    seconds = 1800 if action == "admin/login" else max(0, manager["expires"] - int(time.time()))
    if action == "admin/dashboard" or data.get("compact") is True:
        return dashboard(c, seconds)
    orders = c.execute("""SELECT o.id,o.created,o.amount,o.paid,o.closed,u.login,m.id AS mp,
                                 w.requested,w.response,w.answered
                          FROM orders o JOIN users u ON u.id=o.uid
                          LEFT JOIN mp_orders m ON m.id=o.id LEFT JOIN withdrawals w ON w.id=o.id
                          ORDER BY w.requested IS NOT NULL AND w.answered IS NULL DESC,
                                   o.paid IS NULL DESC,o.created DESC,o.rowid DESC""")
    tickets = c.execute("""SELECT s.id,s.topic,s.message,s.created,s.answered,s.response,u.login
                           FROM support_requests s JOIN users u ON u.id=s.uid
                           ORDER BY s.answered IS NULL DESC,s.created DESC""")
    reviews = c.execute("SELECT payment,id,reason,created FROM payment_review WHERE resolved IS NULL ORDER BY created DESC")
    return dict(settings=settings(c), orders=[dict(row) for row in orders],
                tickets=[dict(row) for row in tickets], reviews=[dict(row) for row in reviews],
                sessionSeconds=seconds,
                mpReady=mp.ready(), testMode=mp.TEST, accounts=c.execute("SELECT count(*) FROM users").fetchone()[0])
