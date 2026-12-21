"""Portal Vereda. Python 3.10+ sem dependências externas."""
import mercadopago_ph as mp
import loja
import conexao
import termos
from loja import Problem, reject, token_hash
import argparse
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import subprocess
import sys
import threading
import time
from contextlib import closing
from datetime import datetime, timezone
from http.cookies import SimpleCookie
from pathlib import Path
from urllib.parse import urlsplit
from wsgiref.simple_server import make_server

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("PHONEHOST_CLIENT_DATA", str(Path.home() / ".phonehost-cliente")))
try:
    PORT = int(os.environ.get("PHONEHOST_CLIENT_PORT", "8788"))
    if not 1 <= PORT <= 65535:
        raise ValueError
except ValueError:
    raise SystemExit("Use uma porta entre 1 e 65535 em PHONEHOST_CLIENT_PORT.")
PUBLIC = os.environ.get("PHONEHOST_CLIENT_ORIGIN", "").rstrip("/")
PIX = os.environ.get("PHONEHOST_PIX_KEY", "").strip()
OWNER = os.environ.get("PHONEHOST_PIX_NAME", "").strip()
QUOTA = 100 * 1024 * 1024
LIMIT = 128 * 1024
WEEK = 7 * 86400
DEMO_SLOT = threading.Lock()
os.umask(0o077)

def db():
    c = sqlite3.connect(DATA / "clientes.db", timeout=10)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA foreign_keys=ON")
    return c

def setup():
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(db()) as c:
        c.executescript("""
        CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, login TEXT UNIQUE,
            salt BLOB, pwd BLOB, expires INTEGER DEFAULT 0);
        CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid INTEGER REFERENCES users, until INTEGER);
        CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, uid INTEGER REFERENCES users,
            created INTEGER, paid INTEGER, reference TEXT UNIQUE);
        CREATE TABLE IF NOT EXISTS mp_orders(id TEXT PRIMARY KEY REFERENCES orders(id), checkout TEXT);
        CREATE INDEX IF NOT EXISTS orders_uid_created ON orders(uid,created);
        CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY, uid INTEGER REFERENCES users,
            name TEXT, body BLOB, revision INTEGER, updated INTEGER, UNIQUE(uid,name));
        -- Um id excluído não pode identificar outro arquivo numa aba antiga.
        CREATE TABLE IF NOT EXISTS file_sequence(singleton INTEGER PRIMARY KEY CHECK(singleton=1),
            last_id INTEGER NOT NULL);
        INSERT OR IGNORE INTO file_sequence SELECT 1,coalesce(max(id),0) FROM files;
        CREATE TABLE IF NOT EXISTS attempts(key TEXT PRIMARY KEY, since INTEGER, count INTEGER);
        """)

        loja.setup(c, PIX, OWNER)

def password(pwd, salt):
    return hashlib.scrypt(pwd.encode(), salt=salt, n=16384, r=8, p=1)

def state(c, user, session_seconds=86400):
    uid = user["id"]
    rows = lambda sql: [dict(r) for r in c.execute(sql, (uid,))]
    return dict(login=user["login"], expires=user["expires"], quota=QUOTA, sessionSeconds=session_seconds, mpReady=mp.ready(), canTest=True,
        files=rows("SELECT id,name,length(body) AS bytes,revision,updated FROM files WHERE uid=? ORDER BY name"),
        orders=rows("""SELECT o.id,o.created,o.paid,o.closed,o.amount,o.contract,
                              CASE WHEN o.paid IS NULL AND o.closed IS NULL AND w.id IS NULL THEN o.pix_key END AS pix_key,
                              CASE WHEN o.paid IS NULL AND o.closed IS NULL AND w.id IS NULL THEN o.pix_owner END AS pix_owner,
                              EXISTS(SELECT 1 FROM payment_review WHERE id=o.id AND resolved IS NULL) AS review,
                              m.id AS mp,w.requested,w.answered,w.response
                       FROM orders o LEFT JOIN mp_orders m ON m.id=o.id
                       LEFT JOIN withdrawals w ON w.id=o.id
                       WHERE o.uid=? ORDER BY o.created DESC,o.rowid DESC"""),
        shop=loja.public(loja.settings(c)))

