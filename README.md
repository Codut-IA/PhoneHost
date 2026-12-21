# Vereda

A área de clientes em https://phonehost.enzodesouza2904.workers.dev/cliente usa o Worker para consultar o mesmo SQLite do painel local. O servidor abre um WebSocket de saída com autenticação e reconexão automática. A administração permanece em http://127.0.0.1:8788/admin no próprio aparelho.

## Atualização no Termux

Para o ZIP, veja [o guia de instalação](LEIA-PRIMEIRO.txt). Use a opção **5** para o site principal. A opção **1** é local.

Se instalou pelo Git, pare a instância antiga, confira a pasta do banco e guarde um backup privado. Dentro da cópia do repositório, execute os comandos abaixo com Python 3.10 ou superior.

```sh
git pull --ff-only
cd phonehost-cliente
python -m pip install -r requirements.txt
unset PHONEHOST_CLIENT_ORIGIN
python servidor.py conectar
```

Guarde a chave do site somente em `~/VeredaApp/chave-site` e no Secret `VEREDA_LINK_KEY` do Worker. Se precisar vê-la de novo, use `python servidor.py chave-site`. A chave de administração é independente. A primeira pode ser criada com `python servidor.py chave-admin`. Mantenha o mesmo `PHONEHOST_CLIENT_DATA` se já usa uma pasta personalizada.

## Implantação

Publique a partir da raiz com a configuração `wrangler.jsonc`. O vínculo `VEREDA_LINK` utiliza um Durable Object com hibernação. Os clientes, contratos, arquivos e pagamentos continuam no servidor Python. Nenhum banco é copiado para o Worker. A implantação com o vínculo não recorre a um túnel antigo quando falta a chave ou a conexão cai. A API pública responde com indisponibilidade e não repete gravações automaticamente. A configuração antiga de Pages sem vínculo não oferece o conector.

O endereço da conexão é fixo em `phonehost-cliente/conexao.py`. No pacote Termux a origem do checkout é definida pelo mesmo endereço no menu. Ao trocar de domínio, confira os dois pontos e o webhook. O conector aceita apenas operações do cliente e notificações do provedor. Acesse `/api/vereda-status` para conferir a configuração. Para validar o caminho até a API do aparelho, execute `python diagnostico.py --portal` dentro de `phonehost-cliente`.

## Testes

Na raiz, execute `python -m unittest discover -s phonehost-cliente -v` e `node --test test-*.mjs` usando Node 22 ou superior. Os testes usam bancos temporários e respostas simuladas do provedor.

O botão **Testar** permite interpretar um subconjunto de Python a pedido do titular. O serviço não executa scripts automaticamente, não aceita importações nem disponibiliza bots persistentes.

- [Guia da operação](phonehost-cliente/LEIA-ME.md)
- [Mercado Pago](phonehost-cliente/PAGAMENTOS.md)
