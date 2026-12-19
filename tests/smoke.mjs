import assert from 'node:assert/strict';
import { onRequest as health } from '../functions/api/health.js';
import { onRequest as provider } from '../functions/api/provider.js';
import { onRequest as solanaRpc } from '../functions/api/solana-rpc.js';
import { onRequest as cases } from '../functions/api/cases.js';
import { onRequest as middleware } from '../functions/api/_middleware.js';
import { onRequest as feed } from '../functions/api/feed.js';
import { onRequest as lookup } from '../functions/api/lookup.js';
import worker from '../src/worker.js';

let upstreamCalls = [];
let upstreamMode = 'ok';
let cachePuts = 0;
globalThis.caches = { default: { match: async () => null, put: async () => { cachePuts++; } } };
globalThis.fetch = async (url, options = {}) => {
  upstreamCalls.push({ url: String(url), options });
  if (upstreamMode === 'redirect') return new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } });
  if (upstreamMode === 'large') return new Response(new Uint8Array(2_000_001), { status: 200, headers: { 'Content-Type': 'application/json' } });
  return Response.json({ ok: true, data: { attributes: { token_prices: {} } } });
};
let waited = 0;
const ctx = { waitUntil(p) { waited++; return p; } }; // Pages context: waitUntil lives at top level
const env = {};
const req = (path, init = {}) => new Request(`https://memevanta.test${path}`, init);

// Health must expose only booleans and never secret values.
{
  const r = await health({ request: req('/api/health'), env: { JUPITER_API_KEY: 'secret-value' } });
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.providers.jupiter, true);
  assert.equal(JSON.stringify(j).includes('secret-value'), false);
}

// GeckoTerminal search and trade-tape paths required by the frontend must be allowed.
for (const target of [
  'https://api.geckoterminal.com/api/v2/search/pools?query=bonk',
  'https://api.geckoterminal.com/api/v2/networks/solana/pools/So11111111111111111111111111111111111111112/trades',
  'https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price/So11111111111111111111111111111111111111112'
]) {
  const r = await provider({ request: req('/api/provider?url=' + encodeURIComponent(target)), env, ...ctx });
  assert.equal(r.status, 200, `Gecko route should be allowed: ${target}`);
}

// Provider proxy rejects arbitrary hosts, unsupported query strings and DexScreener by default.
{
  const r = await provider({ request: req('/api/provider?url=' + encodeURIComponent('https://evil.example/data')), env, ctx });
  assert.equal(r.status, 403);
}
{
  const target = 'https://api.geckoterminal.com/api/v2/search/pools?query=bonk&url=https://evil.example';
  const r = await provider({ request: req('/api/provider?url=' + encodeURIComponent(target)), env, ...ctx });
  assert.equal(r.status, 403);
}
{
  const target = 'https://api.dexscreener.com/latest/dex/search?q=bonk';
  const r = await provider({ request: req('/api/provider?url=' + encodeURIComponent(target)), env, ...ctx });
  assert.equal(r.status, 451);
}
{
  upstreamMode = 'redirect';
  const target = 'https://api.geckoterminal.com/api/v2/search/pools?query=redirect-test';
  const r = await provider({ request: req('/api/provider?url=' + encodeURIComponent(target)), env, ...ctx });
  assert.equal(r.status, 502);
  upstreamMode = 'large';
  const largeTarget = 'https://api.geckoterminal.com/api/v2/search/pools?query=large-test';
  const large = await provider({ request: req('/api/provider?url=' + encodeURIComponent(largeTarget)), env, ...ctx });
  assert.equal(large.status, 502);
  upstreamMode = 'ok';
}

// Solana RPC must reject transaction submission methods before upstream access.
{
  const before = upstreamCalls.length;
  const r = await solanaRpc({ request: req('/api/solana-rpc', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'sendTransaction', params: ['not-a-real-tx'] })
  }), env });
  assert.equal(r.status, 400);
  assert.equal(upstreamCalls.length, before);
}

// Shared case persistence and writes stay opt-in without D1/abuse controls.
{
  const r = await cases({ request: req('/api/cases?limit=10'), env });
  const j = await r.json();
  assert.equal(r.status, 200);
  assert.equal(j.enabled, false);
}
{
  const disabled = await cases({ request: req('/api/cases', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://memevanta.test' },
    body: JSON.stringify({ event: { id: 'case-1', kind: 'DUMP' } })
  }), env: { MEMEVANTA_DB: {} } });
  assert.equal(disabled.status, 503);
  const noOrigin = await cases({ request: req('/api/cases', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event: { id: 'case-2', kind: 'DUMP' } })
  }), env: { MEMEVANTA_DB: {}, ENABLE_PUBLIC_CASE_WRITES: 'true' } });
  assert.equal(noOrigin.status, 403);
  const wrongContentType = await cases({ request: req('/api/cases', {
    method: 'POST', headers: { 'Content-Type': 'text/plain', Origin: 'https://memevanta.test' },
    body: JSON.stringify({ event: { id: 'case-3', kind: 'DUMP' } })
  }), env: { MEMEVANTA_DB: {}, ENABLE_PUBLIC_CASE_WRITES: 'true' } });
  assert.equal(wrongContentType.status, 415);
}

