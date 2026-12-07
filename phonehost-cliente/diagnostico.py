"""Verifica a conexão do PhoneHost sem entrar em uma conta."""
import argparse
import json
import os
import sys
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request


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


def testar(origem):
    requisicao = Request(origem + "/api/state", data=b"{}", headers={
        "Content-Type": "application/json", "X-PhoneHost": "client", "Origin": origem,
    })
    try:
        try:
            resposta = build_opener(SemRedirecionamento()).open(requisicao, timeout=8)
        except HTTPError as erro:
            resposta = erro
        with resposta:
            codigo = resposta.status
            if codigo == 401 and resposta.headers.get_content_type() == "application/json":
                corpo = resposta.read(2049)
                if len(corpo) <= 2048:
                    try:
                        if json.loads(corpo) == {"error": "Entre na sua conta."}:
                            return True, "HTTP 401 · API de clientes reconhecida"
                    except (ValueError, UnicodeError, RecursionError):
                        pass
            return False, f"HTTP {codigo} · resposta diferente da esperada"
    except (OSError, HTTPException, ValueError) as erro:
        return False, f"falha de conexão ({type(erro).__name__})"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--tunel", help="Origem HTTPS do túnel em execução")
    parser.add_argument("--site", help="Origem HTTPS do site público")
    parser.add_argument("--porta", type=int, default=os.getenv("PHONEHOST_CLIENT_PORT", "8788"))
    args = parser.parse_args()
    if not 1 <= args.porta <= 65535:
        parser.error("A porta deve estar entre 1 e 65535.")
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
        ("Site", site, "Confira PHONEHOST_UPSTREAM e a publicação da rota /api/state no Worker."),
    ]
    orientacao = None
    for nome, origem, dica in etapas:
        print(f"{nome}: ", end="", flush=True)
        ok, detalhe = testar(origem)
        print(detalhe)
        if not ok and orientacao is None:
            orientacao = dica
    print(orientacao or "A consulta de sessão chegou à API nas três etapas.")
    return 1 if orientacao else 0


if __name__ == "__main__":
    sys.exit(main())
