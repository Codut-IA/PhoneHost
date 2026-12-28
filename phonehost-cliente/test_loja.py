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
import termos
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
        self.admin_key = key
        self.config = self.call("admin/login", {"key":key})["settings"]
        self.manager = self.cookie
        self.config.update(price=635, manual=True, pix="vendas@example.test", recipient="Teste",
                           supplier="Teste", document="00000000000", address="Endereço de teste",
                           email="contato@example.test", donations=True, giftKey="doar@example.test",
                           giftRecipient="Apoio")

    def call(self, action, data=None, cookie="", status=200):
        if action in ("admin/save", "admin/confirm", "admin/answer", "admin/respond", "admin/resolve"):
            data = {"key": self.admin_key, **(data or {})}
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
                    accepted=True, terms=termos.VERSION, method="manual")

    def test_logout_isolado(self):
        self.call("logout", {"account":"test1"}, self.other, 401)
        self.assertEqual(self.cookie, "")
        self.call("logout", {"account":"test1"}, self.customer)
        self.assertEqual(self.cookie, "ph_client=")
        self.call("state", cookie=self.customer, status=401)
        self.assertEqual(self.call("state", cookie=self.other)["login"], "test2")
        self.call("admin/state", cookie=self.manager)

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

    def test_registration_and_contract(self):
        account = dict(login="exemplo", password="senha-de-teste")
        self.call("register", account, status=400)
        self.call("register", dict(account, accepted=True, terms="antiga"), status=409)
        self.call("register", dict(account, accepted=True, terms=termos.VERSION))
        with closing(app.db()) as c:
            saved = c.execute("SELECT version FROM account_acceptance").fetchall()
            self.assertEqual([r[0] for r in saved], [termos.VERSION])
        data = self.save()
        self.call("buy",dict(data, terms="1.0"),self.customer,409)
        oid = self.call("buy",data,self.customer)["id"]
        doc = self.call("contract",dict(id=oid),self.customer)
        self.assertIn("Direito de arrependimento",doc["body"])
        self.assertEqual(loja.token_hash(doc["body"]),doc["digest"])
        self.call("contract",dict(id=oid),self.other,404)
        self.call("cancel",dict(id=oid),self.customer)
        state = self.call("state",cookie=self.customer)
        self.assertTrue(state["orders"][0]["closed"])
        self.assertIsNone(state["orders"][0]["pix_key"])
        self.assertEqual(self.call("contract",dict(id=oid),self.customer),doc)
        self.call("admin/confirm",dict(id=oid,reference="banco-9"),self.manager,409)
        self.assertNotEqual(self.call("buy",data,self.customer)["id"],oid)

    def test_fresh_key_and_private_tickets(self):
        self.call("admin/save",dict(self.config,key=""),self.manager,403)
        self.assertFalse(self.call("shop")["manual"])
        offer = self.save()
        oid = self.call("buy",offer,self.customer)["id"]
        self.call("admin/confirm",dict(id=oid,reference="ref-123",key=""),self.manager,403)
        self.assertEqual(self.call("state",cookie=self.customer)["expires"],0)
        ticket = dict(topic="Privacidade",message="Quero uma cópia dos meus dados.",id="1"*32)
        for _ in range(2):
            self.assertEqual(self.call("support",ticket,self.customer)["id"],ticket["id"])
        self.assertNotIn("tickets",self.call("state",cookie=self.customer))
        self.assertEqual(self.call("tickets",cookie=self.other)["tickets"],[])
        self.assertEqual(len(self.call("admin/state",cookie=self.manager)["tickets"]),1)
        answer = dict(id=ticket["id"],response="Recebido.")
        self.call("admin/respond",answer,self.manager)
        self.call("admin/respond",answer,self.manager,409)
        self.assertEqual(self.call("tickets",cookie=self.customer)["tickets"][0]["response"],"Recebido.")
        self.assertEqual(self.call("tickets",cookie=self.other)["tickets"],[])

    def test_mp_after_withdrawal_goes_to_review_once(self):
        with patch.object(mp,"ready",return_value=True):
            data = self.save(automatic=True)
            with patch.object(mp,"request",return_value={"init_point":"https://www.mercadopago.com.br/test"}):
                self.call("buy",dict(data,method="automatic"),self.customer)
        oid = self.call("state",cookie=self.customer)["orders"][0]["id"]
        self.call("cancel",dict(id=oid,request=True),self.customer)
        payment = dict(id=890,collector_id=9,live_mode=True,currency_id="BRL",status="approved",
                       external_reference="vereda-"+oid,transaction_amount=Decimal("6.35"))
        with closing(app.db()) as c, patch.object(mp,"request",return_value=payment):
            for _ in range(2):
                with c:
                    mp.reconcile(c,"890",app.WEEK)
            reviews = self.call("admin/state",cookie=self.manager)["reviews"]
            self.assertEqual(len(reviews),1)
            self.assertTrue(self.call("state",cookie=self.customer)["orders"][0]["review"])
            self.call("admin/resolve",reviews[0],self.manager)
            with c:
                mp.reconcile(c,"890",app.WEEK)
            self.assertEqual(self.call("admin/state",cookie=self.manager)["reviews"],[])
            self.assertEqual(self.call("state",cookie=self.customer)["expires"],0)

    def test_dashboard_sections_and_contract(self):
        denied = self.call("admin/dashboard",cookie=self.customer,status=401)
        self.assertEqual(denied["code"],"admin_login_required")
        self.assertNotIn("settings",denied)
        self.call("admin/queue",dict(queue="suporte"),self.customer,401)
        order = self.call("buy",self.save(),self.customer)["id"]
        old = self.call("state",cookie=self.customer)["orders"][0]
        form = dict(section="avisos",revision=self.config["revision"],compact=True,
                    maintenance="Diariamente às 4h",notice="Aviso",price=100,pix="ignorar")
        self.call("admin/save",dict(form,key=""),self.manager,403)
        result = self.call("admin/save",form,self.manager)
        self.assertNotIn("orders",result)
        self.assertNotIn("tickets",result)
        self.assertEqual(result["counts"]["pending"],1)
        self.assertEqual(result["offer"],self.call("shop"))
        self.assertEqual(result["offer"]["price"],635)
        self.assertEqual(result["settings"]["pix"],self.config["pix"])
        self.call("admin/save",form,self.manager,409)
        self.call("admin/save",dict(form,section="bad",revision=result["offer"]["revision"]),self.manager,400)
        data = self.call("state",cookie=self.customer)
        self.assertEqual(data["shop"]["notice"],"Aviso")
        self.assertEqual(data["shop"]["maintenance"],"Diariamente às 4h")
        self.assertEqual(data["orders"][0],old)
        self.assertEqual(data["orders"][0]["id"],order)
        self.assertNotIn("pix",data["shop"])
        self.assertNotIn("counts",data["shop"])

    def test_private_sales_summary(self):
        now = int(loja.time.time())
        with closing(app.db()) as c,c:
            for key,uid,days,amount in [('pix',1,2,635),('mp',1,8,410),('old',2,31,900),('future',2,-1,770)]:
                paid = now - days*86400
                c.execute("INSERT INTO orders(id,uid,created,paid,amount) VALUES(?,?,?,?,?)",
                          (key,uid,paid-1,paid,amount))
            c.execute("INSERT INTO mp_orders(id) VALUES('mp')")
            c.execute("INSERT INTO orders(id,uid,created,amount) VALUES('open',2,?,800)",(now,))
            for payment in ['p1','p2']:
                c.execute("INSERT INTO payment_review(payment,id,reason,created) VALUES(?,'mp','teste',?)",(payment,now))
        data = self.call("admin/dashboard",cookie=self.manager)
        self.assertEqual(data['sales'],dict(paid=2,buyers=1,week=635,gross=1045,automatic=410))
        for call in [self.call("shop"),self.call("state",cookie=self.customer),
                     self.call("admin/dashboard",cookie=self.customer,status=401)]:
            self.assertNotIn('sales',call)

    def test_queues_and_expiry(self):
        with closing(app.db()) as c,c:
            c.executemany("INSERT INTO orders(id,uid,created,closed) VALUES(?,1,100,101)",
                          [(f"pedido{i}",) for i in range(21)])
        order = self.call("buy",self.save(),self.customer)["id"]
        def queue(**options):
            return self.call("admin/queue",dict(queue="vendas",**options),self.manager)
        first = queue()
        self.assertEqual((first["total"],len(first["items"])),(22,10))
        self.assertEqual(len(queue(page=3)["items"]),2)
        self.assertEqual(queue(status="pending")["items"][0]["id"],order)
        self.assertEqual(queue(search="PEDIDO20")["total"],1)
        self.assertEqual(queue(search="%")["total"],0)
        self.assertEqual(queue(search="test1",status="closed")["total"],21)
        self.call("admin/queue",dict(queue="vendas",page=0),self.manager,400)
        self.call("admin/queue",dict(queue="suporte",status="paid"),self.manager,400)
        self.call("cancel",dict(id=order,request=True),self.customer)
        self.assertEqual(queue(status="pending")["total"],0)
        self.assertEqual(self.call("admin/queue",dict(queue="atendimento",status="pending"),
                                   self.manager)["items"][0]["id"],order)
        with closing(app.db()) as c,c:
            c.execute("UPDATE managers SET expires=0")
        self.call("admin/queue",dict(queue="vendas"),self.manager,401)
        self.assertEqual(self.call("state",cookie=self.customer)["login"],"test1")

    def test_admin_checkout_requires_key_and_uses_order_amount(self):
        with patch.object(mp,"ready",return_value=True):
            offer = self.save(automatic=True)
            with patch.object(mp,"request",side_effect=OSError):
                self.call("buy",dict(offer,method="automatic"),self.customer,503)
            order = self.call("state",cookie=self.customer)["orders"][0]["id"]
            self.save(price=1200)
            link = "https://www.mercadopago.com.br/test"
            with patch.object(mp,"request",return_value={"init_point":link}) as provider:
                self.call("admin/checkout",dict(id=order),self.manager,403)
                provider.assert_not_called()
                for _ in range(2):
                    result = self.call("admin/checkout",dict(id=order,key=self.admin_key),self.manager)
                    self.assertEqual(result["checkout"],link)
                self.assertEqual(provider.call_count,1)
                self.assertEqual(provider.call_args.args[1]["items"][0]["unit_price"],6.35)
                self.call("cancel",dict(id=order,request=True),self.customer)
                self.call("admin/checkout",dict(id=order,key=self.admin_key),self.manager,409)


