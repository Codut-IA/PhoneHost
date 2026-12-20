import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';

const source = readFileSync(new URL('./central/app.js',import.meta.url),'utf8');
const gift = key => Response.json({donation:{key,recipient:'Titular '+key}});

function setup() {
  const nodes = {}, calls = [], copied = [], events = {}, buttons = [{},{}];
  const node = id => nodes[id] ??= {
    addEventListener(name,fn){events[name]=fn;},
    showModal(){this.open=true;},
    close(){this.open=false; events.close();}
  };
  let timeout;
  vm.runInNewContext(source,{
    document:{addEventListener(){},getElementById:node,querySelectorAll:s=>s==='[data-donate]' ? buttons : []},
    window:{addEventListener(name,fn){events[name]=fn;}},
    navigator:{clipboard:{writeText:key=>copied.push(key)}},
    AbortController, setTimeout(fn,ms){assert.equal(ms,12000); timeout=fn;},clearTimeout(){},
    fetch(url,options){
      return new Promise((resolve,reject)=>calls.push({url,options,resolve,reject}));
    }
  });
  return {buttons,calls,copied,events,node,abort:()=>timeout()};
}

test('resposta antiga não substitui o Pix após reabrir por outro botão',async()=>{
  const {buttons,calls,copied,events,node} = setup();
  const old = buttons[0].onclick();
  node('donate').close();
  assert.ok(calls[0].options.signal.aborted);
  const latest = buttons[1].onclick();
  events.close();
  calls[1].resolve(gift('atual'));
  await latest;
  calls[0].resolve(gift('antiga'));
  await old;
  assert.equal(node('giftRecipient').textContent,'Titular atual');
  await node('copyGift').onclick();
  assert.deepEqual(copied,['atual']);
  events.pagehide();
  assert.equal(node('giftKey').textContent,'');
  assert.equal(node('giftRecipient').textContent,'');
  assert.equal(node('copyGift').disabled,true);
  assert.deepEqual(calls.map(c=>[c.url,c.options.body]),[['/api/shop','{}'],['/api/shop','{}']]);
});

test('desativação, resposta incompleta e falha não permitem copiar dados antigos',async()=>{
  for (const response of [Response.json({}),Response.json({donation:{key:'x'}}),Response.json({},{status:503})]) {
    const {buttons,calls,copied,node} = setup();
    const first = buttons[0].onclick();
    calls[0].resolve(gift('anterior'));
    await first;
    node('donate').close();
    const next = buttons[0].onclick();
    calls[1].resolve(response);
    await next;
    await node('copyGift').onclick();
    assert.equal(node('giftDetails').hidden,true);
    assert.equal(node('giftKey').textContent,'');
    assert.deepEqual(copied,[]);
  }
});

test('tempo esgotado não dispara nova consulta',async()=>{
  const {buttons,calls,node,abort} = setup();
  const loading = buttons[0].onclick();
  calls[0].options.signal.addEventListener('abort',()=>calls[0].reject(Error()));
  abort();
  await loading;
  assert.equal(calls.length,1);
  assert.match(node('giftFeedback').textContent,/Feche/);
  assert.equal(node('copyGift').disabled,true);
});
