export async function onRequest({request, env}) {
  const url = new URL(request.url);
  const webhook = url.pathname === '/api/mp-webhook';
  const fail = (status, error) => Response.json({error}, {status, headers:{'Cache-Control':'no-store'}});
  if (request.method !== 'POST') return fail(405,'Use POST.');
  if (!webhook && (request.headers.get('Origin') !== url.origin || request.headers.get('X-PhoneHost') !== 'client'))
    return fail(403,'Origem inválida.');
  if (!/^\/api\/(mp-webhook|shop|admin\/(?:login|state|save|confirm|answer|checkout|logout)|state|login|register|logout|buy|cancel|read|delete|save)$/.test(url.pathname))
    return fail(404,'Rota desconhecida.');
  const admin = url.pathname.startsWith('/api/admin/');
  const cookieName = admin ? 'vereda_admin' : 'ph_client';
  let upstream;
  try { upstream = new URL(env.PHONEHOST_UPSTREAM); } catch { return fail(503,'O serviço ainda está em configuração.'); }
  if (upstream.protocol !== 'https:' || upstream.origin === url.origin || upstream.username || upstream.password)
    return fail(503,'Serviço em configuração.');
  const headers = new Headers({'Content-Type':'application/json'});
  if (webhook) {
    for (const h of ['x-signature','x-request-id']) headers.set(h,request.headers.get(h)||'');
  } else {
    headers.set('Origin',upstream.origin);
    headers.set('X-PhoneHost','client');
    const session = (request.headers.get('Cookie') || '').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'=') && /^[\w-]+$/.test(x.slice(cookieName.length+1)));
    if (session) headers.set('Cookie',session);
  }
  try {
    const resp = await fetch(upstream.origin+url.pathname+url.search,{
      method:'POST',headers,body:request.body,redirect:'manual'
    });
    if (url.pathname === '/api/state' && resp.status === 404) {
      return fail(502,'Não foi possível consultar a conta. Tente novamente em instantes.');
    }
    if (!resp.headers.get('content-type')?.includes('application/json')) return fail(503,'Serviço temporariamente indisponível.');
    const out = new Headers({'Content-Type':'application/json','Cache-Control':'no-store'});
    const cookie=resp.headers.get('set-cookie');
    if (!webhook && cookie?.startsWith(cookieName+'=')) out.set('Set-Cookie',/;\s*Secure\b/i.test(cookie)?cookie:cookie+'; Secure');
    return new Response(resp.body,{status:resp.status,headers:out});
  } catch {return fail(503,'Falha na conexão. Tente novamente em instantes.');}
}

