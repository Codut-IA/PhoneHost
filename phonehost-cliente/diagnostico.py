"""Verifica a conexão da Vereda sem entrar em uma conta."""
import argparse
from html.parser import HTMLParser
from pathlib import Path
import json
import os
import sys
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, ProxyHandler, Request


class SemRedirecionamento(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def origem_https(valor):
    partes = urlsplit(valor.strip())
    if (partes.scheme != "https" or not partes.hostname or partes.username is not None
            or partes.password is not None or partes.query or partes.fragment
            or partes.path not in ("", "/") or any(c.isspace() for c in partes.netloc)):
        raise ValueError("Informe somente a origem HTTPS, sem caminho nem credenciais.")
    # A leitura de port também valida a porta opcional.
    if partes.port == 0:
        raise ValueError("Porta inválida.")
    return "https://" + partes.netloc


def testar(origem, admin=False):
    rota = "/api/admin/dashboard" if admin else "/api/state"
    requisicao = Request(origem + rota, data=b"{}", headers={
        "Content-Type": "application/json", "X-PhoneHost": "client", "Origin": origem,
    })
    try:
        try:
            handlers = [SemRedirecionamento()]
            if urlsplit(origem).hostname == "127.0.0.1":
                handlers.append(ProxyHandler({}))
            resposta = build_opener(*handlers).open(requisicao, timeout=8)
        except HTTPError as erro:
            resposta = erro
        with resposta:
            codigo = resposta.status
            if codigo == 401 and resposta.headers.get_content_type() == "application/json":
                corpo = resposta.read(2049)
                if len(corpo) <= 2048:
                    try:
                        dados = json.loads(corpo)
                        if admin and isinstance(dados, dict) and dados.get("code") == "admin_login_required":
                            return True, "HTTP 401 · API administrativa reconhecida"
                        if not admin and dados == {"error": "Entre na sua conta."}:
                            return True, "HTTP 401 · API de clientes reconhecida"
                    except (ValueError, UnicodeError, RecursionError):
                        pass
            # Nunca imprima o corpo, redirecionamentos ou cabeçalhos do servidor.
            if 300 <= codigo < 400:
                return False, f"HTTP {codigo} · redirecionamento recusado. Confira a origem HTTPS."
            dicas = {
                401: "assinatura da API inesperada. Confira a versão instalada.",
                403: "acesso recusado. Confira Host, PHONEHOST_CLIENT_ORIGIN e as regras de acesso.",
                404: "rota ausente. Confira a versão e o serviço na porta configurada.",
                502: "confira a rota e o destino do túnel. Verifique se o servidor aceita conexões.",
                503: "serviço indisponível. Compare com a etapa anterior para localizar a falha.",
                530: "confira o endereço atual do túnel e se cloudflared está conectado.",
            }
            return False, f"HTTP {codigo} · " + dicas.get(codigo, "resposta diferente da esperada")
    except (OSError, HTTPException, ValueError) as erro:
        return False, f"falha de conexão ({type(erro).__name__})"


class RecursosDoPortal(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rotas = {"cliente.html": "/cliente", "index.html": "/", "sobre.html": "/sobre",
                      "robots.txt": "/robots.txt", "termos.html": "/termos", "marca.svg": "/marca.svg"}

    def handle_starttag(self, tag, attrs):
        atributos = dict(attrs)
        if tag == "script":
            url = atributos.get("src")
        elif tag == "link" and "stylesheet" in atributos.get("rel", "").split():
            url = atributos.get("href")
        else:
            return
        if url:
            partes = urlsplit(url)
            nome = partes.path.removeprefix("/")
            if not partes.netloc and not partes.scheme and nome in (
                    "style.css", "app.js", "cliente.css", "cliente.js", "paisagem.js"):
                self.rotas[nome] = "/" + url.removeprefix("/")


def verificar_bloqueio_admin(cliente, site):
    # Contrato de worker.mjs para o painel exclusivo do servidor local.
    aviso = "A administração desta instalação está disponível somente no servidor local.".encode()
    pedido = Request(site + "/admin", headers={"Accept-Encoding": "identity"})
    try:
        with cliente.open(pedido, timeout=8) as resposta:
            return False, f"HTTP {resposta.status} · esperado bloqueio do painel local"
    except HTTPError as erro:
        with erro:
            if (erro.code == 403 and erro.headers.get_content_type() == "text/plain"
                    and erro.read(len(aviso) + 1) == aviso):
                return True, "HTTP 403 · painel restrito ao servidor local"
            return False, f"HTTP {erro.code} · bloqueio da Vereda não confirmado"
    except (OSError, HTTPException, ValueError) as erro:
        return False, f"falha na consulta ({type(erro).__name__})"


def verificar_publicacao(site):
    pasta = Path(__file__).resolve().parent.parent / "central"
    recursos = RecursosDoPortal()
    try:
        for pagina in ("index.html", "cliente.html", "sobre.html", "termos.html"):
            recursos.feed((pasta / pagina).read_text(encoding="utf-8"))
        if not {"cliente.js", "cliente.css", "app.js", "style.css", "paisagem.js"} <= recursos.rotas.keys():
            print("Confira se a cópia local do portal está completa.")
            return 1
        cliente = build_opener(SemRedirecionamento())
        iguais, detalhe = verificar_bloqueio_admin(cliente, site)
        print(f"/admin: {detalhe}")
        for arquivo, rota in recursos.rotas.items():
            esperado = (pasta / arquivo).read_bytes()
            pedido = Request(site + rota, headers={"Accept-Encoding": "identity"})
            try:
                with cliente.open(pedido, timeout=8) as resposta:
                    igual = resposta.status == 200 and resposta.read(len(esperado) + 1) == esperado
                detalhe = "idêntico" if igual else "conteúdo diferente"
            except HTTPError as erro:
                with erro:
                    detalhe = f"HTTP {erro.code}"
                igual = False
            except (OSError, HTTPException, ValueError) as erro:
                detalhe = f"falha na consulta ({type(erro).__name__})"
                igual = False
            print(f"{arquivo}: {detalhe}")
            iguais = iguais and igual
        if iguais:
            print("Publicação conferida. Para verificar a conexão da API, use --portal.")
        return 0 if iguais else 1
    except (OSError, UnicodeError) as erro:
        print(f"Falha ao ler a cópia local em central/ ({type(erro).__name__}).")
        return 1


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modo = parser.add_mutually_exclusive_group()
    modo.add_argument("--portal", action="store_true", help="Consulta a API pública ligada ao servidor")
    modo.add_argument("--local", action="store_true", help="Testa as duas APIs no aparelho sem túnel")
    modo.add_argument("--completo", action="store_true", help="Verifica cliente e administração em uma passagem")
    modo.add_argument("--verificar-publicacao", action="store_true",
                        help="Compara o HTML, o CSS e o JavaScript públicos com central/ nesta cópia do repositório")
    modo.add_argument("--admin", action="store_true", help="Verifica a API administrativa sem enviar chave")
    parser.add_argument("--tunel", help="Origem HTTPS do túnel em execução")
    parser.add_argument("--site", help="Origem HTTPS do site público")
    parser.add_argument("--porta", type=int, default=os.getenv("PHONEHOST_CLIENT_PORT", "8788"))
    args = parser.parse_args()
    if args.verificar_publicacao:
        try:
            site = origem_https(args.site or os.getenv("PHONEHOST_SITE_ORIGIN")
                                or input("Cole a URL HTTPS do site: "))
        except (ValueError, EOFError) as erro:
            parser.error(str(erro))
        return verificar_publicacao(site)
    if not 1 <= args.porta <= 65535:
        parser.error("A porta deve estar entre 1 e 65535.")
    if args.portal:
        import conexao
        ok, detail = testar(conexao.SITE)
        print("Site principal ·", detail)
        print("A API pública respondeu e exigiu login." if ok else "Confira o Worker, a chave e a opção 5.")
        return 0 if ok else 1
    if args.local:
        local = f"http://127.0.0.1:{args.porta}"
        sucesso = True
        for area, admin in (("Cliente", False), ("Administração", True)):
            ok, detalhe = testar(local, admin=admin)
            print(f"{area} · {detalhe}")
            sucesso = sucesso and ok
        if sucesso:
            print("As duas APIs locais responderam e exigiram login como esperado.")
        else:
            print(f"Confira se a Vereda está rodando em {local}.")
        return 0 if sucesso else 1
    try:
        tunel = origem_https(args.tunel or os.getenv("PHONEHOST_CLIENT_ORIGIN")
                             or input("Cole a URL HTTPS do túnel ativo: "))
        site = origem_https(args.site or os.getenv("PHONEHOST_SITE_ORIGIN")
                            or input("Cole a URL HTTPS do site: "))
    except (ValueError, EOFError) as erro:
        parser.error(str(erro))
    if site == tunel:
        parser.error("Informe separadamente o endereço do site e o do túnel.")
    local = f"http://127.0.0.1:{args.porta}"
    etapas = [
        ("Servidor local", local, f"Confira se servidor.py está rodando em {local}."),
        ("Túnel", tunel, f"Confira a URL do túnel ativo e se cloudflared aponta para {local}."),
        ("Site", site, "Confira PHONEHOST_UPSTREAM e a publicação das rotas de API no Worker."),
    ]
    falhas = []
    for admin in ((False, True) if args.completo else (args.admin,)):
        area = "Administração" if admin else "Cliente"
        print(f"\n{area}")
        primeira = None
        for nome, origem, dica in etapas:
            print(f"{nome}: ", end="", flush=True)
            ok, detalhe = testar(origem, admin=True) if admin else testar(origem)
            print(detalhe)
            if not ok and primeira is None:
                primeira = (nome, dica)
        if primeira:
            nome, dica = primeira
            falhas.append(f"{area} · primeira falha em {nome}. {dica}")
        else:
            print("A consulta de sessão chegou à API nas três etapas.")
    if falhas:
        print("\n" + "\n".join(falhas))
        if args.completo and len(falhas) == 1:
            print("Só uma área falhou. Confira se o servidor e o Worker usam versões compatíveis.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
