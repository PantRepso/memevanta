// GET /api/ai?net=solana|eth|bsc|base&token=<contract>&lang=en|id
// Shared AI analysis. The browser check below only blocks other websites from embedding this endpoint; it is NOT
// authentication (curl can forge headers). The real protection is the Hub: per-IP limits, a 30 minute shared cache,
// single-flight per token and a hard daily AI budget.
const BASE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

function sameSiteBrowser(request) {
  const url = new URL(request.url);
  if (request.headers.get('Sec-Fetch-Site') === 'same-origin') return true;
  const origin = request.headers.get('Origin');
  if (origin) { try { return new URL(origin).host === url.host; } catch { return false; } }
  return false;
}

export async function onRequest({ request, env }) {
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: { ...BASE_HEADERS, Allow: 'GET' } });
  if (!sameSiteBrowser(request)) return Response.json({ ok: false, error: 'This endpoint is only available from the MEMEVANTA website.' }, { status: 403, headers: BASE_HEADERS });
  if (!env.HUB) return Response.json({ ok: false, error: 'Hub is not bound.' }, { status: 503, headers: BASE_HEADERS });
  const u = new URL(request.url);
  const net = (u.searchParams.get('net') || '').slice(0, 10), token = (u.searchParams.get('token') || '').slice(0, 64), lang = u.searchParams.get('lang') === 'id' ? 'id' : 'en';
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  try {
    const res = await env.HUB.get(env.HUB.idFromName('main')).fetch(`https://hub.internal/ai?net=${encodeURIComponent(net)}&token=${encodeURIComponent(token)}&lang=${lang}`, { headers: { 'X-Client-Ip': ip } });
    return new Response(await res.text(), { status: res.status, headers: { ...BASE_HEADERS, 'Content-Type': 'application/json', ...(res.headers.get('Retry-After') ? { 'Retry-After': res.headers.get('Retry-After') } : {}) } });
  } catch {
    return Response.json({ ok: false, error: 'Hub unavailable.' }, { status: 502, headers: BASE_HEADERS });
  }
}
