import { onRequest } from './functions/api/[[path]].js';
import { configured, connect, dispatch } from './link.mjs';
export { VeredaLink } from './link.mjs';

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const headers = {'Cache-Control':'no-store'};
    if (path === '/api/vereda-status') {
      return Response.json({version:1,configured:configured(env)},{headers});
    }
    if (path === '/api/vereda-link') return connect(request,env);
    // The binding reserves this deployment for the new channel. No fallback to a stale tunnel.
    const linked = Boolean(env.VEREDA_LINK) || env.VEREDA_LINK_KEY !== undefined;
    if (linked && (path.startsWith('/api/admin/') || /^\/admin(?:\.html|\/)?$/.test(path))) {
      const error = 'A administração desta instalação está disponível somente no servidor local.';
      if (path.startsWith('/api/')) return Response.json({error},{status:403,headers});
      return new Response(error,{status:403,headers:{...headers,'Content-Type':'text/plain; charset=utf-8'}});
    }
    if (request.method === 'GET' && path === '/api/mp-webhook') {
      return new Response('Rota do webhook ativa no Worker. As notificações de pagamento usam POST.', {
        headers: {'Content-Type': 'text/plain; charset=utf-8', ...headers}
      });
    }
    if (path.startsWith('/api/')) return onRequest({request,env,bridge:linked ? dispatch : null});
    return env.ASSETS.fetch(request);
  }
};
