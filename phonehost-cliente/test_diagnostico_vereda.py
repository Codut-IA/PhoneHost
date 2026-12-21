import io
import json
import unittest
from contextlib import redirect_stdout
from email.message import Message
from unittest.mock import patch
from urllib.error import HTTPError

import diagnostico as diag


class Diagnostico(unittest.TestCase):
    def executar(self, respostas, *opcoes):
        chamadas = []
        saida = io.StringIO()

        def abrir(req, timeout):
            chamadas.append(req.full_url)
            self.assertEqual(req.data, b"{}")
            self.assertFalse(req.has_header("Cookie"))
            self.assertFalse(req.has_header("Authorization"))
            self.assertEqual(timeout, 8)
            codigo, dados = next(fila)
            headers = Message()
            headers["Content-Type"] = "application/json"
            raise HTTPError(req.full_url, codigo, "", headers, io.BytesIO(json.dumps(dados).encode()))

        fila = iter(respostas)
        args = ["diagnostico.py", "--tunel", "https://tunel.test", "--site", "https://site.test", *opcoes]
        with patch("sys.argv", args), patch.object(diag, "build_opener") as opener, redirect_stdout(saida):
            opener.return_value.open.side_effect = abrir
            retorno = diag.main()
        self.assertEqual(len(chamadas), len(respostas))
        self.assertNotIn("segredo", saida.getvalue())
        return retorno, saida.getvalue(), chamadas

    cliente = (401, {"error": "Entre na sua conta."})
    admin = (401, {"code": "admin_login_required"})

    def test_sucesso_e_modos_anteriores(self):
        for opcoes, respostas in (([], [self.cliente]*3), (["--admin"], [self.admin]*3),
                                   (["--completo"], [self.cliente]*3 + [self.admin]*3)):
            codigo, _, urls = self.executar(respostas, *opcoes)
            self.assertEqual(codigo, 0)
            self.assertEqual(len(set(urls)), len(urls))
            self.assertTrue(urls[-1].endswith("/api/admin/dashboard" if opcoes else "/api/state"))

    def test_falhas_independentes(self):
        falha = (503, {"error": "segredo"})
        codigo, texto, _ = self.executar([self.cliente, (530, {}), falha, self.admin, self.admin, falha],
                                         "--completo")
        self.assertEqual(codigo, 1)
        self.assertIn("Cliente · primeira falha em Túnel", texto)
        self.assertIn("Administração · primeira falha em Site", texto)
        self.assertIn("cloudflared", texto)

    def test_401_generico_ou_cliente_na_administracao(self):
        for falha in ((401, {"error": "segredo"}), self.cliente, (302, {}), (502, {})):
            codigo, texto, _ = self.executar([self.cliente]*3 + [falha, self.admin, self.admin], "--completo")
            self.assertEqual(codigo, 1)
            self.assertIn("Administração · primeira falha em Servidor local", texto)
            self.assertIn("Só uma área falhou", texto)

    def test_local_sem_tunel(self):
        codigo, _, urls = self.executar([self.cliente, self.admin], "--local", "--porta", "9191")
        self.assertEqual(codigo, 0)
        self.assertEqual(urls, ["http://127.0.0.1:9191/api/state", "http://127.0.0.1:9191/api/admin/dashboard"])
        codigo, texto, _ = self.executar([(404, {}), self.admin], "--local")
        self.assertEqual(codigo, 1)
        self.assertIn("Cliente", texto)
