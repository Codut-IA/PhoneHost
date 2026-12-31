'use strict';
const byId = id => document.getElementById(id);
const money = cents => (cents / 100).toLocaleString('pt-BR', {style:'currency', currency:'BRL'});
const when = seconds => new Date(seconds * 1000).toLocaleString('pt-BR', {timeZone:'America/Sao_Paulo'});

async function api(action, data = {}, signal) {
  let response;
  try {
    response = await fetch('/api/' + action, {
      method: 'POST', credentials: action === 'shop' ? 'omit' : 'same-origin', cache: 'no-store',
      headers: {'Content-Type':'application/json', 'X-PhoneHost':'client'},
      body: JSON.stringify(data), signal
    });
  } catch {
    throw Error('Confira a conexão e tente novamente.');
  }
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw Error('Serviço temporariamente indisponível. Tente novamente em instantes.');
  }
  const result = await response.json();
  if (!response.ok) {
    const error = Error(result.error || 'Falha na solicitação.');
    error.status = response.status;
    error.code = result.code;
    throw error;
  }
  return result;
}

function feedback(text) {
  const area = byId('feedback');
  if (!area) return;
  area.textContent = text;
  area.hidden = !text;
  if (text) area.scrollIntoView({block:'nearest'});
}

function handle(action) {
  return async event => {
    event.preventDefault();
    const target = event.currentTarget;
    const form = target.tagName === 'FORM';
    const button = form ? target.querySelector('button:not([type=button])') : target;
    if (button?.disabled) return;
    const error = form ? target.querySelector('.error') : null;
    if (error) error.textContent = '';
    if (button) button.disabled = true;
    try {
      await action(event);
    } catch (exception) {
      if (error && target.getClientRects().length) {
        error.textContent = exception.message;
      } else {
        feedback(exception.message);
      }
    } finally {
      if (button) button.disabled = false;
    }
  };
}

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function actionButton(label, action) {
  const button = element('button', label);
  button.type = 'button';
  button.onclick = handle(action);
  return button;
}

function sellerText(data) {
  return [data.supplier, data.document, data.address, data.email].filter(Boolean).join(' · ');
}

function displayOffer(shop) {
  document.querySelectorAll('[data-price]').forEach(node => {
    if (shop) node.textContent = money(shop.price);
  });
  document.querySelectorAll('[data-supplier]').forEach(node => {
    node.textContent = shop
      ? sellerText(shop) || 'Dados do fornecedor indisponíveis. Novas compras em pausa.'
      : 'Não foi possível consultar os dados do fornecedor.';
  });
  document.querySelectorAll('[data-sale]').forEach(node => {
    node.textContent = !shop || shop.manual || shop.automatic ? '' : 'Novas compras temporariamente indisponíveis.';
  });
  if (!shop) return;
  byId('notice').hidden = !shop.notice;
  byId('notice').textContent = shop.notice;
  document.querySelectorAll('[data-maintenance]').forEach(node => node.textContent = shop.maintenance);
}

// Only single, plain mailbox addresses can become links. No URI headers.
function contactLink(email) {
  const link = byId('contactEmail');
  link.hidden = true;
  link.removeAttribute('href');
  if (typeof email !== 'string' || email.length > 254 || email.includes('..') || email.includes('.@') ||
      !/^[A-Za-z0-9_+-][A-Za-z0-9._+-]{0,63}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/.test(email)) return false;
  link.href = 'mailto:' + email;
  link.hidden = false;
  return true;
}

async function backupContact(signal) {
  try {
    const response = await fetch('/api/contato', {
      credentials:'omit',cache:'no-store',redirect:'error',signal
    });
    if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
      return (await response.json())?.email;
    }
  } catch {
    // A local installation or older Worker may not provide this optional route.
  }
  return null;
}

