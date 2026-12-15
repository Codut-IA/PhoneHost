"""Mede CPU e memória residente de um processo local no Linux ou Termux."""
import argparse
import os
import time
from pathlib import Path


def amostra(pid):
    # O nome do processo entre parênteses pode conter espaços e parênteses.
    registro = Path(f"/proc/{pid}/stat").read_bytes()
    campos = registro.rsplit(b") ", 1)[1].split()
    if campos[0] in (b"Z", b"X"):
        raise ValueError("o processo já terminou")
    # Depois do nome, o primeiro item corresponde ao campo 3 de proc_pid_stat.
    ticks = int(campos[14 - 3]) + int(campos[15 - 3])
    inicio = int(campos[22 - 3])
    paginas = int(campos[24 - 3])
    return time.monotonic(), inicio, ticks, paginas


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pid", type=int, help="PID do servidor ou processo de teste")
    parser.add_argument("--segundos", type=int, default=5, help="janela de 1 a 60 segundos")
    args = parser.parse_args()
    if args.pid < 1 or not 1 <= args.segundos <= 60:
        parser.error("Use um PID positivo e uma janela entre 1 e 60 segundos.")
    try:
        hz = os.sysconf("SC_CLK_TCK")
        tamanho_pagina = os.sysconf("SC_PAGE_SIZE")
        t0, inicio0, ticks0, _ = amostra(args.pid)
        time.sleep(args.segundos)
        t1, inicio1, ticks1, paginas = amostra(args.pid)
        if inicio0 != inicio1:
            raise ValueError("o PID passou a identificar outro processo")
    except FileNotFoundError:
        parser.exit(1, "Processo ausente ou invisível em /proc. Confira o PID no Termux.\n")
    except (OSError, ValueError, IndexError) as erro:
        parser.exit(1, f"Medição indisponível: {erro}.\n")
    intervalo = t1 - t0
    cpu = 100 * (ticks1 - ticks0) / hz / intervalo
    memoria = paginas * tamanho_pagina / (1024 * 1024)
    print(f"PID {args.pid} · {intervalo:.2f} s · CPU média {cpu:.1f}% de um núcleo")
    print(f"Memória residente aproximada na última amostra: {memoria:.1f} MiB")


if __name__ == "__main__":
    main()
