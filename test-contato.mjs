import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import worker from './worker.mjs';

const source = readFileSync(new URL('./central/app.js',import.meta.url),'utf8');
const tick = ()=>new Promise(resolve=>setImmediate(resolve));
const contact = 'suporte+site@vereda.example';
const invalid = [null,'','x@example.test?bcc=a@site.test','a@example.test\r\nCc:destino',
  'mailto:a@site.test','a%0Ab@site.test','a,b@site.test','a..b@site.test','a@x..test',
  '<b>email</b>@site.test','a@-site.test','1'.repeat(65)+'@site.test'];
const request = (method='GET')=>new Request('https://vereda.example/api/contato',{method});

test('contato público não depende de chave, cookie, banco ou canal com o aparelho',async()=>{
  const result=await worker.fetch(request(),{
    get VEREDA_LINK(){throw Error('não consultar o conector');},
    VEREDA_SUPPORT_EMAIL:contact,VEREDA_LINK_KEY:'privada',MP_ACCESS_TOKEN:'privado'
  });
  assert.equal(result.status,200);
  assert.equal(result.headers.get('cache-control'),'no-store');
  assert.equal(result.headers.get('set-cookie'),null);
  assert.equal(result.headers.get('x-robots-tag'),'noindex');
  assert.deepEqual(await result.json(),{email:contact});
  assert.equal((await worker.fetch(request('POST'),{})).status,405);
  for (const value of [...invalid,undefined]) {
    assert.deepEqual(await (await worker.fetch(request(),{VEREDA_SUPPORT_EMAIL:value})).json(),{email:null});
  }
});

function page() {
  const nodes=new Map(),calls=[],events={},timers=new Map();
  function node(id) {
    if (['workspace','menu','offerRetry','offerLink','offerStatus','offerPeriod'].includes(id)) return null;
    if (!nodes.has(id)) nodes.set(id,{
      hidden:true,addEventListener(){},setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},
      focus(){document.activeElement=this;}
    });
    return nodes.get(id);
  }
  const document={getElementById:node,querySelectorAll:s=>s==='[data-supplier]'?[node('contactStatus')]:[]};
  vm.runInNewContext(source,{
    document,AbortController,window:{addEventListener(k,fn){(events[k]??=[]).push(fn);}},
    setTimeout(fn,ms){timers.set(fn,ms);return fn;},clearTimeout(fn){timers.delete(fn);},
    fetch(url,options) {
      return new Promise(resolve=>calls.push({url,options,reply:(data,status=200)=>resolve(Response.json(data,{status}))}));
    }
  });
  return {node,calls,document,timers,leave:()=>events.pagehide.forEach(fn=>fn())};
}

const shop = {email:'principal@vereda.example',price:500,manual:false,automatic:false,
  supplier:'Loja exemplo',address:'Endereço fictício',document:'Teste',maintenance:'Diária'};

test('dados disponíveis com vendas pausadas usam apenas uma leitura do portal',async()=>{
  const p=page();
  p.calls[0].reply(shop);
  await tick();
  assert.equal(p.node('contactEmail').href,'mailto:'+shop.email);
  assert.equal(p.node('contactHint').hidden,true);
  assert.equal(p.node('contactRetry').hidden,true);
  assert.equal(p.calls.length,1);
});

test('503, contato alternativo e dois toques consultam o portal só uma vez a cada rodada',async()=>{
  const p=page();
  p.calls[0].reply({},503);
  await tick();
  p.calls[1].reply({email:contact});
  await tick();
  const button=p.node('contactRetry');
  assert.equal(p.node('contactEmail').href,'mailto:'+contact);
  assert.equal(button.hidden,false);
  button.focus();
  const retry=button.onclick();
  await button.onclick();
  assert.equal(p.node('contactEmail').href,undefined);
  assert.deepEqual(p.calls.map(r=>r.url),['/api/shop','/api/contato','/api/shop']);
  for(const {url,options} of p.calls) {
    assert.equal(options.credentials,'omit');
    assert.equal(options.cache,'no-store');
    assert.equal(options.body,url==='/api/shop'?'{}':undefined);
  }
  p.calls[2].reply(shop);
  await retry;
  assert.equal(p.document.activeElement,p.node('contactEmail'));
  assert.equal(p.node('contactEmail').href,'mailto:'+shop.email);
  assert.equal(button.hidden,true);
  assert.equal(p.timers.size,0);
});

test('e-mail inválido ou ausente não cria link e mantém ajuda para encontrar o contrato',async()=>{
  for (const email of invalid) {
    const p=page();
    p.calls[0].reply({},503);
    await tick();
    p.calls[1].reply({email});
    await tick();
    assert.equal(p.node('contactEmail').href,undefined);
    assert.equal(p.node('contactHint').hidden,false);
    assert.equal(p.node('contactRetry').hidden,false);
  }
});

test('saída e tempo limite descartam uma resposta tardia',async()=>{
  for(const leave of [true,false]){
    const p=page();
    p.calls[0].reply({},504);
    await tick();
    if (leave) p.leave();
    else {
      const [[timeout,ms]]=p.timers;
      assert.equal(ms,4000);
      timeout();
    }
    assert.equal(p.calls[1].options.signal.aborted,true);
    p.calls[1].reply({email:contact});
    await tick();
    assert.equal(p.node('contactEmail').href,undefined);
    assert.equal(p.timers.size,0);
    assert.equal(p.calls.length,2);
  }
});
