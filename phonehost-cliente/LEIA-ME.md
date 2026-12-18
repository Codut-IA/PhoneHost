# Vereda · Operação da plataforma

## Iniciar e administrar

Use Python 3.10 ou mais recente. Na primeira instalação execute no Termux:

```sh
pkg install git python
git clone https://github.com/Codut-IA/PhoneHost.git
cd PhoneHost/phonehost-cliente
python servidor.py chave-admin
python servidor.py iniciar
```

Para atualizar uma cópia existente, veja o [guia da raiz](../README.md). Gere a chave com as mesmas variáveis de ambiente e o mesmo banco usados pelo servidor. Se perder a chave, execute localmente `python servidor.py chave-admin renovar` para invalidar a anterior e encerrar a sessão de administração. Guarde a chave em um gerenciador de senhas. O acesso administrativo dura 30 minutos.

Abra http://127.0.0.1:8788/admin no aparelho. O rodapé das páginas também leva à administração. O painel da loja permite configurar preço em reais, formas de recebimento, identificação pública, doações voluntárias por Pix, manutenção diária e aviso geral. Apague o aviso para retirá-lo do ar. Cada alteração passa a valer na próxima consulta do portal. O painel exige uma nova leitura se outro administrador tiver salvo uma versão diferente.

Complete os dados reais do fornecedor e revise as condições de uso, os prazos de atendimento, os mecanismos de privacidade e as obrigações fiscais e de retenção aplicáveis à operação antes de oferecer o plano. O documento, nome, endereço e e-mail serão publicados. Cada alteração à loja, confirmação manual e resposta de atendimento exige a chave de novo. O campo é limpo após o envio. Use o domínio HTTPS correto e confira o destinatário em cada mudança de Pix.

### Painel em /admin

1. Atualize o servidor Python e publique o Worker da mesma revisão. Confira o túnel com `python diagnostico.py --admin` antes de entrar. A consulta de conexão não envia a chave. Cada etapa deve reconhecer a resposta HTTP 401 da administração. Se aparecer HTTP 503, confira o servidor, a origem HTTPS do túnel e a variável `PHONEHOST_UPSTREAM` no Worker. Use apenas um túnel sob seu controle.
2. Abra **Visão geral**. No celular, use o seletor **Administração**. O resumo mostra contas, planos ativos, pedidos e pendências. A disponibilidade das vendas é calculada com a mesma configuração da área do cliente.
3. Complete **Fornecedor** e salve. Em **Plano e pagamentos**, configure o Essencial e escolha os meios disponíveis. Desative ambos para pausar novas compras. Em **Doações**, configure o Pix de apoio separadamente. Em **Avisos**, edite a manutenção diária e o anúncio geral.
4. Revise o que mudou em cada seção e confirme com a chave. Outras seções permanecem intactas. Se a versão mudou, use **Atualizar**, confira suas edições e descarte apenas a seção desatualizada antes de refazê-la. Reabra o portal para consultar a versão salva.
5. Use **Pedidos**, **Conferência**, **Cancelamentos** e **Atendimento** para buscar pelo usuário ou protocolo. As listas trazem até dez registros por página. Gerar ou recuperar um link do Mercado Pago exige nova confirmação da chave. Os segredos do provedor ficam no servidor.
6. Ao terminar, use **Sair**. Se a saída não puder ser confirmada, feche a sessão assim que a conexão voltar ou renove a chave localmente para invalidá-la.

### Contratos e atendimento

O cadastro registra a versão e a hora do aceite. Em Meus pedidos, **Baixar contrato** inclui as condições da compra e o texto da versão aceita. Pedidos sem versão contratual registrada mostram apenas o resumo. O servidor preserva a versão 1.0 e arquiva o texto das novas versões no banco. Ao atualizar os termos, altere juntos a versão em `termos.py`, o título em `central/termos.html` e as referências em `central/cliente.html`. Uma versão com texto divergente impede a inicialização para preservar as cópias anteriores.

Acompanhe **Atendimento**, **Cancelamentos** e a fila **Conferência**. Responda às demandas de consumo em até cinco dias, com tratamento imediato dos pedidos de arrependimento. Para acesso aos dados pessoais, forneça a confirmação simplificada de imediato ou a declaração completa em até 15 dias, conforme o caso. Verifique a identidade antes de transmitir dados ou processar exclusões. A resposta no painel não executa a exclusão de uma conta nem um estorno. Registre o encaminhamento e cumpra o pedido pelos meios adequados.