// Jupiter category endpoints (used by the Hub) are allowlisted with strict parameters.
for (const [target, expected] of [
  ['https://api.jup.ag/tokens/v2/toptrending/1h?limit=50', 200],
  ['https://api.jup.ag/tokens/v2/toptrending/1h?limit=500', 403],
  ['https://api.jup.ag/tokens/v2/toptrending/2h', 403],
  ['https://api.jup.ag/tokens/v2/evil/1h', 403],
  ['https://api.jup.ag/tokens/v2/recent?x=1', 403]
]) {
  const r = await provider({ request: req('/api/provider?url=' + encodeURIComponent(target)), env, ...ctx });
  assert.equal(r.status, expected, `${target} -> ${r.status}`);
}

// With the Hub bound, Gecko/Jupiter requests go ONLY through the Hub (never straight upstream) and the
// per-visitor throttle is enforced before the Hub is contacted.
{
  const hubCalls = [];
  const HUB = { idFromName: n => n, get: () => ({ fetch: async u => { hubCalls.push(String(u)); return new Response('{"data":[]}', { headers: { 'Content-Type': 'application/json', 'X-Hub-Source': 'snapshot' } }); } }) };
  const before = upstreamCalls.length;
  const target = 'https://api.geckoterminal.com/api/v2/networks/solana/new_pools?include=base_token,dex';
  const r = await provider({ request: req('/api/provider?url=' + encodeURIComponent(target), { headers: { 'CF-Connecting-IP': '203.0.113.9' } }), env: { HUB }, ...ctx });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-hub-source'), 'snapshot');
  assert.equal(upstreamCalls.length, before, 'provider proxy must not call Gecko directly when the Hub is bound');
  assert.ok(hubCalls[0].startsWith('https://hub.internal/through?'));
  let limited = 0;
  for (let i = 0; i < 60; i++) {
    const x = await provider({ request: req('/api/provider?url=' + encodeURIComponent(target), { headers: { 'CF-Connecting-IP': '203.0.113.10' } }), env: { HUB }, ...ctx });
    if (x.status === 429) limited++;
  }
  assert.ok(limited > 0, 'per-visitor throttle must apply in front of the Hub');
}

// /api/feed: GET only, 503 without the Hub, validates `since`, and micro-caches bursts.
{
  const noHub = await feed({ request: req('/api/feed'), env: {} });
  assert.equal(noHub.status, 503);
  assert.equal((await feed({ request: req('/api/feed', { method: 'POST' }), env: {} })).status, 405);
  let hits = 0, seen = '';
  const HUB = { idFromName: n => n, get: () => ({ fetch: async u => { hits++; seen = String(u); return new Response('{"ok":true,"feeds":{}}'); } }) };
  const a = await feed({ request: req('/api/feed?since=123456'), env: { HUB } });
  assert.equal(a.status, 200); assert.ok(seen.endsWith('since=123456'));
  await feed({ request: req('/api/feed?since=123456'), env: { HUB } });
  assert.equal(hits, 1, 'burst of identical requests is served from the isolate micro-cache');
  await feed({ request: req('/api/feed?since=abc;drop'), env: { HUB } });
  assert.ok(seen.endsWith('since=0'), 'malformed since is neutralised');
}

// /api/lookup (search box): validates q, GET only, needs the Hub, forwards to the Hub; new provider paths go via the Hub.
{
  assert.equal((await lookup({ request: req('/api/lookup?q=PUNGIN'), env: {} })).status, 503);
  let seen = '';
  const HUB = { idFromName: n => n, get: () => ({ fetch: async u => { seen = String(u); return new Response('{"rows":[]}'); } }) };
  const ip = { 'CF-Connecting-IP': '198.51.100.7' };
  assert.equal((await lookup({ request: req('/api/lookup?q=a', { headers: ip }), env: { HUB } })).status, 400);
  assert.equal((await lookup({ request: req('/api/lookup?q=' + encodeURIComponent('x;drop table'), { headers: ip }), env: { HUB } })).status, 400);
  assert.equal((await lookup({ request: req('/api/lookup?q=AgenC', { headers: ip }), env: { HUB } })).status, 200);
  assert.ok(seen.startsWith('https://hub.internal/lookup') && seen.includes('AgenC'));
  const before = upstreamCalls.length;
  const paths = [
    'https://api.geckoterminal.com/api/v2/networks/solana/pools/multi/So11111111111111111111111111111111111111112',
    'https://api.jup.ag/tokens/v2/search?query=PUNGIN',
    'https://api.jup.ag/tokens/v2/toptrending/1h?limit=50',
    'https://api.rugcheck.xyz/v1/tokens/So11111111111111111111111111111111111111112/report'
  ];
  let ok = 0;
  for (const t of paths) {
    const r = await provider({ request: req('/api/provider?url=' + encodeURIComponent(t), { headers: { 'CF-Connecting-IP': '198.51.100.8' } }), env: { HUB }, ...ctx });
    if (r.status === 200) ok++;
  }
  assert.ok(ok >= 3, 'new provider paths should be allowed (got ' + ok + ')');
  assert.equal(upstreamCalls.length, before, 'Hub-routed providers never hit upstream directly');
}

