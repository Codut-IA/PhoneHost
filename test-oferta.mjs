import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source = readFileSync(new URL('./central/app.js', import.meta.url), 'utf8');
const offer = {price:635,manual:true,automatic:false,supplier:'Teste',document:'00000000000',
  address:'Endereço de teste',email:'loja@example.test'};
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup() {
  const calls = [], nodes = new Map();
  let now=0;
  const timers=new Map(),events=new Map();
  function listen(type,fn) {
    if (!events.has(type)) events.set(type,[]);
    events.get(type).push(fn);
  }
  function emit(type,event={}) {
    for(const fn of events.get(type)||[]) fn(event);
  }
  function fire(ms) {
    for(const [fn,delay] of [...timers]) if(delay===ms){timers.delete(fn);fn();}
  }
  function node(id) {
    if (!nodes.has(id)) nodes.set(id,{hidden:true,addEventListener(){},setAttribute(){},
      removeAttribute(){},focus(){document.activeElement=this;}});
    return nodes.get(id);
  }
  const document = {
    getElementById:id=>['workspace','menu','printTerms'].includes(id) ? null : node(id),
    addEventListener:listen, querySelector:node,
    querySelectorAll:selector=>selector==='[data-sale]' ? [node('offerStatus')]
      : selector==='[data-price]' ? [node(selector)] : []
  };
  vm.runInNewContext(source,{document,window:{addEventListener:listen},AbortController,Date:{now:()=>now},
    setTimeout(fn,delay){timers.set(fn,delay);return fn;},clearTimeout(fn){timers.delete(fn);},
    fetch(url,options){
      return new Promise((resolve,reject)=>{
        calls.push({url,options,resolve});
        options.signal.addEventListener('abort',()=>reject(Error()));
      });
    }
  });
  return {calls,node,document,emit,timers,advance:ms=>{now+=ms;},fire,timeout:()=>fire(12000)};
}

test('falha seguida de dois toques consulta uma vez sem cookies nem compra',async()=>{
  const {node,calls,document} = setup();
  calls[0].resolve(Response.json({},{status:503}));
  await tick();
  const retry = node('offerRetry');
  assert.equal(retry.hidden,false);
  assert.equal(node('offerLink').hidden,true);
  retry.focus();
  const pending = retry.onclick();
  await retry.onclick();
  assert.equal(calls.length,2);
  for (const {url,options} of calls) {
    assert.equal(url,'/api/shop');
    assert.equal(options.credentials,'omit');
    assert.equal(options.body,'{}');
  }
  calls[1].resolve(Response.json(offer));
  await pending;
  assert.match(node('[data-price]').textContent,/6,35/);
  assert.equal(document.activeElement,node('offerLink'));
  assert.equal(node('offerLink').hidden,false);
  assert.equal(retry.hidden,true);
});

test('distingue pausa, resposta inválida e tempo esgotado',async()=>{
  for (const data of [{...offer,manual:false},{...offer,price:0},{...offer,email:''},null]) {
    const {calls,node,timeout} = setup();
    if (data) calls[0].resolve(Response.json(data));
    else timeout();
    await tick();
    assert.equal(node('offerLink').hidden,true);
    assert.equal(node('offerRetry').hidden,false);
    assert.equal(calls.length,1);
    assert.match(node('offerStatus').textContent,data?.manual===false ? /indisponíveis/ : /consultar o preço/);
  }
});

test('oferta vence sem consultar o servidor e preserva o foco na próxima ação',async()=>{
  const p=setup();
  p.calls[0].resolve(Response.json(offer));
  await tick();
  const link=p.node('offerLink'),retry=p.node('offerRetry');
  link.focus();
  p.advance(300000);
  p.fire(300000);
  assert.equal(link.hidden,true);
  assert.equal(p.node('[data-price]').textContent,'7 dias');
  assert.equal(p.document.activeElement,retry);
  assert.equal(p.calls.length,1);
  assert.equal(p.timers.size,0);
  const refresh=retry.onclick();
  await retry.onclick();
  assert.equal(p.calls.length,2);
  p.calls[1].resolve(Response.json({...offer,price:875}));
  await refresh;
  assert.match(p.node('[data-price]').textContent,/8,75/);
  assert.equal(p.document.activeElement,link);
});

test('restauração do histórico descarta a consulta antiga e não repete requisições',async()=>{
  const p=setup();
  p.emit('pagehide',{persisted:true});
  p.emit('pageshow',{persisted:true});
  await tick();
  assert.equal(p.calls[0].options.signal.aborted,true);
  assert.equal(p.calls.length,1);
  assert.equal(p.node('offerRetry').hidden,false);
  const retry=p.node('offerRetry').onclick();
  p.calls[1].resolve(Response.json(offer));
  await retry;
  p.emit('pagehide',{persisted:true});
  p.emit('pageshow',{persisted:true});
  assert.equal(p.node('offerLink').hidden,true);
  assert.equal(p.timers.size,0);
  assert.equal(p.calls.length,2);
});

test('aba suspensa e clique após o prazo não usam o preço vencido mesmo com timer atrasado',async()=>{
  for(const viaClick of [false,true]){
    const p=setup();
    p.calls[0].resolve(Response.json(offer));
    await tick();
    p.advance(299999);
    p.emit('visibilitychange');
    assert.equal(p.node('offerLink').hidden,false);
    p.advance(1);
    if(viaClick) {
      let prevented=false;
      p.node('offerLink').onclick({preventDefault(){prevented=true;}});
      assert.equal(prevented,true);
    } else p.emit('visibilitychange');
    assert.equal(p.node('offerLink').hidden,true);
    const refresh=p.node('offerRetry').onclick();
    p.calls[1].resolve(Response.json({},{status:503}));
    await refresh;
    assert.equal(p.node('offerLink').hidden,true);
    assert.equal(p.timers.size,0);
  }
});

test('resposta após suspensão não renova o preço se o prazo da consulta acabou',async()=>{
  const p=setup();
  p.advance(12000);
  p.calls[0].resolve(Response.json(offer));
  await tick();
  assert.equal(p.node('offerLink').hidden,true);
  assert.equal(p.node('offerRetry').hidden,false);
  assert.equal(p.timers.size,0);
});
