// GET /api/tracker — the server-side tracked board (top tokens, deterministic signals, AI report status).
// Computed once by the Hub for every visitor; this handler only relays it.
const BASE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

export async function onRequest({ request, env }) {
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: { ...BASE_HEADERS, Allow: 'GET' } });
  if (!env.HUB) return Response.json({ ok: false, error: 'Hub is not bound.' }, { status: 503, headers: BASE_HEADERS });
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  try {
    const res = await env.HUB.get(env.HUB.idFromName('main')).fetch('https://hub.internal/tracker', { headers: { 'X-Client-Ip': ip } });
    return new Response(await res.text(), { status: res.status, headers: { ...BASE_HEADERS, 'Content-Type': 'application/json', ...(res.headers.get('Retry-After') ? { 'Retry-After': res.headers.get('Retry-After') } : {}) } });
  } catch {
    return Response.json({ ok: false, error: 'Hub unavailable.' }, { status: 502, headers: BASE_HEADERS });
  }
}
