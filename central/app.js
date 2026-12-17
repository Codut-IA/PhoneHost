'use strict';
const byId = id => document.getElementById(id);
const money = cents => (cents / 100).toLocaleString('pt-BR', {style:'currency', currency:'BRL'});
const when = seconds => new Date(seconds * 1000).toLocaleString('pt-BR', {timeZone:'America/Sao_Paulo'});

async function api(action, data = {}, signal) {
  let response;
  try {
    response = await fetch('/api/' + action, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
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
    node.textContent = shop && sellerText(shop) || 'Dados do fornecedor indisponíveis. Novas compras em pausa.';
  });
  document.querySelectorAll('[data-sale]').forEach(node => {
    node.textContent = shop?.manual || shop?.automatic ? '' : 'Novas compras temporariamente indisponíveis.';
  });
  if (!shop) return;
  byId('notice').hidden = !shop.notice;
  byId('notice').textContent = shop.notice;
  document.querySelectorAll('[data-maintenance]').forEach(node => node.textContent = shop.maintenance);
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
  if (!byId('workspace')) api('shop').then(displayOffer).catch(() => displayOffer(null));
  const giftStatus = byId('giftFeedback');
  for (const button of document.querySelectorAll('[data-donate]')) {
    button.onclick = handle(async () => {
      byId('giftDetails').hidden = true;
      giftStatus.textContent = 'Consultando dados do Pix…';
      byId('donate').showModal();
      const shop = await api('shop').catch(() => null);
      const gift = shop?.donation;
      if (!gift) {
        giftStatus.textContent = 'Doações temporariamente indisponíveis.';
        return;
      }
      byId('giftRecipient').textContent = gift.recipient;
      byId('giftKey').textContent = gift.key;
      byId('giftDetails').hidden = false;
      giftStatus.textContent = '';
    });
  }
  byId('copyGift').onclick = async () => {
    try {
      await navigator.clipboard.writeText(byId('giftKey').textContent);
      giftStatus.textContent = 'Chave Pix copiada.';
    } catch {
      giftStatus.textContent = 'Selecione a chave acima e copie manualmente.';
    }
  };
}
