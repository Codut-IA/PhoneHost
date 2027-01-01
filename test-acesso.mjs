// node --test test-acesso.mjs — sem contas, dados ou servidores reais
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source = ['app','cliente'].map(name =>
  readFileSync(new URL('./central/'+name+'.js',import.meta.url),'utf8')).join('\n');
const tick = () => new Promise(resolve=>setImmediate(resolve));

function portal(hash='#entrar',search='') {
  const nodes = new Map(), requests = [], timers = new Map();
  function node(id) {
    if (!nodes.has(id)) nodes.set(id,{
      id,tagName:id==='authForm'?'FORM':'DIV',value:'',hidden:id==='retrySession',
      querySelector:selector=>node(selector.startsWith('button')?'authGo':selector),
      getClientRects:()=>[1],focus(){document.activeElement=this;},
      setAttribute(){},removeAttribute(){},addEventListener(){},scrollIntoView(){}
    });
    return nodes.get(id);
  }
  const document = {querySelector:node,getElementById:node,querySelectorAll:()=>[],addEventListener(){}};
  const location = new URL('https://vereda.test/cliente'+search+hash);
  vm.runInNewContext(source,{
    document,location,AbortController,URL,
    history:{replaceState(_a,_b,target){location.href=new URL(target,location).href;}},
    window:{addEventListener(){}},
    setTimeout(fn,ms){timers.set(fn,ms);return fn;},clearTimeout(fn){timers.delete(fn);},
    fetch(url,options){
      return new Promise((resolve,reject)=>{
        options.signal?.addEventListener('abort',()=>reject(Error('tempo esgotado')));
        requests.push({url,options,reply:(status,data={})=>resolve(Response.json(data,{status}))});
      });
    }
  });
  return {requests,node,location,document,timers,
    submit:()=>node('authForm').onsubmit({preventDefault(){},currentTarget:node('authForm')}),
    retry:()=>node('retrySession').onclick({})};
}

test('em verificação ou 503, login e cadastro bloqueados até a API responder',async()=>{
  for (const hash of ['#entrar','#cadastro','#comprar']) {
    const p=portal(hash);
    assert.equal(p.node('authFields').disabled,true);
    await p.submit();
    p.requests[0].reply(503);
    await tick();
    assert.equal(p.node('retrySession').hidden,false);
    await p.submit();
    const check=p.retry();
    await p.retry();
    await p.submit();
    assert.deepEqual(p.requests.map(r=>r.url),['/api/state','/api/state']);
    for (const request of p.requests) assert.equal(request.options.body,'{}');
    p.requests[1].reply(401);
    await check;
    assert.equal(p.location.hash,hash);
    assert.equal(p.node('authFields').disabled,false);
    assert.equal(p.document.activeElement,p.node('username'));
    assert.equal(p.requests[2].url,'/api/shop');
    assert.equal(p.requests[2].options.credentials,'omit');
    p.requests[2].reply(200,{price:500});
    assert.equal(p.timers.size,0);
  }
});

test('consulta expirada não gera novas chamadas sem ação do cliente',async()=>{
  const p=portal();
  const [[timeout,ms]]=p.timers;
  assert.equal(ms,12000);
  timeout();
  await tick();
  assert.equal(p.node('authFields').hidden,true);
  assert.equal(p.node('retrySession').hidden,false);
  assert.match(p.node('connectionStatus').textContent,/demorou/);
  assert.equal(p.requests.length,1);
  assert.equal(p.timers.size,0);
});

test('cadastro com resposta perdida volta para entrar sem repetir o cadastro',async()=>{
  const p=portal('#cadastro');
  p.requests[0].reply(401);
  await tick();
  p.requests[1].reply(200,{price:500});
  p.node('username').value='cliente_teste';
  p.node('password').value='senha_simulada';
  p.node('agree').checked=true;
  const send=p.submit();
  await p.submit();
  p.requests[2].reply(504);
  await send;
  assert.equal(p.node('password').value,'');
  assert.equal(p.node('agree').checked,false);
  assert.equal(p.document.activeElement,p.node('retrySession'));
  const check=p.retry();
  p.requests[3].reply(401);
  await check;
  assert.equal(p.location.hash,'#entrar');
  assert.equal(p.node('authAction').textContent,'Entrar');
  assert.equal(p.node('username').value,'cliente_teste');
  assert.deepEqual(p.requests.map(r=>r.url),['/api/state','/api/shop','/api/register','/api/state','/api/shop']);
  assert.equal(p.requests[3].options.body,'{}');
  p.requests[4].reply(200,{price:500});
});

