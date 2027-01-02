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
let accessMode = 'checking';
let shopUnavailable = false;
let registrationUncertain = false;
let editing;
let testTarget;
let draft;
let offer;
let registering = false;
let filePage = 0;
let orderFilter = 'all';
const perPage = 20;
let expiryTimer;
const newest = (a,b) => b.updated-a.updated || b.id-a.id;
const hasChanges = () => editing && (editing.name !== byId('filename').value || editing.body !== byId('code').value ||
  (editing.id == null && editing.body.length > 0));

function concealPassword() {
  byId('password').type = 'password';
  byId('reveal').setAttribute('aria-pressed','false');
  byId('caps').hidden = true;
}

byId('reveal').onclick = () => {
  const field = byId('password');
  const reveal = field.type === 'password';
  field.type = reveal ? 'text' : 'password';
  byId('reveal').setAttribute('aria-pressed',String(reveal));
  field.focus();
};
byId('password').onkeyup = event => {
  byId('caps').hidden = !event.getModifierState('CapsLock');
};
byId('password').onblur = () => { byId('caps').hidden = true; };

// O retorno serve só para navegar. Apenas a conta consultada na API confirma o pagamento.
function cleanCheckoutReturn() {
  if (!location.search && !location.hash.startsWith('#pedidos?')) return;
  const url = new URL(location.href);
  const fields = ['payment_id','collection_id','collection_status','external_reference',
    'payment_type','merchant_order_id','preference_id','merchant_account_id'];
  if (url.hash !== '#pedidos' && !url.hash.startsWith('#pedidos?') &&
      !fields.some(name => url.searchParams.has(name))) return;
  url.search = '';
  url.hash = 'pedidos';
  try {
    history.replaceState(history.state,'',url.href);
  } catch {
    // Se o navegador bloquear a troca, mantenha a consulta disponível.
  }
}
cleanCheckoutReturn();
let buying = location.hash === '#comprar';
let session = 0;
const isActive = () => user && user.expires > Date.now() / 1000;

