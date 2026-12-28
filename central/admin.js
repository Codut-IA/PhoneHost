'use strict';
const sections = [...document.querySelectorAll('#sections a')];
const forms = [...document.querySelectorAll('[data-section]')];
const queues = {
  vendas: 'Confira o valor no extrato antes de confirmar um Pix. O Mercado Pago confirma o pagamento pelo webhook.',
  revisao: 'Verifique a transação no provedor. Concluir a conferência não faz um estorno nem altera o período já concedido.',
  atendimento: 'Confira a compra e providencie o estorno no banco ou no Mercado Pago, se aplicável. A resposta fica no pedido.',
  suporte: 'Confira a identidade antes de enviar dados. Não inclua senhas, códigos ou dados bancários.'
};
const labels = {
  price:'Preço por 7 dias', automatic:'Mercado Pago', manual:'Pix manual', pix:'Chave de vendas',
  recipient:'Titular de vendas', donations:'Publicar apoio', giftKey:'Chave de apoio',
  giftRecipient:'Titular de apoio', supplier:'Fornecedor', document:'CPF ou CNPJ',
  email:'E-mail', address:'Endereço', maintenance:'Manutenção diária', notice:'Aviso geral'
};
let generation = 0;
let serial = 0;
let sessionTimer;
let validUntil;
let current;
let tab;
let page = 1;
let pendingFilter = false;
let review;
let saving = false;

function setLogin(available) {
  byId('loginKey').disabled = !available;
  byId('login').querySelector('.primary').disabled = !available;
}

function clearReview() {
  review = null;
  byId('reviewForm').reset();
  byId('detail').textContent = '';
  byId('reviewForm').querySelector('.error').textContent = '';
}

function signOut() {
  generation++;
  serial++;
  current = null;
  clearTimeout(sessionTimer);
  byId('review').close();
  clearReview();
  byId('login').reset();
  byId('connection').textContent = '';
  for (const form of forms) {
    form.reset();
    delete form.dataset.dirty;
    delete form.dataset.revision;
  }
  byId('filters').reset();
  byId('items').replaceChildren();
  for (const id of ['mpStatus','result','page','published','schedule','giftStatus','price','methods',
                    'accounts','active','orders','pending','reviews','cancellations','tickets',
                    'launchState','salesCount','gross','autoSales','manualSales','weekSales']) {
    byId(id).textContent = '';
  }
  byId('panel').hidden = byId('logout').hidden = true;
  byId('access').hidden = false;
  setLogin(true);
}

function expire() {
  signOut();
  feedback('Sessão administrativa encerrada. Entre novamente.');
}

async function request(action, data = {}) {
  const attempt = generation;
  try {
    const result = await api('admin/' + action, {...data, compact:true},
      ['dashboard','queue'].includes(action) && typeof window.AbortSignal?.timeout === 'function'
        ? AbortSignal.timeout(12000) : undefined);
    if (attempt !== generation) throw Error('A sessão foi atualizada.');
    return result;
  } catch (error) {
    if (attempt === generation && current && error.status === 401) expire();
    throw error;
  }
}

function loadForm(form) {
  for (const input of form.elements) {
    if (!input.name) continue;
    const value = current.settings[input.name];
    if (input.type === 'checkbox') input.checked = value;
    else input.value = input.name === 'price' ? (value / 100).toFixed(2) : value;
  }
  form.dataset.revision = current.settings.revision;
  delete form.dataset.dirty;
}

