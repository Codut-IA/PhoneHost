// node --test test-pedidos.mjs · relógio, DOM e rede simulados
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source = ['app','cliente'].map(name => readFileSync(new URL('./central/'+name+'.js',import.meta.url),'utf8')).join('\n');
const tick = () => new Promise(resolve => setImmediate(resolve));
const pending = {id:'pedido',mp:'pedido',amount:500,created:1};
const account = order => ({login:'teste',shop:{price:500},files:[],orders:[order],quota:100,expires:0});

async function start(order = pending) {
  const nodes = new Map(), timers = new Map(), events = {}, requests = [];
  const node = id => {
    if (!nodes.has(id)) nodes.set(id,{
      id, textContent:'', value:'', reset(){}, close(){}, setAttribute(){}, removeAttribute(){},
      addEventListener(){}, scrollIntoView(){}, focus(){}, replaceChildren(){}, append(){},
      querySelector:node, getClientRects:()=>[1]
    });
    return nodes.get(id);
  };
  const document = {getElementById:node,querySelectorAll:()=>[],querySelector:node,createElement:node,
    addEventListener(name,fn){events[name]=fn;}};
  const location = {hash:'#pedidos'};
  const context = vm.createContext({document,location,AbortController,
    history:{replaceState(_state,_title,hash){location.hash=hash;}},
    window:{addEventListener(name,fn){events[name]=fn;}},
    fetch(url,options) {
      return new Promise((resolve,reject) => {
        options.signal?.addEventListener('abort',()=>reject(options.signal.reason),{once:true});
        requests.push({url,options,
        reply:(status,data={})=>resolve(Response.json(data,{status}))});
      });
    },
    setTimeout(fn,ms){timers.set(fn,ms);return fn;},
    clearTimeout(fn){timers.delete(fn);}
  });
  vm.runInContext(source,context);
  requests.shift().reply(200,account(order));
  await tick();
  const polls = () => [...timers].filter(([,ms])=>ms<=120000);
  function fire() {
    const [[fn]] = polls();
    timers.delete(fn);
    fn();
  }
  return {node,events,requests,document,location,fire,delays:()=>polls().map(([,ms])=>ms/1000)};
}

test('dez minutos com 503, sem sobreposição nem repetição de compras', async () => {
  const p = await start();
  let elapsed = 0;
  for (const delay of [15,30,60,120,120,120,120]) {
    assert.deepEqual(p.delays(),[delay]);
    elapsed += delay;
    p.fire();
    assert.deepEqual(p.delays(),[25]);
    const request = p.requests.at(-1);
    assert.equal(request.url,'/api/state');
    assert.deepEqual(JSON.parse(request.options.body),{account:'teste'});
    request.reply(503);
    await tick();
    assert.match(p.node('orderStatus').textContent,/Atualizar/);
  }
  assert.equal(p.requests.length,7);
  assert.ok(elapsed <= 600 && elapsed + p.delays()[0] > 600);
  assert.equal(p.node('feedback').textContent,'');
});

test('aba oculta, recuperação manual e fim da consulta após pagamento', async () => {
  const p = await start();
  p.fire();
  p.requests[0].reply(503);
  await tick();
  p.document.hidden = true;
  p.events.visibilitychange();
  assert.deepEqual(p.delays(),[]);
  p.document.hidden = false;
  p.events.visibilitychange();
  assert.deepEqual(p.delays(),[30]);
  const button = p.node('refresh');
  const click = button.onclick({preventDefault(){},currentTarget:button});
  assert.deepEqual(p.delays(),[25]);
  p.requests[1].reply(200,account(pending));
  await click;
  assert.equal(p.node('orderStatus').textContent,'');
  assert.deepEqual(p.delays(),[15]);
  p.fire();
  p.requests[2].reply(200,account({...pending,paid:1}));
  await tick();
  assert.deepEqual(p.delays(),[]);
  assert.match(p.node('feedback').textContent,/Pagamento confirmado/);
});

test('Pix manual, revisão, cancelamento, encerramento e saída da seção',async () => {
  for (const change of [{mp:null},{review:true},{requested:1},{closed:1}]) {
    assert.deepEqual((await start({...pending,...change})).delays(),[]);
  }
  const p = await start();
  p.location.hash = '#inicio';
  p.events.hashchange();
  assert.deepEqual(p.delays(),[]);
  p.location.hash = '#pedidos';
  p.events.hashchange();
  p.fire();
  p.requests[0].reply(401);
  await tick();
  assert.deepEqual(p.delays(),[]);
  assert.equal(p.node('workspace').hidden,true);
});

