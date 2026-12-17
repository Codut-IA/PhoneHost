// Node 22+ · Somente requisições locais em memória, sem conta ou provedor real.
import assert from 'node:assert/strict';
import test from 'node:test';
import worker from './worker.mjs';

const site = 'https://vereda.example';
const origin = 'https://servidor.example';
const env = {PHONEHOST_UPSTREAM:origin};
const token = 'x'.repeat(43);
const auth = 'vereda_admin=' + token;
const client = 'ph_client=' + 'y'.repeat(43);
const send = (path, body = {}, extra = {}) => worker.fetch(new Request(site + '/api/' + path, {
  method:'POST', body:JSON.stringify(body), headers:{
    Origin:site, 'X-PhoneHost':'client', 'Content-Type':'application/json',
    Cookie:client + '; ' + auth, ...extra
  }
}),env);

test('Filtra cookies e mantém as novas consultas fora do cache', async t => {
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,init) => {
    calls.push([url,init.headers.get('Origin'),init.headers.get('Cookie'),init.redirect]);
    return Response.json({}, {headers:{'Set-Cookie':auth}});
  });
  for (const path of ['admin/dashboard','admin/queue','shop','state']) {
    const response = await send(path);
    assert.equal(response.status,200);
    assert.equal(response.headers.get('Cache-Control'),'no-store');
    assert.equal(response.headers.get('Set-Cookie'),null);
    assert.deepEqual(calls.at(-1),[origin+'/api/'+path,origin,path.startsWith('admin/') ? auth : client,'manual']);
  }
  const result = await send('admin/login',{key:'exemplo'});
  assert.equal(result.headers.get('Set-Cookie'),auth+'; Path=/api/admin; HttpOnly; SameSite=Strict; Secure; Max-Age=1800');
  assert.equal((await send('admin/dashboard',{}, {Origin:origin})).status,403);
  assert.equal((await send('admin/unknown')).status,404);
  assert.equal(calls.length,5);
});

test('Uma resposta HTML de túnel indisponível não é repassada', async t => {
  t.mock.method(globalThis,'fetch',async () => new Response('<html>indisponível</html>'));
  const response = await send('admin/dashboard');
  assert.equal(response.status,503);
  assert.equal(response.headers.get('Cache-Control'),'no-store');
  assert.ok((await response.json()).error);
});