function render(data, saved) {
  if (!data.offer || !data.counts || !Number.isFinite(data.sessionSeconds) || data.sessionSeconds <= 0) {
    signOut();
    throw Error('Confira a versão do servidor antes de continuar.');
  }
  const previous = current?.settings.revision;
  current = data;
  clearTimeout(sessionTimer);
  validUntil = Date.now() + data.sessionSeconds * 1000;
  sessionTimer = setTimeout(expire, data.sessionSeconds * 1000);
  byId('access').hidden = true;
  byId('panel').hidden = byId('logout').hidden = false;
  byId('login').reset();
  const link = data.link || {};
  const title = byId('linkTitle');
  title.textContent = ({online:'Site conectado', connecting:'Conectando ao site…',
    offline:'Aguardando reconexão', local:'Modo local'})[link.state] || 'Conexão com o site';
  title.closest('.site-status').classList.toggle('connected',link.state === 'online');
  byId('linkDetail').textContent = link.state === 'local' ? 'Para conectar ao site principal, inicie a opção 5 no Termux.'
    : link.last ? 'Última consulta pelo site em ' + when(link.last)
    : 'Aguardando a primeira consulta do site. Toque em Atualizar para conferir.';
  const offer = data.offer;
  const tasks = [];
  if (link.state !== 'online') tasks.push('Conecte o servidor ao site.');
  if (!['supplier','email','document','address'].every(k => offer[k]?.trim())) tasks.push('Complete os dados públicos do fornecedor.');
  if (data.testMode) tasks.push('Ambiente de teste. Não divulgue o checkout.');
  if (!offer.manual && !offer.automatic) tasks.push('Nenhuma forma de pagamento liberada no portal.');
  if (data.settings.automatic && !data.mpReady) tasks.push('Inicie o servidor com as credenciais do Mercado Pago.');
  byId('launchState').textContent = tasks.join(' ') || 'Configuração básica disponível. Teste cadastro, compra, confirmação e download no site público antes de divulgar.';
  const sales = data.sales;
  byId('sales').hidden = !sales;
  if (sales) {
    byId('gross').textContent = money(sales.gross) + ' brutos';
    byId('salesCount').textContent = 'Pedidos pagos · ' + sales.paid + '   /   Contas pagantes · ' + sales.buyers;
    byId('autoSales').textContent = money(sales.automatic);
    byId('manualSales').textContent = money(sales.gross - sales.automatic);
    byId('weekSales').textContent = money(sales.week);
  }
  for (const [id,value] of Object.entries(data.counts)) byId(id).textContent = value;
  byId('price').textContent = money(offer.price);
  byId('methods').textContent = [offer.manual && 'Pix manual',offer.automatic && 'Mercado Pago']
    .filter(Boolean).join(' · ') || 'Novas vendas em pausa';
  byId('giftStatus').textContent = offer.donation ? 'Doações disponíveis' : 'Doações em pausa';
  byId('published').textContent = offer.notice || 'Nenhum aviso publicado.';
  byId('schedule').textContent = offer.maintenance;
  byId('mpStatus').textContent = data.mpReady
    ? (data.testMode ? 'Ambiente de teste' : 'Produção') + ' · Credenciais configuradas. Confira o webhook antes de vender.'
    : 'Configure as credenciais e a URL pública no servidor antes de habilitar este meio.';
  for (const form of forms) {
    if (!form.dataset.dirty || saved === form.dataset.section) loadForm(form);
    else if (saved && Number(form.dataset.revision) === previous) {
      // O salvamento local mudou somente a outra seção.
      form.dataset.revision = data.settings.revision;
    }
  }
}

for (const a of sections) byId('mobileNav').add(new Option(a.textContent.trim(),a.hash));
byId('mobileNav').onchange = event => { location.hash = event.target.value; };

function selectPage(preferPending = false) {
  if (!current) return;
  serial++;
  const link = sections.find(a => a.hash === location.hash) || sections[0];
  tab = link.hash.slice(1);
  byId('mobileNav').value = link.hash;
  for (const a of sections) {
    if (a === link) a.setAttribute('aria-current','page');
    else a.removeAttribute('aria-current');
  }
  feedback('');
  byId('heading').textContent = link.textContent.trim();
  byId('overview').hidden = tab !== 'inicio';
  byId('settings').hidden = !forms.some(form => form.dataset.section === tab);
  for (const form of forms) form.hidden = form.dataset.section !== tab;
  byId('queue').hidden = !Object.hasOwn(queues,tab);
  byId('items').replaceChildren();
  byId('query').value = '';
  if (!byId('queue').hidden) {
    byId('hint').textContent = queues[tab];
    const options = byId('status');
    options.replaceChildren(new Option('Todas','all'));
    byId('statusLabel').hidden = tab === 'revisao';
    if (tab !== 'revisao') {
      options.add(new Option(tab === 'vendas' ? 'Aguardando pagamento' : 'Em aberto','pending'));
      if (tab === 'vendas') options.add(new Option('Pagos','paid'));
      options.add(tab === 'vendas' ? new Option('Encerrados','closed') : new Option('Respondidos','answered'));
      if (preferPending) options.value = 'pending';
    }
    loadQueue(1);
  }
  byId('heading').focus({preventScroll:true});
  window.scrollTo(0,0);
}

async function loadQueue(number) {
  const id = ++serial;
  const filter = {queue:tab, page:number, search:byId('query').value.trim(), status:byId('status').value};
  byId('result').textContent = 'Consultando…';
  byId('items').replaceChildren();
  byId('pages').hidden = true;
  try {
    const data = await request('queue',filter);
    if (id !== serial) return;
    page = data.page;
    for (const item of data.items) byId('items').append(entry(item));
    const start = (page - 1) * data.size + 1;
    byId('result').textContent = data.total
      ? start + ' a ' + (start + data.items.length - 1) + ' de ' + data.total
      : 'Nenhum registro encontrado.';
    byId('pages').hidden = data.total <= data.size;
    byId('previous').disabled = page === 1;
    byId('next').disabled = page * data.size >= data.total;
    byId('page').textContent = page + ' / ' + Math.ceil(data.total / data.size);
  } catch (error) {
    if (id === serial) byId('result').textContent = error.message + ' Use Buscar para tentar novamente.';
  }
}