def run_example(c, uid, data, now):
    if data.get("consent") is not True or type(data.get("id")) is not int:
        reject(400,"Confirme o teste do arquivo salvo.")
    row = c.execute("SELECT body,revision FROM files WHERE id=? AND uid=?",(data["id"],uid)).fetchone()
    if row is None: reject(404,"Arquivo não encontrado.")
    if row["revision"] != data.get("revision"):
        reject(409,"O arquivo mudou. Atualize a lista antes de testar.")
    if len(row["body"]) > 4096: reject(413,"O teste aceita scripts de até 4 KiB.")
    # A contagem é por conta. Libere o SQLite antes de iniciar o interpretador.
    key = f"demo:{uid}"
    c.execute("DELETE FROM attempts WHERE key=? AND since<=?",(key,now-60))
    c.execute("INSERT INTO attempts VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET count=count+1",(key,now))
    count = c.execute("SELECT count FROM attempts WHERE key=?",(key,)).fetchone()[0]
    c.commit()
    if count > 6: reject(429,"Limite de seis testes por minuto. Aguarde um pouco.")
    if not DEMO_SLOT.acquire(blocking=False):
        reject(429,"Outro teste está em andamento. Aguarde alguns segundos.")
    try:
        proc = subprocess.run([sys.executable,"-I","-S","-B",str(ROOT/"laboratorio.py")],
                              input=bytes(row["body"]), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              env={}, cwd=ROOT, timeout=2, check=True)
        result = json.loads(proc.stdout)
        if "error" in result: reject(422,result["error"])
        return {"output":result["output"]}
    except (subprocess.SubprocessError,OSError,ValueError,KeyError):
        reject(503,"Teste interrompido. Confira o limite de tempo e o código.")
    finally:
        DEMO_SLOT.release()


