'use strict';
const termsVersion = document.querySelector('meta[name=terms-version]').content;
let user = null;
let supportId;
let supportRequest;
let sessionTimer;
let validUntil;
const sessionChannel = 'BroadcastChannel' in window ? new BroadcastChannel('vereda-client') : null;
let pendingSync;
let orderTimer;
let orderDelay = 15;
let sessionCheck;
let editing;
let testTarget;
let draft;
let offer;
let registering = false;
let buying = location.hash === '#comprar';
let session = 0;
const isActive = () => user && user.expires > Date.now() / 1000;

async function clientRequest(action, data = {}) {
  if (!user) throw Error('Entre novamente para continuar.');
  const current = session;
  try {
    const response = await api(action, {...data, account:user.login});
    if (session !== current) throw Error('A sessão mudou. Atualize a página.');
    return response;
  } catch (error) {
    if (error.status === 401 && session === current && action !== 'state') {
      expireSession();
    }
    throw error;
  }
}

function pendingPayment() {
  return user && user.mpReady !== false && location.hash === '#pedidos' && user.orders.some(order =>
    order.mp && !order.review && !order.closed && !order.paid && !order.requested);
}

function scheduleOrders() {
  clearTimeout(orderTimer);
  const status = byId('orderStatus');
  if (!pendingPayment()) orderDelay = 15;
  const message = orderDelay > 15
    ? 'Não foi possível atualizar os pedidos. A próxima consulta automática será em ' +
      orderDelay + ' segundos. Você também pode tocar em Atualizar.'
    : '';
  if (status && status.textContent !== message) status.textContent = message;
  if (pendingSync || document.hidden || !pendingPayment()) return;
  orderTimer = setTimeout(() => {
    if (!pendingSync && !document.hidden && pendingPayment()) sync(true);
  }, orderDelay * 1000);
}

function selectPage() {
  scheduleOrders();
  const hash = location.hash.slice(1);
  if (!user) {
    registering = hash === 'cadastro';
    byId('authTitle').textContent = registering ? 'Crie sua conta' : 'Entre na sua conta';
    byId('authGo').textContent = registering ? 'Criar conta' : 'Entrar';
    byId('toggle').textContent = registering ? 'Já tenho uma conta' : 'Criar uma conta';
    byId('agreement').hidden = !registering;
    byId('agree').required = registering;
    byId('password').minLength = registering ? 12 : 1;
    byId('password').autocomplete = registering ? 'new-password' : 'current-password';
    byId('authForm').querySelector('.error').textContent = '';
    return;
  }
  const page = ['arquivos','pedidos','suporte'].includes(hash) ? hash : 'inicio';
  for (const key of ['inicio','arquivos','pedidos','suporte']) byId(key).hidden = key !== page;
  document.querySelectorAll('.tabs a').forEach(link => {
    if (link.hash === '#' + page) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  });
  if (page === 'suporte') loadTickets().catch(error => feedback(error.message));
  else {
    supportRequest = null;
    byId('tickets').replaceChildren();
  }
  if (buying || hash === 'comprar') {
    buying = false;
    history.replaceState(null,'','#inicio');
    openCheckout().catch(error => feedback(error.message));
  }
}

function expireSession() {
  if (!user) return;
  signedIn(null);
  feedback(draft ? 'Sessão encerrada. Entre na mesma conta nesta aba para recuperar seu rascunho.' : 'Sessão encerrada. Entre novamente para continuar.');
}

function setExpiry(seconds) {
  clearTimeout(sessionTimer);
  validUntil = Date.now() + seconds * 1000;
  sessionTimer = setTimeout(expireSession, seconds * 1000);
}

