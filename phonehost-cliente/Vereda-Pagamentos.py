"""Inicia a Vereda Online no Termux com as credenciais de produção da sessão."""
import getpass
import json
import os
from pathlib import Path
import re
import socket
import sys
import warnings


def installation():
    root = Path.home() / "VeredaApp"
    version = (root / "atual").resolve()
    if (root.is_symlink() or not version.is_relative_to(root.resolve())
            or not (version / "__main__.py").is_file()
            or not (version / "phonehost-cliente" / "conexao.py").is_file()):
        raise SystemExit("Vereda Online não encontrada em ~/VeredaApp/atual. Confira a instalação.")
    key = root / "chave-site"
    if key.is_symlink() or not key.is_file() or key.stat().st_mode & 0o077:
        raise SystemExit("Confira a conexão e as permissões da chave do site antes de configurar pagamentos.")
    try:
        config = json.loads((version / "local.json").read_text(encoding="utf-8"))
        data = Path(config["data"])
        port = int(os.environ.get("PHONEHOST_CLIENT_PORT", config["port"]))
        if not 1 <= port <= 65535 or not data.is_absolute():
            raise ValueError
    except (OSError, ValueError, KeyError, TypeError):
        raise SystemExit("Confira a configuração local da Vereda. Nada foi alterado.") from None
    if not (data / "clientes.db").is_file():
        raise SystemExit("Banco da instalação não encontrado. Nenhum banco será criado.")
    if os.getenv("PHONEHOST_CLIENT_DATA") and Path(os.environ["PHONEHOST_CLIENT_DATA"]).expanduser().resolve() != data:
        raise SystemExit("A pasta de dados diverge da instalação. Confira PHONEHOST_CLIENT_DATA.")
    try:
        with socket.socket() as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            probe.bind(("127.0.0.1", port))
    except OSError:
        raise SystemExit(f"Porta {port} indisponível. Pare o servidor anterior com Ctrl+C e tente novamente.") from None
    return version


def read_hidden(label):
    with warnings.catch_warnings():
        warnings.simplefilter("error", getpass.GetPassWarning)
        value = getpass.getpass(label + " (oculto) > ").strip()
    if not re.fullmatch(r"[!-~]{1,1024}", value):
        raise SystemExit("Valor ausente ou inválido. Reabra o assistente e cole um único campo por vez.")
    return value


def main():
    if not sys.flags.isolated or not sys.stdin.isatty() or not sys.stdout.isatty():
        raise SystemExit("No Termux, use python -I ~/storage/downloads/Vereda-Pagamentos.py")
    if os.getenv("MP_TEST_MODE") == "1":
        raise SystemExit("Modo de teste detectado. Use uma instalação de produção separada.")
    version = installation()
    print("VEREDA  ·  Mercado Pago  ·  Produção")
    print("Use a mesma aplicação Checkout Pro e a conta que vai receber as vendas.")
    print("Se o painel já tiver o Mercado Pago habilitado, a conexão poderá reativar as vendas.")
    print("O assistente não salva as credenciais em arquivo. Reabra-o a cada reinício.")
    if input("Digite SIM para continuar com pagamentos reais ou Enter para sair > ").strip().upper() != "SIM":
        raise SystemExit("Cancelado. Nenhuma credencial foi solicitada.")
    print("Cole um campo por vez. A tela fica vazia enquanto você digita. Confirme com Enter.")
    seller = read_hidden("1/3  User ID da conta vendedora")
    if not re.fullmatch(r"[1-9][0-9]{0,29}", seller):
        raise SystemExit("Use o User ID numérico do vendedor. Confira os detalhes da aplicação.")
    token = read_hidden("2/3  Access Token de produção")
    if token.upper().startswith("TEST-"):
        raise SystemExit("Token de teste detectado. O servidor de produção não foi iniciado.")
    secret = read_hidden("3/3  Assinatura secreta do webhook de produção")
    if token == secret or seller in (token, secret):
        raise SystemExit("Os três campos devem ser diferentes. Confira os valores.")
    env = os.environ.copy()
    env.pop("MP_TEST_MODE", None)
    env.update(MP_COLLECTOR_ID=seller, MP_ACCESS_TOKEN=token, MP_WEBHOOK_SECRET=secret)
    print("Iniciando a Vereda. Confira a conexão e a seção Plano e pagamentos no painel local.")
    print("A presença das credenciais não comprova o recebimento de pagamentos.", flush=True)
    os.execve(sys.executable, [sys.executable, "-I", "-B", str(version), "conectar"], env)


if __name__ == "__main__":
    try:
        main()
    except (EOFError, KeyboardInterrupt):
        raise SystemExit("\nOperação cancelada.") from None
    except (getpass.GetPassWarning, OSError):
        raise SystemExit("Não foi possível iniciar com segurança. Confira o terminal e a instalação.") from None
