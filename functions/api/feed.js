// GET /api/feed?since=<ms>  — the shared, server-refreshed discovery snapshot.
// The browser reads this once on load (the screener fills immediately) and then every ~20 s.
// Feeds that did not change since `since` are returned as metadata only (body:null).
const BASE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const MICRO = new Map(); // per-isolate 4 s cache so a burst of visitors costs one Hub request

export async function onRequest({ request, env }) {
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: { ...BASE_HEADERS, Allow: 'GET' } });
  if (!env.HUB) return Response.json({ ok: false, error: 'Hub Durable Object is not bound. Cloudflare Pages: deploy hub-worker/ first, then Pages project > Settings > Bindings > Durable Object > variable HUB, Worker memevanta-hub, class Hub, and redeploy. See PANDUAN_PAGES_ID.md.' }, { status: 503, headers: BASE_HEADERS });
  const raw = new URL(request.url).searchParams.get('since') || '0';
  const since = /^\d{1,15}$/.test(raw) ? raw : '0';
  const hit = MICRO.get(since);
  if (hit && Date.now() - hit.at < 4000) return new Response(hit.text, { headers: { ...BASE_HEADERS, 'Content-Type': 'application/json', 'X-Feed-Cache': 'isolate' } });
  try {
    const stub = env.HUB.get(env.HUB.idFromName('main'));
    const res = await stub.fetch(`https://hub.internal/feed?since=${since}`);
    if (!res.ok) throw new Error('hub ' + res.status);
    const text = await res.text();
    MICRO.set(since, { at: Date.now(), text });
    if (MICRO.size > 12) MICRO.delete(MICRO.keys().next().value);
    return new Response(text, { headers: { ...BASE_HEADERS, 'Content-Type': 'application/json' } });
  } catch (error) {
    if (hit) return new Response(hit.text, { headers: { ...BASE_HEADERS, 'Content-Type': 'application/json', 'X-Feed-Cache': 'stale' } });
    return Response.json({ ok: false, error: 'Hub unavailable.' }, { status: 502, headers: BASE_HEADERS });
  }
}
