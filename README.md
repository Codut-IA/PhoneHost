# PhoneHost

Central web e área do cliente para gerenciamento de scripts Python pelo Termux.

## Área do cliente

No Termux, com Git e Python instalados:

```sh
git clone https://github.com/Codut-IA/PhoneHost.git
cd PhoneHost/phonehost-cliente
python servidor.py iniciar
```

Abra http://127.0.0.1:8788 no próprio celular. O [guia da área do cliente](phonehost-cliente/LEIA-ME.md) explica como configurar o Pix, confirmar pagamentos e gerenciar arquivos.

A pasta `central` contém o portal estático. A execução de bots e o painel de laboratório v2 são componentes separados.
