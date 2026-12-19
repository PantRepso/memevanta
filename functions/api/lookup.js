// GET /api/lookup?q=<ticker | name | contract>
// One server-side, cached, rate-limited search across GeckoTerminal (all chains) and Jupiter (Solana).
const BASE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const RATE = new Map();

function limited(ip) {
  const now = Date.now();
  let slot = RATE.get(ip);
  if (!slot || now - slot.start >= 60_000) slot = { start: now, count: 0 };
  slot.count++;
  RATE.set(ip, slot);
  if (RATE.size > 5000) for (const [k, v] of RATE) if (now - v.start > 120_000) RATE.delete(k);
  return slot.count > 40;
}

export async function onRequest({ request, env }) {
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: { ...BASE_HEADERS, Allow: 'GET' } });
  if (!env.HUB) return Response.json({ ok: false, error: 'Hub is not bound.' }, { status: 503, headers: BASE_HEADERS });
  const q = (new URL(request.url).searchParams.get('q') || '').trim();
  if (q.length < 2 || q.length > 80 || !/^[\p{L}\p{N} ._$@#+:/-]+$/u.test(q)) return Response.json({ ok: false, error: 'Use 2-80 letters, digits or a contract address.' }, { status: 400, headers: BASE_HEADERS });
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (limited(ip)) return Response.json({ ok: false, error: 'Search throttle reached. Retry in a minute.' }, { status: 429, headers: { ...BASE_HEADERS, 'Retry-After': '60' } });
  try {
    const stub = env.HUB.get(env.HUB.idFromName('main'));
    const res = await stub.fetch('https://hub.internal/lookup?q=' + encodeURIComponent(q), { headers: { 'X-Client-Ip': ip } });
    const text = await res.text();
    return new Response(text, { status: res.status, headers: { ...BASE_HEADERS, 'Content-Type': 'application/json' } });
  } catch {
    return Response.json({ ok: false, error: 'Hub unavailable.' }, { status: 502, headers: BASE_HEADERS });
  }
}
