const RATE = new Map();
const BASE_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const MAX_RESPONSE_BYTES = 2_000_000;

// Best-effort per-IP/per-isolate protection. It is deliberately not represented as a
// globally consistent provider quota; use Cloudflare's edge rate controls for that.
function rateLimit(ip, provider, limit = 90) {
  const now = Date.now();
  const key = `${ip}:${provider}`;
  let slot = RATE.get(key);
  if (!slot || now - slot.start >= 60_000) slot = { start: now, count: 0 };
  slot.count++;
  RATE.set(key, slot);
  if (RATE.size > 5000) {
    for (const [k, v] of RATE) if (now - v.start > 120_000) RATE.delete(k);
  }
  return slot.count > limit;
}

function onlyParams(url, allowed) {
  for (const key of url.searchParams.keys()) if (!allowed.has(key)) return false;
  return true;
}

function validAddressList(value) {
  return typeof value === 'string' && value.length <= 6000 &&
    /^0x[a-fA-F0-9]{40}(,0x[a-fA-F0-9]{40})*$/.test(value);
}

function allowedTarget(target, env) {
  const host = target.hostname.toLowerCase();
  const path = target.pathname;
  if (target.protocol !== 'https:' || target.username || target.password || target.port || target.hash) return null;
  if (/%2f|%5c|\\|\.\./i.test(path) || path.includes('//')) return null;

  if (host === 'api.geckoterminal.com') {
    const isFeed = /^\/api\/v2\/networks\/[A-Za-z0-9_-]+\/(?:trending_pools|new_pools)$/.test(path);
    const isPool = /^\/api\/v2\/networks\/[A-Za-z0-9_-]+\/pools(?:\/[A-Za-z0-9_-]+(?:\/trades|\/info)?)?$/.test(path)
      || /^\/api\/v2\/networks\/[A-Za-z0-9_-]+\/pools\/multi\/[A-Za-z0-9_,]{20,1400}$/.test(path);
    const isToken = /^\/api\/v2\/networks\/[A-Za-z0-9_-]+\/tokens\/[A-Za-z0-9_-]+(?:\/pools|\/info)?$/.test(path);
    const isSearch = path === '/api/v2/search/pools';
    const isPrice = /^\/api\/v2\/simple\/networks\/[A-Za-z0-9_-]+\/token_price\/[A-Za-z0-9_,]+$/.test(path);
    if (!(isFeed || isPool || isToken || isSearch || isPrice)) return null;
    if (isSearch) {
      if (!onlyParams(target, new Set(['query', 'page', 'sort']))) return null;
      const q = target.searchParams.get('query') || '';
      if (!q || q.length > 80) return null;
    } else if (isFeed || isPool || isToken) {
      if (!onlyParams(target, new Set(['include', 'page', 'sort']))) return null;
      const include = target.searchParams.get('include');
      if (include && !/^(base_token|quote_token|dex)(,(base_token|quote_token|dex))*$/.test(include)) return null;
    } else if (target.search) return null;
    return { name: 'gecko', ttl: path.endsWith('/trades') ? 20 : 60, accept: 'application/json;version=20230203', hub: true };
  }

  if (host === 'api.jup.ag') {
    const isCategory = /^\/tokens\/v2\/(?:toptrending|toporganicscore|toptraded)\/(?:5m|1h|6h|24h)$/.test(path);
    if (!(/^\/tokens\/v2\/(recent|search)$/.test(path) || isCategory)) return null;
    if (isCategory) {
      if (!onlyParams(target, new Set(['limit']))) return null;
      const limit = target.searchParams.get('limit');
      if (limit && !/^(?:[1-9]|[1-9][0-9]|100)$/.test(limit)) return null;
    } else if (path.endsWith('/search')) {
      if (!onlyParams(target, new Set(['query']))) return null;
      const q = target.searchParams.get('query') || '';
      const mintList = q.length <= 6000 && /^[1-9A-HJ-NP-Za-km-z,]+$/.test(q);
      const text = q.length <= 80 && /^[\p{L}\p{N} ._$@#+-]+$/u.test(q);
      if (!q || !(mintList || text)) return null;
    } else if (target.search) return null;
    return { name: 'jupiter', ttl: 90, accept: 'application/json', hub: true };
  }

  if (host === 'api.gopluslabs.io') {
    if (!/^\/api\/v1\/token_security\/(1|56|8453)$/.test(path) || !onlyParams(target, new Set(['contract_addresses']))) return null;
    if (!validAddressList(target.searchParams.get('contract_addresses'))) return null;
    return { name: 'goplus', ttl: 60, accept: 'application/json', hub: true };
  }

  if (host === 'api.rugcheck.xyz') {
    if (!/^\/v1\/tokens\/[1-9A-HJ-NP-Za-km-z]{32,44}\/report(?:\/summary)?$/.test(path) || target.search) return null;
    return { name: 'rugcheck', ttl: 45, accept: 'application/json', hub: true };
  }

  if (host === 'api.honeypot.is') {
    if (path !== '/v2/IsHoneypot' || !onlyParams(target, new Set(['address', 'chainID']))) return null;
    const address = target.searchParams.get('address');
    const chain = target.searchParams.get('chainID');
    if (!address || !/^(0x)?[a-fA-F0-9]{40}$/.test(address) || !['1', '56', '8453'].includes(chain || '')) return null;
    return { name: 'honeypot', ttl: 45, accept: 'application/json', hub: true };
  }

  if (host === 'api.dexscreener.com') {
    if (env.ALLOW_DEXSCREENER !== 'true') return { disabled: true, name: 'dexscreener' };
    const ok = path === '/token-profiles/latest/v1' || path === '/token-boosts/latest/v1' || path === '/latest/dex/search' || /^\/latest\/dex\/tokens\/[A-Za-z0-9,]+$/.test(path);
    if (!ok || !onlyParams(target, new Set(['q']))) return null;
    return { name: 'dexscreener', ttl: path.includes('/search') ? 20 : 45, accept: 'application/json' };
  }

  if (host === 'api.fxtwitter.com') {
    if (!/^\/[A-Za-z0-9_]{1,15}$/.test(path) || target.search) return null;
    return { name: 'fxtwitter', ttl: 900, accept: 'application/json', hub: true };
  }

  if (host === 't.me') {
    if (!/^\/s\/[A-Za-z0-9_]{3,64}$/.test(path) || target.search) return null;
    return { name: 'telegram-web', ttl: 30, accept: 'text/html' };
  }
  return null;
}

async function boundedBody(response, maxBytes) {
  const announced = Number(response.headers.get('Content-Length') || 0);
  if (announced > maxBytes) throw new Error('Provider response exceeded the configured size limit.');
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > maxBytes) throw new Error('Provider response exceeded the configured size limit.');
  return bytes;
}