async function clientRequest(action, data = {}, signal) {
  if (!user) throw Error('Entre novamente para continuar.');
  const current = session;
  try {
    const response = await api(action, {...data, account:user.login}, signal);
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
      orderDelay + ' segundos. Toque em Atualizar para consultar agora. Se já pagou, não pague novamente.'
    : '';
  if (status && status.textContent !== message) status.textContent = message;
  if (pendingSync || document.hidden || !pendingPayment()) return;
  orderTimer = setTimeout(() => {
    if (!pendingSync && !document.hidden && pendingPayment()) sync(true);
  }, orderDelay * 1000);
}

function showAccess(mode, message, status) {
  // Uma troca de seção reapresenta o estado atual sem nova consulta.
  if (message !== undefined) shopUnavailable = mode === 'unavailable' && status === 503;
  const demo = byId('accessDemo');
  if (demo) demo.hidden = !!draft || !shopUnavailable || registrationUncertain ||
    !['', '#entrar', '#cadastro', '#comprar'].includes(location.hash);
  accessMode = mode;
  const ready = mode === 'ready';
  const fields = byId('authFields');
  fields.disabled = fields.hidden = !ready;
  byId('authSummary').hidden = !ready;
  const hint = byId('orderAccessHint');
  if (hint) {
    const text = location.hash !== '#pedidos' ? '' : mode === 'unavailable'
      ? 'Não foi possível conferir o pedido. Se já pagou, não pague novamente. Guarde o comprovante e consulte Pedidos quando a conexão voltar.'
      : ready ? 'Entre na mesma conta usada na compra para conferir o pedido. Se já pagou, aguarde a confirmação.' : '';
    if (hint.textContent !== text) hint.textContent = text;
  }
  const titles = {
    ready: registering ? 'Crie sua conta' : 'Entre na sua conta',
    checking: 'Acesso à conta',
    unavailable: 'Acesso indisponível',
    logout: 'Saída da conta'
  };
  byId('authTitle').textContent = titles[mode];
  if (message !== undefined) byId('connectionStatus').textContent = message;
  if (mode !== 'checking') {
    byId('retrySession').hidden = mode !== 'unavailable';
    byId('accessHelp').hidden = mode !== 'unavailable';
  }
  if (!ready) {
    concealPassword();
    byId('password').value = '';
    byId('agree').checked = false;
  }
}

function selectPage() {
  scheduleOrders();
  const hash = location.hash.slice(1);
  if (!user) {
    registering = hash === 'cadastro';
    showAccess(accessMode);
    concealPassword();
    byId('authAction').textContent = registering ? 'Criar conta' : 'Entrar';
    byId('authSummary').textContent = registering ? 'Crie seu acesso antes de escolher um plano.' : 'Acesse seus scripts, plano e pedidos.';
    byId('switchLabel').textContent = registering ? 'Já tem uma conta?' : 'Ainda não tem conta?';
    byId('usernameHint').hidden = byId('passwordHint').hidden = !registering;
    byId('password').placeholder = registering ? 'Crie uma senha' : 'Sua senha';
    byId('toggle').textContent = registering ? 'Entrar' : 'Criar conta';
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
  if (!draft || !byId('draftHint')) feedback(draft ? 'Entre na mesma conta para recuperar seu rascunho.' : 'Sessão encerrada. Entre novamente para continuar.');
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
  clearTimeout(expiryTimer);
  filePage = 0;
  orderFilter = 'all';
  for (const button of document.querySelectorAll('[data-filter]')) button.setAttribute('aria-pressed',String(button.dataset.filter === 'all'));
  byId('sortFiles').value = 'recent';
  byId('identityBar').hidden = !account;
  concealPassword();
  testTarget = null;
  byId('runner').close();
  byId('testOutput').textContent = '';
  clearTimeout(sessionTimer);
  supportRequest = null;
  pendingSync?.abort();
  pendingSync = null;
  orderDelay = 15;
  if (!account && user && byId('editor').open) {
    const name = byId('filename').value;
    const body = byId('code').value;
    if (hasChanges()) {
      draft = {owner:user.login, original:editing, name, body};
    }
    byId('editor').close();
  }
  user = account;
  registrationUncertain = false;
  if (!user) showAccess('ready','');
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
    for (const key of ['fileList','orderList','tickets','welcome','expiry','accountInfo','fileCount','planStatus','userName',
      'avatar','usedBytes','capacity','pendingText','recents','planTitle','fileResult','pageNo','testName','planCost']) {
      byId(key).replaceChildren();
    }
    byId('orderStatus').textContent = '';
    byId('usage').value = 0;
    byId('usage').removeAttribute('aria-valuetext');
    byId('checkout').close();
    byId('purchaseForm').reset();
    offer = null;
    clearEditor();
  }
  const hint = byId('draftHint');
  if (hint) hint.textContent = draft
    ? 'Seu rascunho está só nesta aba. Entre na mesma conta para recuperá-lo. Recarregar a página, sair dela ou entrar em outra conta apaga a cópia.'
    : '';
  updateExitWarning();
  selectPage();
}

async function sync(automatic = false) {
  if (!user) return;
  clearTimeout(orderTimer);
  const account = user;
  // Depois de uma alteração, só a leitura mais recente pode atualizar a conta.
  pendingSync?.abort();
  const request = new AbortController();
  pendingSync = request;
  // O canal do Worker espera 20 s. Reserve mais 5 s para a rede do cliente.
  const timeout = setTimeout(() => request.abort(), 25000);
  try {
    const data = await clientRequest('state', {}, request.signal);
    if (pendingSync !== request || user !== account) return;
    if (request.signal.aborted) throw Error('A consulta demorou demais. Atualize para conferir.');
    if (data.login !== account.login) {
      signedIn(null);
      feedback('A conta mudou em outra aba. Entre novamente.');
      return;
    }
    const confirmed = data.orders.some(order => order.paid && account.orders.some(prior => prior.id === order.id && !prior.paid));
    orderDelay = 15;
    user = data;
    setExpiry(data.sessionSeconds ?? 86400);
    // Evite remover o foco dos botões a cada consulta automática sem mudança.
    if (!automatic || data.expires !== account.expires || data.mpReady !== account.mpReady ||
        ['files','orders','shop'].some(key => JSON.stringify(data[key]) !== JSON.stringify(account[key]))) render();
    if (confirmed && orderFilter === 'open') setOrderFilter('all');
    if (confirmed) feedback('Pagamento confirmado. Consulte a validade do plano na visão geral.');
    return true;
  } catch (error) {
    if (pendingSync !== request || user !== account) return;
    if (error.status === 401) expireSession();
    else if (pendingPayment()) orderDelay = Math.min(120, orderDelay * 2);
    if (!automatic) throw error;
  } finally {
    clearTimeout(timeout);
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

function orderState(order) {
  if (order.review) return 'Em conferência';
  if (order.requested && !order.answered) return 'Cancelamento solicitado';
  if (order.closed) return 'Pedido encerrado';
  if (order.paid) return 'Pagamento confirmado';
  return 'Aguardando pagamento';
}

function openOrder(order) {
  return order.review || (order.requested && !order.answered) || (!order.paid && !order.closed);
}

function render() {
  displayOffer(user.shop);
  const active = isActive();
  const pending = user.orders.find(order => !order.paid && !order.closed);
  const attention = pending || user.orders.find(openOrder);
  byId('userName').textContent = user.login;
  byId('avatar').textContent = user.login.slice(0,2).toUpperCase();
  byId('welcome').textContent = 'Olá, ' + user.login;
  byId('planStatus').textContent = active ? 'Ativo' : 'Inativo';
  byId('planStatus').setAttribute('data-active',String(!!active));
  const days = Math.ceil((user.expires-Date.now()/1000)/86400);
  byId('planTitle').textContent = active ? (days === 1 ? 'Último dia' : days + ' dias restantes')
    : user.expires ? 'Plano vencido' : '7 dias de acesso';
  byId('expiry').textContent = user.expires ? (active ? 'Até ' : 'Venceu em ') + when(user.expires) :
    'Edite e salve seus scripts Python.';
  clearTimeout(expiryTimer);
  if (active) {
    const remaining = user.expires*1000-Date.now();
    expiryTimer = setTimeout(() => {
      if (user) {
        render();
        if (editing) updateSize();
      }
    },Math.max(1000,remaining % 86400000 + 500));
  }
  byId('pendingLink').hidden = !attention;
  byId('pendingText').textContent = attention ? orderState(attention) + ' · ' + money(attention.amount) : '';
  byId('buy').textContent = pending ? 'Acompanhar pedido' : active ? 'Renovar plano' : 'Ver plano';
  byId('planCost').textContent = pending ? '' : (user.shop.manual || user.shop.automatic) ?
    money(user.shop.price) + ' / 7 dias' : 'Vendas em pausa';
  byId('homeActions').hidden = byId('fileActions').hidden = !active;
  byId('inactiveHint').hidden = active;
  const used = user.files.reduce((total, file) => total + file.bytes, 0);
  byId('usedBytes').textContent = formatSize(used);
  byId('capacity').textContent = 'de ' + formatSize(user.quota);
  byId('fileCount').textContent = user.files.length + (user.files.length === 1 ? ' arquivo' : ' arquivos');
  byId('accountInfo').textContent = formatSize(Math.max(0,user.quota-used)) + ' livres';
  byId('usage').value = used / user.quota * 100;
  byId('usage').setAttribute('aria-valuetext',formatSize(used) + ' de ' + formatSize(user.quota) + ' usados');
  const recents = byId('recents');
  recents.replaceChildren();
  byId('emptyRecent').hidden = user.files.length > 0;
  byId('emptyHint').textContent = active ? 'Escolha Novo script ou importe um arquivo .py do seu dispositivo.'
    : 'Com o plano ativo, seus arquivos salvos ficam disponíveis aqui.';
  for (const file of [...user.files].sort(newest).slice(0,4)) {
    const button = actionButton('', () => editFile(file));
    button.setAttribute('aria-label','Abrir ' + file.name);
    button.append(fileIcon(), element('strong', file.name), element('small',formatSize(file.bytes)),
      element('small',when(file.updated)),element('span','›','chevron'));
    recents.append(button);
  }
  renderFiles();
  renderOrders();
}

function fileIcon() {
  const badge = element('span','.py','py-icon');
  badge.setAttribute('aria-hidden','true');
  return badge;
}

async function editFile(file) {
  const current = session;
  const data = await clientRequest('read', {id:file.id});
  if (current === session) openEditor(file.id, data.name, data.body, data.revision);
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
  const matches = user.files.filter(item => item.name.toLowerCase().includes(query));
  const sort = byId('sortFiles').value;
  matches.sort(sort === 'name' ? (a,b)=>a.name.localeCompare(b.name,'pt-BR',{numeric:true})
    : sort === 'size' ? (a,b)=>b.bytes-a.bytes || newest(a,b) : newest);
  const pages = Math.max(1,Math.ceil(matches.length/perPage));
  filePage = Math.min(Math.max(0,filePage),pages-1);
  const start = filePage*perPage;
  const count = matches.length;
  byId('fileResult').textContent = count ? (pages>1 ? (start+1) + '–' + Math.min(start+perPage,count) + ' de ' : '') +
    count + (count === 1 ? ' arquivo' : ' arquivos') : '';
  byId('pages').hidden = pages===1;
  byId('pageNo').textContent = (filePage+1) + ' de ' + pages;
  byId('previous').disabled = filePage===0;
  byId('next').disabled = filePage===pages-1;
  for (const file of matches.slice(start,start+perPage)) {
    const row = element('div', undefined, 'row');
    const info = element('div',undefined,'file-info');
    info.append(element('strong', file.name), element('small', formatSize(file.bytes) + ' · ' + when(file.updated)));
    const actions = element('div', undefined, 'actions');
    function add(label, handler) {
      const button = actionButton(label, handler);
      button.setAttribute('aria-label', label + ' ' + file.name);
      actions.append(button);
    }
    add('Editar', () => editFile(file));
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
    row.append(fileIcon(),info,actions);
    list.append(row);
  }
  if (!count) {
    const empty = element('div',undefined,'empty');
    empty.append(element('h3',query ? 'Nenhum arquivo encontrado' : 'Você ainda não salvou scripts'));
    if (query) empty.append(actionButton('Limpar busca', () => {
      byId('query').value = '';
      renderFiles();
      byId('query').focus();
    }));
    else empty.append(element('p',isActive() ? 'Crie um script ou importe um arquivo .py de até 128 KiB.' : 'Ative o plano para criar ou importar arquivos.'));
    list.append(empty);
  }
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
  if (byId('checkSave')) {
    byId('checkSave').hidden = true;
    byId('checkSave').disabled = false;
  }
  byId('editorForm').querySelector('.error').textContent = '';
  byId('editorTitle').textContent = id ? 'Editar script' : 'Novo script';
  updateSize();
  byId('editor').showModal();
}
function clearEditor() {
  editing?.controller?.abort();
  if (byId('checkSave')) byId('checkSave').hidden = true;
  editing = null;
  updateExitWarning();
  byId('editorForm').reset();
  byId('changes').textContent = '';
  byId('code').readOnly = byId('filename').readOnly = false;
  byId('size').textContent = '';
}
function warnAboutDraft(event) {
  if (!draft && !(byId('editor').open && hasChanges())) return;
  event.preventDefault();
  event.returnValue = true;
}
let exitWarning = false;
function updateExitWarning() {
  const needed = Boolean(draft || hasChanges());
  if (needed === exitWarning) return;
  exitWarning = needed;
  if (needed) window.addEventListener('beforeunload', warnAboutDraft);
  else window.removeEventListener('beforeunload', warnAboutDraft);
}
function updateSize() {
  updateExitWarning();
  const bytes = new Blob([byId('code').value]).size;
  byId('size').textContent = formatSize(bytes) + ' de 128 KiB';
  byId('changes').textContent = bytes>131072 ? 'Limite excedido' :
    editing?.uncertain ? 'Sem confirmação' : hasChanges() ? 'Alterações não salvas' : '';
  byId('editorHint').hidden = isActive();
  byId('saveFile').hidden = !isActive();
  byId('saveFile').disabled = !isActive() || !!editing?.saving;
}
byId('editor').addEventListener('cancel', event => {
  const changed = hasChanges();
  if (editing?.saving || (changed && !confirm('Descartar as alterações deste script?'))) event.preventDefault();
});
byId('editor').onclose = () => { if (!byId('editor').open) clearEditor(); };
// A resposta pode se perder depois do commit no SQLite. Só o usuário inicia outra escrita.
async function matchesDraft(editor, name, body, signal) {
  let id = editor.id;
  if (id == null) {
    const account = await clientRequest('state', {}, signal);
    if (signal.aborted || account.login !== user.login) throw Error();
    id = account.files.find(file => file.name === name)?.id;
    if (id == null) return false;
  }
  const file = await clientRequest('read', {id}, signal);
  return file.name === name && file.body === body;
}

async function submitEditor(event, verify) {
  event.preventDefault();
  const current = editing;
  if (!current || current.saving || !user || current.session !== session) return;
  const error = byId('editorForm').querySelector('.error');
  const check = byId('checkSave');
  const filename = byId('filename');
  const code = byId('code');
  const name = filename.value.trim();
  const body = code.value;
  error.textContent = '';
  if (!verify && !isActive()) {
    error.textContent = 'Baixe uma cópia ou ative o plano para salvar.';
    return;
  }
  if (!verify && new Blob([body]).size > 131072) {
    error.textContent = 'O script ultrapassa 128 KiB. Baixe uma cópia antes de reduzir o código.';
    return;
  }
  const controller = new AbortController();
  current.controller = controller;
  current.saving = filename.readOnly = code.readOnly = true;
  if (check) check.disabled = true;
  byId('saveFile').disabled = true;
  byId('changes').textContent = verify ? 'Conferindo…' : 'Salvando…';
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const matches = verify
      ? await matchesDraft(current, name, body, controller.signal)
      : await clientRequest('save', {id:current.id, revision:current.revision, name, body}, controller.signal);
    if (editing !== current || current.session !== session) return;
    if (controller.signal.aborted) throw Error();
    if ((verify && !matches) || code.value !== body || filename.value.trim() !== name) {
      error.textContent = 'Não encontramos uma cópia idêntica. Seu rascunho continua aberto. Baixe uma cópia antes de fechar.';
      return;
    }
  } catch (failure) {
    if (editing !== current || current.session !== session) return;
    const uncertain = !failure.status || failure.status >= 500 || failure.status === 408;
    if (uncertain && !verify) current.uncertain = true;
    if (check && (uncertain || failure.status === 409)) check.hidden = false;
    if (verify) {
      error.textContent = 'Não foi possível conferir. Baixe uma cópia e tente a conferência novamente quando a conexão voltar.';
    } else if (uncertain) {
      error.textContent = 'O servidor pode ter salvo o arquivo. Baixe uma cópia e confira antes de salvar de novo.';
    } else {
      error.textContent = failure.message;
    }
    if (check && !check.hidden) error.textContent += ' Se o nome e o código coincidirem, a conferência fechará o editor.';
    return;
  } finally {
    clearTimeout(timeout);
    current.controller = null;
    current.saving = false;
    if (editing === current) {
      filename.readOnly = code.readOnly = false;
      if (check) check.disabled = false;
      updateSize();
    }
  }
  byId('editor').close();
  await refreshFiles(verify ? 'Cópia idêntica confirmada no servidor.' : 'Arquivo salvo.');
}
byId('editorForm').onsubmit = event => submitEditor(event, false);
if (byId('checkSave')) byId('checkSave').onclick = event => submitEditor(event, true);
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
byId('quickNew').onclick = () => byId('new').click();
byId('quickImport').onclick = () => byId('upload').click();
byId('query').oninput = byId('sortFiles').onchange = () => { filePage = 0; renderFiles(); };
function changeFilePage(delta) {
  filePage += delta;
  renderFiles();
  focusPage();
}
byId('previous').onclick = () => changeFilePage(-1);
byId('next').onclick = () => changeFilePage(1);
byId('filename').oninput = updateSize;
byId('editorForm').onkeydown = event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    if (isActive() && !editing.saving) byId('editorForm').requestSubmit();
  }
};

