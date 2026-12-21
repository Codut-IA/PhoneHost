import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker, {VeredaLink} from './worker.mjs';

const local = 'https://vereda.example';
const key = 'K'.repeat(43);
const env = {VEREDA_LINK_KEY:key,PHONEHOST_UPSTREAM:'https://old.example',VEREDA_LINK:{
  idFromName:name=>name, get:()=>({fetch:async()=>{throw Error('indisponível');}})
}};
function api(path,payload={},cookie='') {
  return new Request(local+'/api/'+path, {method:'POST', headers:{
    Origin:local,'X-PhoneHost':'client','Content-Type':'application/json',Cookie:cookie
  },body: JSON.stringify(payload)});
}

test('sem reconexão pelo túnel antigo e sem administração pública', async t=>{
  const fetcher=t.mock.method(globalThis,'fetch',()=>{throw Error('não usar');});
  for (const config of [env, {...env,VEREDA_LINK_KEY:''}, {...env,VEREDA_LINK_KEY:undefined}]) {
    assert.equal((await worker.fetch(api('admin/login'),config)).status,403);
    assert.equal((await worker.fetch(api('state'),config)).status,503);
  }
  assert.equal(fetcher.mock.callCount(),0);
  assert.equal((await worker.fetch(api('state',{x:'a'.repeat(16385)}),env)).status,413);
});

test('somente cookie de cliente e campos da operação atravessam o canal', async()=>{
  const token='a'.repeat(43);
  const endpoints=[];
  const cfg={...env,VEREDA_LINK:{idFromName:x=>x,get:()=>({fetch:async (_,opts)=>{
    endpoints.push(JSON.parse(opts.body));
    return Response.json({}, {headers:{'set-cookie':'ph_client='+token}});
  }})}};
  const res=await worker.fetch(api('login',{login:'x'},'vereda_admin=segredo; ph_client='+token),cfg);
  assert.match(res.headers.get('Set-Cookie'),/HttpOnly; SameSite=Strict; Secure/);
  assert.deepEqual(endpoints[0],{action:'login',cookie:'ph_client='+token,body:'{"login":"x"}',source:'unknown'});
  const req=api('mp-webhook?data.id=21',{},'ph_client='+token);
  req.headers.set('x-signature','mock');
  req.headers.set('x-request-id','teste');
  await worker.fetch(req,cfg);
  assert.deepEqual(endpoints[1],{action:'mp-webhook',payment:'21',signature:'mock',requestId:'teste'});
});

test('respostas correspondem à solicitação e ao socket, queda não repete a compra',async()=>{
  const sent=[];
  const socket={readyState:1,send:msg=>sent.push(JSON.parse(msg))};
  const link=new VeredaLink({getWebSockets:()=>[socket]});
  const operation = action => link.fetch(new Request('https://internal/operation',{method:'POST',body:JSON.stringify({action})}));
  const a=operation('buy'), b=operation('state');
  await new Promise(resolve=>setImmediate(resolve));
  const reply=JSON.stringify({id:sent[1].id,body:'{}',status:200});
  link.webSocketMessage({},reply);
  assert.equal(link.pending.size,2);
  link.webSocketMessage(socket,reply);
  assert.equal((await b).status,200);
  link.disconnect(socket);
  assert.equal((await a).status,503);
  assert.equal(link.pending.size,0);
  assert.equal(sent.length,2);
});
