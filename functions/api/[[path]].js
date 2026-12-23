export async function onRequest({request, env, bridge}) {
  const url = new URL(request.url);
  const webhook = url.pathname === '/api/mp-webhook';
  const fail = (status, error) => Response.json({error}, {status, headers:{'Cache-Control':'no-store'}});
  if (request.method !== 'POST') return fail(405,'Use POST.');
  if (!webhook && (request.headers.get('Origin') !== url.origin || request.headers.get('X-PhoneHost') !== 'client'))
    return fail(403,'Origem inválida.');
  if (!/^\/api\/(mp-webhook|shop|tickets|support|contract|admin\/(?:login|state|dashboard|queue|save|confirm|answer|respond|resolve|checkout|logout)|state|login|register|logout|buy|cancel|read|delete|save|run)$/.test(url.pathname))
    return fail(404,'Rota desconhecida.');
  if (!webhook && request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json')
    return fail(415,'Use o formato JSON.');
  const admin = url.pathname.startsWith('/api/admin/');
  const cookieName = admin ? 'vereda_admin' : 'ph_client';
  let upstream;
  if (!bridge) {
    try { upstream = new URL(env.PHONEHOST_UPSTREAM); } catch { return fail(503,'O serviço ainda está em configuração.'); }
    if (upstream.protocol !== 'https:' || upstream.origin === url.origin || upstream.username || upstream.password)
      return fail(503,'Serviço em configuração.');
  }
  const headers = new Headers({'Content-Type':'application/json'});
  if (webhook) {
    for (const h of ['x-signature','x-request-id']) headers.set(h,request.headers.get(h)||'');
  } else {
    if (!bridge) headers.set('Origin',upstream.origin);
    headers.set('X-PhoneHost','client');
    const session = (request.headers.get('Cookie') || '').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName+'=') && /^[\w-]+$/.test(x.slice(cookieName.length+1)));
    if (session) headers.set('Cookie',session);
  }
  // Only after method, origin, client header, route and media type checks.
  // A disconnected peer cannot attest to revocation in SQLite.
  const localLogout = bridge && url.pathname === '/api/logout' && headers.has('Cookie');
  const browserExit = status => Response.json({
    code:'client_logout_local', error:'Saída somente neste navegador. O servidor não confirmou o encerramento da sessão.'
  }, {status, headers:{
    'Set-Cookie':'ph_client=; Path=/; HttpOnly; SameSite=Strict; Secure; Max-Age=0',
    'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', 'Referrer-Policy':'no-referrer'
  }});
  try {
    const resp = bridge ? await bridge(request,env,headers) : await fetch(upstream.origin+url.pathname+(webhook ? url.search : ''),{
      method:'POST',headers,body:request.body,redirect:'manual'
    });
    if (localLogout && resp.status >= 500) return browserExit(resp.status);
    if (url.pathname === '/api/admin/dashboard' && resp.status === 404) {
      return fail(502,'Confira a versão do servidor e a conexão do túnel.');
    }
    if (url.pathname === '/api/state' && resp.status === 404) {
      return fail(502,'Não foi possível consultar a conta. Tente novamente em instantes.');
    }
    if (!resp.headers.get('content-type')?.includes('application/json')) return fail(503,'Serviço temporariamente indisponível.');
    const out = new Headers({'Content-Type':'application/json','Cache-Control':'no-store',
      'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'});
    const cookie=resp.headers.get('set-cookie');
    const authAction = url.pathname.split('/').pop();
    if (resp.ok && !webhook && ['login','register','logout'].includes(authAction) && cookie?.startsWith(cookieName+'=')) {
      const value = cookie.split(';')[0].slice(cookieName.length+1);
      const logout = authAction === 'logout';
      if (logout || /^[\w-]{32,128}$/.test(value)) {
        const path = admin ? '/api/admin' : '/';
        const age = logout ? 0 : admin ? 1800 : 86400;
        out.set('Set-Cookie',cookieName+'='+(logout ? '' : value)+'; Path='+path+
          '; HttpOnly; SameSite=Strict; Secure; Max-Age='+age);
      }
    }
    return new Response(resp.body,{status:resp.status,headers:out});
  } catch {
    return localLogout ? browserExit(503) : fail(503,'Falha na conexão. Tente novamente em instantes.');
  }
}

