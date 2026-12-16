'use strict';
let revision;
let review;
let authenticated = false;
let sessionTimer;
let validUntil = 0;
let generation = 0;

function showTab() {
  const tab = ['vendas','atendimento','suporte'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'loja';
  for (const key of ['loja','vendas','atendimento','suporte']) byId(key).hidden = key !== tab;
  for (const link of document.querySelectorAll('.tabs a')) {
    if (link.hash === '#' + tab) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
}
function signOut() {
  authenticated = false;
  generation++;
  clearTimeout(sessionTimer);
  review = null;
  byId('review').close();
  byId('reviewForm').reset();
  byId('orderInfo').textContent = '';
  byId('panel').hidden = true;
  byId('login').hidden = false;
  byId('loja').reset();
  byId('login').reset();
  byId('salesList').replaceChildren();
  byId('supportList').replaceChildren();
  byId('ticketList').replaceChildren();
  byId('paymentReviews').replaceChildren();
  byId('mpStatus').textContent = '';
  byId('summary').textContent = '';
}
async function request(action, data) {
  const attempt = generation;
  try {
    const result = await api('admin/' + action, data);
    if (attempt !== generation) throw Error('A sessão foi atualizada.');
    return result;
  } catch (error) {
    if (attempt === generation && error.status === 401 && (authenticated || action !== 'state')) signOut();
    throw error;
  }
}

function reviewOrder(order, type) {
  review = {id:order.id, type, payment:order.payment, reason:order.reason};
  const pix = type === 'confirm';
  const ticket = type === 'respond';
  const resolve = type === 'resolve';
  byId('reviewForm').reset();
  byId('reviewForm').querySelector('.error').textContent = '';
  byId('reviewTitle').textContent = pix ? 'Confirmar Pix' : 'Responder à solicitação';
  byId('orderInfo').textContent = ticket ? order.login + ' · ' + order.topic + ' · ' + order.message
    : order.login + ' · ' + money(order.amount) + ' · ' + order.id;
  byId('reviewLabel').querySelector('span').textContent = pix
    ? 'Confira o crédito no extrato e informe a referência única da transferência.'
    : 'Resposta para o cliente após conferir o cancelamento e o estorno. A resposta encerra pedidos ainda não pagos.';
  byId('reply').minLength = pix ? 6 : 1;
  byId('reply').maxLength = pix ? 128 : 500;
  byId('reviewSubmit').textContent = pix ? 'Confirmar e ativar' : 'Registrar resposta';
  byId('reviewLabel').hidden = byId('reply').disabled = resolve;
  if (ticket) byId('reviewLabel').querySelector('span').textContent = 'Resposta visível para o titular da conta';
  if (resolve) {
    byId('reviewTitle').textContent = 'Concluir conferência';
    byId('orderInfo').textContent = order.reason + ' · Pagamento ' + order.payment + ' · Pedido ' + order.id +
      '. Confirme somente após conciliar o pagamento no provedor. Pedidos não pagos serão encerrados. Esta ação não executa estornos nem modifica períodos já concedidos.';
    byId('reviewSubmit').textContent = 'Marcar como conferido';
  }
  byId('review').showModal();
}
function render(data, loadSettings = false) {
  if (!Number.isFinite(data.sessionSeconds) || data.sessionSeconds <= 0) {
    signOut();
    feedback('Sessão indisponível. Confira a versão do servidor e entre novamente.');
    return;
  }
  authenticated = true;
  clearTimeout(sessionTimer);
  validUntil = Date.now() + data.sessionSeconds * 1000;
  sessionTimer = setTimeout(expire, data.sessionSeconds * 1000);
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
  const inbox = byId('ticketList');
  inbox.replaceChildren();
  for (const item of data.tickets) {
    const card = element('article',undefined,'card order');
    card.append(element('h3',item.topic + ' · ' + item.login),
      element('small',when(item.created) + ' · ' + item.id),element('p',item.message));
    if (item.answered) card.append(element('strong','Resposta enviada em ' + when(item.answered)),element('p',item.response));
    else card.append(actionButton('Responder', () => reviewOrder(item,'respond')));
    inbox.append(card);
  }
  if (!inbox.childElementCount) inbox.append(element('p','Nenhum chamado registrado.'));
  const alerts = byId('paymentReviews');
  alerts.replaceChildren();
  const flagged = new Set();
  for (const item of data.reviews) {
    flagged.add(item.id);
    const card = element('article',undefined,'card order');
    card.append(element('h3',item.reason),element('p',when(item.created) + ' · Pedido ' + item.id +
      ' · Pagamento ' + item.payment),actionButton('Concluir conferência', () => reviewOrder(item,'resolve')));
    alerts.append(card);
  }
  const count = pending.length + data.tickets.filter(item => !item.answered).length;
  byId('summary').textContent = data.accounts + ' contas · ' + data.orders.length + ' pedidos · ' + count + ' solicitações em aberto · ' + data.reviews.length + ' pagamentos para conferir';
  for (const order of data.orders) {
    const box = element('article', undefined, 'card order');
    const actions = element('div', undefined, 'actions');
    const title = order.login + ' · ' + money(order.amount) + (order.mp ? ' · Mercado Pago' : ' · Pix manual');
    box.append(element('span',order.paid ? 'Pago' : order.closed ? 'Encerrado' : 'Pendente','eyebrow'),
      element('h3',title), element('p',order.id + ' · ' + when(order.created)));
    if (!order.paid && !order.closed && !order.requested && !flagged.has(order.id)) {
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
  generation++;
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
  data.key = byId('saveKey').value.trim();
  byId('saveKey').value = '';
  const saved = await request('save',data);
  if (!authenticated) return;
  render(saved,true);
  feedback('Alterações salvas. As próximas consultas do portal já usam a nova configuração.');
});
byId('reviewForm').onsubmit = handle(async () => {
  const value = byId('reply').value;
  const body = review.type === 'confirm' ? {reference:value} : {response:value};
  const key = byId('reviewKey').value.trim();
  byId('reviewKey').value = '';
  const result = await request(review.type,{id:review.id, payment:review.payment, reason:review.reason, key,...body});
  byId('review').close();
  if (authenticated) render(result);
});
for (const button of document.querySelectorAll('[data-refresh]')) {
  button.onclick = handle(async () => {
    const result = await request('state');
    if (authenticated) render(result);
  });
}
function expire() {
  signOut();
  feedback('Sua sessão administrativa expirou. Entre novamente.');
}
byId('review').onclose = () => byId('reviewForm').reset();
window.addEventListener('pagehide', signOut);
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    byId('saveKey').value = byId('reviewKey').value = '';
  } else if (authenticated && Date.now() >= validUntil) expire();
});
window.addEventListener('hashchange', showTab);
request('state').then(data => render(data,true)).catch(error => {
  if (!authenticated && error.status !== 401) feedback(error.message);
});
