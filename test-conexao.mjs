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
  const socket={readyState:1,deserializeAttachment:()=>null,send:msg=>sent.push(JSON.parse(msg))};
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

// O relógio é controlado chamando o mesmo callback usado pelo limite de 20 s.
function channel() {
  const sent = [];
  const socket = {
    readyState:1, attachment:null,
    serializeAttachment(value) { this.attachment = structuredClone(value); },
    deserializeAttachment() { return structuredClone(this.attachment); },
    send(raw) { sent.push(JSON.parse(raw)); },
    close(code) { this.readyState = 2; this.code = code; }
  };
  const ctx = {getWebSockets:()=>[socket]};
  let link = new VeredaLink(ctx);
  async function send(action) {
    const response = link.fetch(new Request('https://internal/operation',{
      method:'POST',body:JSON.stringify({action})
    }));
    await new Promise(resolve=>setImmediate(resolve));
    const {id} = sent.at(-1);
    return {
      response,
      async timeout() {
        link.timeout(id);
        const result = await response;
        assert.equal(result.status,504);
        assert.equal(result.headers.get('Cache-Control'),'no-store');
        return (await result.json()).error;
      },
      reply() { link.webSocketMessage(socket,JSON.stringify({id,status:200,body:'{}'})); }
    };
  }
  return {socket,sent,send,wake() { assert.equal(link.pending.size,0); link = new VeredaLink(ctx); }};
}

test('leituras simultâneas contam uma vez e o segundo silêncio sobrevive à hibernação',async()=>{
  const {socket,send,sent,wake} = channel();
  const a = await send('state'), b = await send('shop');
  assert.match(await a.timeout(),/sem resposta/);
  assert.equal(socket.attachment,null);
  await b.timeout();
  assert.equal(socket.readyState,1);
  assert.deepEqual(Object.keys(socket.attachment),['missedAt']);
  wake();
  await (await send('state')).timeout();
  assert.equal(socket.code,4001);
  assert.deepEqual(sent.map(x=>x.packet.action),['state','shop','state']);
});

test('resposta atrasada, resposta parcial de um lote e intervalo longo reiniciam a contagem',async()=>{
  const {socket,send} = channel();
  const slow = await send('state');
  await slow.timeout();
  slow.reply();
  assert.equal(socket.attachment,null);
  await (await send('shop')).timeout();
  const a = await send('state'), b = await send('shop');
  b.reply();
  assert.equal((await b.response).status,200);
  await a.timeout();
  assert.equal(socket.attachment,null);
  socket.attachment = {missedAt:Date.now()-121000};
  await (await send('shop')).timeout();
  assert.equal(socket.readyState,1);
});

test('gravações e notificações isolam a rodada e não são repetidas nem interrompidas',async()=>{
  for (const action of ['buy','mp-webhook','save','login','cancel','register','support']) {
    const {socket,send,sent} = channel();
    await (await send('state')).timeout();
    const early = await send('shop'), write = await send(action), late = await send('state');
    await early.timeout();
    assert.equal(socket.attachment,null);
    assert.match(await write.timeout(),/histórico/);
    await late.timeout();
    assert.equal(socket.attachment,null);
    await (await send('state')).timeout();
    assert.equal(socket.readyState,1);
    assert.equal(sent.filter(x=>x.packet.action===action).length,1);
  }
});

test('compra continua recebendo a resposta quando as consultas expiram',async()=>{
  const {socket,send} = channel();
  await (await send('state')).timeout();
  const order = await send('buy');
  await (await send('shop')).timeout();
  await (await send('state')).timeout();
  assert.equal(socket.readyState,1);
  order.reply();
  assert.equal((await order.response).status,200);
});

test('saída com o conector indisponível expira só o cookie do cliente e mantém a falha HTTP',async()=>{
  const client = 'ph_client='+'a'.repeat(43);
  const cookies = 'vereda_admin='+'b'.repeat(43)+'; '+client;
  for (const status of [503,504,'offline']) {
    const sent=[];
    const cfg={...env,VEREDA_LINK:{idFromName:n=>n,get:()=>({fetch:async (_,opts)=>{
      sent.push(JSON.parse(opts.body));
      if (status==='offline') throw Error('offline');
      return Response.json({error:'indisponível'},{status});
    }})}};
    const res = await worker.fetch(api('logout',{account:'teste'},cookies),cfg);
    assert.equal(res.status,status==='offline'?503:status);
    assert.equal(res.headers.get('Cache-Control'),'no-store');
    assert.equal(res.headers.get('Set-Cookie'),'ph_client=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0');
    assert.equal((await res.json()).code,'client_logout_local');
    assert.deepEqual(sent,[{action:'logout',body:'{"account":"teste"}',cookie:client}]);
  }
});

test('falha em outras ações, outra origem e saída inválida não limpam cookies',async()=>{
  const client = 'ph_client='+'z'.repeat(43);
  const wrongOrigin = api('logout',{},client);
  wrongOrigin.headers.set('Origin','https://outro.example');
  const wrongHeader = api('logout',{},client);
  wrongHeader.headers.delete('X-PhoneHost');
  const wrongType = api('logout',{},client);
  wrongType.headers.set('Content-Type','text/plain');
  for (const req of [wrongOrigin,wrongHeader,wrongType,new Request(local+'/api/logout'),
    api('logout',{},'vereda_admin=abc'),api('logout',{x:'a'.repeat(16385)},client),
    ...['state','shop','login','register','buy','mp-webhook','admin/logout'].map(a=>api(a,{},client))]) {
    const res=await worker.fetch(req,env);
    assert.equal(res.ok,false);
    assert.equal(res.headers.get('Set-Cookie'),null);
    assert.notEqual((await res.json()).code,'client_logout_local');
  }
});

test('saída confirmada e troca de conta preservam a decisão do servidor',async()=>{
  const cookie = 'ph_client='+'c'.repeat(43);
  for (const status of [200,401]) {
    const cfg={...env,VEREDA_LINK:{idFromName:n=>n,get:()=>({fetch:async()=>Response.json({},
      {status,headers:status===200 ? {'Set-Cookie':'ph_client='} : {}})})}};
    const res=await worker.fetch(api('logout',{account:'teste'},cookie),cfg);
    assert.equal(res.status,status);
    assert.equal(res.headers.get('Set-Cookie'),status===200?'ph_client=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0':null);
    assert.deepEqual(await res.json(),{});
  }
});