test('senha incorreta mantém a correção disponível e não inicia reconexão',async()=>{
  const p=portal();
  p.requests[0].reply(401);
  await tick();
  p.requests[1].reply(200,{price:500});
  const send=p.submit();
  p.requests[2].reply(401,{error:'Usuário ou senha inválidos.'});
  await send;
  assert.equal(p.node('authFields').disabled,false);
  assert.equal(p.node('retrySession').hidden,true);
  assert.match(p.node('.error').textContent,/inválidos/);
  assert.equal(p.requests.length,3);
});

test('tempo limite ao entrar descarta senha e não tenta autenticar em segundo plano',async()=>{
  const p=portal();
  p.requests[0].reply(401);
  await tick();
  p.requests[1].reply(200,{price:500});
  p.node('password').value='senha_simulada';
  const send=p.submit();
  const [[timeout,ms]]=p.timers;
  assert.equal(ms,30000);
  timeout();
  await send;
  assert.equal(p.node('password').value,'');
  assert.equal(p.node('authFields').disabled,true);
  assert.equal(p.node('retrySession').hidden,false);
  assert.deepEqual(p.requests.map(r=>r.url),['/api/state','/api/shop','/api/login']);
  assert.equal(p.timers.size,0);
});

test('retorno do pagamento limpa o endereço sem confiar no resultado nem repetir a compra',async()=>{
  for (const [hash,query] of [
    ['#pedidos','?payment_id=123&status=approved&external_reference=vereda-teste'],
    ['#pedidos?collection_id=123&collection_status=pending',''],
    ['','?preference_id=teste&status=rejected'],
    ['#comprar','?payment_id=123&payment_id=456&status=approved'],
    ['#pedidos','']
  ]) {
    const p=portal(hash,query);
    assert.equal(p.location.href,'https://vereda.test/cliente#pedidos');
    assert.equal(p.requests[0].options.body,'{}');
    p.requests[0].reply(503);
    await tick();
    assert.equal(p.node("accessDemo").hidden,true);
    assert.match(p.node('orderAccessHint').textContent,/não pague novamente/i);
    assert.equal(p.node('authFields').disabled,true);
    const retry=p.retry();
    p.requests[1].reply(401);
    await retry;
    assert.match(p.node('orderAccessHint').textContent,/mesma conta/);
    assert.equal(p.document.activeElement,p.node('username'));
    assert.deepEqual(p.requests.map(r=>r.url),['/api/state','/api/state','/api/shop']);
    assert.ok(p.requests.every(r=>r.options.body==='{}'));
    p.requests[2].reply(200,{price:500});
  }
});

test('campanha sem dados de checkout preserva o acesso normal ao plano',async()=>{
  const p=portal('#comprar','?utm_source=site');
  p.requests[0].reply(503);
  await tick();
  assert.equal(p.location.href,'https://vereda.test/cliente?utm_source=site#comprar');
  assert.equal(p.node('orderAccessHint').textContent,'');
});

test('editor gratuito só aparece após 503 na consulta de acesso e some ao tentar de novo',async()=>{
  for (const hash of ['', '#entrar', '#cadastro', '#comprar']) {
    const p=portal(hash);
    assert.equal(p.node('accessDemo').hidden,true);
    p.requests[0].reply(503);
    await tick();
    assert.equal(p.node('accessDemo').hidden,false);
    assert.equal(p.node('authFields').disabled,true);
    assert.equal(p.requests.length,1);
    const retry=p.retry();
    assert.equal(p.node('accessDemo').hidden,true);
    p.requests[1].reply(401);
    await retry;
    assert.equal(p.node('accessDemo').hidden,true);
    assert.equal(p.document.activeElement,p.node('username'));
  }
});

test('editor não interfere em pedidos, suporte ou outras falhas de acesso',async()=>{
  for (const [hash,status] of [['#pedidos',503],['#suporte',503],['#entrar',504],['#entrar',403]]) {
    const p=portal(hash);
    p.requests[0].reply(status);
    await tick();
    assert.equal(p.node('accessDemo').hidden,true);
    assert.equal(p.node('accessHelp').hidden,false);
    assert.equal(p.requests.length,1);
  }
});
