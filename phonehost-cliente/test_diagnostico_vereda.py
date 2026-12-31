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


class Publicacao(unittest.TestCase):
    aviso = "A administração desta instalação está disponível somente no servidor local.".encode()

    def verificar(self, codigo=403, corpo=aviso, tipo="text/plain", diferente=None):
        pasta = diag.Path(diag.__file__).resolve().parent.parent / "central"
        rotas = []
        saida = io.StringIO()

        def abrir(req, timeout):
            rota = diag.urlsplit(req.full_url).path
            rotas.append(rota)
            self.assertEqual(req.get_method(), "GET")
            self.assertFalse(req.has_header("Cookie") or req.has_header("Authorization"))
            self.assertEqual(timeout, 8)
            if rota == "/admin":
                if codigo == 200:
                    resposta = io.BytesIO((pasta / "admin.html").read_bytes())
                    resposta.status = 200
                    return resposta
                headers = Message()
                headers["Content-Type"] = tipo + "; charset=utf-8"
                raise HTTPError(req.full_url, codigo, "", headers, io.BytesIO(corpo))
            nome = rota.strip("/") or "index.html"
            if "." not in nome:
                nome += ".html"
            resposta = io.BytesIO(b"segredo" if nome == diferente else (pasta / nome).read_bytes())
            resposta.status = 200
            return resposta

        with patch.object(diag, "build_opener") as opener, redirect_stdout(saida):
            opener.return_value.open.side_effect = abrir
            retorno = diag.verificar_publicacao("https://site.test")
            self.assertIsInstance(opener.call_args.args[0], diag.SemRedirecionamento)
        self.assertNotIn("segredo", saida.getvalue())
        self.assertIn("/robots.txt", rotas)
        self.assertNotIn("/admin.js", rotas)
        self.assertNotIn("/admin.css", rotas)
        self.assertFalse(any(r.startswith("/api/") for r in rotas))
        return retorno

    def test_publicacao_independente_da_api(self):
        self.assertEqual(self.verificar(), 0)
        for nome in ("robots.txt", "cliente.js", "index.html"):
            self.assertEqual(self.verificar(diferente=nome), 1)

    def test_bloqueio_exige_resposta_da_vereda(self):
        for codigo in (200, 302, 401, 404, 503):
            self.assertEqual(self.verificar(codigo), 1)
        self.assertEqual(self.verificar(corpo=b"segredo"), 1)
        self.assertEqual(self.verificar(corpo=self.aviso + b"x"), 1)
        self.assertEqual(self.verificar(tipo="text/html"), 1)