Em caso de possível incidente com dados pessoais, restrinja o acesso afetado e registre fatos, horário da ciência, dados envolvidos, medidas tomadas e avaliação do risco. Se houver risco ou dano relevante, comunique à ANPD e aos titulares nos prazos aplicáveis. O prazo geral é de três dias úteis contados do conhecimento pelo controlador de que o incidente afetou dados pessoais. Confira as regras específicas da operação na [orientação da ANPD](https://www.gov.br/anpd/pt-br/anpd/canais_atendimento/agente-de-tratamento/comunicado-de-incidente-de-seguranca-cis).

## Recebimentos

- Para Pix manual, preencha a chave de vendas e o nome do titular. Após conferir o crédito e o valor no extrato, selecione **Pedidos → Confirmar Pix** e registre o identificador único da transação. O comando local `python servidor.py confirmar PEDIDO REFERENCIA_BANCARIA` também atende ao Pix manual. Repetir a mesma confirmação não soma outro período.
- Para o [Mercado Pago](PAGAMENTOS.md), configure as credenciais no servidor, teste o webhook e ative o meio no painel. A compra gera o checkout automaticamente. É possível gerar ou recuperar o link de um pedido pendente em **Pedidos**. O pagamento aprovado no provedor libera o acesso após a conciliação.
- As chaves de doação e de compra são campos independentes. A chave de apoio é pública quando a opção está ativa. O doador escolhe o valor no banco. A contribuição não gera pedido, saldo ou extensão de acesso.
- Confira **Cancelamentos** regularmente. Trate imediatamente a desistência, solicite o estorno no provedor quando aplicável e registre a resposta. Em pedidos pendentes do Mercado Pago, confira o status e encerre a preferência no provedor antes de responder. A resposta encerra pedidos sem pagamento e registra o atendimento. Créditos tardios após cancelamento, pagamentos em duplicidade, estornos e contestações entram na fila de conferência quando o servidor recebe uma notificação válida e confirma os dados no provedor. Confira a transação no Mercado Pago antes de concluir a conferência. O ajuste de períodos já pagos cabe ao responsável. As solicitações não fazem estornos bancários automáticos.

Cada confirmação acrescenta sete dias ao fim do período ativo ou à data da confirmação. As compras são avulsas. Use `python servidor.py pedidos` para consultar os valores registrados.

## Arquivos e dados

Em **Arquivos**, crie ou importe um script Python UTF-8 e salve no editor. Você pode alterar o nome, baixar ou excluir. O plano permite até 100 MiB, 1.000 arquivos e 128 KiB por script. Após o vencimento, leitura, download e exclusão continuam disponíveis. As gravações exigem plano ativo. A área armazena os scripts e não os executa. Para usar um no laboratório v2, baixe o arquivo e copie seu código no editor do bot do painel anterior.

Os dados ficam em `~/.phonehost-cliente/clientes.db`. Para cópia consistente, pare o serviço e copie o diretório privado inteiro. Guarde a cópia protegida. As contas, os arquivos e as renovações desta área são independentes do banco v2. Os dados não são enviados ao Sites.

## Acesso de outro aparelho

O servidor escuta apenas em 127.0.0.1. Para um piloto remoto, encaminhe um hostname HTTPS privado do seu túnel para http://127.0.0.1:8788, preserve o cabeçalho Host público e defina a origem correspondente antes de iniciar:

```sh
export PHONEHOST_CLIENT_ORIGIN='https://clientes.seudominio.com.br'
python servidor.py iniciar
```

Use o endereço HTTPS para entrar quando essa variável estiver definida. A página pública usa o Worker para encaminhar as chamadas da API. A autenticação, os pedidos e os arquivos são atendidos por esse serviço no Termux. Teste o acesso no aparelho antes de aceitar clientes. O pacote não inclui domínio, túnel, redefinição de senha por e-mail nem execução contínua de bots.


## Pagamento automático

[Configuração do Mercado Pago e integração com Cloudflare Pages](PAGAMENTOS.md).

## Diagnosticar a conexão

Para testar as duas áreas de uma vez, execute em outra sessão do Termux com o servidor e o túnel ativos.

```sh
cd ~/PhoneHost/phonehost-cliente
python diagnostico.py --completo
```

Informe o endereço HTTPS do túnel ativo e depois o endereço do site, ambos sem caminho. O diagnóstico faz seis consultas sem senha ou chave. Cada área precisa de três respostas HTTP 401 reconhecidas. Um 401 genérico não basta. Para corrigir, comece pela primeira etapa que falhou em cada área.

- **Servidor local** — confira a porta e a versão de `servidor.py` em execução.
- **Túnel** — confira se o processo `cloudflared` está ativo e aponta para a mesma porta. Se o endereço mudou, atualize `PHONEHOST_CLIENT_ORIGIN` na sessão do servidor e reinicie o Python.
- **Site** — se as duas etapas anteriores passaram, confira a origem HTTPS em `PHONEHOST_UPSTREAM` e a versão publicada do Worker. Um 503 isolado não identifica a causa.

A verificação termina após uma passagem. Ela não valida login, pagamentos ou o funcionamento contínuo do aparelho.

Em outra sessão do Termux, com servidor e túnel em execução, abra a pasta `phonehost-cliente` e execute `python diagnostico.py`. Cole a origem HTTPS do túnel em uso e a origem HTTPS do site quando solicitado. O comando também aceita `--tunel`, `--site` e `--porta` ou as variáveis de ambiente do servidor.

Cada etapa consulta /api/state sem credenciais. HTTP 401 com a mensagem de login da Vereda confirma o caminho até a API. Compare as três linhas para identificar o primeiro trecho a conferir. O diagnóstico termina após o teste e não cria contas nem pedidos.

## Medir o servidor no Termux

Em outra sessão, dentro de `phonehost-cliente`, use `pgrep -af servidor.py` e identifique o PID de `python servidor.py iniciar`. Substitua 12345 pelo PID mostrado:

```sh
python medir_processo.py 12345 --segundos 10
```

Faça uma medição em repouso e repita com a mesma duração enquanto usa o portal. O comando lê duas amostras do processo e termina. A CPU considera as threads desse PID, com 100% equivalente a um núcleo. A memória residente é uma estimativa ao fim da janela. Processos filhos têm PIDs próprios. Restrições de acesso do Android podem impedir a leitura.

Se o Termux:API já estiver disponível, execute `termux-battery-status` antes e depois de uma série de testes e anote a porcentagem, a temperatura da bateria e se o carregador estava conectado. Essas leituras descrevem o aparelho inteiro. Uma janela curta não permite atribuir consumo de bateria a um bot específico.


### Conferir a publicação

Execute `python diagnostico.py --verificar-publicacao --site https://seu-site.workers.dev` com a origem real do Worker. O diagnóstico compara as páginas e os recursos da interface com a cópia em `central/`. Ele só consulta arquivos públicos.
