"""Canal de saída da Vereda. Aceita somente as ações públicas do portal."""
import hashlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import sys
import threading
import time
from urllib.parse import urlencode

SITE = "https://phonehost.enzodesouza2904.workers.dev"
URL = "wss://" + SITE.split("://")[1] + "/api/vereda-link"
ACTIONS = frozenset("state shop login register logout tickets support contract buy cancel read delete save run mp-webhook".split())
KEY = Path.home()/"VeredaApp"/"chave-site"
LINK = {"state":"local", "last":None}


def read_key(show=False):
    if KEY.is_symlink():
        raise SystemExit("Confira a chave de conexão na pasta privada.")
    fresh = not KEY.exists()
    if fresh:
        if not KEY.parent.exists():
            KEY.parent.mkdir(mode=0o700)
            (KEY.parent/".instalador-vereda").touch(mode=0o600)
        if KEY.parent.is_symlink() or KEY.parent.stat().st_mode & 0o077:
            raise SystemExit("Confira a pasta privada ~/VeredaApp antes de criar a chave.")
        with os.fdopen(os.open(KEY,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600),"w") as f:
            f.write(secrets.token_urlsafe(32))
    value = KEY.read_text().strip()
    if not re.fullmatch(r"[a-zA-Z0-9_-]{43}",value) or KEY.stat().st_mode & 0o077:
        raise SystemExit("Confira a integridade e as permissões de ~/VeredaApp/chave-site.")
    if fresh or show:
        print("\nCONFIGURAR O SITE  ·  Uma vez por instalação")
        print("No painel da Cloudflare abra Workers & Pages → phonehost → Settings.")
        print("Em Variables and Secrets adicione um Secret chamado VEREDA_LINK_KEY.")
        print("Copie somente a linha seguinte para o valor e clique em Deploy.")
        print(value,flush=True)
        print("Guarde em segredo. Não envie pelo chat nem use como chave de administração.")
        if not show:
            input("Depois de salvar na Cloudflare, pressione Enter para conectar. ")
    return value


def process(packet, application, port):
    action = packet.get("action")
    if action not in ACTIONS:
        raise ValueError("Operação desconhecida")
    host = f"127.0.0.1:{port}"
    # Não há proxy genérico, leitura de caminhos ou chamada de comando remoto.
    env = {"REQUEST_METHOD":"POST","HTTP_HOST":host, "PATH_INFO":"/api/"+action,
           "CONTENT_TYPE":"application/json", "HTTP_ORIGIN":"http://"+host,
           "HTTP_X_PHONEHOST":"client","REMOTE_ADDR":"portal"}
    if action == "mp-webhook":
        env.update(QUERY_STRING=urlencode({"data.id":packet["payment"]}),
                   HTTP_X_SIGNATURE=packet["signature"],HTTP_X_REQUEST_ID=packet["requestId"])
    else:
        body = packet["body"].encode("utf-8")
        cookie = packet.get("cookie","")
        if cookie and not re.fullmatch(r"ph_client=[A-Za-z0-9_-]{1,128}",cookie):
            raise ValueError("Sessão inválida")
        env.update(HTTP_COOKIE=cookie,CONTENT_LENGTH=str(len(body)))
        env["wsgi.input"] = io.BytesIO(body)
        if action in {"login","register"}:
            env["REMOTE_ADDR"] = "portal-"+hashlib.sha256(packet.get("source","").encode()).hexdigest()[:32]
    answer = {}
    def reply(status, headers):
        answer["status"] = int(status.split()[0])
        cookie = dict(headers).get("Set-Cookie","").split(";")[0]
        if cookie.startswith("ph_client="):
            answer["cookie"] = cookie
    answer["body"] = b"".join(application(env,reply)).decode()
    LINK["last"] = int(time.time())
    return answer


def stream(ws, application, port):
    hello = json.loads(ws.recv(timeout=10))
    if hello != {"type":"ready","version":1}:
        raise ValueError
    LINK["state"] = "online"
    print("\nConectado ao Worker da Vereda.", flush=True)
    print("Portal dos clientes", SITE+"/cliente",flush=True)
    for text in ws:
        item = json.loads(text)
        if not isinstance(item,dict) or not re.fullmatch("[0-9a-f-]{36}",str(item.get("id",""))):
            continue
        try:
            result = process(item["packet"],application,port)
        except (ValueError, KeyError, AttributeError, TypeError, RecursionError):
            result = dict(status=400,body='{"error":"Pedido inválido."}')
        except Exception:
            result = dict(status=503,body='{"error":"Serviço indisponível."}')
        ws.send(json.dumps(dict(id=item["id"],**result),ensure_ascii=False))


def start(application, port):
    bundled = Path(__file__).resolve().parent/"vendor"
    if bundled.is_dir():
        sys.path.insert(0,str(bundled))
    try:
        from websockets.sync.client import connect
        from websockets.exceptions import InvalidStatus, WebSocketException
    except ImportError:
        raise SystemExit("Instale a dependência com python -m pip install websockets==16.0 ou use o ZIP completo.")
    key = read_key()
    stop = threading.Event()
    def loop():
        delay = 2
        while not stop.is_set():
            LINK["state"] = "connecting"
            try:
                with connect(URL, additional_headers={"Authorization":"Bearer "+key},
                             compression=None, proxy=None, max_size=2*1024*1024, max_queue=8,
                             open_timeout=12, close_timeout=2, ping_interval=30, ping_timeout=15) as ws:
                    delay = 2
                    stream(ws,application,port)
            except InvalidStatus as exc:
                code = exc.response.status_code
                hint = {403:"Confira o Secret VEREDA_LINK_KEY. Use a opção 6 para ver a chave.",
                        404:"Confira a publicação da versão do Worker no GitHub e na Cloudflare.",
                        405:"O Worker publicado ainda não possui o conector.",
                        409:"Já existe outra sessão conectada. Encerre a anterior.",
                        503:"Confira o Secret VEREDA_LINK_KEY e o vínculo VEREDA_LINK."}
                print("Worker HTTP",code,hint.get(code,"Confira a publicação do Worker."),flush=True)
                delay = max(delay,15)
            except (OSError,WebSocketException,ValueError,RecursionError):
                pass
            LINK["state"] = "offline"
            if not stop.is_set():
                print(f"Site desconectado. Nova tentativa em {delay} s. O painel local continua ativo.",flush=True)
            stop.wait(delay)
            delay = min(60,delay*2)
    threading.Thread(target=loop,name="vereda-site",daemon=True).start()
    return stop
