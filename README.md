# Vereda

Plataforma de edição e armazenamento de scripts Python. A aplicação pública inclui a página inicial, a [área do cliente](central/cliente.html), a apresentação do serviço e os termos. A [administração](central/admin.html) usa autenticação própria e compartilha o banco de pedidos com o portal.

## Atualização no Termux

Na primeira instalação, clone `https://github.com/Codut-IA/PhoneHost.git`. Nas atualizações, pare a instância anterior e guarde uma cópia privada do diretório de dados antes de iniciar a versão nova. Use o mesmo `PHONEHOST_CLIENT_DATA` se tiver personalizado o local do banco.

```sh
cd ~/PhoneHost
git pull --ff-only
cd phonehost-cliente
python servidor.py chave-admin
python servidor.py iniciar
```

Gere a chave uma única vez. O comando exibe a chave no próprio terminal e guarda o hash no banco. Acesse [Administração](http://127.0.0.1:8788/admin) no servidor local ou use o link no rodapé do site com HTTPS. Informe os dados reais do fornecedor, revise o aviso de manutenção, configure os recebimentos e salve. O checkout usa o preço e a revisão exibidos ao comprador. As condições dos pedidos anteriores são preservadas.

A implantação usa a mesma pasta `central` para o Worker e para o servidor Python. Mantenha a estrutura completa do repositório. O nome técnico do Worker, o repositório, o banco, os cookies de clientes e os identificadores da integração continuam compatíveis com a instalação anterior. O laboratório de execução de bots é um componente separado.

- [Guia de operação](phonehost-cliente/LEIA-ME.md)
- [Configurar e testar o Mercado Pago](phonehost-cliente/PAGAMENTOS.md)

Execute `python -m unittest discover -s phonehost-cliente -v` a partir da raiz para testar migração, isolamento das sessões, valores e confirmações com bancos temporários.