function openReview(action, data, title, detail, label, submit) {
  clearReview();
  review = {action,data};
  byId('reviewTitle').textContent = title;
  byId('detail').textContent = detail;
  byId('replyLabel').hidden = byId('reply').disabled = !label;
  byId('replyLabel').querySelector('span').textContent = label || '';
  byId('reply').minLength = action === 'confirm' ? 6 : 1;
  byId('reply').maxLength = action === 'confirm' ? 128 : 500;
  byId('submitReview').textContent = submit;
  byId('review').showModal();
}

function entry(item) {
  const card = element('article',undefined,'card order');
  const title = tab === 'suporte' ? item.topic + ' · ' + item.login
    : item.login + ' · ' + money(item.amount) + ' · ' + (item.mp || item.payment ? 'Mercado Pago' : 'Pix manual');
  const detail = title + '\n' + item.id + ' · ' + when(tab === 'atendimento' ? item.requested : item.created);
  const actions = element('div',undefined,'actions');
  function button(action, name, note, label, submit) {
    const btn = actionButton(name, () => openReview(action,
      {id:item.id,payment:item.payment,reason:item.reason}, name, detail + '\n' + note, label, submit));
    btn.setAttribute('aria-label',name + ' · ' + item.login + ' · ' + item.id);
    actions.append(btn);
  }
  const status = item.paid ? 'Pago' : item.closed ? 'Encerrado' : 'Pendente';
  card.append(element('span',tab === 'vendas' ? status : tab === 'revisao' ? 'Conferir pagamento'
    : item.answered ? 'Respondido' : 'Em aberto','eyebrow'),
    element('h3',title), element('small',item.id + ' · ' + when(tab === 'atendimento' ? item.requested : item.created)));
  if (tab === 'vendas') {
    if (item.paid) card.append(element('p','Pago em ' + when(item.paid)));
    if (item.review) card.append(element('p','Pagamento em conferência.'));
    if (item.requested) card.append(element('p',item.answered ? 'Cancelamento respondido.' : 'Cancelamento solicitado.'));
    if (!item.paid && !item.closed && !item.review && !item.requested) {
      if (item.mp && !current.mpReady) card.append(element('p','Mercado Pago em pausa. O pedido continua registrado.'));
      else if (item.mp) button('checkout','Gerar ou consultar link','Use apenas para este pedido.',null,'Obter link');
      else button('confirm','Confirmar Pix','Confira o valor e o destinatário no extrato.',
        'Referência bancária única (6 a 128 caracteres)','Confirmar e ativar');
    }
  } else if (tab === 'revisao') {
    const note = item.reason + ' · Pagamento ' + item.payment;
    card.append(element('p',note));
    button('resolve','Concluir conferência', note + '\nConfirme somente após conciliar no provedor. Encerra o pedido se ainda não pago. Não faz estorno nem remove dias de acesso.',null,'Marcar como conferido');
  } else {
    const ticket = tab === 'suporte';
    const note = ticket ? item.message : item.paid ? 'Pago em ' + when(item.paid) : 'Sem pagamento confirmado.';
    card.append(element('p',note));
    if (item.answered) card.append(element('strong','Resposta de ' + when(item.answered)),element('p',item.response));
    else button(ticket ? 'respond' : 'answer','Responder',ticket ? note :
      note + '\nConfira o estorno e encerre o link de pagamento no provedor quando necessário. Ao responder, o pedido ainda não pago será encerrado.',
      'Resposta ao cliente (até 500 caracteres)','Enviar resposta');
  }
  card.append(actions);
  return card;
}

async function checkConnection() {
  const id = ++generation;
  setLogin(false);
  byId('retry').hidden = true;
  const status = byId('connection');
  status.classList.remove('offline');
  status.textContent = 'Verificando conexão…';
  try {
    render(await request('dashboard'));
    selectPage();
  } catch (error) {
    if (id !== generation) {
      if (!current) feedback(error.message);
      return;
    }
    if (error.status === 401 && error.code === 'admin_login_required') {
      status.textContent = 'Conexão disponível.';
      setLogin(true);
    } else {
      status.classList.add('offline');
      status.textContent = error.status === 401 || error.status === 404
        ? 'Versões incompatíveis. Atualize o servidor e recarregue o painel.'
        : 'Não foi possível consultar o servidor. ' + error.message;
      byId('retry').hidden = false;
    }
  }
}

