# Mercado Pago na Vereda

O Checkout Pro (API de preferências) recebe pelo vendedor. Cada pedido compra sete dias pelo valor do plano na confirmação da oferta. O preço inicial é R$ 5,00. O painel permite ajustar o valor para as próximas compras. O cliente escolhe um meio disponível no checkout. Habilite Pix na conta vendedora e confira sua disponibilidade no checkout. A cobrança é avulsa. O aplicativo não coleta dados bancários do comprador.

## Cloudflare Workers e Pages

O Worker usa o arquivo `wrangler.jsonc` da raiz, `worker.mjs` e a pasta `central`. No Pages, use `central` como diretório de saída. A pasta `functions/api` na raiz encaminha as operações ao Termux. Em Settings → Variables and Secrets do projeto, defina `PHONEHOST_UPSTREAM` para a **origem HTTPS do túnel para a porta 8788**. Faça um novo deploy da branch main após alterar a variável. O cliente acessa /cliente.html no subdomínio do Worker ou Pages. Se o endereço do túnel mudar, atualize o valor na Cloudflare e no Termux e reimplante.

## Mercado Pago Developers

Em Suas integrações, crie ou selecione a aplicação Checkout Pro com preferências. No menu Webhooks, selecione o ambiente correto, marque **Pagamentos** e cadastre a URL pública do Worker ou Pages terminada em `/api/mp-webhook`. Copie a assinatura secreta desse ambiente. Obtenha o Access Token do vendedor do mesmo ambiente e o ID numérico da conta vendedora (collector_id). A Public Key não substitui o Access Token.

No Termux, encerre a versão anterior do servidor, atualize o repositório e configure as variáveis na sessão do servidor:

```sh
cd ~/PhoneHost
git pull --ff-only
cd phonehost-cliente
read -rp 'URL HTTPS do site: ' PHONEHOST_SITE_ORIGIN
read -rp 'URL HTTPS do túnel ao Termux: ' PHONEHOST_CLIENT_ORIGIN
read -rp 'ID numérico da conta vendedora: ' MP_COLLECTOR_ID
read -rsp 'Access Token do vendedor: ' MP_ACCESS_TOKEN; echo
read -rsp 'Assinatura secreta do webhook: ' MP_WEBHOOK_SECRET; echo
export PHONEHOST_SITE_ORIGIN PHONEHOST_CLIENT_ORIGIN MP_COLLECTOR_ID MP_ACCESS_TOKEN MP_WEBHOOK_SECRET
```

Use apenas a origem nas duas URLs, sem caminho. Guarde as credenciais somente no servidor. Os comandos `read` evitam gravar os valores no histórico. As variáveis valem para essa sessão.

## Homologar e ativar

Primeiro use as credenciais e assinatura de teste, contas de teste de comprador e vendedor distintas e um banco separado:

```sh
MP_TEST_MODE=1 PHONEHOST_CLIENT_DATA="$HOME/.phonehost-cliente-teste" python servidor.py iniciar
```

Gere uma chave com `python servidor.py chave-admin` no banco de teste, abra `/admin`, confira se o ambiente indicado é de teste, preencha o cadastro de fornecedor e ative o Mercado Pago. Crie uma conta de teste pelo site. Gere um pedido, abra o checkout e use um meio de pagamento de teste suportado. Confira o histórico de entregas de Webhooks e o pedido em Meus pedidos. A simulação do painel, isoladamente, não produz um pagamento aprovado correspondente ao pedido. Em homologação valide aprovação, pendência e repetição da notificação. Um pagamento de teste nunca ativa conta no modo produção.

Para ativar produção, pare o processo de teste, configure o webhook de produção, use as credenciais e o ID do vendedor de produção, mantenha o túnel ligado e inicie:

```sh
unset MP_TEST_MODE
python servidor.py iniciar
```

Em `/admin`, confira se o ambiente é de produção e habilite o Mercado Pago com as informações reais do fornecedor. As variáveis de Pix existentes são aproveitadas na primeira inicialização. As alterações seguintes são feitas pelo painel.

O servidor consulta o pagamento no Mercado Pago antes de registrar a confirmação. A volta do navegador ao site não aprova o pedido. Para acompanhar, abra Meus pedidos. Se o celular estiver offline, a notificação só será processada após uma entrega bem-sucedida. Consulte o histórico de Webhooks e reenvie a notificação se necessário. Estornos, contestações e pagamentos duplicados de um mesmo pedido precisam de conciliação pelo responsável. Pedidos antigos de Pix manual continuam no fluxo anterior. As tarifas aplicáveis podem ser consultadas na conta do Mercado Pago.

[Preferências](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/create-payment-preference) · [Notificações](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/payment-notifications)