function setupPublicOffer() {
  const retry = byId('offerRetry');
  const link = byId('offerLink');
  const status = byId('offerStatus');
  const period = byId('offerPeriod');
  const contact = !retry && byId('contactRetry');
  const details = contact && byId('contactStatus');
  let active;
  let backup;

  const lifetime = 5 * 60 * 1000;
  let expiryTimer;
  let expiresAt = 0;

  function expired() {
    const now = Date.now();
    return expiresAt && (now >= expiresAt || now < expiresAt - lifetime);
  }

  function clearPrice() {
    clearTimeout(expiryTimer);
    expiresAt = 0;
    link.hidden = period.hidden = true;
    document.querySelector('[data-price]').textContent = '7 dias';
  }

  function invalidateOffer() {
    if (!active && !expiresAt) return;
    const focused = document.activeElement === link;
    const pending = active;
    active = null;
    pending?.abort();
    clearPrice();
    retry.hidden = false;
    retry.removeAttribute('aria-disabled');
    status.textContent = 'Consulte novamente para conferir o preço e a disponibilidade.';
    if (focused && !document.hidden) retry.focus({preventScroll:true});
  }

  function clearContact() {
    contactLink(null);
    byId('contactHint').hidden = true;
  }

  async function refreshOffer() {
    if (active) return;
    const started = Date.now();
    const controller = new AbortController();
    active = controller;
    if (contact) {
      clearContact();
      contact.setAttribute('aria-disabled','true');
      details.textContent = 'Consultando dados do fornecedor…';
    }
    const timeout = setTimeout(() => controller.abort(), 12000);
    if (retry) {
      clearPrice();
      retry.setAttribute('aria-disabled', 'true');
      status.textContent = 'Consultando preço e disponibilidade…';
    }
    try {
      const shop = await api('shop', {}, controller.signal);
      if (active !== controller) return;
      const elapsed = Date.now() - started;
      if (controller.signal.aborted || (retry && (elapsed < 0 || elapsed >= 12000)) ||
          !Number.isSafeInteger(shop?.price) ||
          shop.price < 100 || shop.price > 999999 ||
          typeof shop.manual !== 'boolean' || typeof shop.automatic !== 'boolean' ||
          ((shop.manual || shop.automatic) && !['supplier','document','address','email'].every(
            field => typeof shop[field] === 'string' && shop[field].trim()))) {
        throw Error('Oferta inválida.');
      }
      displayOffer(shop);
      if (contact) {
        const usable = contactLink(shop.email);
        if (usable && document.activeElement === contact) byId('contactEmail').focus();
        contact.hidden = usable;
        byId('contactHint').hidden = usable;
        return;
      }
      if (!retry) return;
      expiresAt = Date.now() + lifetime;
      expiryTimer = setTimeout(invalidateOffer, lifetime);
      period.hidden = false;
      const available = shop.manual || shop.automatic;
      link.hidden = !available;
      if (available) {
        status.textContent = retry.hidden ? '' : 'Preço atualizado. Confira os detalhes antes de comprar.';
        if (document.activeElement === retry) link.focus();
      }
      retry.hidden = available;
    } catch {
      if (active !== controller) return;
      displayOffer(null);
      if (contact) {
        clearTimeout(timeout);
        const fallback = new AbortController();
        backup = fallback;
        const limit = setTimeout(() => fallback.abort(),4000);
        byId('contactHint').hidden = false;
        details.textContent = 'Serviço indisponível. Verificando o contato alternativo…';
        const email = await backupContact(fallback.signal);
        clearTimeout(limit);
        if (active !== controller) return;
        backup = null;
        details.textContent = !fallback.signal.aborted && contactLink(email)
          ? 'Durante a interrupção, escreva para ' + email
          : 'Não foi possível consultar os dados do fornecedor. Tente novamente em alguns minutos.';
        contact.hidden = false;
      }
      if (retry) {
        clearPrice();
        status.textContent = 'Não foi possível consultar o preço. Confira sua conexão e tente novamente.';
        retry.hidden = false;
      }
    } finally {
      clearTimeout(timeout);
      if (active === controller) {
        active = null;
        (retry || contact)?.removeAttribute('aria-disabled');
      }
    }
  }
  if (retry) {
    retry.onclick = refreshOffer;
    link.onclick = event => {
      if (expiresAt && !expired()) return;
      event.preventDefault();
      if (expiresAt) invalidateOffer();
    };
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && expired()) invalidateOffer();
    });
    window.addEventListener('pagehide', invalidateOffer);
    window.addEventListener('pageshow', event => {
      if (event.persisted) invalidateOffer();
    });
  }
  if (contact) {
    contact.onclick = refreshOffer;
    window.addEventListener('pagehide', () => {
      active?.abort();
      backup?.abort();
      active = backup = null;
      clearContact();
      contact.removeAttribute('aria-disabled');
      contact.hidden = false;
      details.textContent = 'Consulte novamente os dados do fornecedor.';
    });
  }
  refreshOffer();
}

