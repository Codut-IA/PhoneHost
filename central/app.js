const byId = id => document.getElementById(id);
const guides = [...document.querySelectorAll('details')];
function validAddress(value) {
  try {
    const url = new URL(value);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash) return '';
    return url.protocol === 'https:' || (local && url.protocol === 'http:') ? url.href : '';
  } catch { return ''; }
}
let saved = '';
try { saved = validAddress(localStorage.getItem('phonehost-url')); } catch {}
function refresh() {
  const page = ['guias','conexao'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'inicio';
  document.querySelectorAll('main section').forEach(section => section.hidden = section.id !== page);
  document.querySelectorAll('nav a').forEach(link => {
    if (link.hash === '#' + page) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  });
  byId('visit').hidden = !saved;
  if (saved) byId('visit').href = saved;
  window.scrollTo(0,0);
}
byId('address').value = saved;
byId('openPanel').onclick = () => saved ? window.open(saved,'_blank','noopener,noreferrer') : location.hash = 'conexao';
document.querySelector('[data-go]').onclick = () => location.hash = 'conexao';
document.querySelectorAll('[data-guide]').forEach(button => button.onclick = () => {
  guides.forEach((guide,index) => guide.open = index === Number(button.dataset.guide));
  location.hash = 'guias';
});
byId('local').onclick = () => { byId('address').value = 'http://127.0.0.1:8787'; byId('msg').textContent = 'Clique em Salvar endereço para usar o painel deste aparelho.'; };
document.querySelector('form').onsubmit = event => {
  event.preventDefault();
  const value = validAddress(byId('address').value.trim());
  if (!value) { byId('msg').textContent = 'Use HTTPS ou o endereço local, sem credenciais ou parâmetros na URL.'; return; }
  saved = value;
  try { localStorage.setItem('phonehost-url', value); byId('msg').textContent = 'Endereço salvo neste navegador.'; }
  catch { byId('msg').textContent = 'Endereço disponível apenas nesta sessão.'; }
  refresh();
};
window.addEventListener('hashchange',refresh);
refresh();