def api(c, path, data, env, headers):
    if path == "shop":
        return loja.public(loja.settings(c))
    if path.startswith("admin/"):
        result = loja.admin(c, path, data, env, headers, WEEK, bool(PUBLIC))
        if "counts" in result:
            result["link"] = dict(conexao.LINK)
        return result
    now = int(time.time())
    jar = SimpleCookie()
    jar.load(env.get("HTTP_COOKIE", ""))
    item = jar.get("ph_client")
    key = token_hash(item.value if item else "")
    user = c.execute("SELECT u.*,s.until AS session_until FROM users u JOIN sessions s ON u.id=s.uid WHERE s.token=? AND s.until>?", (key,now)).fetchone()
    if path in ("login","register"):
        login = str(data.get("login","")).strip().lower()
        pwd = data.get("password")
        if not re.fullmatch(r"[a-z0-9_]{3,32}", login) or not isinstance(pwd,str) or not 1 <= len(pwd) <= 128:
            reject(400,"Use um usuário de 3 a 32 letras, números ou sublinhados e uma senha válida.")
        addr = env.get("REMOTE_ADDR","local")
        c.execute("DELETE FROM attempts WHERE since < ?", (now-600,))
        rate = path + ":" + addr
        c.execute("INSERT INTO attempts VALUES(?,?,1) ON CONFLICT(key) DO UPDATE SET count=count+1",(rate,now))
        count = c.execute("SELECT count FROM attempts WHERE key=?",(rate,)).fetchone()[0]
        c.commit()
        if count > 30: reject(429,"Muitas tentativas. Aguarde dez minutos.")
        if path == "register":
            loja.check_acceptance(data)
            if len(pwd)<12: reject(400,"Use uma senha de pelo menos 12 caracteres.")
            if c.execute("SELECT count(*) FROM users").fetchone()[0]>=100: reject(409,"Limite de contas atingido.")
            salt = secrets.token_bytes(16)
            derived = password(pwd, salt)
            try: c.execute("INSERT INTO users(login,salt,pwd) VALUES(?,?,?)",(login,salt,derived))
            except sqlite3.IntegrityError: reject(409,"Este usuário já existe.")
        u = c.execute("SELECT * FROM users WHERE login=?",(login,)).fetchone()
        if path == "login":
            derived = password(pwd, u["salt"] if u else bytes(16))
        if not u or not hmac.compare_digest(derived,u["pwd"]): reject(401,"Usuário ou senha inválidos.")
        if path == "register":
            c.execute("INSERT INTO account_acceptance(uid,accepted,version) VALUES(?,?,?)",
                      (u["id"], now, termos.VERSION))
        token = secrets.token_urlsafe(32)
        c.execute("DELETE FROM sessions WHERE until<=? OR uid=?",(now,u["id"]))
        c.execute("INSERT INTO sessions VALUES(?,?,?)",(token_hash(token),u["id"],now+86400))
        headers.append(("Set-Cookie","ph_client="+token+"; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400"+("; Secure" if PUBLIC else "")))
        return state(c,u)
    if not user: reject(401,"Entre na sua conta.")
    if data.get("account", user["login"]) != user["login"]:
        reject(401, "A conta mudou em outra aba. Entre novamente.")
    uid = user["id"]
    if path == "state": return state(c,user,user["session_until"]-now)
    if path == "run":
        if user["expires"]<=now: reject(403,"O teste exige um plano ativo.")
        return run_example(c,uid,data,now)
    if path == "tickets":
        tickets = c.execute("""SELECT id,topic,message,created,response,answered FROM support_requests
                               WHERE uid=? ORDER BY created DESC""", (uid,))
        return {"tickets": [dict(ticket) for ticket in tickets]}
    if path == "contract":
        document = termos.contract(c, uid, data.get("id"))
        if not document:
            reject(404, "A versão do contrato não está disponível para este pedido.")
        return document
    if path == "support":
        return loja.open_ticket(c, uid, data, now)
    if path == "logout":
        c.execute("DELETE FROM sessions WHERE token=?",(key,))
        headers.append(("Set-Cookie","ph_client=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"))
    elif path == "buy":
        return loja.buy(c, uid, data, now)
    elif path == "cancel":
        return loja.cancel(c, uid, data.get("id"), now, data.get("request") is True)
    elif path in ("read","delete","save"):
        fid = data.get("id")
        if path == "read":
            row = c.execute("SELECT name,body,revision FROM files WHERE id=? AND uid=?", (fid,uid)).fetchone()
            if row is None: reject(404,"Arquivo não encontrado.")
            return {"name":row["name"],"body":bytes(row["body"]).decode(),"revision":row["revision"]}
        old = None
        if fid is not None:
            old = c.execute("SELECT revision,length(body) AS bytes FROM files WHERE id=? AND uid=?", (fid,uid)).fetchone()
        if (fid is not None or path!="save") and not old: reject(404,"Arquivo não encontrado.")
        if old and old["revision"]!=data.get("revision"): reject(409,"Arquivo alterado. Reabra a versão atual.")
        if path=="delete": c.execute("DELETE FROM files WHERE id=? AND uid=?",(fid,uid))
        else:
            if user["expires"]<=now: reject(403,"Ative o plano para salvar arquivos.")
            name, body = data.get("name"),data.get("body")
            if not isinstance(name,str) or not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]{0,89}\.py",name) or not isinstance(body,str):
                reject(400,"Use um arquivo .py com nome simples.")
            blob = body.encode()
            if len(blob)>LIMIT: reject(413,"Cada script pode ter até 128 KiB.")
            used,count=c.execute("SELECT coalesce(sum(length(body)),0),count(*) FROM files WHERE uid=?",(uid,)).fetchone()
            if used + len(blob) - (old["bytes"] if old else 0)>QUOTA or (not old and count>=1000):
                reject(409,"Limite de arquivos da conta atingido.")
            try:
                if old: c.execute("UPDATE files SET name=?,body=?,revision=revision+1,updated=? WHERE id=? AND uid=?",(name,blob,now,fid,uid))
                else:
                    # A sequência e a gravação pertencem à mesma transação IMMEDIATE.
                    c.execute("""UPDATE file_sequence SET last_id=max(last_id,
                                 (SELECT coalesce(max(id),0) FROM files))+1 WHERE singleton=1""")
                    c.execute("""INSERT INTO files(id,uid,name,body,revision,updated)
                                 SELECT last_id,?,?,?,1,? FROM file_sequence WHERE singleton=1""",
                              (uid,name,blob,now))
            except sqlite3.IntegrityError: reject(409,"Já existe um arquivo com esse nome.")
    else: reject(404,"Ação desconhecida.")
    return {}