const menu = byId('menu');
if (menu) {
  const nav = byId('mainNav');
  function toggleMenu(open) {
    menu.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('open', open);
  }
  menu.onclick = () => toggleMenu(!nav.classList.contains('open'));
  nav.onclick = () => toggleMenu(false);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && nav.classList.contains('open')) {
      toggleMenu(false);
      menu.focus();
    }
  });
}
for (const button of document.querySelectorAll('[data-close]')) {
  button.onclick = () => {
    const dialog = button.closest('dialog');
    if (dialog.dispatchEvent(new Event('cancel', {cancelable:true}))) dialog.close();
  };
}
if (byId('printTerms')) byId('printTerms').onclick = () => window.print();
if (byId('donate')) {
  if (!byId('workspace')) setupPublicOffer();
  const dialog = byId('donate');
  const status = byId('giftFeedback');
  const details = byId('giftDetails');
  const copy = byId('copyGift');
  let active;

  function resetGift() {
    active?.abort();
    active = null;
    details.hidden = true;
    copy.disabled = true;
    byId('giftRecipient').textContent = '';
    byId('giftKey').textContent = '';
    status.textContent = '';
  }

  dialog.addEventListener('close', () => {
    // O evento de fechamento pode chegar depois de uma nova abertura.
    if (!dialog.open) resetGift();
  });
  window.addEventListener('pagehide', () => {
    if (dialog.open) dialog.close();
    resetGift();
  });

  async function openGift() {
    if (dialog.open) return;
    resetGift();
    dialog.showModal();
    status.textContent = 'Consultando dados do Pix…';
    const controller = new AbortController();
    active = controller;
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const shop = await api('shop', {}, controller.signal);
      if (active !== controller || !dialog.open || controller.signal.aborted) return;
      const gift = shop?.donation;
      if (typeof gift?.key !== 'string' || !gift.key.trim() ||
          typeof gift.recipient !== 'string' || !gift.recipient.trim()) {
        status.textContent = 'Doações temporariamente indisponíveis.';
        return;
      }
      byId('giftRecipient').textContent = gift.recipient;
      byId('giftKey').textContent = gift.key;
      details.hidden = false;
      copy.disabled = false;
      status.textContent = 'Chave disponível. Confira o titular no banco antes de transferir.';
    } catch {
      if (active === controller && dialog.open) {
        status.textContent = 'Não foi possível consultar o Pix. Feche e abra novamente para tentar outra vez.';
      }
    } finally {
      clearTimeout(timer);
    }
  }
  for (const button of document.querySelectorAll('[data-donate]')) button.onclick = openGift;
  copy.onclick = async () => {
    const current = active;
    if (!current || !dialog.open || details.hidden || copy.disabled) return;
    copy.disabled = true;
    try {
      await navigator.clipboard.writeText(byId('giftKey').textContent);
      if (active === current && dialog.open) status.textContent = 'Chave Pix copiada.';
    } catch {
      if (active === current && dialog.open) status.textContent = 'Selecione a chave acima e copie manualmente.';
    } finally {
      if (active === current && dialog.open) copy.disabled = false;
    }
  };
}

