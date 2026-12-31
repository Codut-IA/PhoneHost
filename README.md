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

### Quando o site abre e o servidor não responde

O indicador `configured` confirma apenas a configuração do Worker. No Termux, use `python ~/VeredaApp/atual verificar-site` em outra sessão. A mensagem **HTTP 401 · API de clientes reconhecida** confirma a resposta esperada sem login. Um 504 indica que a resposta não chegou a tempo. No celular, use **Tentar conexão novamente** antes de enviar credenciais. Se um pagamento ficou pendente, confira o histórico antes de pagar outra vez.

O Worker permite a reconexão ao fechar um canal silencioso após duas rodadas de consultas de conta ou oferta que excederem o limite de 20 segundos, com até dois minutos entre os fins das rodadas. Consultas sobrepostas contam juntas. Qualquer outra operação encaminhada ou resposta recebida reinicia a contagem. O Worker aguarda o fim das operações pendentes e não reenvia pedidos. O conector em execução no Termux tenta se reconectar. Se o Android encerrou o processo, reinicie pelo mesmo método usado antes, incluindo o [assistente de pagamentos](phonehost-cliente/PAGAMENTOS.md) quando aplicável.

Para reproduzir os cenários de silêncio, resposta tardia e pagamento concorrente sem acessar o servidor real, execute `node --test test-conexao.mjs`.

### Sair da conta com o servidor indisponível

Ao tocar em **Sair**, o portal oculta o painel, interrompe as consultas de pedidos da aba e avisa as outras abas conectadas pelo BroadcastChannel. O resultado aparece na tela de entrada.

- **Você saiu da conta** indica que o servidor confirmou a saída. O Python remove a sessão correspondente no SQLite.
- **Você saiu neste navegador** indica que o Worker expirou o cookie do cliente após uma falha do servidor. A resposta mantém o código HTTP de falha. A revogação no SQLite ainda não está confirmada. Entre novamente na mesma conta quando o serviço voltar para invalidar a sessão anterior.
- **A conta foi ocultada** indica que o navegador não obteve confirmação. Use **Tentar sair novamente** quando houver internet. Em aparelho compartilhado, se não conseguir concluir a saída, apague os dados do site no navegador antes de deixar o aparelho.

O Worker só aplica essa saída local ao POST de cliente em `/api/logout` com cookie de cliente, origem e cabeçalhos válidos no modo conectado por WebSocket. O painel administrativo mantém seu próprio fluxo. Não há fila de tentativas automáticas de saída.

### Atendimento durante interrupções

No painel da Cloudflare, abra Workers & Pages → phonehost → Settings → Variables and Secrets → Add.
Escolha Text, use o nome `VEREDA_SUPPORT_EMAIL` e informe apenas um e-mail público autorizado para atendimento. Publique a configuração em produção (Deploy). Nunca coloque tokens, senhas ou chaves nesse campo.

Confira `GET /api/contato` no domínio do Worker. A resposta pública contém apenas o campo `email`, com o endereço ou `null` se ausente ou inválido. Use um endereço simples em ASCII, sem nome de exibição. Atualize ou remova a variável quando o canal mudar.

Sobre e Termos consultam esse contato apenas se a consulta da oferta falhar. A rota não usa o aparelho e não autoriza compras. Sem endereço alternativo, o cliente ainda pode consultar novamente e localizar um contrato já baixado. Teste com `node --test test-contato.mjs`.

## Conferir a publicação e a conexão separadamente

Na raiz da cópia Git atualizada, execute os comandos abaixo. O primeiro compara os arquivos públicos, inclusive `robots.txt`, e exige o HTTP 403 específico da Vereda em `/admin`. Um painel servido publicamente, redirecionamento ou bloqueio genérico causa falha. A verificação pressupõe a configuração atual com administração local.

```sh
python phonehost-cliente/diagnostico.py --verificar-publicacao --site https://phonehost.enzodesouza2904.workers.dev
python phonehost-cliente/diagnostico.py --portal
```

O segundo verifica o acesso à API sem credenciais. Mesmo com a publicação correta, um HTTP 503 pode indicar desconexão. Nesse caso, no Termux, use `python phonehost-cliente/diagnostico.py --local` para conferir os dois serviços locais antes de reiniciar processos. Um HTTP 401 reconhecido é o resultado esperado para uma consulta sem sessão.