async function openCheckout() {
  if (user.orders.some(order => !order.paid && !order.closed)) {
    setOrderFilter('all');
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
  updateMethod();
  const paused = !offer.automatic && !offer.manual;
  byId('consent').hidden = byId('place').hidden = paused;
  byId('accept').disabled = paused;
  if (paused) fields.append(element('p','Novas compras temporariamente indisponíveis.'));
  byId('checkout').showModal();
}
function updateMethod() {
  const method = byId('methods').querySelector('input:checked')?.value;
  byId('methodHint').textContent = method === 'automatic'
    ? 'Você vai pagar no site do Mercado Pago. Acompanhe a confirmação em Pedidos.'
    : method === 'manual' ? 'A chave Pix aparece em Pedidos. A conferência é manual e leva até um dia útil.' : '';
  byId('place').textContent = method === 'automatic' ? 'Ir ao Mercado Pago' : 'Gerar pedido Pix';
}

function goToCheckout(link) {
  if (typeof link !== 'string' || !/^https:\/\/(?:www|sandbox)\.mercadopago\.com\.br\//i.test(link) || /[\s\\]/.test(link)) {
    throw Error('Não foi possível abrir o Mercado Pago. Confira o pedido antes de tentar novamente.');
  }
  location.assign(link);
}

byId('methods').onchange = updateMethod;
byId('buy').onclick = handle(openCheckout);
byId('purchaseForm').onsubmit = handle(async () => {
  const current = session;
  const method = new FormData(byId('purchaseForm')).get('method');
  let message = 'Pedido recebido. Confira o valor e o titular antes de pagar.';
  try {
    const result = await clientRequest('buy', {
      revision:offer.revision, amount:offer.price,
      terms:termsVersion, accepted:byId('accept').checked, method
    });
    if (result.checkout) {
      if (byId('checkout').open) return goToCheckout(result.checkout);
      message = 'Pedido registrado. Continue o pagamento em Pedidos.';
    } else if (method === 'automatic') {
      message = 'Já existe um pedido. Confira a forma de pagamento antes de continuar.';
    }
  } catch (error) {
    if (current !== session || (error.status && error.status < 500 && error.status !== 408)) throw error;
    // O servidor pode ter registrado a compra antes da falha do provedor.
    // Consulte o estado sem repetir a criação do pedido.
    message = 'Não foi possível concluir a compra. Confira os pedidos em aberto antes de tentar de novo.';
  }
  byId('checkout').close();
  setOrderFilter('all');
  history.replaceState(null,'','#pedidos');
  selectPage();
  focusPage();
  try {
    if (await sync()) feedback(message);
  } catch (error) {
    if (current === session) feedback('Não foi possível consultar o pedido. Toque em Atualizar antes de tentar pagar novamente.');
  }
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
function setOrderFilter(value) {
  orderFilter = value;
  if (user) renderOrders();
}
for (const button of document.querySelectorAll('[data-filter]')) {
  button.onclick = () => setOrderFilter(button.dataset.filter);
}
byId('pendingLink').onclick = () => setOrderFilter('open');
function renderOrders() {
  const list = byId('orderList');
  list.replaceChildren();
  for (const button of document.querySelectorAll('[data-filter]')) {
    button.setAttribute('aria-pressed',String(button.dataset.filter === orderFilter));
  }
  const orders = user.orders.filter(order => orderFilter === 'all' ||
    (orderFilter === 'open' && openOrder(order)) || (orderFilter === 'paid' && order.paid) ||
    (orderFilter === 'closed' && order.closed));
  if (!orders.length) {
    const empty = element('div',undefined,'card empty');
    empty.append(element('h3',user.orders.length ? 'Nenhum pedido neste filtro' : 'Você ainda não tem pedidos'));
    if (user.orders.length) empty.append(actionButton('Ver todos',()=>setOrderFilter('all')));
    else {
      const link = element('a','Consultar plano','button');
      link.href = '#comprar';
      empty.append(link);
    }
    list.append(empty);
  }
  for (const order of orders) {
    const box = element('article', undefined, 'card order');
    const actions = element('div', undefined, 'actions');
    box.append(element('span', orderState(order), 'status-label ' + (openOrder(order) ? 'waiting' : order.paid ? 'success' : 'closed')),
      element('h2','Essencial · ' + money(order.amount)),
      element('p','Pedido ' + order.id + ' · ' + when(order.created) + (order.mp ? ' · Mercado Pago' : ' · Pix manual')));
    if (order.review) box.append(element('p','Pagamento em conferência. Aguarde o atendimento antes de pagar novamente.'));
    else if (order.paid) box.append(element('p','Pago em ' + when(order.paid)));
    else if (!order.closed && !order.requested && order.mp) {
      if (user.mpReady !== false) box.append(element('p','Já pagou? Esta página verifica a confirmação automaticamente. Aguarde antes de pagar de novo.'));
      if (user.mpReady === false) {
        box.append(element('p','O pagamento pelo Mercado Pago está em pausa. Seu pedido continua registrado.'));
      } else {
        actions.append(actionButton('Pagar no Mercado Pago', async () => {
          const link = (await clientRequest('buy', {id:order.id})).checkout;
          goToCheckout(link);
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
    } else if (!order.closed) {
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

// Hide the account before waiting for a network that may be unavailable.
// Retain only the account name in memory for a deliberate retry on this tab.
let logoutAccount = null;
async function finishLogout() {
  const retry = byId('retryLogout');
  if (!logoutAccount || user || byId('authGo').disabled) return;
  const status = byId('connectionStatus');
  const current = session;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  byId('authGo').disabled = true;
  retry.hidden = true;
  showAccess('logout','Encerrando sua sessão…');
  byId('authTitle').focus();
  try {
    await api('logout', {account:logoutAccount}, controller.signal);
    if (current !== session) return;
    logoutAccount = null;
    showAccess('ready','Você saiu da conta.');
  } catch (error) {
    if (current !== session) return;
    if (error.code === 'client_logout_local') {
      logoutAccount = null;
      showAccess('unavailable','Você saiu neste navegador. O servidor não confirmou a saída. Quando a conexão voltar, entre na mesma conta para invalidar a sessão anterior.');
    } else if (error.status === 401) {
      logoutAccount = null;
      showAccess('ready','Sessão expirada ou conta alterada em outra aba. Confira as outras abas antes de sair.');
    } else {
      status.textContent = 'A conta foi ocultada, mas a sessão pode continuar ativa. Tente sair de novo com internet ou apague os dados deste site no navegador antes de deixar o aparelho.';
      retry.hidden = false;
    }
  } finally {
    clearTimeout(timeout);
    byId('authGo').disabled = false;
  }
}

byId('account').onclick = handle(async () => {
  if (!user) return;
  logoutAccount = user.login;
  history.replaceState(null,'','#entrar');
  signedIn(null);
  byId('retrySession').hidden = true;
  sessionChannel?.postMessage('logout-started');
  await finishLogout();
});
byId('retryLogout').onclick = handle(finishLogout);
byId('toggle').onclick = () => location.hash = registering ? 'entrar' : 'cadastro';
byId('authForm').onsubmit = handle(async () => {
  if (user || sessionCheck || accessMode !== 'ready' || logoutAccount) {
    byId(logoutAccount ? 'retryLogout' : 'retrySession').focus();
    return;
  }
  const creating = registering;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  byId('connectionStatus').textContent = creating ? 'Criando sua conta…' : 'Entrando…';
  byId('toggle').disabled = true;
  let account;
  try {
    account = await api(creating ? 'register' : 'login', {
      login:byId('username').value, password:byId('password').value,
      ...(creating ? {accepted:byId('agree').checked, terms:termsVersion} : {})
    }, controller.signal);
    if (!account?.shop || controller.signal.aborted) throw Error();
  } catch (error) {
    byId('connectionStatus').textContent = '';
    if (error.status && error.status < 500 && error.status !== 408) throw error;
    // A lost response can mean the account was created. Never replay the POST.
    registrationUncertain = creating;
    showAccess('unavailable', creating
      ? 'Não foi possível confirmar o cadastro. Verifique a conexão e tente entrar antes de criar outra conta.'
      : 'Não foi possível confirmar a entrada. Verifique a conexão sem reenviar sua senha.');
    byId('retrySession').focus();
    return;
  } finally {
    clearTimeout(timeout);
    byId('toggle').disabled = false;
  }
  logoutAccount = null;
  byId('retryLogout').hidden = true;
  byId('connectionStatus').textContent = '';
  signedIn(account);
  focusPage();
  byId('retrySession').hidden = true;
  sessionChannel?.postMessage('session-ended');
});
if (sessionChannel) sessionChannel.onmessage = event => {
  if (sessionCheck) {
    sessionCheck.abort();
    sessionCheck = null;
    byId('retrySession').removeAttribute('aria-disabled');
    showAccess('unavailable','A sessão mudou em outra aba. Verifique a conexão para continuar.');
  }
  if (event.data === 'logout-started') {
    if (user) {
      signedIn(null);
      feedback('Saída solicitada em outra aba. Confira a confirmação naquela aba.');
    }
    return;
  }
  if (logoutAccount) {
    logoutAccount = null;
    byId('retryLogout').hidden = true;
    showAccess('ready','A sessão mudou em outra aba. Confira o acesso naquela aba.');
    session++;
  }
  expireSession();
};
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
  if (pendingSync) {
    byId('orderStatus').textContent = 'Consultando os pedidos. Aguarde a resposta.';
    return;
  }
  if (!pendingPayment()) return sync();
  try { await sync(); } catch (error) {
    // O aviso local já explica a nova tentativa e não desloca a página.
    if (!pendingPayment() || orderDelay === 15) throw error;
  }
});
function focusPage() {
  if (!user || ['checkout','editor','runner'].some(key => byId(key).open)) return;
  document.querySelector('#workspace section:not([hidden]) h1')?.focus({preventScroll:true});
  window.scrollTo?.({top:0,behavior:'instant'});
}
for (const link of document.querySelectorAll('a[href="#conteudo"]')) {
  link.onclick = event => {
    event.preventDefault();
    if (user) focusPage();
    else {
      byId(accessMode === 'ready' ? 'username' : 'authTitle').focus({preventScroll:true});
      window.scrollTo?.({top:0,behavior:'instant'});
    }
  };
}
window.addEventListener('hashchange', () => {
  feedback('');
  selectPage();
  focusPage();
});
async function checkSession(event) {
  if (user || sessionCheck || logoutAccount || byId('authGo').disabled) return;
  const retry = byId('retrySession');
  const status = byId('connectionStatus');
  const current = session;
  const controller = new AbortController();
  sessionCheck = controller;
  retry.setAttribute('aria-disabled','true');
  byId('authForm').querySelector('.error').textContent = '';
  showAccess('checking','Verificando a conexão com a Vereda…');
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const account = await api('state', {}, controller.signal);
    if (sessionCheck !== controller || current !== session) return;
    if (controller.signal.aborted || !account?.shop) throw Error();
    signedIn(account);
    status.textContent = '';
    retry.hidden = true;
    if (event) document.querySelector('#workspace section:not([hidden]) h1')?.focus();
  } catch (error) {
    if (sessionCheck !== controller || current !== session) return;
    if (error.status === 401 && !controller.signal.aborted) {
      if (registrationUncertain) {
        history.replaceState(null,'','#entrar');
        selectPage();
      }
      showAccess('ready', registrationUncertain
        ? 'Tente entrar com os dados do cadastro anterior. Se necessário, escolha Criar conta.'
        : event ? 'Conexão restabelecida.' : '');
      registrationUncertain = false;
      if (event) byId('username').focus();
      api('shop').then(shop => {
        if (current === session) displayOffer(shop);
      }).catch(() => {});
    } else {
      showAccess('unavailable', controller.signal.aborted || error.status === 504
        ? 'O servidor demorou a responder. Aguarde alguns segundos e tente novamente.'
        : error.status === 503
          ? 'Tente novamente em alguns minutos. Você pode verificar a conexão sem informar sua senha.'
          : 'Não foi possível consultar sua sessão. Confira a conexão e tente novamente.',
        controller.signal.aborted ? undefined : error.status);
    }
  } finally {
    clearTimeout(timeout);
    if (sessionCheck === controller) {
      sessionCheck = null;
      retry.removeAttribute('aria-disabled');
    }
  }
}

byId('retrySession').onclick = checkSession;
selectPage();
checkSession();