// Editor público. Mantém os exemplos separados em memória e nunca avalia o texto.
function setupDemo() {
  const code = byId('labCode');
  const example = byId('labExample');
  const download = byId('labDownload');
  const message = byId('labMessage');
  const drafts = new Map([
    ['estudos', '# Minutos por semana\ndias = 5\nminutos = 25\n\ntotal = dias * minutos\nprint(total, "minutos")\n'],
    ['orcamento', '# Valores em reais\nreceita = 120\ncustos = 45\n\nsaldo = receita - custos\nprint("Saldo", saldo)\n'],
    ['lista', '# Tarefas para hoje\ntarefas = [\n    "Estudar Python",\n    "Revisar o projeto",\n]\nfor item in tarefas:\n    print(item)\n']
  ]);
  let key = 'estudos';
  const limit = 128 * 1024;
  const pending = new Set();
  const confirmed = new Map(drafts);
  const requested = new Map();
  const warning = byId('labPending');
  const acknowledge = byId('labConfirm');
  const next = byId('labNext');
  function warnOnExit(event) {
    event.preventDefault();
    event.returnValue = true;
  }
  function updatePending() {
    if (!warning || !acknowledge || !next) return;
    const wasPending = pending.size > 0;
    if (code.value && confirmed.get(key) !== code.value) pending.add(key);
    else pending.delete(key);
    if (!wasPending && pending.size) window.addEventListener('beforeunload', warnOnExit);
    if (wasPending && !pending.size) window.removeEventListener('beforeunload', warnOnExit);
    const text = pending.size ? 'Guarde antes de sair — ' +
      [...pending].map(id=>id+'.py').join(', ') + '.' : '';
    if (warning.textContent !== text) warning.textContent = text;
    acknowledge.hidden = !pending.has(key) || requested.get(key) !== code.value;
    next.hidden = ![...pending].some(id=>id!==key);
  }
  if (acknowledge) acknowledge.onclick = () => {
    // O clique em baixar não comprova que o navegador gravou o arquivo.
    if (requested.get(key) !== code.value || !pending.has(key)) return;
    confirmed.set(key,code.value);
    requested.delete(key);
    message.textContent = 'Você confirmou a cópia de ' + key + '.py.';
    updatePending();
    (next.hidden ? download : next).focus?.();
  };
  if (next) next.onclick = () => {
    const ids = [...pending];
    const id = ids[(ids.indexOf(key)+1) % ids.length];
    if (!id || id === key) return;
    example.value = id;
    example.onchange();
    code.focus?.();
  };
  function count() {
    updatePending();
    const value = code.value;
    // Se o comprimento já excede o limite, evite alocar outro buffer grande.
    const bytes = value.length > limit ? null : new Blob([value]).size;
    byId('labSize').textContent = bytes === null ? 'Acima de 128 KiB' :
      bytes.toLocaleString('pt-BR') + ' B / 128 KiB';
    download.disabled = !bytes || bytes > limit;
    message.textContent = bytes === null || bytes > limit ?
      'Reduza o arquivo para até 128 KiB antes de baixar.' : '';
  }
  // O maxlength nativo pode cortar a colagem sem aviso. Valide a edição
  // inteira em UTF-8 e deixe o navegador aplicar e desfazer colagens válidas.
  code.onpaste = event => {
    if (!event.clipboardData) return;
    const text = event.clipboardData.getData('text/plain');
    if (!text) return;
    const value = code.value;
    const start = code.selectionStart;
    const end = code.selectionEnd;
    const kept = value.length - (end - start);
    if (kept <= limit && text.length <= 2 * (limit - kept)) {
      const insert = text.replace(/\r\n?/g,'\n');
      if (kept + insert.length <= limit) {
        const result = value.slice(0,start) + insert + value.slice(end);
        if (new Blob([result]).size <= limit) return;
      }
    }
    event.preventDefault();
    message.textContent = 'Texto não colado. O arquivo passaria de 128 KiB. Cole um trecho menor. O download mantém o conteúdo anterior.';
  };
  function show() {
    if (!drafts.has(example.value)) return;
    key = example.value;
    byId('labFile').textContent = key + '.py';
    code.value = drafts.get(key);
    count();
  }
  example.value = key;
  code.disabled = example.disabled = false;
  show();
  code.oninput = () => {
    requested.delete(key);
    count();
  };
  example.onchange = () => {
    updatePending();
    drafts.set(key,code.value);
    show();
  };
  download.onclick = () => {
    count();
    if (download.disabled) return;
    const url = URL.createObjectURL(new Blob([code.value], {type:'text/plain;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = key + '.py';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    if (pending.has(key)) requested.set(key,code.value);
    updatePending();
    message.textContent = 'Download solicitado. Confira ' + link.download + ' nos downloads do navegador.';
  };
}
if (byId('labCode')?.tagName === 'TEXTAREA') setupDemo();