function signedIn(account) {
  if (account && !account.shop) {
    throw Error('Estamos atualizando a área do cliente. Tente entrar novamente em instantes.');
  }
  session++;
  testTarget = null;
  byId('runner').close();
  byId('testOutput').textContent = '';
  clearTimeout(sessionTimer);
  supportRequest = null;
  pendingSync = null;
  orderDelay = 15;
  if (!account && user && byId('editor').open) {
    const name = byId('filename').value;
    const body = byId('code').value;
    if (editing && (name !== editing.name || body !== editing.body || !editing.id && body)) {
      draft = {owner:user.login, original:editing, name, body};
    }
    byId('editor').close();
  }
  user = account;
  byId('access').hidden = !!user;
  byId('workspace').hidden = byId('account').hidden = !user;
  byId('homeLink').hidden = !!user;
  byId('password').value = '';
  byId('agree').checked = false;
  byId('query').value = '';
  byId('supportForm').reset();
  supportId = null;
  feedback('');
  if (user) {
    setExpiry(account.sessionSeconds ?? 86400);
    if (['#cadastro','#entrar'].includes(location.hash)) history.replaceState(null,'','#inicio');
    render();
    if (draft?.owner === user.login) {
      const original = draft.original;
      openEditor(original.id, original.name, original.body, original.revision);
      byId('filename').value = draft.name;
      byId('code').value = draft.body;
      updateSize();
    }
    draft = null;
  } else {
    byId('authForm').reset();
    for (const key of ['fileList','orderList','tickets','welcome','expiry','accountInfo','fileCount','planStatus']) {
      byId(key).replaceChildren();
    }
    byId('usage').value = 0;
    byId('usage').removeAttribute('aria-valuetext');
    byId('checkout').close();
    byId('purchaseForm').reset();
    clearEditor();
  }
  selectPage();
}

async function sync(automatic = false) {
  if (!user) return;
  clearTimeout(orderTimer);
  const account = user;
  const request = clientRequest('state');
  pendingSync = request;
  try {
    const data = await request;
    if (pendingSync !== request || user !== account) return;
    if (data.login !== account.login) {
      signedIn(null);
      feedback('A conta mudou em outra aba. Entre novamente.');
      return;
    }
    const confirmed = data.orders.some(order => order.paid && account.orders.some(prior => prior.id === order.id && !prior.paid));
    orderDelay = 15;
    user = data;
    setExpiry(data.sessionSeconds ?? 86400);
    render();
    if (confirmed) feedback('Pagamento confirmado. Consulte a validade do plano na visão geral.');
    return true;
  } catch (error) {
    if (pendingSync !== request || user !== account) return;
    if (error.status === 401) expireSession();
    else if (pendingPayment()) orderDelay = Math.min(120, orderDelay * 2);
    if (!automatic) throw error;
  } finally {
    if (pendingSync === request) {
      pendingSync = null;
      scheduleOrders();
    }
  }
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + (bytes === 1 ? ' byte' : ' bytes');
  const mib = bytes >= 1048576;
  return (bytes / (mib ? 1048576 : 1024)).toLocaleString('pt-BR',{maximumFractionDigits:2}) + (mib ? ' MiB' : ' KiB');
}

function render() {
  displayOffer(user.shop);
  byId('welcome').textContent = 'Olá, ' + user.login;
  byId('planStatus').textContent = isActive() ? 'Plano ativo' : 'Plano inativo';
  byId('expiry').textContent = user.expires ? 'Validade em ' + when(user.expires) : 'Ative o plano para salvar seus scripts.';
  const pending = user.orders.some(order => !order.paid && !order.closed);
  byId('buy').textContent = pending ? 'Ver pedido pendente' : isActive() ? 'Renovar por 7 dias' : 'Ver plano';
  const used = user.files.reduce((total, file) => total + file.bytes, 0);
  const storage = formatSize(used) + ' de ' + formatSize(user.quota) + ' usados';
  byId('fileCount').textContent = user.files.length + (user.files.length === 1 ? ' arquivo' : ' arquivos');
  byId('accountInfo').textContent = storage;
  byId('usage').value = used / user.quota * 100;
  byId('usage').setAttribute('aria-valuetext', storage);
  renderFiles();
  renderOrders();
}

