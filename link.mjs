// One authenticated Termux peer. Only approved portal operations enter this object.
// The Durable Object never persists customer data, cookies or requests.
const fail = (status, error) => Response.json({error}, {status, headers:{'Cache-Control':'no-store'}});
const unavailable = () => fail(503,'Servidor desconectado. Tente novamente em instantes.');
const responseDeadline = 20000;
const consecutiveWindow = 120000;
const encoder = new TextEncoder();
const keyPattern = /^[a-zA-Z0-9_-]{43}$/;

export function configured(env) {
  return Boolean(env.VEREDA_LINK && typeof env.VEREDA_LINK_KEY === 'string' && keyPattern.test(env.VEREDA_LINK_KEY));
}

async function peer(env) {
  // A new key selects a different object, invalidating access by the old socket.
  const digest = await crypto.subtle.digest('SHA-256',encoder.encode(env.VEREDA_LINK_KEY));
  const label = Array.from(new Uint8Array(digest), x => x.toString(16).padStart(2,'0')).join('');
  return env.VEREDA_LINK.get(env.VEREDA_LINK.idFromName('portal-' + label));
}

export async function connect(request, env) {
  if (!configured(env)) return fail(503,'Configure a conexão na Cloudflare.');
  if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
    return fail(426,'Use o conector da Vereda.');
  const token = request.headers.get('Authorization') || '';
  if (!/^Bearer [a-zA-Z0-9_-]{43}$/.test(token) ||
      !crypto.subtle.timingSafeEqual(encoder.encode(token.slice(7)),encoder.encode(env.VEREDA_LINK_KEY)))
    return fail(403,'Chave de conexão inválida.');
  const stub = await peer(env);
  return stub.fetch('https://internal/socket',{headers:{Upgrade:'websocket'}});
}

async function boundedBody(request, limit) {
  if (Number(request.headers.get('content-length')) > limit) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  let size = 0;
  const chunks = [];
  try {
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      if ((size += value.byteLength) > limit) {
        reader.cancel().catch(()=>{});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of chunks) { bytes.set(part,offset); offset += part.length; }
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
}

export async function dispatch(request,env,headers) {
  if (!configured(env)) return unavailable();
  const url = new URL(request.url);
  const action = url.pathname.slice(5);
  if (action.startsWith('admin/')) return fail(403,'A administração é local.');
  const webhook = action === 'mp-webhook';
  const packet = {action};
  if (webhook) {
    packet.payment = url.searchParams.get('data.id') || '';
    packet.signature = headers.get('x-signature') || '';
    packet.requestId = headers.get('x-request-id') || '';
    if (packet.payment.length>30 || packet.signature.length>1024 || packet.requestId.length>256)
      return fail(400,'Notificação inválida.');
  } else {
    try { packet.body = await boundedBody(request,action === 'save' ? 128*1024*6+4096 : 16384); }
    catch { return fail(400,'Formato inválido.'); }
    if (packet.body === null) return fail(413,'Envio muito grande.');
    packet.cookie = headers.get('Cookie') || '';
    if (packet.cookie.length>160) return fail(400,'Sessão inválida.');
    if (action === 'login' || action === 'register')
      packet.source = request.headers.get('CF-Connecting-IP') || 'unknown';
  }
  const stub = await peer(env);
  return stub.fetch('https://internal/operation',{method:'POST',body:JSON.stringify(packet)});
}

export class VeredaLink {
  constructor(ctx) {
    this.ctx = ctx;
    this.pending = new Map();
  }
  finish(id, response) {
    const task = this.pending.get(id);
    if (!task) return;
    clearTimeout(task.timer);
    this.pending.delete(id);
    task.resolve(response);
  }
  // A round is a group of overlapping reads. Any answer (even late)
  // or any other operation makes this entire round ineligible.
  resetSilence(socket) {
    for (const task of this.pending.values()) {
      if (task.socket === socket) task.eligible = false;
    }
    if (socket.readyState === 1 && socket.deserializeAttachment()?.missedAt != null) socket.serializeAttachment(null);
  }
  timeout(id) {
    const task = this.pending.get(id);
    if (!task) return;
    const {socket, eligible} = task;
    this.finish(id,fail(504,task.lookup
      ? 'Servidor sem resposta. Aguarde e tente consultar novamente.'
      : 'Resposta pendente. Confira o histórico antes de repetir.'));
    if (!eligible || socket.readyState !== 1) return;
    for (const other of this.pending.values()) {
      if (other.socket === socket) return;
    }
    // Keep only a timestamp across hibernation. Never send a probe or
    // repeat the original request. The Termux connector owns reconnection.
    const now = Date.now();
    const previous = socket.deserializeAttachment()?.missedAt;
    if (Number.isFinite(previous) && now >= previous && now - previous <= consecutiveWindow) {
      socket.close(4001,'Servidor sem resposta');
    } else {
      socket.serializeAttachment({missedAt:now});
    }
  }
  disconnect(socket) {
    for (const [id, task] of this.pending) {
      if (socket === task.socket) this.finish(id,unavailable());
    }
  }
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/socket' && request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const current = this.ctx.getWebSockets();
      if (current.some(s => s.readyState === 1)) return fail(409,'Já existe um servidor conectado.');
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({type:'ready',version:1}));
      return new Response(null,{status:101,webSocket:client});
    }
    if (path !== '/operation' || request.method !== 'POST') return fail(404,'Ação desconhecida.');
    const packet = await request.json();
    const socket = this.ctx.getWebSockets().find(s => s.readyState === 1);
    if (!socket) return unavailable();
    if (this.pending.size >= 6) return fail(503,'Servidor ocupado. Aguarde alguns segundos.');
    const lookup = packet.action === 'shop' || packet.action === 'state';
    if (!lookup) this.resetSilence(socket);
    const eligible = lookup && ![...this.pending.values()].some(t => t.socket === socket && !t.eligible);
    const id = crypto.randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(()=>this.timeout(id),responseDeadline);
      this.pending.set(id,{socket,resolve,timer,lookup,eligible});
      // Never queue a disconnected request or replay a payment on reconnect.
      try { socket.send(JSON.stringify({id,packet})); }
      catch { this.finish(id,unavailable()); }
    });
  }
  webSocketMessage(socket, text) {
    let result;
    try { result = JSON.parse(text); } catch { return; }
    if (typeof result?.id !== 'string') return;
    this.resetSilence(socket);
    const task = this.pending.get(result.id);
    if (!task || task.socket !== socket) return;
    const {id,status,body,cookie} = result;
    if (!Number.isInteger(status) || status < 200 || status > 599 || typeof body !== 'string')
      return this.finish(id,unavailable());
    const headers = new Headers({'Content-Type':'application/json','Cache-Control':'no-store'});
    if (cookie && /^ph_client=[\w-]{0,128}$/.test(cookie)) headers.set('Set-Cookie',cookie);
    this.finish(id,new Response(body,{status,headers}));
  }
  webSocketClose(socket, code, reason) {
    this.disconnect(socket);
    if (socket.readyState < 2) socket.close(1000);
  }
  webSocketError(socket) {
    this.disconnect(socket);
    try { socket.close(1011,'Erro de conexão'); } catch {}
  }
}
