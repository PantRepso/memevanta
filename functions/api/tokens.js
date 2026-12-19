// GET /api/tokens?net=solana|eth|bsc|base&addresses=a,b,c   (max 30)
// Fresh price / market cap / liquidity / volume 5m-24h for tokens the screener shows without data yet.
// One shared DexScreener call per batch and a per-token cache in the Hub, whatever the number of visitors.
const BASE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

export async function onRequest({ request, env }) {
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: { ...BASE_HEADERS, Allow: 'GET' } });
  if (!env.HUB) return Response.json({ ok: false, error: 'Hub is not bound.' }, { status: 503, headers: BASE_HEADERS });
  const u = new URL(request.url);
  const net = (u.searchParams.get('net') || '').slice(0, 10), addresses = (u.searchParams.get('addresses') || '').slice(0, 1500);
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  try {
    const res = await env.HUB.get(env.HUB.idFromName('main')).fetch(`https://hub.internal/tokens?net=${encodeURIComponent(net)}&addresses=${encodeURIComponent(addresses)}`, { headers: { 'X-Client-Ip': ip } });
    return new Response(await res.text(), { status: res.status, headers: { ...BASE_HEADERS, 'Content-Type': 'application/json', ...(res.headers.get('Retry-After') ? { 'Retry-After': res.headers.get('Retry-After') } : {}) } });
  } catch {
    return Response.json({ ok: false, error: 'Hub unavailable.' }, { status: 502, headers: BASE_HEADERS });
  }
}
