# PhoneHost · Área do cliente

## Iniciar no Termux

Baixe o ZIP em Downloads. Se já usa o PhoneHost 2.0, mantenha-o na porta 8787. Esta área usa a porta 8788, contas próprias e outro banco de dados.

```sh
pkg install python unzip -y
termux-setup-storage
cd ~
unzip ~/storage/downloads/phonehost-cliente.zip
cd ~/phonehost-cliente
python servidor.py iniciar
```

Abra http://127.0.0.1:8788 no mesmo celular. Use **Entrar → Criar uma conta**. Cada cliente define usuário e senha. A conta passa a permitir gravação de scripts assim que o primeiro pedido for confirmado. Uma nova sessão encerra a anterior.

## Receber pedidos por Pix

Antes de iniciar o servidor, informe os dados que o cliente deve ver no checkout. Se ele já estiver rodando, interrompa com Ctrl+C e reinicie no mesmo terminal.

```sh
cd ~/phonehost-cliente
read -r -p 'Chave Pix do recebedor: ' PHONEHOST_PIX_KEY
read -r -p 'Nome do recebedor no banco: ' PHONEHOST_PIX_NAME
export PHONEHOST_PIX_KEY PHONEHOST_PIX_NAME
python servidor.py iniciar
```

Essas variáveis duram até encerrar o shell. Enquanto estiverem ausentes, o servidor recusa novos pedidos. O cliente escolhe **Comprar 7 dias**, confirma o pedido, copia a chave e paga R$ 5,00 no aplicativo do banco. Peça ao cliente o número do pedido para conciliar a transferência. O responsável verifica valor e recebedor no próprio extrato e usa a referência única da transação. Não confirme por captura de tela.

Em **outra sessão do Termux**, no mesmo aparelho:

```sh
cd ~/phonehost-cliente
python servidor.py pedidos
python servidor.py confirmar NUMERO_DO_PEDIDO IDENTIFICADOR_DA_TRANSACAO
```

Substitua os dois identificadores pelos valores reais. O cliente toca em **Atualizar pedidos** para ver a confirmação. A validade aumenta em sete dias a partir da confirmação ou do vencimento atual, o que for posterior. Repetir a mesma confirmação não duplica o período. Não há débito recorrente nem verificação automática de Pix.

## Arquivos e dados

Em **Arquivos**, crie ou importe um script Python UTF-8 e salve no editor. Você pode alterar o nome, baixar ou excluir. O plano permite até 100 MiB, 1.000 arquivos e 128 KiB por script. Após o vencimento, leitura, download e exclusão continuam disponíveis. As gravações exigem plano ativo. A área armazena os scripts e não os executa. Para usar um no laboratório v2, baixe o arquivo e copie seu código no editor do bot do painel anterior.

Os dados ficam em `~/.phonehost-cliente/clientes.db`. Para cópia consistente, pare o serviço e copie o diretório privado inteiro. Guarde a cópia protegida. As contas, os arquivos e as renovações desta área são independentes do banco v2. Os dados não são enviados ao Sites.

## Acesso de outro aparelho

O servidor escuta apenas em 127.0.0.1. Para um piloto remoto, encaminhe um hostname HTTPS privado do seu túnel para http://127.0.0.1:8788, preserve o cabeçalho Host público e defina a origem correspondente antes de iniciar:

```sh
export PHONEHOST_CLIENT_ORIGIN='https://clientes.seudominio.com.br'
python servidor.py iniciar
```

Use o endereço HTTPS para entrar quando essa variável estiver definida. A página estática no Sites direciona o usuário ao endereço do serviço. A autenticação, os pedidos e os arquivos são atendidos por esse serviço no Termux. Teste o acesso no aparelho antes de aceitar clientes. O pacote não inclui domínio, túnel, redefinição de senha por e-mail nem execução contínua de bots.


## Pagamento automático

[Configuração do Mercado Pago e integração com Cloudflare Pages](PAGAMENTOS.md).

## Diagnosticar a conexão

Em outra sessão do Termux, com servidor e túnel em execução, abra a pasta `phonehost-cliente` e execute `python diagnostico.py`. Cole a origem HTTPS do túnel em uso e a origem HTTPS do site quando solicitado. O comando também aceita `--tunel`, `--site` e `--porta` ou as variáveis de ambiente do servidor.

Cada etapa consulta /api/state sem credenciais. HTTP 401 com a mensagem de login do PhoneHost confirma o caminho até a API. Compare as três linhas para identificar o primeiro trecho a conferir. O diagnóstico termina após o teste e não cria contas nem pedidos.

## Medir o servidor no Termux

Em outra sessão, dentro de `phonehost-cliente`, use `pgrep -af servidor.py` e identifique o PID de `python servidor.py iniciar`. Substitua 12345 pelo PID mostrado:

```sh
python medir_processo.py 12345 --segundos 10
```

Faça uma medição em repouso e repita com a mesma duração enquanto usa o portal. O comando lê duas amostras do processo e termina. A CPU considera as threads desse PID, com 100% equivalente a um núcleo. A memória residente é uma estimativa ao fim da janela. Processos filhos têm PIDs próprios. Restrições de acesso do Android podem impedir a leitura.

Se o Termux:API já estiver disponível, execute `termux-battery-status` antes e depois de uma série de testes e anote a porcentagem, a temperatura da bateria e se o carregador estava conectado. Essas leituras descrevem o aparelho inteiro. Uma janela curta não permite atribuir consumo de bateria a um bot específico.