export async function onRequest(context) {
  const { request, env } = context;
  // Pages Functions expose waitUntil directly on the context (there is no `ctx` property).
  const waitUntil = typeof context.waitUntil === 'function' ? context.waitUntil.bind(context) : context.ctx?.waitUntil?.bind(context.ctx);
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: { ...BASE_HEADERS, Allow: 'GET' } });
  const requestUrl = new URL(request.url);
  const raw = requestUrl.searchParams.get('url');
  if (!raw || raw.length > 8000) return Response.json({ error: 'Missing or oversized provider URL.' }, { status: 400, headers: BASE_HEADERS });

  let target;
  try { target = new URL(raw); } catch { return Response.json({ error: 'Invalid provider URL.' }, { status: 400, headers: BASE_HEADERS }); }
  const policy = allowedTarget(target, env);
  if (policy?.disabled) return Response.json({ error: 'DexScreener adapter disabled by default pending terms/permission review.' }, { status: 451, headers: BASE_HEADERS });
  if (!policy) return Response.json({ error: 'Provider host, path, or query is not allowlisted.' }, { status: 403, headers: BASE_HEADERS });

  // GeckoTerminal and Jupiter are called ONLY through the Hub Durable Object: one global limiter and
  // one shared cache keep the whole site inside the providers' free-tier limits.
  if (policy.hub && env.HUB) {
    const ipHub = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (rateLimit(ipHub, 'hub:' + policy.name, 40)) return Response.json({ error: `Per-visitor throttle reached for ${policy.name}. Retry after one minute.` }, { status: 429, headers: { ...BASE_HEADERS, 'Retry-After': '60' } });
    try {
      const stub = env.HUB.get(env.HUB.idFromName('main'));
      const hubRes = await stub.fetch(`https://hub.internal/through?ttl=${policy.ttl * 1000}&url=${encodeURIComponent(target.toString())}`, { headers: { 'X-Client-Ip': ipHub } });
      const body = await boundedBody(hubRes, MAX_RESPONSE_BYTES);
      const out = new Headers(BASE_HEADERS);
      out.set('Content-Type', hubRes.headers.get('Content-Type') || policy.accept);
      for (const h of ['Retry-After', 'X-Hub-Age', 'X-Hub-Source']) if (hubRes.headers.get(h)) out.set(h, hubRes.headers.get(h));
      out.set('X-Memevanta-Provider', policy.name);
      return new Response(body, { status: hubRes.status, headers: out });
    } catch (error) {
      return Response.json({ error: 'Hub request failed.', provider: policy.name }, { status: 502, headers: BASE_HEADERS });
    }
  }

  // Check the edge cache before counting a request against the per-visitor throttle.
  const cacheKey = new Request(requestUrl.toString(), { method: 'GET' });
  let cached;
  try { cached = await caches.default.match(cacheKey); } catch { cached = null; }
  if (cached) return cached;

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  const limit = policy.name === 'gecko' ? 9 : policy.name === 'goplus' ? 24 : 90;
  if (rateLimit(ip, policy.name, limit)) return Response.json({ error: `Local edge throttle reached for ${policy.name}. Retry after one minute.` }, { status: 429, headers: { ...BASE_HEADERS, 'Retry-After': '60' } });

  const headers = { Accept: policy.accept };
  if (policy.name === 'jupiter' && env.JUPITER_API_KEY) headers['x-api-key'] = env.JUPITER_API_KEY;
  if (policy.name === 'goplus' && env.GOPLUS_ACCESS_TOKEN) headers.Authorization = `Bearer ${env.GOPLUS_ACCESS_TOKEN}`;

  try {
    const upstream = await fetch(target.toString(), { method: 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    if (upstream.status >= 300 && upstream.status < 400) return Response.json({ error: 'Provider redirect rejected.' }, { status: 502, headers: BASE_HEADERS });
    const body = await boundedBody(upstream, MAX_RESPONSE_BYTES);
    const outHeaders = new Headers(BASE_HEADERS);
    const contentType = upstream.headers.get('Content-Type') || policy.accept;
    outHeaders.set('Content-Type', contentType);
    outHeaders.set('Cache-Control', upstream.ok ? `public, max-age=0, s-maxage=${policy.ttl}` : 'no-store');
    outHeaders.set('X-Memevanta-Provider', policy.name);
    const response = new Response(body, { status: upstream.status, headers: outHeaders });
    if (upstream.ok) {
      try { const put = caches.default.put(cacheKey, response.clone()); if (waitUntil) waitUntil(put); else await put; } catch { /* cache is best-effort */ }
    }
    return response;
  } catch (error) {
    return Response.json({ error: 'Provider request failed.', provider: policy.name, detail: String(error?.message || error).slice(0, 180) }, { status: 502, headers: BASE_HEADERS });
  }
}