test('visão geral aponta a pendência, prioriza revisão e remove o aviso ao confirmar',async () => {
  const p = await start();
  assert.equal(p.node('pendingLink').hidden,false);
  assert.match(p.node('pendingText').textContent,/Aguardando pagamento/);
  assert.equal(p.node('buy').textContent,'Acompanhar pedido');
  p.fire();
  p.requests[0].reply(200,account({...pending,paid:1}));
  await tick();
  assert.equal(p.node('pendingLink').hidden,true);
  assert.equal(p.node('pendingText').textContent,'');
  for (const [change,pattern] of [[{review:true,paid:1},/Em conferência/],
    [{requested:1,paid:2},/Cancelamento solicitado/]]) {
    const review = await start({...pending,...change});
    assert.match(review.node('pendingText').textContent,pattern);
    assert.equal(review.node('pendingLink').hidden,false);
  }
});

test('as ações de criação aparecem após a ativação do plano',async () => {
  const p = await start();
  assert.equal(p.node('fileActions').hidden,true);
  assert.equal(p.node('homeActions').hidden,true);
  p.fire();
  p.requests[0].reply(200,{...account({...pending,paid:1}),expires:Math.floor(Date.now()/1000)+604800});
  await tick();
  assert.equal(p.node('planStatus').textContent,'Ativo');
  assert.equal(p.node('fileActions').hidden,false);
  assert.equal(p.node('homeActions').hidden,false);
  assert.equal(p.node('buy').textContent,'Renovar plano');
});

test('sair oculta a conta e suspende a consulta de pagamentos antes da resposta',async()=>{
  const p=await start();
  const button=p.node('account');
  const done=button.onclick({preventDefault(){},currentTarget:button});
  assert.equal(p.node('workspace').hidden,true);
  assert.equal(p.node('identityBar').hidden,true);
  assert.equal(p.node('authGo').disabled,true);
  assert.deepEqual(p.delays(),[30]);
  assert.equal(p.requests[0].url,'/api/logout');
  assert.deepEqual(JSON.parse(p.requests[0].options.body),{account:'teste'});
  p.requests[0].reply(503,{code:'client_logout_local'});
  await done;
  assert.match(p.node('connectionStatus').textContent,/servidor não confirmou/);
  assert.equal(p.node('retryLogout').hidden,true);
  assert.equal(p.node('authGo').disabled,false);
  assert.deepEqual(p.delays(),[]);
  assert.equal(p.requests.length,1);
});

test('sem confirmação do navegador, a saída só é reenviada por ação explícita',async()=>{
  const p=await start();
  const click=id=>p.node(id).onclick({preventDefault(){},currentTarget:p.node(id)});
  const first=click('account');
  p.requests[0].reply(503);
  await first;
  assert.equal(p.node('retryLogout').hidden,false);
  assert.match(p.node('connectionStatus').textContent,/pode continuar ativa/);
  assert.equal(p.requests.length,1);
  const retry=click('retryLogout');
  await click('retryLogout');
  assert.equal(p.requests.length,2);
  p.requests[1].reply(200);
  await retry;
  assert.equal(p.node('connectionStatus').textContent,'Você saiu da conta.');
  assert.ok(p.requests.every(r=>r.url==='/api/logout'));
});

test('rede travada e toque durante consulta não duplicam a leitura nem o pagamento',async()=>{
  const p = await start();
  p.fire();
  const button = p.node('refresh');
  const tap = () => button.onclick({preventDefault(){},currentTarget:button});
  const click = tap();
  assert.equal(p.requests.length,1);
  assert.match(p.node('orderStatus').textContent,/Consultando/);
  assert.deepEqual(p.delays(),[25]);
  p.fire();
  await click;
  await tick();
  assert.equal(p.requests[0].options.signal.aborted,true);
  assert.deepEqual(p.delays(),[30]);
  assert.match(p.node('orderStatus').textContent,/não pague novamente/i);
  p.requests[0].reply(200,account({...pending,paid:1}));
  await tick();
  assert.equal(p.node('pendingLink').hidden,false);
  const retry = tap();
  p.requests[1].reply(200,account({...pending,paid:1}));
  await retry;
  assert.deepEqual(p.delays(),[]);
  assert.equal(p.node('pendingLink').hidden,true);
  assert.ok(p.requests.every(r=>r.url==='/api/state'));
});

test('tempo limite em segundo plano aguarda a aba voltar e sair cancela a leitura',async()=>{
  const p = await start();
  p.fire();
  p.document.hidden = true;
  p.events.visibilitychange();
  p.fire();
  await tick();
  assert.deepEqual(p.delays(),[]);
  p.document.hidden = false;
  p.events.visibilitychange();
  assert.deepEqual(p.delays(),[30]);
  p.fire();
  const button = p.node('account');
  const done = button.onclick({preventDefault(){},currentTarget:button});
  assert.equal(p.requests[1].options.signal.aborted,true);
  p.requests[2].reply(200);
  await done;
  assert.deepEqual(p.delays(),[]);
  assert.equal(p.node('workspace').hidden,true);
});
