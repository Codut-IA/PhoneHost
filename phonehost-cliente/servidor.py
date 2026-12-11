"""Área do cliente PhoneHost. Python 3.10+ sem dependências externas."""
import mercadopago_ph as mp
import argparse
import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
import time
from contextlib import closing
from datetime import datetime, timezone
from http.cookies import SimpleCookie
from pathlib import Path
from urllib.parse import urlsplit
from wsgiref.simple_server import make_server

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("PHONEHOST_CLIENT_DATA", str(Path.home() / ".phonehost-cliente")))
PORT = int(os.environ.get("PHONEHOST_CLIENT_PORT", "8788"))
PUBLIC = os.environ.get("PHONEHOST_CLIENT_ORIGIN", "").rstrip("/")
PIX = os.environ.get("PHONEHOST_PIX_KEY", "").strip()
OWNER = os.environ.get("PHONEHOST_PIX_NAME", "").strip()
QUOTA = 100 * 1024 * 1024
LIMIT = 128 * 1024
WEEK = 7 * 86400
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
        CREATE UNIQUE INDEX IF NOT EXISTS pending ON orders(uid) WHERE paid IS NULL;
        CREATE INDEX IF NOT EXISTS orders_uid_created ON orders(uid,created);
        CREATE TABLE IF NOT EXISTS files(id INTEGER PRIMARY KEY, uid INTEGER REFERENCES users,
            name TEXT, body BLOB, revision INTEGER, updated INTEGER, UNIQUE(uid,name));
        CREATE TABLE IF NOT EXISTS attempts(key TEXT PRIMARY KEY, since INTEGER, count INTEGER);
        """)

class Problem(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message

def reject(status, message):
    raise Problem(status, message)

def password(pwd, salt):
    return hashlib.scrypt(pwd.encode(), salt=salt, n=16384, r=8, p=1)

def token_hash(value):
    return hashlib.sha256(value.encode()).hexdigest()

def state(c, user):
    uid = user["id"]
    rows = lambda sql: [dict(r) for r in c.execute(sql, (uid,))]
    return dict(login=user["login"], expires=user["expires"], quota=QUOTA,
        files=rows("SELECT id,name,length(body) AS bytes,revision,updated FROM files WHERE uid=? ORDER BY name"),
        orders=rows("SELECT o.id,o.created,o.paid,m.checkout,m.id AS mp FROM orders o LEFT JOIN mp_orders m ON m.id=o.id WHERE o.uid=? ORDER BY o.created DESC,o.rowid DESC"),
        automatic=mp.ready(),
        pix=PIX if OWNER else "", recipient=OWNER)

def api(c, path, data, env, headers):
    now = int(time.time())
    jar = SimpleCookie()
    jar.load(env.get("HTTP_COOKIE", ""))
    item = jar.get("ph_client")
    key = token_hash(item.value if item else "")
    user = c.execute("SELECT u.* FROM users u JOIN sessions s ON u.id=s.uid WHERE s.token=? AND s.until>?", (key,now)).fetchone()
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
        token = secrets.token_urlsafe(32)
        c.execute("DELETE FROM sessions WHERE until<=? OR uid=?",(now,u["id"]))
        c.execute("INSERT INTO sessions VALUES(?,?,?)",(token_hash(token),u["id"],now+86400))
        headers.append(("Set-Cookie","ph_client="+token+"; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400"+("; Secure" if PUBLIC else "")))
        return state(c,u)
    if not user: reject(401,"Entre na sua conta.")
    uid = user["id"]
    if path == "state": return state(c,user)
    if path == "logout":
        c.execute("DELETE FROM sessions WHERE token=?",(key,))
        headers.append(("Set-Cookie","ph_client=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0"))
    elif path == "buy":
        existing=c.execute("SELECT o.id,m.id AS mp,m.checkout FROM orders o LEFT JOIN mp_orders m ON m.id=o.id WHERE o.uid=? AND o.paid IS NULL",(uid,)).fetchone()
        if existing and not existing["mp"]: return {}
        if existing and existing["checkout"]: return {"checkout":existing["checkout"]}
        if not mp.ready() and (existing or mp.TOKEN or not (PIX and OWNER)):
            reject(503,"O responsável precisa concluir a configuração de pagamentos.")
        oid=existing["id"] if existing else secrets.token_hex(8)
        if not existing:
            c.execute("INSERT INTO orders(id,uid,created) VALUES(?,?,?)",(oid,uid,now))
            if mp.ready(): c.execute("INSERT INTO mp_orders(id) VALUES(?)",(oid,))
        if mp.ready():
            c.commit()
            link=mp.checkout(oid)
            c.execute("UPDATE mp_orders SET checkout=coalesce(checkout,?) WHERE id=?",(link,oid))
            return {"checkout":c.execute("SELECT checkout FROM mp_orders WHERE id=?",(oid,)).fetchone()[0]}
    elif path == "cancel":
        if c.execute("SELECT 1 FROM mp_orders WHERE id=?",(data.get("id"),)).fetchone():
            reject(409,"Um pedido com checkout pode ser retomado em Meus pedidos.")
        c.execute("DELETE FROM orders WHERE uid=? AND id=? AND paid IS NULL",(uid,data.get("id")))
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
                else: c.execute("INSERT INTO files(uid,name,body,revision,updated) VALUES(?,?,?,1,?)",(uid,name,blob,now))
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
            if origin and origin not in {PUBLIC,f"http://localhost:{PORT}",f"http://127.0.0.1:{PORT}"}:
                reject(403,"Origem inválida.")
            length = int(env.get("CONTENT_LENGTH") or 0)
            if not 0<=length<=LIMIT*6+4096: reject(413,"Envio muito grande.")
            data = json.loads(env["wsgi.input"].read(length))
            if not isinstance(data,dict): reject(400,"Dados inválidos.")
            with closing(db()) as c, c:
                action = path[5:]
                if action in ("state", "read"):
                    c.execute("BEGIN DEFERRED")
                else:
                    c.execute("BEGIN IMMEDIATE")
                result = api(c,action,data,env,headers)
            raw=json.dumps(result).encode()
        elif env["REQUEST_METHOD"]=="GET" and path in ("/","/cliente.html","/cliente.css","/cliente.js"):
            name = path.strip("/") or "cliente.html"
            raw = (ROOT/name).read_bytes()
            mime = {"html":"text/html; charset=utf-8","css":"text/css","js":"application/javascript"}[name.split(".")[-1]]
        else: reject(404,"Página não encontrada.")
    except Problem as e: status,raw=e.status,json.dumps({"error":e.message}).encode()
    except (ValueError,TypeError,OverflowError): status,raw=400,b'{"error":"Dados invalidos."}'
    except (sqlite3.Error,OSError): status,raw=503,b'{"error":"Servico indisponivel."}'
    from http import HTTPStatus
    respond(f"{status} {HTTPStatus(status).phrase}",headers+[("Content-Type",mime),("Content-Length",str(len(raw)))])
    return [raw]

def confirm(order,reference):
    ref=reference.strip()
    if not 6<=len(ref)<=128: raise SystemExit("Use a referência real da transação.")
    with closing(db()) as c,c:
        c.execute("BEGIN IMMEDIATE")
        row=c.execute("SELECT * FROM orders WHERE id=?",(order,)).fetchone()
        if not row: raise SystemExit("Pedido não encontrado.")
        if row["paid"]:
            if row["reference"]==ref: return
            raise SystemExit("Pedido já confirmado com outra transação.")
        if c.execute("SELECT 1 FROM orders WHERE reference=?",(ref,)).fetchone(): raise SystemExit("Transação já utilizada.")
        now=int(time.time())
        c.execute("UPDATE orders SET paid=?,reference=? WHERE id=?",(now,ref,order))
        c.execute("UPDATE users SET expires=max(expires,?)+? WHERE id=?",(now,WEEK,row["uid"]))

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("acao",choices=["iniciar","pedidos","confirmar"])
    parser.add_argument("argumentos",nargs="*")
    args=parser.parse_args()
    setup()
    if args.acao=="confirmar":
        if len(args.argumentos)!=2: parser.error("confirmar PEDIDO REFERENCIA_BANCARIA")
        confirm(*args.argumentos)
        print("Pedido confirmado.")
    elif args.acao=="pedidos":
        with closing(db()) as c:
            for r in c.execute("SELECT o.id,u.login,o.created,o.paid FROM orders o JOIN users u ON o.uid=u.id ORDER BY o.created DESC"):
                print(r["id"],r["login"],datetime.fromtimestamp(r["created"],timezone.utc).isoformat(),"R$ 5,00","pago" if r["paid"] else "pendente")
    else:
        if PUBLIC and (urlsplit(PUBLIC).scheme!="https" or not urlsplit(PUBLIC).hostname or urlsplit(PUBLIC).path):
            parser.error("PHONEHOST_CLIENT_ORIGIN deve ser uma origem HTTPS sem caminho.")
        print(f"Área do cliente em http://127.0.0.1:{PORT}",flush=True)
        with make_server("127.0.0.1",PORT,application) as server: server.serve_forever()

