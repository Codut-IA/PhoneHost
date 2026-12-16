import io
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

import loja
import mercadopago_ph as mp
import servidor as app


class ShopTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for target, name, value in (
            (app, "DATA", Path(tmp.name)), (app, "PIX", ""), (app, "OWNER", ""),
            (app, "PUBLIC", ""), (mp, "SELLER", "9"), (mp, "TEST", False),
            (mp, "TOKEN", ""), (mp, "SECRET", ""), (mp, "SITE", ""),
        ):
            context = patch.object(target, name, value)
            context.start()
            self.addCleanup(context.stop)
        app.setup()
        with closing(app.db()) as c, c:
            key = loja.new_key(c)
            for index in (1, 2):
                c.execute("INSERT INTO users(id,login) VALUES(?,?)", (index, "test"+str(index)))
                c.execute("INSERT INTO sessions VALUES(?,?,4102444800)", (app.token_hash(str(index)),index))
        self.customer = "ph_client=1"
        self.other = "ph_client=2"
        self.config = self.call("admin/login", {"key":key})["settings"]
        self.manager = self.cookie
        self.config.update(price=635, manual=True, pix="vendas@example.test", recipient="Teste",
                           supplier="Teste", document="00000000000", address="Endereço de teste",
                           email="contato@example.test", donations=True, giftKey="doar@example.test",
                           giftRecipient="Apoio")

    def call(self, action, data=None, cookie="", status=200):
        body = json.dumps(data or {}).encode()
        env = {"REQUEST_METHOD":"POST", "HTTP_HOST":f"localhost:{app.PORT}",
               "HTTP_ORIGIN":f"http://localhost:{app.PORT}", "HTTP_X_PHONEHOST":"client",
               "CONTENT_TYPE":"application/json", "CONTENT_LENGTH":str(len(body)),
               "HTTP_COOKIE":cookie, "PATH_INFO":"/api/"+action, "wsgi.input":io.BytesIO(body)}
        def reply(code, headers):
            self.code = int(code.split()[0])
            self.cookie = dict(headers).get("Set-Cookie", "").split(";")[0]
        result = json.loads(b"".join(app.application(env, reply)))
        self.assertEqual(self.code, status, (action,result.get("error")))
        return result

    def save(self, **changes):
        self.config.update(changes)
        self.config = self.call("admin/save",self.config,self.manager)["settings"]
        return dict(amount=self.config["price"], revision=self.config["revision"],
                    accepted=True, method="manual")

    def test_permissions_and_donation(self):
        self.call("admin/state",cookie=self.customer,status=401)
        self.call("admin/save",self.config,self.customer,401)
        self.call("state",cookie=self.manager,status=401)
        self.call("admin/save",dict(self.config, supplier=""),self.manager,400)
        self.assertFalse(self.call("shop")["manual"])
        self.save()
        public = self.call("shop")
        self.assertEqual(public["donation"]["key"], "doar@example.test")
        self.assertNotIn("pix", public)
        self.assertEqual(self.call("state",cookie=self.customer)["orders"], [])
        self.assertEqual(self.call("state",cookie=self.customer)["expires"], 0)
        self.call("admin/logout",cookie=self.manager)
        self.call("admin/state",cookie=self.manager,status=401)

    def test_offer_and_pix_are_frozen(self):
        old = self.save()
        previous = self.config.copy()
        self.call("buy",dict(old,amount=100),self.customer,409)
        self.call("buy",dict(old,accepted=False),self.customer,400)
        self.call("buy",dict(old,account="test2"),self.customer,401)
        oid = self.call("buy",old,self.customer)["id"]
        self.save(price=810, pix="novo@example.test")
        self.call("admin/save",previous,self.manager,409)
        self.call("buy",old,self.other,409)
        self.call("cancel",{"id":oid},self.other,404)
        self.assertEqual(self.call("state",cookie=self.other)["orders"],[])
        app.setup()
        order = self.call("state",cookie=self.customer)["orders"][0]
        self.assertEqual((order["amount"],order["pix_key"]), (635,"vendas@example.test"))
        for _ in range(2):
            self.call("admin/confirm",dict(id=oid,reference="banco-1"),self.manager)
        state = self.call("state",cookie=self.customer)
        self.assertEqual(state["expires"],state["orders"][0]["paid"]+app.WEEK)

    def test_withdrawal_receipt_and_new_order(self):
        data = self.save()
        oid = self.call("buy",data,self.customer)["id"]
        for _ in range(2):
            self.call("cancel",dict(id=oid,request=True),self.customer)
        self.call("admin/confirm",dict(id=oid,reference="banco-2"),self.manager,409)
        self.call("admin/answer",dict(id=oid,response="Recebido"),self.manager)
        self.assertEqual(self.call("state",cookie=self.customer)["orders"][0]["response"], "Recebido")
        self.assertNotEqual(self.call("buy",data,self.customer)["id"],oid)

    def test_mp_price_and_duplicate_notification(self):
        with patch.object(mp,"ready",return_value=True):
            data = self.save(automatic=True)
            data["method"] = "automatic"
            link = "https://www.mercadopago.com.br/test"
            with patch.object(mp,"request",return_value={"init_point":link}) as send:
                for _ in range(2):
                    self.assertEqual(self.call("buy",data,self.customer)["checkout"],link)
                self.assertEqual(send.call_count,1)
                self.assertEqual(send.call_args.args[1]["items"][0]["unit_price"],6.35)
                self.assertTrue(send.call_args.args[1]["external_reference"].startswith("vereda-"))
            oid = self.call("state",cookie=self.customer)["orders"][0]["id"]
            self.call("admin/confirm",dict(id=oid,reference="banco-3"),self.manager,409)
            self.save(price=1234,automatic=False)
            with closing(app.db()) as c:
                for value in ("5.00","12.34","6.35","6.35"):
                    payment = dict(id=123,collector_id=9,live_mode=True,currency_id="BRL",status="approved",
                                   external_reference="vereda-"+oid,transaction_amount=Decimal(value))
                    with c, patch.object(mp,"request",return_value=payment):
                        mp.reconcile(c,"123",app.WEEK)
                    state = self.call("state",cookie=self.customer)
                    if value!="6.35":
                        self.assertEqual(state["expires"],0)
                    else:
                        self.assertEqual(state["expires"],state["orders"][0]["paid"]+app.WEEK)

    def test_upgrade_legacy_orders(self):
        with sqlite3.connect(":memory:") as c:
            c.row_factory = sqlite3.Row
            c.executescript("""
                CREATE TABLE orders(id TEXT PRIMARY KEY,uid INTEGER,created INTEGER,paid INTEGER,reference TEXT);
                CREATE TABLE mp_orders(id TEXT PRIMARY KEY,checkout TEXT);
                CREATE UNIQUE INDEX pending ON orders(uid) WHERE paid IS NULL;
                INSERT INTO orders VALUES('old',1,123,NULL,NULL);
            """)
            for _ in range(2):
                loja.setup(c,"chave","Pessoa")
            row = c.execute("SELECT * FROM orders").fetchone()
            self.assertEqual((row["id"],row["created"],row["amount"],row["pix_key"]),("old",123,500,"chave"))