// Successful provider responses must be written to the edge cache through context.waitUntil.
assert.ok(waited >= 3 && cachePuts >= 3, `edge cache writes not scheduled (waited=${waited}, puts=${cachePuts})`);

// Middleware adds security headers to Function responses (Pages _headers does not cover them).
{
  const r = await middleware({ request: req('/api/health'), next: async () => Response.json({ ok: true }) });
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.ok(r.headers.get('content-security-policy').includes("frame-ancestors 'none'"));
  const failed = await middleware({ request: req('/api/health'), next: async () => { throw new Error('boom'); } });
  assert.equal(failed.status, 500);
}

// Workers entry: /api/* goes through handlers + middleware, everything else to static assets.
{
  const waits = [];
  const wctx = { waitUntil: p => waits.push(p), passThroughOnException() {} };
  const wenv = { ASSETS: { fetch: async () => new Response('<html>MEMEVANTA</html>', { headers: { 'Content-Type': 'text/html' } }) } };
  const page = await worker.fetch(req('/'), wenv, wctx);
  assert.equal(page.status, 200);
  const h = await worker.fetch(req('/api/health'), wenv, wctx);
  assert.equal(h.status, 200);
  assert.equal(h.headers.get('x-frame-options'), 'DENY');
  assert.equal((await h.json()).ok, true);
  const missing = await worker.fetch(req('/api/nope'), wenv, wctx);
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get('x-content-type-options'), 'nosniff');
  const prov = await worker.fetch(req('/api/provider?url=' + encodeURIComponent('https://api.geckoterminal.com/api/v2/search/pools?query=worker-test')), wenv, wctx);
  assert.equal(prov.status, 200);
  assert.ok(waits.length >= 1, 'provider cache write must go through ctx.waitUntil');
}

// /api/ai: foreign sites are refused before the Hub is touched; the real visitor's IP is forwarded for global limiting.
{
  const { onRequest: aiHandler } = await import('../functions/api/ai.js');
  let hubHits = 0, seenIp = '';
  const hubEnv = { HUB: { idFromName: () => 'main', get: () => ({ fetch: async (u, init) => { hubHits++; seenIp = init?.headers?.['X-Client-Ip']; return Response.json({ ok: true, url: String(u) }); } }) } };
  const target = 'https://memevanta.test/api/ai?net=solana&token=So11111111111111111111111111111111111111112';
  const bare = await aiHandler({ request: new Request(target), env: hubEnv });
  assert.equal(bare.status, 403); assert.equal(hubHits, 0);
  const foreign = await aiHandler({ request: new Request(target, { headers: { Origin: 'https://evil.example' } }), env: hubEnv });
  assert.equal(foreign.status, 403); assert.equal(hubHits, 0);
  const good = await aiHandler({ request: new Request(target, { headers: { 'Sec-Fetch-Site': 'same-origin', 'CF-Connecting-IP': '203.0.113.9' } }), env: hubEnv });
  assert.equal(good.status, 200); assert.equal(hubHits, 1); assert.equal(seenIp, '203.0.113.9');
  const viaOrigin = await aiHandler({ request: new Request(target, { headers: { Origin: 'https://memevanta.test' } }), env: hubEnv });
  assert.equal(viaOrigin.status, 200);
  assert.equal((await aiHandler({ request: new Request(target, { method: 'POST', headers: { 'Sec-Fetch-Site': 'same-origin' } }), env: hubEnv })).status, 405);
  const noHub = await aiHandler({ request: new Request(target, { headers: { 'Sec-Fetch-Site': 'same-origin' } }), env: {} });
  assert.equal(noHub.status, 503);
  const routed = await worker.fetch(new Request('https://memevanta.test/api/ai?net=solana&token=x'), { ...hubEnv, ASSETS: { fetch: async () => new Response('asset') } }, { waitUntil() {}, passThroughOnException() {} });
  assert.equal(routed.status, 403, 'worker routes /api/ai through the same guard');
}

console.log('MEMEVANTA smoke tests passed: health, Gecko routes, strict query/host allowlists, redirect/size guards, DexScreener default-off, read-only RPC, D1/write opt-ins, and same-origin JSON write guards.');
