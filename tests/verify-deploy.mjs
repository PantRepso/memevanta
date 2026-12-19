// Usage: npm run verify:deploy -- https://memevanta.YOUR-SUBDOMAIN.workers.dev
const base = (process.argv[2] || '').replace(/\/+$/, '');
if (!/^(https:\/\/[^/]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(base)) { console.error('Usage: node tests/verify-deploy.mjs https://memevanta.YOUR-SUBDOMAIN.workers.dev'); process.exit(2); }
let failed = 0;
const check = async (name, fn) => {
  try { await fn(); console.log(`PASS  ${name}`); }
  catch (e) { failed++; console.log(`FAIL  ${name} -> ${e.message}`); }
};
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };
const get = (p, init) => fetch(base + p, { redirect: 'manual', ...init });

await check('GET / serves the dashboard HTML', async () => {
  const r = await get('/'); ok(r.status === 200, `status ${r.status}`);
  const t = await r.text(); ok(t.includes('MEMEVANTA'), 'MEMEVANTA marker missing');
  ok((r.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"), '_headers not applied (CSP missing)');
});
await check('GET /api/health returns JSON with booleans only', async () => {
  const r = await get('/api/health'); ok(r.status === 200, `status ${r.status}`);
  const j = await r.json(); ok(j.ok === true && typeof j.d1 === 'boolean', 'unexpected body');
  ok(r.headers.get('x-content-type-options') === 'nosniff', 'middleware security headers missing');
});
await check('Hub Durable Object is bound and the cron trigger has run (give a fresh deploy ~2 minutes)', async () => {
  const r = await get('/api/health'); const j = await r.json();
  ok(j.hub?.bound === true, 'hub.bound is false: Durable Object migration not deployed');
  ok(!j.hub.error, 'hub unreachable: ' + j.hub.error);
});
await check('GET /api/feed returns a filled snapshot (screener data)', async () => {
  const r = await fetch(base + '/api/feed?since=0', { signal: AbortSignal.timeout(40000) }); ok(r.status === 200, `status ${r.status}`);
  const j = await r.json(); ok(j.ok === true, 'not ok');
  const withData = Object.entries(j.feeds).filter(([, f]) => f.body);
  ok(withData.length >= 4, `only ${withData.length} feeds have data; failing: ` + Object.entries(j.feeds).filter(([, f]) => !f.okAt).map(([k, f]) => `${k}=${f.err}`).slice(0, 3).join('; '));
  console.log(`      ${withData.length}/${Object.keys(j.feeds).length} feeds with data; Hub refreshed ${Math.round((j.hub.now - j.hub.refreshAt) / 1000)}s ago`);
});
await check('Provider proxy rejects non-allowlisted hosts (403)', async () => {
  const r = await get('/api/provider?url=' + encodeURIComponent('https://example.com/')); ok(r.status === 403, `status ${r.status}`);
});
await check('Provider proxy reaches GeckoTerminal (200, or 429 if provider-limited)', async () => {
  const r = await get('/api/provider?url=' + encodeURIComponent('https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?include=base_token,dex'));
  ok([200, 429].includes(r.status), `status ${r.status}`);
});
await check('GET /api/cases works without D1', async () => {
  const r = await get('/api/cases'); ok(r.status === 200, `status ${r.status}`); const j = await r.json(); ok('enabled' in j, 'unexpected body');
});
await check('/api/solana-rpc refuses GET (405)', async () => {
  const r = await get('/api/solana-rpc'); ok(r.status === 405, `status ${r.status}`);
});
console.log(failed ? `\n${failed} check(s) failed.` : '\nAll deployment checks passed.');
process.exit(failed ? 1 : 0);