def application(env, respond):
    path = env.get("PATH_INFO","/")
    headers = [("Cache-Control","no-store"),("X-Content-Type-Options","nosniff"),("Referrer-Policy","no-referrer")]
    status = 200
    mime = "application/json; charset=utf-8"
    try:
        allowed = {f"localhost:{PORT}",f"127.0.0.1:{PORT}"}
        if PUBLIC: allowed.add(urlsplit(PUBLIC).netloc)
        if env.get("HTTP_HOST") not in allowed: reject(403,"Endereço não autorizado.")
        if path=="/api/mp-webhook":
            if env["REQUEST_METHOD"]!="POST": reject(405,"Use POST.")
            if not mp.ready(): reject(503,"Pagamento indisponível.")
            pid=mp.signed_id(env)
            if not pid: reject(401,"Assinatura inválida.")
            with closing(db()) as c,c: mp.reconcile(c,pid,WEEK)
            raw=b'{}'
        elif path.startswith("/api/"):
            if env["REQUEST_METHOD"]!="POST" or env.get("CONTENT_TYPE","").split(";")[0]!="application/json" or env.get("HTTP_X_PHONEHOST")!="client":
                reject(403,"Requisição inválida.")
            origin = env.get("HTTP_ORIGIN")
            host = env["HTTP_HOST"]
            expected = PUBLIC if PUBLIC and host == urlsplit(PUBLIC).netloc else "http://" + host
            if origin != expected:
                reject(403,"Origem inválida.")
            length = int(env.get("CONTENT_LENGTH") or 0)
            if not 0 <= length <= (LIMIT*6+4096 if path == "/api/save" else 16384): reject(413,"Envio muito grande.")
            data = json.loads(env["wsgi.input"].read(length))
            if not isinstance(data,dict): reject(400,"Dados inválidos.")
            with closing(db()) as c, c:
                action = path[5:]
                if action in ("state", "read", "shop", "contract", "tickets", "admin/state", "admin/queue", "admin/dashboard"):
                    c.execute("BEGIN DEFERRED")
                else:
                    c.execute("BEGIN IMMEDIATE")
                result = api(c,action,data,env,headers)
            raw=json.dumps(result).encode()
        elif env["REQUEST_METHOD"] in ("GET", "HEAD"):
            pages = {"/": "index.html", "/cliente": "cliente.html", "/sobre": "sobre.html",
                     "/termos": "termos.html", "/admin": "admin.html"}
            name = pages.get(path, path.removeprefix("/"))
            if name not in {*pages.values(), "app.js", "style.css", "cliente.js", "cliente.css",
                            "admin.js", "admin.css", "paisagem.js", "marca.svg", "robots.txt"}:
                reject(404, "Página não encontrada.")
            raw = (ROOT.parent / "central" / name).read_bytes()
            mime = {"html":"text/html; charset=utf-8", "css":"text/css", "js":"application/javascript",
                    "svg":"image/svg+xml", "txt":"text/plain; charset=utf-8"}[name.rsplit(".",1)[1]]
            headers.extend([("X-Frame-Options","DENY"), ("Content-Security-Policy",
                "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'")])
        else: reject(404,"Página não encontrada.")
    except Problem as e:
        status = e.status
        error = {"error": e.message}
        if path == "/api/admin/dashboard" and status == 401:
            error["code"] = "admin_login_required"
        raw = json.dumps(error).encode()
    except (ValueError,TypeError,OverflowError,RecursionError): status,raw=400,b'{"error":"Dados invalidos."}'
    except (sqlite3.Error,OSError): status,raw=503,b'{"error":"Servico indisponivel."}'
    from http import HTTPStatus
    respond(f"{status} {HTTPStatus(status).phrase}",headers+[("Content-Type",mime),("Content-Length",str(len(raw)))])
    return [b'' if env.get('REQUEST_METHOD')=='HEAD' else raw]

