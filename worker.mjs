import { onRequest } from './functions/api/[[path]].js';

export default {
  fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (request.method === 'GET' && path === '/api/mp-webhook') {
      return new Response('Rota do webhook ativa no Worker. As notificações de pagamento usam POST.', {
        headers: {'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'}
      });
    }
    if (path.startsWith('/api/')) return onRequest({request, env});
    return env.ASSETS.fetch(request);
  }
};
