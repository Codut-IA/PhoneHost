'use strict';
let revision;
let review;
let authenticated = false;

function showTab() {
  const tab = ['vendas','atendimento'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'loja';
  for (const key of ['loja','vendas','atendimento']) byId(key).hidden = key !== tab;
  for (const link of document.querySelectorAll('.tabs a')) {
    if (link.hash === '#' + tab) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
}
function signOut() {
  authenticated = false;
  byId('review').close();
  byId('reviewForm').reset();
  byId('orderInfo').textContent = '';
  byId('panel').hidden = true;
  byId('login').hidden = false;
  byId('loja').reset();
  byId('login').reset();
  byId('salesList').replaceChildren();
  byId('supportList').replaceChildren();
  byId('summary').textContent = '';
}
async function request(action, data) {
  try {
    return await api('admin/' + action, data);
  } catch (error) {
    if (error.status === 401) signOut();
    throw error;
  }
}

function reviewOrder(order, type) {
  review = {id:order.id, type};
  const pix = type === 'confirm';
  byId('reviewForm').reset();
  byId('reviewForm').querySelector('.error').textContent = '';
  byId('reviewTitle').textContent = pix ? 'Confirmar Pix' : 'Responder à solicitação';
  byId('orderInfo').textContent = order.login + ' · ' + money(order.amount) + ' · ' + order.id;
  byId('reviewLabel').querySelector('span').textContent = pix
    ? 'Confira o crédito no extrato e informe a referência única da transferência.'
    : 'Resposta para o cliente após conferir o cancelamento e o estorno. A resposta encerra pedidos ainda não pagos.';
  byId('reply').minLength = pix ? 6 : 1;
  byId('reply').maxLength = pix ? 128 : 500;
  byId('reviewSubmit').textContent = pix ? 'Confirmar e ativar' : 'Registrar resposta';
  byId('review').showModal();
}
function render(data, loadSettings = false) {
  authenticated = true;
  byId('login').hidden = true;
  byId('panel').hidden = false;
  byId('login').reset();
  if (loadSettings) {
    revision = data.settings.revision;
    for (const [key, value] of Object.entries(data.settings)) {
      const input = byId('loja').elements.namedItem(key);
      if (!input) continue;
      if (input.type === 'checkbox') input.checked = value;
      else input.value = key === 'price' ? (value / 100).toFixed(2) : value;
    }
    byId('mpStatus').textContent = data.mpReady
      ? 'Credenciais configuradas · ' + (data.testMode ? 'Modo de teste' : 'Produção') + '. A confirmação depende do webhook.'
      : 'Configure as credenciais e a URL pública no servidor para habilitar o checkout.';
  }
  const sales = byId('salesList');
  const tickets = byId('supportList');
  sales.replaceChildren();
  tickets.replaceChildren();
  const pending = data.orders.filter(order => order.requested && !order.answered);
  byId('summary').textContent = data.accounts + ' contas · ' + data.orders.length + ' pedidos · ' + pending.length + ' solicitações em aberto';
  for (const order of data.orders) {
    const box = element('article', undefined, 'card order');
    const actions = element('div', undefined, 'actions');
    const title = order.login + ' · ' + money(order.amount) + (order.mp ? ' · Mercado Pago' : ' · Pix manual');
    box.append(element('span',order.paid ? 'Pago' : order.closed ? 'Encerrado' : 'Pendente','eyebrow'),
      element('h3',title), element('p',order.id + ' · ' + when(order.created)));
    if (!order.paid && !order.requested) {
      if (order.mp) {
        actions.append(actionButton('Gerar ou consultar link de pagamento', async () => {
          const result = await request('checkout',{id:order.id});
          if (!authenticated) return;
          const link = element('a','Abrir checkout gerado');
          link.href = result.checkout;
          link.target = '_blank';
          link.rel = 'noopener';
          actions.replaceChildren(link, actionButton('Copiar link', async () => {
            await navigator.clipboard.writeText(result.checkout);
            feedback('Link de pagamento copiado.');
          }));
        }));
      } else {
        actions.append(actionButton('Confirmar Pix', () => reviewOrder(order,'confirm')));
      }
    }
    if (order.requested) {
      const ticket = element('article',undefined,'card order');
      ticket.append(element('h3',title), element('p','Protocolo ' + order.id + ' · ' + when(order.requested)),
        element('p',order.paid ? 'Pago em ' + when(order.paid) : 'Sem confirmação de pagamento'));
      if (order.answered) ticket.append(element('p',order.response));
      else ticket.append(actionButton('Responder', () => reviewOrder(order,'answer')));
      tickets.append(ticket);
      box.append(element('p',order.answered ? 'Atendimento concluído' : 'Cancelamento solicitado'));
    }
    box.append(actions);
    sales.append(box);
  }
  if (!tickets.childElementCount) tickets.append(element('p','Nenhuma solicitação recebida.'));
  if (!sales.childElementCount) sales.append(element('p','Nenhum pedido recebido.'));
  showTab();
}

byId('login').onsubmit = handle(async () => {
  const key = byId('login').elements.namedItem('key');
  const secret = key.value.trim();
  key.value = '';
  render(await request('login',{key:secret}),true);
  feedback('');
});
byId('logout').onclick = handle(async () => {
  await request('logout');
  signOut();
  feedback('Sessão encerrada.');
});
byId('loja').onsubmit = handle(async () => {
  const data = {revision};
  for (const input of byId('loja').elements) {
    if (!input.name) continue;
    data[input.name] = input.type === 'checkbox' ? input.checked : input.value.trim();
  }
  data.price = Math.round(Number(data.price) * 100);
  const saved = await request('save',data);
  if (!authenticated) return;
  render(saved,true);
  feedback('Alterações salvas. As próximas consultas do portal já usam a nova configuração.');
});
byId('reviewForm').onsubmit = handle(async () => {
  const value = byId('reply').value;
  const body = review.type === 'confirm' ? {reference:value} : {response:value};
  const result = await request(review.type,{id:review.id,...body});
  byId('review').close();
  if (authenticated) render(result);
});
for (const button of document.querySelectorAll('[data-refresh]')) {
  button.onclick = handle(async () => {
    const result = await request('state');
    if (authenticated) render(result);
  });
}
window.addEventListener('hashchange', showTab);
request('state').then(data => render(data,true)).catch(error => {
  if (error.status !== 401) feedback(error.message);
});
