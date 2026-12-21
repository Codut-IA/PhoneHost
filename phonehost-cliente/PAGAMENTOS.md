# Mercado Pago na Vereda

O Checkout Pro (API de preferências) recebe pelo vendedor. Cada pedido compra sete dias pelo valor do plano na confirmação da oferta. O preço inicial é R$ 5,00. O painel permite ajustar o valor para as próximas compras. O cliente escolhe um meio disponível no checkout. Habilite Pix na conta vendedora e confira sua disponibilidade no checkout. A cobrança é avulsa. O aplicativo não coleta dados bancários do comprador.

## Conexão com o Worker

Antes de ativar vendas, configure o [canal do Termux](../LEIA-PRIMEIRO.txt). Verifique a sessão pelo domínio público. O webhook continua em `https://phonehost.enzodesouza2904.workers.dev/api/mp-webhook`. As credenciais do Mercado Pago ficam no servidor Python.

## Mercado Pago Developers

Em Suas integrações, crie ou selecione a aplicação Checkout Pro com preferências. No menu Webhooks, selecione o ambiente correto, marque **Pagamentos** e cadastre a URL pública do Worker ou Pages terminada em `/api/mp-webhook`. Copie a assinatura secreta desse ambiente. Obtenha o Access Token do vendedor do mesmo ambiente e o ID numérico da conta vendedora (collector_id). A Public Key não substitui o Access Token.

Na sessão do servidor, carregue as variáveis sem colocar seus valores no histórico.

```sh
read -rp 'ID da conta vendedora ' MP_COLLECTOR_ID
read -rsp 'Access Token ' MP_ACCESS_TOKEN
echo
read -rsp 'Assinatura do webhook ' MP_WEBHOOK_SECRET
echo
export MP_COLLECTOR_ID MP_ACCESS_TOKEN MP_WEBHOOK_SECRET
```

## Homologação e produção

Use ambiente, credenciais, contas e banco de dados separados para testes. Uma instalação de homologação requer um Worker e uma origem próprios, com `MP_TEST_MODE=1`. Não aponte o banco de testes para o site de produção. Confira aprovação, pendência, repetição de notificação e estorno antes de vender.

Em produção carregue as variáveis da conta de produção, confira se o modo de teste está desativado e inicie o servidor do pacote.

```sh
unset MP_TEST_MODE
python ~/VeredaApp/atual conectar
```

Em `/admin`, confira se o ambiente é de produção e habilite o Mercado Pago com as informações reais do fornecedor. As variáveis de Pix existentes são aproveitadas na primeira inicialização. As alterações seguintes são feitas pelo painel.

O servidor consulta o pagamento no Mercado Pago antes de registrar a confirmação. A volta do navegador ao site não aprova o pedido. Para acompanhar, abra Meus pedidos. Se o celular estiver offline, a notificação só será processada após uma entrega bem-sucedida. Consulte o histórico de Webhooks e reenvie a notificação se necessário. Estornos, contestações e pagamentos duplicados de um mesmo pedido precisam de conciliação pelo responsável. Pedidos antigos de Pix manual continuam no fluxo anterior. As tarifas aplicáveis podem ser consultadas na conta do Mercado Pago.

[Preferências](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/create-payment-preference) · [Notificações](https://www.mercadopago.com.br/developers/pt/docs/checkout-pro-preferences/payment-notifications)

