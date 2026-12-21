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
  let timer;
  function node(id) {
    if (!nodes.has(id)) nodes.set(id,{hidden:true,addEventListener(){},setAttribute(){},
      removeAttribute(){},focus(){document.activeElement=this;}});
    return nodes.get(id);
  }
  const document = {
    getElementById:id=>['workspace','menu','printTerms'].includes(id) ? null : node(id),
    querySelector:node,
    querySelectorAll:selector=>selector==='[data-sale]' ? [node('offerStatus')]
      : selector==='[data-price]' ? [node(selector)] : []
  };
  vm.runInNewContext(source,{document,window:{addEventListener(){}},AbortController,
    setTimeout(fn,delay){assert.equal(delay,12000); timer=fn;},clearTimeout(){timer=null;},
    fetch(url,options){
      return new Promise((resolve,reject)=>{
        calls.push({url,options,resolve});
        options.signal.addEventListener('abort',()=>reject(Error()));
      });
    }
  });
  return {calls,node,document,timeout:()=>timer()};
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