byId('retry').onclick = handle(checkConnection);
byId('login').onsubmit = handle(async () => {
  const key = byId('loginKey').value.trim();
  byId('loginKey').value = '';
  render(await request('login',{key}));
  selectPage();
});
byId('logout').onclick = handle(async () => {
  try {
    await request('logout');
    feedback('Sessão encerrada.');
  } catch (error) {
    feedback('O painel foi fechado, mas a saída no servidor não foi confirmada. Feche o navegador e confira a sessão quando a conexão voltar.');
  } finally {
    signOut();
  }
});

for (const form of forms) {
  form.oninput = () => { form.dataset.dirty = '1'; };
  form.onsubmit = event => {
    event.preventDefault();
    const data = {revision:Number(form.dataset.revision), section:form.dataset.section};
    const lines = [];
    for (const input of form.elements) {
      const name = input.name;
      if (!name) continue;
      let value = input.type === 'checkbox' ? input.checked : input.value.trim();
      if (name === 'price') value = Math.round(Number(value)*100);
      data[name] = value;
      if (value === current.settings[name]) continue;
      const display = name === 'price' ? money(value) : typeof value === 'boolean' ? (value ? 'Sim' : 'Não') : value || '(remover)';
      lines.push(labels[name] + ' · ' + display);
    }
    if (data.revision !== current.settings.revision) {
      feedback('Esta seção está desatualizada. Descarte as edições e confira os valores salvos.');
      return;
    }
    if (!lines.length) return feedback('Nenhuma alteração para salvar.');
    openReview('save',data,'Revisar alterações',lines.join('\n') + '\n\nOs pedidos anteriores mantêm as condições originais.',null,'Salvar alterações');
  };
}

byId('undo').onclick = () => {
  loadForm(forms.find(form => form.dataset.section === tab));
  feedback('Valores restaurados. Use Atualizar para consultar a última versão.');
};
byId('review').oncancel = event => { if (saving) event.preventDefault(); };
byId('review').onclose = clearReview;
byId('reviewForm').onsubmit = handle(async () => {
  const {action,data} = review;
  const key = byId('reviewKey').value.trim();
  byId('reviewKey').value = '';
  const extra = {};
  if (action === 'confirm') extra.reference = byId('reply').value.trim();
  if (action === 'answer' || action === 'respond') extra.response = byId('reply').value;
  saving = true;
  let response;
  try {
    response = await request(action,{...data,...extra,key});
  } finally {
    saving = false;
  }
  byId('review').close();
  if (action === 'checkout') {
    const destination = new URL(response.checkout);
    if (destination.protocol !== 'https:' || destination.username || destination.password ||
        !['www.mercadopago.com.br','sandbox.mercadopago.com.br'].includes(destination.host)) {
      throw Error('O endereço do checkout não pôde ser confirmado.');
    }
    const link = element('a','Abrir checkout no Mercado Pago','button');
    link.href = destination.href;
    link.target = '_blank';
    link.rel = 'noopener';
    const copy = actionButton('Copiar link', async () => {
      await navigator.clipboard.writeText(destination.href);
      feedback('Link de pagamento copiado.');
    });
    const box = element('article',undefined,'card order');
    box.append(element('h3','Pedido ' + data.id),link,copy);
    byId('items').prepend(box);
    link.focus();
    return;
  }
  render(response,data.section);
  if (!byId('queue').hidden) await loadQueue(page);
  if (current) feedback(action === 'save' ? 'Alterações salvas. O portal usa os novos dados na próxima consulta.' : 'Registro atualizado.');
});

byId('refresh').onclick = handle(async () => {
  const snapshot = current;
  const data = await request('dashboard');
  if (snapshot !== current) return;
  render(data);
  if (!byId('queue').hidden) await loadQueue(page);
  if (current) feedback(forms.some(f => f.dataset.dirty) ? 'Dados atualizados. Edições locais preservadas.' : 'Dados atualizados.');
});
byId('filters').onsubmit = handle(() => loadQueue(1));
byId('status').onchange = () => loadQueue(1);
for (const [id,step] of [['previous',-1],['next',1]]) {
  byId(id).onclick = () => {
    loadQueue(page + step);
    byId('heading').focus();
  };
}
for (const link of document.querySelectorAll('[data-pending]')) {
  link.onclick = event => {
    pendingFilter = !(event.ctrlKey || event.metaKey || event.shiftKey);
  };
}
window.addEventListener('hashchange', () => {
  selectPage(pendingFilter);
  pendingFilter = false;
});
window.addEventListener('pagehide', signOut);
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) byId('loginKey').value = byId('reviewKey').value = '';
  else if (current && Date.now() >= validUntil) expire();
});
checkConnection();
