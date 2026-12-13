'use strict';
const el=id=>document.getElementById(id);
let user=null, backend=false, registering=false, editing=null, afterLogin=null;
const currency='R$ 5,00';
const date=seconds=>new Date(seconds*1000).toLocaleString('pt-BR');
function show(id){const d=el(id);const err=d.querySelector('.error');if(err)err.textContent='';if(!d.open)d.showModal();}
function message(text){el('notice').textContent=text;el('notice').hidden=!text;}
function error(text){const target=document.querySelector('dialog[open] .error');if(target)target.textContent=text;else message(text);}
function safe(fn){return async event=>{const button=event?.currentTarget; const lock=button?.tagName==='BUTTON';if(lock)button.disabled=true;try{await fn(event);}catch(e){error(e.message);}finally{if(lock)button.disabled=false;}};}
async function api(action,data={}){
 const res=await fetch('/api/'+action,{method:'POST',headers:{'Content-Type':'application/json','X-PhoneHost':'client'},credentials:'same-origin',body:JSON.stringify(data)});
 if(!res.headers.get('content-type')?.includes('application/json'))throw Error('Serviço do cliente indisponível.');
 const out=await res.json();if(!res.ok){const e=Error(out.error||'Falha na solicitação.');e.status=res.status;throw e;}return out;
}
function node(tag,text,cls){const n=document.createElement(tag);if(text!==undefined)n.textContent=text;if(cls)n.className=cls;return n;}
function btn(label,action){const b=node('button',label);b.onclick=safe(action);return b;}
function change(){const page=['arquivos','pedidos'].includes(location.hash.slice(1))?location.hash.slice(1):'inicio';['inicio','arquivos','pedidos'].forEach(k=>el(k).hidden=k!==page);document.querySelectorAll('nav a').forEach(a=>{if(a.hash==='#'+page)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});}
let connecting;
function connect() {
 if (!connecting) {
   connecting = api('state').then(data => { user=data; backend=true; })
     .catch(e => { if(e.status!==401) throw e; user=null; backend=true; })
     .finally(() => { connecting=null; });
 }
 return connecting;
}
async function need(fn) {
 if (!backend) {
   if (location.protocol==='file:') { show('gateway'); return; }
   try { await connect(); }
   catch(e) { message('Falha ao conectar ao servidor. '+e.message+' Tente novamente em Entrar.'); return; }
   message(''); render();
 }
 if (!user) { afterLogin=fn; setAuth(false); show('auth'); return; }
 return fn();
}
function setAuth(value){registering=value;el('authTitle').textContent=value?'Criar conta':'Entrar na conta';el('authGo').textContent=value?'Criar conta':'Entrar';el('password').minLength=value?12:1;el('password').autocomplete=value?'new-password':'current-password';el('toggle').textContent=value?'Já tenho uma conta':'Criar uma conta';el('auth').querySelector('.error').textContent='';}
let pendingSync;
async function sync(){
 const account=user;
 if(!account) return;
 const request=api('state');
 pendingSync=request;
 try{
   const state=await request;
   if(pendingSync===request && user===account){
     user=state;
     render();
   }
 }finally{
   if(pendingSync===request) pendingSync=null;
 }
}
function openEditor(id,name,body,revision){
 const filename=el('filename'), code=el('code');
 filename.value=name;
 code.value=body;
 editing={id,revision,initialName:filename.value,initialBody:code.value,saving:false};
 show('editor');
}
function canCloseEditor(){
 if(editing.saving) return false;
 const changed=el('filename').value!==editing.initialName || el('code').value!==editing.initialBody;
 return !changed || confirm('Descartar as alterações deste script?');
}
el('editor').addEventListener('cancel',event=>{
 if(!canCloseEditor()) event.preventDefault();
});
function formatSize(bytes){
 if(bytes<1024) return bytes.toLocaleString('pt-BR')+(bytes===1?' byte':' bytes');
 const mib=bytes>=1048576;
 return (bytes/(mib?1048576:1024)).toLocaleString('pt-BR',{maximumFractionDigits:2})+(mib?' MiB':' KiB');
}
function render(){
 el('account').textContent=user?'Sair · '+user.login:'Entrar';el('usage').hidden=!user;
 const used=user?.files.reduce((n,f)=>n+f.bytes,0)||0;
 if(user){
   const active=user.expires>Date.now()/1000;
   el('planStatus').textContent=active?'Plano Básico ativo':'Plano inativo';
   const storage=formatSize(used)+' de '+formatSize(user.quota)+' usados';
   el('accountInfo').textContent=(user.expires?'Validade: '+date(user.expires)+'. ':'')+storage+'.';
   const bar=el('usage');
   bar.value=used/user.quota*100;
   bar.setAttribute('aria-label','Armazenamento de scripts');
   bar.setAttribute('aria-valuetext',storage);
 }
 else{el('planStatus').textContent='Acesso do cliente';el('accountInfo').textContent='Entre para consultar a validade do plano e o espaço utilizado.';}
 const files=el('fileList');files.replaceChildren();
 if(!user?.files.length)files.append(node('p',user?'Você ainda não salvou scripts.':'Entre para ver seus arquivos.','empty'));
 for(const f of user?.files||[]){const row=node('div',undefined,'row'),info=node('div');info.append(node('strong',f.name),node('small',f.bytes+' bytes · '+date(f.updated)));const actions=node('div',undefined,'actions');
 function fileButton(label, action){
   const button=btn(label,action);
   button.setAttribute('aria-label',label+' '+f.name);
   return button;
 }
 actions.append(fileButton('Editar',async()=>{const file=await api('read',{id:f.id});openEditor(f.id,file.name,file.body,file.revision);}),fileButton('Baixar',async()=>{const file=await api('read',{id:f.id});const url=URL.createObjectURL(new Blob([file.body],{type:'text/plain;charset=utf-8'}));const a=node('a');a.href=url;a.download=file.name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}),fileButton('Excluir',async()=>{if(!confirm('Excluir '+f.name+'?'))return;await api('delete',{id:f.id,revision:f.revision});await sync();}));row.append(info,actions);files.append(row);}
 const orders=el('orderList');orders.replaceChildren();if(!user?.orders.length)orders.append(node('p',user?'Nenhum pedido registrado.':'Entre para consultar seus pedidos.','empty'));
 for(const o of user?.orders||[]){const box=node('article',undefined,'order');box.append(node('div',o.paid?'PAGO':'AGUARDANDO CONFIRMAÇÃO','kicker'),node('h2','Plano Básico · '+currency),node('p','Pedido '+o.id+' · '+date(o.created)));if(o.paid)box.append(node('p','Pagamento confirmado em '+date(o.paid)+'.'));else if(o.mp){
   box.append(node('p','Conclua o pagamento no Mercado Pago. A liberação ocorre após a confirmação.'));
   box.append(btn('Pagar no Mercado Pago',async()=>{const link=o.checkout||(await api('buy')).checkout;if(link)location.assign(link);}));
 }else{if(user.pix)box.append(node('p','Confira o recebedor '+user.recipient+' no aplicativo do banco. Informe o número do pedido ao responsável para identificar a transferência.'),node('strong','Chave Pix '),node('code',user.pix));else box.append(node('p','Dados Pix indisponíveis. Consulte o responsável antes de transferir.'));const actions=node('div',undefined,'actions');if(user.pix)actions.append(btn('Copiar chave',async()=>{await navigator.clipboard.writeText(user.pix);message('Chave Pix copiada.');}));actions.append(btn('Cancelar pedido',async()=>{if(!confirm('Cancelar este pedido? Prossiga apenas se ainda não pagou.'))return;await api('cancel',{id:o.id});await sync();}));box.append(actions);}orders.append(box);}
}
document.querySelectorAll('[data-close]').forEach(button=>button.onclick=()=>{
 const dialog=button.closest('dialog');
 if(dialog.id!=='editor' || canCloseEditor()) dialog.close();
});
el('start').onclick=()=>{el('buy').focus();el('plan').scrollIntoView({block:'center'});};
el('account').onclick=safe(async()=>{if(!user){need(()=>{});return;}await api('logout');user=null;render();message('Você saiu da conta.');});
el('toggle').onclick=()=>setAuth(!registering);
el('authForm').onsubmit=safe(async e=>{e.preventDefault();user=await api(registering?'register':'login',{login:el('username').value,password:el('password').value});el('password').value='';el('auth').close();render();if(afterLogin){const next=afterLogin;afterLogin=null;await next();}});
el('gatewayForm').onsubmit=safe(e=>{e.preventDefault();const u=new URL(el('origin').value);if(u.username||u.password||u.search||u.hash||!(u.protocol==='https:'||(u.protocol==='http:'&&['localhost','127.0.0.1'].includes(u.hostname))))throw Error('Use HTTPS ou o endereço local do Termux.');location.assign(u.origin+'/cliente.html'+location.hash);});
el('buy').onclick=safe(()=>need(()=>{if(user.orders.some(o=>!o.paid)){location.hash='pedidos';return;}el('checkout').querySelector('p').textContent=user.automatic?'Plano Básico por sete dias. Total de R$ 5,00. Você será redirecionado ao Mercado Pago. A confirmação libera o acesso automaticamente.':'Plano Básico por sete dias. Total de R$ 5,00. O Pix deste pedido será confirmado pelo responsável.';show('checkout');}));
el('place').onclick=safe(async()=>{const result=await api('buy');if(result.checkout){location.assign(result.checkout);return;}el('checkout').close();await sync();location.hash='pedidos';});
el('refresh').onclick=safe(()=>need(()=>sync()));
el('myFiles').onclick=()=>need(()=>{location.hash='arquivos';});
el('new').onclick=()=>need(()=>openEditor(null,'main.py','',null));
el('upload').onclick=()=>need(()=>el('pick').click());
el('pick').onchange=safe(async()=>{const f=el('pick').files[0];el('pick').value='';if(!f)return;if(f.size>131072||!f.name.toLowerCase().endsWith('.py'))throw Error('Escolha um .py de até 128 KiB.');openEditor(null,f.name,new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer()),null);});
el('editorForm').onsubmit=safe(async event=>{
 event.preventDefault();
 if(editing.saving) return;
 const filename=el('filename'), code=el('code');
 editing.saving=true;
 filename.readOnly=code.readOnly=true;
 try{
   await api('save',{id:editing.id,revision:editing.revision,name:filename.value.trim(),body:code.value});
 }finally{
   editing.saving=false;
   filename.readOnly=code.readOnly=false;
 }
 el('editor').close();
 await sync();
 message('Arquivo salvo.');
});
window.addEventListener('hashchange',change);
(async()=>{
 change(); render();
 if(location.protocol==='file:') return;
 try { await connect(); } catch(e) { message('Falha ao conectar ao servidor. '+e.message); }
 render();
})();


setInterval(()=>{if(user && !pendingSync && !document.hidden && location.hash==='#pedidos' && user.orders.some(o=>o.mp&&!o.paid))sync().catch(()=>{});},15000);