def confirm(order,reference):
    with closing(db()) as c,c:
        c.execute("BEGIN IMMEDIATE")
        try:
            loja.confirm_pix(c, order, reference, WEEK)
        except Problem as error:
            raise SystemExit(error.message) from error

def order_lines(c):
    rows = c.execute("""SELECT o.id,u.login,o.created,o.paid,o.closed,o.amount,w.requested,w.answered,
                      EXISTS(SELECT 1 FROM payment_review p WHERE p.id=o.id AND p.resolved IS NULL) AS review
                      FROM orders o JOIN users u ON o.uid=u.id
                      LEFT JOIN withdrawals w ON w.id=o.id ORDER BY o.created DESC,o.rowid DESC""")
    for r in rows:
        states = []
        if r["paid"] is not None:
            states.append("pago")
        elif r["closed"] is not None:
            states.append("encerrado")
        if r["requested"] is not None:
            states.append("cancelamento solicitado" if r["answered"] is None else "cancelamento respondido")
        if r["review"]:
            states.append("em conferência")
        created = datetime.fromtimestamp(r["created"],timezone.utc).isoformat()
        value = f"R$ {r['amount']/100:.2f}".replace(".",",")
        yield " ".join((r["id"],r["login"],created,value," · ".join(states) or "pendente"))


def serve(connected=False):
    if PUBLIC:
        from diagnostico import origem_https
        try:
            if origem_https(PUBLIC) != PUBLIC:
                raise ValueError
        except ValueError:
            raise SystemExit("PHONEHOST_CLIENT_ORIGIN deve ser uma origem HTTPS sem caminho nem credenciais.")
    try:
        server = make_server("127.0.0.1", PORT, application)
    except OSError as exc:
        raise SystemExit(f"Não foi possível abrir a porta {PORT}. Confira se outro servidor já está ativo.") from exc
    with server:
        setup()
        stop = None
        if connected:
            if PUBLIC or mp.SITE != conexao.SITE:
                raise SystemExit("Use o menu da Vereda, opção 5, para iniciar com a origem correta.")
            stop = conexao.start(application,PORT)
            print("Mercado Pago", "configurado. Confira o webhook." if mp.ready() else "em pausa. Credenciais ausentes.",flush=True)
        else:
            print(f"Área do cliente em http://127.0.0.1:{PORT}/cliente", flush=True)
        print(f"Administração em http://127.0.0.1:{PORT}/admin", flush=True)
        print("Para parar, pressione Ctrl+C.", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\nServidor encerrado.")
        finally:
            if stop:
                stop.set()


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("acao",choices=["iniciar","conectar","chave-site","pedidos","confirmar","chave-admin"])
    parser.add_argument("argumentos",nargs="*")
    args=parser.parse_args()
    if args.acao=="chave-site":
        conexao.read_key(show=True)
        raise SystemExit(0)
    if args.acao=="conectar" and not mp.SITE:
        mp.SITE = conexao.SITE
    if args.acao in ("iniciar","conectar"):
        serve(args.acao=="conectar")
        raise SystemExit(0)
    setup()
    if args.acao=="chave-admin":
        with closing(db()) as c,c:
            c.execute("BEGIN IMMEDIATE")
            if c.execute("SELECT 1 FROM managers").fetchone() and args.argumentos != ["renovar"]:
                parser.error("Chave já criada. Use chave-admin renovar para substituí-la e encerrar a sessão.")
            secret = loja.new_key(c)
        print("Guarde esta chave de administração em segurança. Ela só aparece agora.")
        print(secret)
    elif args.acao=="confirmar":
        if len(args.argumentos)!=2: parser.error("confirmar PEDIDO REFERENCIA_BANCARIA")
        confirm(*args.argumentos)
        print("Pedido confirmado.")
    elif args.acao=="pedidos":
        with closing(db()) as c:
            for line in order_lines(c):
                print(line)