class ArquivosEPedidos(unittest.TestCase):
    setUp = ShopTests.setUp
    call = ShopTests.call
    save = ShopTests.save

    def test_aba_antiga_nao_modifica_arquivo_recriado(self):
        with closing(app.db()) as c, c:
            c.execute("UPDATE users SET expires=4102444800")
        def salvar(nome):
            self.call("save", {"name":nome, "body":"original"}, self.customer)
            item = self.call("state", cookie=self.customer)["files"][0]
            return {"id":item["id"], "revision":item["revision"]}
        antigo = salvar("original.py")
        self.call("delete", antigo, self.customer)
        app.setup()
        novo = salvar("novo.py")
        self.call("save", dict(antigo,name="antigo.py",body="errado"), self.customer, 404)
        self.call("delete", antigo, self.customer, 404)
        self.call("delete", novo, self.other, 404)
        self.call("save", dict(novo,name="novo.py",body="alterado"), self.customer)
        self.call("delete", novo, self.customer, 409)
        self.assertEqual(self.call("read", novo, self.customer)["body"], "alterado")

    def test_cli_e_pix_de_pedido_encerrado(self):
        dados = self.save()
        oid = self.call("buy",dados,self.customer)["id"]
        with closing(app.db()) as c, c:
            c.execute("UPDATE orders SET pix_key=NULL,pix_owner=NULL WHERE id=?", (oid,))
        self.call("cancel", {"id":oid}, self.customer)
        with patch.object(app,"PIX","teste"), patch.object(app,"OWNER","Outro"):
            app.setup()
        with closing(app.db()) as c:
            self.assertIsNone(c.execute("SELECT pix_key FROM orders WHERE id=?", (oid,)).fetchone()[0])
            self.assertEqual(next(app.order_lines(c)).split()[-1], "encerrado")

    def test_cli_nao_confunde_conferencia_cancelamento_e_cobranca(self):
        oid = self.call("buy",self.save(),self.customer)["id"]
        with closing(app.db()) as c, c:
            self.assertIn("pendente", next(app.order_lines(c)))
            c.execute("INSERT INTO withdrawals(id,requested) VALUES(?,1)", (oid,))
            self.assertIn("cancelamento solicitado", next(app.order_lines(c)))
            c.execute("INSERT INTO payment_review(payment,id,reason,created) VALUES('a',?,'teste',1)", (oid,))
            linha = next(app.order_lines(c))
            self.assertIn("conferência", linha)
            self.assertNotIn("pendente", linha)

    def test_checkout_em_cache_sem_integracao(self):
        with patch.object(mp, "ready", return_value=True):
            oferta = dict(self.save(automatic=True), method="automatic")
            url = "https://www.mercadopago.com.br/test"
            with patch.object(mp, "request", return_value={"init_point":url}):
                self.call("buy", oferta, self.customer)
        order = self.call("state", cookie=self.customer)["orders"][0]
        with patch.object(mp, "request") as provider:
            self.call("buy", {"id":order["id"]}, self.customer, 503)
            self.call("admin/checkout", {"id":order["id"],"key":self.admin_key}, self.manager, 503)
            self.assertFalse(self.call("state", cookie=self.customer)["mpReady"])
            with patch.object(mp, "ready", return_value=True):
                self.assertEqual(self.call("buy", {"id":order["id"]}, self.customer)["checkout"], url)
            provider.assert_not_called()
