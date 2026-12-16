import hashlib
import hmac
import json
import os
import re
import time
from decimal import Decimal
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen

TOKEN = os.getenv("MP_ACCESS_TOKEN", "").strip()
SECRET = os.getenv("MP_WEBHOOK_SECRET", "").strip()
SELLER = os.getenv("MP_COLLECTOR_ID", "").strip()
SITE = os.getenv("PHONEHOST_SITE_ORIGIN", "").rstrip("/")
TEST = os.getenv("MP_TEST_MODE") == "1"

def ready():
    url = urlsplit(SITE)
    return bool(TOKEN and SECRET and SELLER.isdigit() and url.scheme == "https"
                and url.hostname and not (url.path or url.query or url.fragment or url.username or url.password))

def request(path, payload=None):
    req = Request("https://api.mercadopago.com" + path,
                  data=json.dumps(payload).encode() if payload else None,
                  headers={"Authorization":"Bearer "+TOKEN, "Content-Type":"application/json"})
    try:
        with urlopen(req, timeout=10) as response:
            return json.load(response, parse_float=Decimal)
    except (HTTPError, URLError, TimeoutError, ValueError) as exc:
        raise OSError("Mercado Pago indisponível") from exc

def checkout(order, amount):
    back = SITE + "/cliente#pedidos"
    pref = request("/checkout/preferences", {
        "items":[{"id":"vereda-semana","title":"Vereda · Plano Essencial · 7 dias",
                  "currency_id":"BRL","unit_price":amount / 100,"quantity":1}],
        "external_reference":"vereda-"+order,
        "back_urls":{"success":back,"pending":back,"failure":back},
        "auto_return":"approved",
    })
    link = pref.get("sandbox_init_point" if TEST else "init_point", "")
    return checkout_url(link)


def checkout_url(link):
    if not isinstance(link, str) or re.search(r"[\s\\\x00-\x1f]", link):
        raise OSError("Checkout indisponível")
    parsed = urlsplit(link)
    if parsed.scheme != "https" or parsed.netloc.lower() not in {"www.mercadopago.com.br","sandbox.mercadopago.com.br"}:
        raise OSError("Checkout indisponível")
    return link

def signed_id(env):
    pid = parse_qs(env.get("QUERY_STRING","")).get("data.id", [""])[0]
    fields = dict(item.strip().split("=",1) for item in env.get("HTTP_X_SIGNATURE","").split(",") if "=" in item)
    ts = fields.get("ts","")
    rid = env.get("HTTP_X_REQUEST_ID","")
    if not (SECRET and re.fullmatch(r"[0-9]{1,30}",pid) and rid and ts.isdigit()):
        return None
    message = f"id:{pid};request-id:{rid};ts:{ts};"
    digest = hmac.new(SECRET.encode(),message.encode(),hashlib.sha256).hexdigest()
    signature = fields.get("v1", "")
    if not re.fullmatch(r"[0-9a-f]{64}", signature):
        return None
    return pid if hmac.compare_digest(digest, signature) else None

def reconcile(c, pid, week):
    payment = request("/v1/payments/"+pid)
    ref = payment.get("external_reference") or ""
    if not (isinstance(ref, str) and re.fullmatch(r"(?:phonehost|vereda)-[0-9a-f]{16}",ref)
            and str(payment.get("id")) == pid and payment.get("live_mode") is (not TEST)
            and str(payment.get("collector_id")) == SELLER and payment.get("currency_id") == "BRL"):
        return
    oid = ref.split("-", 1)[1]
    status = payment.get("status")
    if status not in ("approved", "refunded", "charged_back", "in_mediation"):
        return
    c.execute("BEGIN IMMEDIATE")
    row = c.execute("""SELECT o.uid,o.paid,o.reference,o.amount,o.closed,w.requested
                       FROM orders o JOIN mp_orders m ON m.id=o.id
                       LEFT JOIN withdrawals w ON w.id=o.id WHERE o.id=?""", (oid,)).fetchone()
    if not row or payment.get("transaction_amount") != Decimal(row["amount"]) / 100:
        return
    now = int(time.time())
    reason = {"refunded": "Reembolso", "charged_back": "Contestação",
              "in_mediation": "Pagamento em mediação"}.get(status)
    if not reason and payment.get("transaction_amount_refunded"):
        reason = "Reembolso parcial ou total"
    if not reason and row["paid"]:
        if row["reference"] == "mp:"+pid:
            return
        reason = "Segundo pagamento do mesmo pedido"
    if not reason and (row["closed"] or row["requested"]):
        reason = "Pagamento após pedido de cancelamento"
    if reason:
        c.execute("""INSERT INTO payment_review(payment,id,reason,created) VALUES(?,?,?,?)
                     ON CONFLICT(payment) DO UPDATE SET reason=excluded.reason,created=excluded.created,
                     resolved=NULL WHERE payment_review.id=excluded.id AND payment_review.reason<>excluded.reason""",
                  (pid, oid, reason, now))
        return
    # Uma nova consulta ao provedor pode confirmar o fim de uma mediação.
    if c.execute("SELECT 1 FROM payment_review WHERE id=? AND payment<>?", (oid, pid)).fetchone():
        return
    c.execute("UPDATE payment_review SET resolved=? WHERE payment=? AND id=? AND resolved IS NULL",
              (now, pid, oid))
    c.execute("UPDATE orders SET paid=?,reference=? WHERE id=?", (now,"mp:"+pid,oid))
    c.execute("UPDATE users SET expires=max(expires,?)+? WHERE id=?", (now,week,row["uid"]))
