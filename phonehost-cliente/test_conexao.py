import json
import unittest
import tempfile
from pathlib import Path
from contextlib import closing
from unittest.mock import patch
import servidor as app
import conexao


class Canal(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        data = patch.object(app,"DATA",Path(d.name))
        data.start()
        self.addCleanup(data.stop)
        app.setup()
        with closing(app.db()) as c,c:
            for i in (1,2):
                c.execute("INSERT INTO users(id,login,expires) VALUES(?,?,4102444800)",(i,f"cliente{i}"))
                c.execute("INSERT INTO sessions VALUES(?,?,4102444800)",(app.token_hash(str(i)),i))
            c.execute("INSERT INTO files VALUES(1,1,'a.py',?,2,5)",(b"for i in range(3):\n    print(i*2)",))

    def send(self, action, account=1, body=None):
        return conexao.process(dict(action=action,cookie="ph_client="+str(account),
                                    body=json.dumps(body or {})),app.application,app.PORT)

    def test_sem_admin(self):
        for action in ["admin/dashboard","admin/save","/","admin/login"]:
            with self.assertRaises(ValueError):
                self.send(action)
        with self.assertRaises(ValueError):
            conexao.process(dict(action="state",cookie="vereda_admin=x",body="{}"),app.application,app.PORT)
        self.assertEqual(self.send("state", 4)["status"],401)

    def test_corpo_e_sessao(self):
        self.assertEqual(json.loads(self.send("state")["body"])["login"],"cliente1")
        self.assertEqual(self.send("state",body=dict(account="cliente2"))["status"],401)
        result = self.send("save",body=dict(name="acao.py",body="olá"))
        self.assertEqual(result["status"],200)
        self.assertEqual(json.loads(self.send("state",2)["body"])["files"],[])
        self.assertNotIn("cookie",result)

    def test_execucao_somente_a_pedido(self):
        data = dict(id=1,revision=2,consent=True)
        for uid,body,status in [(2,data,404),(1,dict(data,consent=False),400),(1,dict(data,revision=1),409)]:
            self.assertEqual(self.send("run",uid,body)["status"],status)
        result = self.send("run",1,data)
        self.assertEqual(json.loads(result["body"])["output"],"0\n2\n4\n")
        with closing(app.db()) as c,c:
            c.execute("UPDATE users SET expires=0")
        self.assertEqual(self.send("run",1,data)["status"],403)

    def test_limites_e_operacoes_nao_suportadas(self):
        data = dict(id=1,revision=2,consent=True)
        for text in ["import os","print(open('arquivo'))","while True: pass","for x in range(101): print(x)",
                     "print('a'*500000)","print(1/0)","print(1)"]:
            with closing(app.db()) as c,c:
                c.execute("UPDATE files SET body=? WHERE id=1",(text.encode(),))
            self.assertEqual(self.send("run",1,data)["status"],429 if text=="print(1)" else 422)
