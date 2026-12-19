const RATE = new Map();
const ALLOWED_METHODS = new Set(['getTokenLargestAccounts', 'getTokenSupply', 'getMultipleAccounts']);
const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_REQUEST_BYTES = 12_000;
const MAX_RESPONSE_BYTES = 2_000_000;

function limited(ip) {
  const now = Date.now();
  let slot = RATE.get(ip);
  if (!slot || now - slot.start > 60_000) slot = { start: now, count: 0 };
  slot.count++;
  RATE.set(ip, slot);
  if (RATE.size > 5000) for (const [k, v] of RATE) if (now - v.start > 120_000) RATE.delete(k);
  return slot.count > 12;
}

function validParams(method, params) {
  if (!Array.isArray(params)) return false;
  if (method === 'getTokenLargestAccounts' || method === 'getTokenSupply') return params.length >= 1 && params.length <= 2 && typeof params[0] === 'string' && BASE58.test(params[0]);
  if (method === 'getMultipleAccounts') return params.length >= 1 && params.length <= 2 && Array.isArray(params[0]) && params[0].length >= 1 && params[0].length <= 20 && params[0].every(x => typeof x === 'string' && BASE58.test(x));
  return false;
}

export async function onRequest({ request, env }) {
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST', 'Cache-Control': 'no-store' } });
  const origin = request.headers.get('Origin');
  if (origin) {
    try { if (new URL(origin).origin !== new URL(request.url).origin) return Response.json({ error: 'Cross-origin request rejected.' }, { status: 403 }); }
    catch { return Response.json({ error: 'Invalid Origin header.' }, { status: 403 }); }
  }
  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (limited(ip)) return Response.json({ error: 'RPC request throttle reached. Retry after one minute.' }, { status: 429, headers: { 'Retry-After': '60' } });

  let body;
  try {
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > MAX_REQUEST_BYTES) return Response.json({ error: 'Request too large.' }, { status: 413 });
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch { return Response.json({ error: 'Invalid or oversized JSON body.' }, { status: 400 }); }

  const { method, params } = body || {};
  if (!ALLOWED_METHODS.has(method) || !validParams(method, params)) return Response.json({ error: 'RPC method or parameters are not allowlisted.' }, { status: 400 });

  // Preferred: your own private endpoint (SOLANA_RPC_URL or HELIUS_API_KEY). Without one we fall back to
  // free public endpoints, best effort only: they rate-limit hard and may disable getTokenLargestAccounts.
  let endpoints = [];
  if (env.SOLANA_RPC_URL) endpoints = [env.SOLANA_RPC_URL];
  else if (env.HELIUS_API_KEY) endpoints = [`https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(env.HELIUS_API_KEY)}`];
  const isPublic = endpoints.length === 0;
  if (isPublic) endpoints = ['https://solana-rpc.publicnode.com', 'https://api.mainnet-beta.solana.com'];

  let lastError = 'no endpoint';
  for (const endpoint of endpoints) {
    let parsed;
    try { parsed = new URL(endpoint); } catch { return Response.json({ error: 'Configured RPC URL is invalid.' }, { status: 500 }); }
    if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password) return Response.json({ error: 'Configured RPC URL must be HTTPS and contain no embedded credentials.' }, { status: 500 });
    try {
      const upstream = await fetch(parsed.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        redirect: 'manual',
        signal: AbortSignal.timeout(isPublic ? 8_000 : 12_000)
      });
      if (upstream.status >= 300 && upstream.status < 400) { lastError = 'redirect rejected'; continue; }
      const bytes = await upstream.arrayBuffer();
      if (bytes.byteLength > MAX_RESPONSE_BYTES) { lastError = 'response too large'; continue; }
      if (isPublic) { // try the next public endpoint on rate limit, server error, or an RPC-level error
        let ok = upstream.ok;
        if (ok) { try { ok = !JSON.parse(new TextDecoder().decode(bytes)).error; } catch { ok = false; } }
        if (!ok) { lastError = `HTTP ${upstream.status}`; continue; }
      }
      return new Response(bytes, { status: upstream.status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-RPC-Source': isPublic ? 'public-fallback' : 'configured' } });
    } catch (error) {
      lastError = String(error?.message || error).slice(0, 120);
    }
  }
  return Response.json({ error: isPublic ? 'No private Solana RPC is configured and the free public endpoints refused the request. Showing alternative holder data instead.' : 'Solana RPC upstream failed.', detail: lastError }, { status: isPublic ? 503 : 502 });
}
