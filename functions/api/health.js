async function hubStats(env) {
  if (!env.HUB) return { bound: false };
  try {
    const stub = env.HUB.get(env.HUB.idFromName('main'));
    const res = await stub.fetch('https://hub.internal/stats', { signal: AbortSignal.timeout(4000) });
    const s = await res.json();
    const feeds = {};
    for (const [k, v] of Object.entries(s.feeds || {})) feeds[k] = { ageSec: v.ageSec, fails: v.fails, status: v.status };
    return {
      bound: true,
      refreshAgeSec: s.refreshAt ? Math.round((s.now - s.refreshAt) / 1000) : null,
      cronAgeSec: s.cronAt ? Math.round((s.now - s.cronAt) / 1000) : null,
      budgetUsed: s.budget, providerBlockedMs: s.blocked, ai: s.ai ? { enabled: s.ai.enabled, model: s.ai.model, usedToday: s.ai.usedToday } : null, tracked: s.tracked ?? null, feeds
    };
  } catch { return { bound: true, error: 'hub unreachable' }; }
}

export async function onRequest({ request, env }) {
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET' } });
  return Response.json({
    ok: true,
    service: 'MEMEVANTA API',
    version: '3.9.0',
    d1: Boolean(env.MEMEVANTA_DB),
    providers: { jupiter: Boolean(env.JUPITER_API_KEY) },
    solanaRpc: Boolean(env.SOLANA_RPC_URL || env.HELIUS_API_KEY),
    dexScreenerEnabled: env.ALLOW_DEXSCREENER === 'true', // browser-side proxy only; the Hub uses DexScreener for search unless DISABLE_DEXSCREENER=true
    searchDexScreener: env.DISABLE_DEXSCREENER !== 'true',
    caseWritesEnabled: env.ENABLE_PUBLIC_CASE_WRITES === 'true',
    hub: await hubStats(env),
    checkedAt: new Date().toISOString()
  }, { headers: { 'Cache-Control': 'no-store' } });
}