function download(name, body) {
  const url = URL.createObjectURL(new Blob([body], {type:'text/plain;charset=utf-8'}));
  const link = element('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function renderFiles() {
  const list = byId('fileList');
  const query = byId('query').value.trim().toLowerCase();
  list.replaceChildren();
  for (const file of user.files.filter(item => item.name.toLowerCase().includes(query))) {
    const row = element('div', undefined, 'row');
    const info = element('div');
    info.append(element('strong', file.name), element('small', formatSize(file.bytes) + ' · ' + when(file.updated)));
    const actions = element('div', undefined, 'actions');
    function add(label, handler) {
      const button = actionButton(label, handler);
      button.setAttribute('aria-label', label + ' ' + file.name);
      actions.append(button);
    }
    add('Editar', async () => {
      const current = session;
      const data = await clientRequest('read', {id:file.id});
      if (current === session) openEditor(file.id, data.name, data.body, data.revision);
    });
    add('Baixar', async () => {
      const current = session;
      const data = await clientRequest('read', {id:file.id});
      if (current === session) download(data.name, data.body);
    });
    if (user.canTest && isActive() && file.bytes <= 4096) add('Testar', () => {
      testTarget = {id:file.id,revision:file.revision,session};
      byId('testOutput').hidden = true;
      byId('testOutput').textContent = '';
      byId('testName').textContent = file.name;
      byId('runner').showModal();
    });
    add('Excluir', async () => {
      if (!confirm('Excluir ' + file.name + ' permanentemente?')) return;
      await clientRequest('delete', {id:file.id, revision:file.revision});
      await refreshFiles('Arquivo excluído.');
    });
    row.append(info, actions);
    list.append(row);
  }
  if (!list.childElementCount) list.append(element('p',query ? 'Nenhum arquivo encontrado.' : 'Você ainda não salvou scripts.'));
}

byId('runner').onclose = () => {
  if (byId('runner').open) return;
  testTarget = null;
  byId('testName').textContent = byId('testOutput').textContent = '';
};
byId('runTest').onclick = handle(async () => {
  const target = testTarget;
  if (!target || target.session !== session) return;
  const output = byId('testOutput');
  output.hidden = false;
  output.textContent = 'Executando…';
  try {
    const result = await clientRequest('run',{id:target.id,revision:target.revision,consent:true});
    if (testTarget === target) output.textContent = result.output || 'Concluído sem saída.';
  } catch (error) {
    if (testTarget === target) output.textContent = error.message;
  }
});

async function refreshFiles(confirmed = '') {
  const current = session;
  if (confirmed) feedback(confirmed);
  try {
    const updated = await sync();
    if (updated && current === session && !confirmed) feedback('Lista de arquivos atualizada.');
  } catch (error) {
    if (current !== session) return;
    if (!confirmed) throw error;
    feedback(confirmed + ' A lista pode estar desatualizada. Toque em Atualizar lista quando a conexão voltar.');
  }
}

function openEditor(id, name, body, revision) {
  if (byId('editor').open) return;
  byId('filename').value = name;
  byId('code').value = body;
  editing = {id, revision, name, body:byId('code').value, session, saving:false};
  byId('editorForm').querySelector('.error').textContent = '';
  byId('editorTitle').textContent = id ? 'Editar script' : 'Novo script';
  updateSize();
  byId('editor').showModal();
}
function clearEditor() {
  editing = null;
  byId('editorForm').reset();
  byId('code').readOnly = byId('filename').readOnly = false;
  byId('size').textContent = '';
}
function updateSize() {
  byId('size').textContent = formatSize(new Blob([byId('code').value]).size) + ' de 128 KiB';
}
byId('editor').addEventListener('cancel', event => {
  const changed = editing.name !== byId('filename').value || editing.body !== byId('code').value;
  if (editing.saving || (changed && !confirm('Descartar as alterações deste script?'))) event.preventDefault();
});
byId('editor').onclose = () => { if (!byId('editor').open) clearEditor(); };
byId('editorForm').onsubmit = handle(async () => {
  if (!user || session !== editing.session) throw Error('A sessão mudou. Copie o código antes de fechar.');
  const filename = byId('filename');
  const code = byId('code');
  if (new Blob([code.value]).size > 131072) {
    throw Error('O script ultrapassa 128 KiB. Baixe uma cópia antes de reduzir o código.');
  }
  const savedEditor = editing;
  editing.saving = filename.readOnly = code.readOnly = true;
  try {
    await clientRequest('save', {id:editing.id, revision:editing.revision, name:filename.value.trim(), body:code.value});
  } catch (error) {
    if (error.status === 401) {
      throw Error('Sessão expirada. Entre na mesma conta nesta aba para continuar.');
    }
    throw error;
  } finally {
    savedEditor.saving = false;
    if (editing === savedEditor) filename.readOnly = code.readOnly = false;
  }
  byId('editor').close();
  await refreshFiles('Arquivo salvo.');
});
byId('refreshFiles').onclick = handle(() => refreshFiles());
byId('downloadDraft').onclick = () => {
  if (!editing || !user || editing.session !== session) return;
  const name = byId('filename').value.trim();
  const simple = /^[a-z0-9_-][a-z0-9_.-]{0,89}\.py$/i.test(name);
  download(simple ? name.replace(/\.py$/i, '.py') : 'rascunho.py', byId('code').value);
};
byId('new').onclick = () => openEditor(null,'main.py','',null);
byId('upload').onclick = () => byId('pick').click();
byId('pick').onchange = handle(async () => {
  const file = byId('pick').files[0];
  byId('pick').value = '';
  if (!file) return;
  if (file.size > 131072 || !file.name.toLowerCase().endsWith('.py')) throw Error('Escolha um .py de até 128 KiB.');
  const current = session;
  const bytes = await file.arrayBuffer();
  if (current !== session) return;
  let body;
  try {
    body = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  } catch {
    throw Error('Não foi possível ler o script. Salve o arquivo em UTF-8 e importe novamente.');
  }
  openEditor(null,file.name.replace(/\.py$/i, '.py'),body,null);
});
byId('code').oninput = updateSize;
byId('query').oninput = renderFiles;

async function openCheckout() {
  if (user.orders.some(order => !order.paid && !order.closed)) {
    location.hash = 'pedidos';
    return;
  }
  const current = session;
  const fresh = await api('shop');
  if (current !== session) return;
  if (fresh.terms !== termsVersion) throw Error('Recarregue a página para consultar os termos atualizados.');
  offer = fresh;
  displayOffer(offer);
  byId('purchaseForm').reset();
  byId('purchaseForm').querySelector('.error').textContent = '';
  byId('total').textContent = money(offer.price);
  byId('seller').textContent = sellerText(offer);
  const fields = byId('methods');
  fields.replaceChildren(element('legend','Pagamento'));
  for (const [method, name] of [['automatic','Mercado Pago'],['manual','Pix manual']]) {
    if (!offer[method]) continue;
    const label = element('label', undefined, 'option');
    const radio = element('input');
    radio.type = 'radio';
    radio.required = true;
    radio.name = 'method';
    radio.value = method;
    radio.checked = !fields.querySelector('input');
    label.append(radio, name);
    fields.append(label);
  }
  const paused = !offer.automatic && !offer.manual;
  byId('consent').hidden = byId('place').hidden = paused;
  byId('accept').disabled = paused;
  if (paused) fields.append(element('p','Novas compras temporariamente indisponíveis.'));
  byId('checkout').showModal();
}
byId('buy').onclick = handle(openCheckout);
byId('purchaseForm').onsubmit = handle(async () => {
  const result = await clientRequest('buy', {
    revision:offer.revision, amount:offer.price,
    terms:termsVersion, accepted:byId('accept').checked, method:new FormData(byId('purchaseForm')).get('method')
  });
  if (result.checkout) {
    location.assign(result.checkout);
    return;
  }
  byId('checkout').close();
  history.replaceState(null,'','#pedidos');
  selectPage();
  await sync();
  feedback('Pedido recebido. Confira o valor e o titular antes de pagar.');
});

async function receipt(order) {
  const contract = order.contract ? JSON.parse(order.contract) : null;
  const content = [
    'Vereda · Pedido ' + order.id, 'Cliente ' + user.login, when(order.created),
    'Plano Essencial · 7 dias · 100 MiB · 1.000 scripts de até 128 KiB.',
    'Edição e armazenamento. Execução de bots e IA fora da oferta.',
    money(order.amount) + (order.mp ? ' · Mercado Pago' : ' · Pix manual'),
    order.paid ? 'Pago em ' + when(order.paid) : order.closed ? 'Encerrado' : 'Pendente',
    'Compra avulsa. Arrependimento em sete dias pela área de pedidos ou atendimento.',
    contract ? sellerText(contract) : '', contract?.maintenance || '',
    contract ? 'Termos ' + contract.version : '', location.origin + '/termos'
  ];
  if (contract) {
    const document = await clientRequest('contract', {id:order.id});
    if (contract.accepted) content.push('Aceite em ' + when(contract.accepted) + ' (horário de Brasília)');
    content.push('SHA-256 do texto contratual em UTF-8 · ' + document.digest, '', document.body);
  }
  download('vereda-' + order.id + '.txt',content.join('\n'));
}
function renderOrders() {
  const list = byId('orderList');
  list.replaceChildren();
  if (!user.orders.length) list.append(element('p','Nenhum pedido registrado.'));
  for (const order of user.orders) {
    const box = element('article', undefined, 'card order');
    const actions = element('div', undefined, 'actions');
    box.append(element('span', order.paid ? 'Pagamento confirmado' : order.closed ? 'Pedido encerrado' : 'Pagamento pendente', 'eyebrow'),
      element('h2','Essencial · ' + money(order.amount)),
      element('p','Pedido ' + order.id + ' · ' + when(order.created) + (order.mp ? ' · Mercado Pago' : ' · Pix manual')));
    if (order.review) box.append(element('p','Pagamento em conferência. Aguarde o atendimento antes de pagar novamente.'));
    else if (order.paid) box.append(element('p','Pago em ' + when(order.paid)));
    else if (!order.closed && !order.requested && order.mp) {
      if (user.mpReady === false) {
        box.append(element('p','O pagamento pelo Mercado Pago está em pausa. Seu pedido continua registrado.'));
      } else {
        actions.append(actionButton('Pagar no Mercado Pago', async () => {
          const link = (await clientRequest('buy', {id:order.id})).checkout;
          if (link) location.assign(link);
        }));
      }
    } else if (!order.closed && !order.requested && order.pix_key) {
      box.append(element('p','Confira o titular ' + order.pix_owner + ' no banco. Informe o número do pedido ao atendimento para identificar o Pix.'), element('code',order.pix_key));
      actions.append(actionButton('Copiar chave', async () => {
        await navigator.clipboard.writeText(order.pix_key);
        feedback('Chave Pix copiada.');
      }));
    }
    actions.append(actionButton(order.contract ? 'Baixar contrato' : 'Baixar resumo', () => receipt(order)));
    if (order.requested) {
      box.append(element('p','Solicitação de cancelamento recebida em ' + when(order.requested) + '. Protocolo ' + order.id + '.'));
      if (order.response) box.append(element('p','Resposta da equipe em ' + when(order.answered) + ' · ' + order.response));
    } else {
      actions.append(actionButton('Solicitar cancelamento', async () => {
        if (!confirm('Solicitar o cancelamento do pedido ' + order.id + '? A equipe receberá a solicitação para análise e estorno, quando aplicável.')) return;
        await clientRequest('cancel', {id:order.id,request:true});
        await sync();
      }));
      if (!order.paid && !order.closed && !order.mp) actions.append(actionButton('Encerrar pedido não pago',async () => {
        if (!confirm('Encerrar este pedido e manter o histórico? Prossiga apenas se ainda não pagou.')) return;
        await clientRequest('cancel',{id:order.id});
        await sync();
      }));
    }
    box.append(actions);
    list.append(box);
  }
}

byId('account').onclick = handle(async () => {
  try { await clientRequest('logout'); } catch (error) { if (error.status !== 401) throw error; }
  history.replaceState(null,'','#entrar');
  signedIn(null);
  sessionChannel?.postMessage('session-ended');
  feedback('Você saiu da conta.');
});
byId('toggle').onclick = () => location.hash = registering ? 'entrar' : 'cadastro';
byId('authForm').onsubmit = handle(async () => {
  if (sessionCheck) {
    sessionCheck.abort();
    sessionCheck = null;
    byId('retrySession').disabled = false;
    byId('retrySession').hidden = false;
  }
  byId('connectionStatus').textContent = '';
  const account = await api(registering ? 'register' : 'login', {
    login:byId('username').value, password:byId('password').value,
    ...(registering ? {accepted:byId('agree').checked, terms:termsVersion} : {})
  });
  signedIn(account);
  byId('retrySession').hidden = true;
  sessionChannel?.postMessage('session-ended');
});
if (sessionChannel) sessionChannel.onmessage = expireSession;
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && user && Date.now() >= validUntil) expireSession();
  else scheduleOrders();
});
window.addEventListener('pageshow', event => {
  if (event.persisted && user) sync().catch(expireSession);
});
async function loadTickets() {
  const request = clientRequest('tickets');
  supportRequest = request;
  const data = await request;
  if (request !== supportRequest || !user || location.hash !== '#suporte') return;
  const list = byId('tickets');
  list.replaceChildren();
  for (const ticket of data.tickets) {
    const card = element('article', undefined, 'card order');
    card.append(element('h3', ticket.topic), element('small','Protocolo ' + ticket.id),
      element('p','Recebido em ' + when(ticket.created)), element('p',ticket.message));
    if (ticket.answered) card.append(element('strong','Resposta em ' + when(ticket.answered)),element('p',ticket.response));
    list.append(card);
  }
  if (!list.childElementCount) list.append(element('p','Nenhuma solicitação registrada.'));
}
byId('supportForm').onsubmit = handle(async () => {
  const field = byId('supportMessage');
  const topic = byId('topic');
  if (!supportId) supportId = crypto.randomUUID().replaceAll('-', '');
  field.readOnly = topic.disabled = true;
  try {
    const ticket = await clientRequest('support', {id:supportId, topic:topic.value, message:field.value});
    field.value = '';
    supportId = null;
    feedback('Solicitação recebida. Protocolo ' + ticket.id);
    if (location.hash === '#suporte') await loadTickets();
  } finally {
    field.readOnly = topic.disabled = false;
  }
});
byId('supportForm').oninput = () => { supportId = null; };
byId('reloadSupport').onclick = handle(loadTickets);
byId('refresh').onclick = handle(async () => {
  if (!pendingPayment()) return sync();
  try { await sync(); } catch (error) {
    // O aviso local já explica a nova tentativa e não desloca a página.
    if (!pendingPayment() || orderDelay === 15) throw error;
  }
});
window.addEventListener('hashchange', () => {
  feedback('');
  selectPage();
});
async function checkSession(event) {
  if (user || sessionCheck || byId('authGo').disabled) return;
  const retry = byId('retrySession');
  const status = byId('connectionStatus');
  const current = session;
  const controller = new AbortController();
  sessionCheck = controller;
  retry.disabled = true;
  if (event) {
    byId('authForm').querySelector('.error').textContent = '';
    status.textContent = 'Consultando sua sessão…';
  }
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const account = await api('state', {}, controller.signal);
    if (sessionCheck !== controller || current !== session) return;
    signedIn(account);
    status.textContent = '';
    retry.hidden = true;
    if (event) document.querySelector('#workspace section:not([hidden]) h1')?.focus();
  } catch (error) {
    if (sessionCheck !== controller || current !== session) return;
    if (error.status === 401) {
      retry.hidden = true;
      status.textContent = event ? 'Conexão restabelecida. Entre para continuar.' : '';
      if (event) byId('username').focus();
      api('shop').then(shop => {
        if (current === session) displayOffer(shop);
      }).catch(() => {});
    } else {
      status.textContent = controller.signal.aborted
        ? 'A consulta da sessão demorou demais. Tente novamente.'
        : 'Não foi possível consultar sua sessão. Tente conectar novamente.';
      retry.hidden = false;
    }
  } finally {
    clearTimeout(timeout);
    if (sessionCheck === controller) {
      sessionCheck = null;
      retry.disabled = false;
    }
  }
}

byId('retrySession').onclick = checkSession;
selectPage();
checkSession();
