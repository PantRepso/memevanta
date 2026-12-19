const WRITE_RATE = new Map();
const READ_RATE = new Map();
const RETENTION_DAYS = 90;
const MAX_EVENT_BYTES = 120_000;

function limited(ip) {
  const now = Date.now();
  let slot = WRITE_RATE.get(ip);
  if (!slot || now - slot.start > 60 * 60_000) slot = { start: now, count: 0 };
  slot.count++;
  WRITE_RATE.set(ip, slot);
  if (WRITE_RATE.size > 5000) for (const [k, v] of WRITE_RATE) if (now - v.start > 2 * 60 * 60_000) WRITE_RATE.delete(k);
  return slot.count > 12;
}

function limitedRead(ip) {
  const now = Date.now();
  let slot = READ_RATE.get(ip);
  if (!slot || now - slot.start > 60_000) slot = { start: now, count: 0 };
  slot.count++;
  READ_RATE.set(ip, slot);
  if (READ_RATE.size > 5000) for (const [k, v] of READ_RATE) if (now - v.start > 120_000) READ_RATE.delete(k);
  return slot.count > 30;
}

function validWallet(value) {
  return typeof value === 'string' && ( /^0x[a-fA-F0-9]{40}$/.test(value) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value) );
}
function sameOrigin(request) {
  const origin = request.headers.get('Origin');
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(request.url).origin; }
  catch { return false; }
}


export async function onRequest({ request, env }) {
  const db = env.MEMEVANTA_DB;
  if (!db) return Response.json({ enabled: false, reason: 'D1 is not configured.', cases: [] }, { status: 200, headers: { 'Cache-Control': 'no-store' } });

  if (request.method === 'GET') {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (limitedRead(ip)) return Response.json({ error: 'Case read throttle reached.' }, { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': '60' } });
    const limit = Math.max(1, Math.min(100, Number(new URL(request.url).searchParams.get('limit')) || 100));
    const cutoff = Math.floor(Date.now() / 1000) - RETENTION_DAYS * 86400;
    try {
      const [caseRows, walletRows] = await Promise.all([
        db.prepare('SELECT event_json FROM cases WHERE occurred_at >= ? ORDER BY occurred_at DESC LIMIT ?').bind(cutoff, limit).all(),
        db.prepare(`SELECT wallet, chain, GROUP_CONCAT(DISTINCT token) AS tokens,
          SUM(CASE WHEN role IN ('early_buyer','early_buyer_seller') THEN 1 ELSE 0 END) AS early_count,
          SUM(CASE WHEN sell_usd > 0 THEN 1 ELSE 0 END) AS seller_events,
          MAX(observed_at) AS last_seen
          FROM wallet_observations WHERE observed_at >= ? GROUP BY wallet, chain ORDER BY last_seen DESC LIMIT 400`).bind(cutoff).all()
      ]);
      const cases = (caseRows.results || []).map(row => { try { return JSON.parse(row.event_json); } catch { return null; } }).filter(Boolean);
      const walletPatterns = (walletRows.results || []).map(row => ({
        wallet: row.wallet, chain: row.chain, tokens: String(row.tokens || '').split(',').filter(Boolean).slice(0, 30),
        earlyCount: Number(row.early_count) || 0, sellerEvents: Number(row.seller_events) || 0, lastSeen: (Number(row.last_seen) || 0) * 1000
      }));
      return Response.json({ enabled: true, cases, walletPatterns, retentionDays: RETENTION_DAYS }, { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
      return Response.json({ enabled: false, reason: 'D1 read failed.', detail: String(error?.message || error).slice(0, 160), cases: [] }, { status: 503 });
    }
  }

  if (request.method === 'POST') {
    if (env.ENABLE_PUBLIC_CASE_WRITES !== 'true') return Response.json({ error: 'Public case writes are disabled by default. Enable only after adding abuse protection (for example, Turnstile or Cloudflare Access).' }, { status: 503 });
    if (!sameOrigin(request)) return Response.json({ error: 'Same-origin browser request required for case writes.' }, { status: 403 });
    if (!(request.headers.get('Content-Type') || '').toLowerCase().startsWith('application/json')) return Response.json({ error: 'Content-Type application/json required.' }, { status: 415 });
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (limited(ip)) return Response.json({ error: 'Case write limit reached.' }, { status: 429, headers: { 'Retry-After': '3600' } });
    let payload;
    try {
      const bytes = await request.arrayBuffer();
      if (bytes.byteLength > MAX_EVENT_BYTES) return Response.json({ error: 'Event payload too large.' }, { status: 413 });
      payload = JSON.parse(new TextDecoder().decode(bytes));
    } catch { return Response.json({ error: 'Invalid or oversized JSON body.' }, { status: 400 }); }
    const event = payload?.event;
    if (!event || typeof event !== 'object' || typeof event.id !== 'string' || event.id.length > 120 || typeof event.kind !== 'string' || event.kind.length > 60) return Response.json({ error: 'Invalid event payload.' }, { status: 400 });
    const eventJson = JSON.stringify(event);
    if (new TextEncoder().encode(eventJson).byteLength > MAX_EVENT_BYTES) return Response.json({ error: 'Event object too large.' }, { status: 413 });
    const now = Math.floor(Date.now() / 1000);
    const occurredAtMs = Number(event.t);
    const occurredAt = Number.isFinite(occurredAtMs) ? Math.max(now - RETENTION_DAYS * 86400, Math.min(now + 300, Math.floor(occurredAtMs / 1000))) : now;
    const observations = Array.isArray(payload.observations) ? payload.observations.slice(0, 20) : [];
    const statements = [db.prepare('INSERT INTO cases (event_id, chain, token, kind, occurred_at, event_json, saved_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(event_id) DO UPDATE SET event_json=excluded.event_json, occurred_at=excluded.occurred_at, saved_at=excluded.saved_at')
      .bind(event.id, String(event.chain || 'unknown').slice(0, 24), String(event.token || '').slice(0, 100), event.kind.slice(0, 60), occurredAt, eventJson, now)];
    for (const item of observations) {
      if (!validWallet(item?.wallet)) continue;
      const role = ['seller', 'early_buyer', 'early_buyer_seller'].includes(item.role) ? item.role : 'observed';
      const sellUsd = Math.max(0, Math.min(1e12, Number(item.sellUsd) || 0));
      const buyUsd = Math.max(0, Math.min(1e12, Number(item.buyUsd) || 0));
      const txCount = Math.max(0, Math.min(1e7, Math.floor(Number(item.txCount) || 0)));
      const obsId = `${event.id}:${item.wallet}:${role}`.slice(0, 240);
      statements.push(db.prepare('INSERT INTO wallet_observations (observation_id, event_id, wallet, chain, token, role, buy_usd, sell_usd, tx_count, observed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(observation_id) DO UPDATE SET buy_usd=excluded.buy_usd, sell_usd=excluded.sell_usd, tx_count=excluded.tx_count, observed_at=excluded.observed_at')
        .bind(obsId, event.id, item.wallet, String(event.chain || 'unknown').slice(0, 24), String(event.token || '').slice(0, 100), role, buyUsd, sellUsd, txCount, now));
    }
    try {
      statements.push(db.prepare('DELETE FROM cases WHERE occurred_at < ?').bind(now - RETENTION_DAYS * 86400));
      statements.push(db.prepare('DELETE FROM wallet_observations WHERE observed_at < ?').bind(now - RETENTION_DAYS * 86400));
      await db.batch(statements);
      return Response.json({ ok: true, saved: true, observationsAccepted: observations.filter(x => validWallet(x?.wallet)).length }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
      return Response.json({ error: 'D1 write failed.', detail: String(error?.message || error).slice(0, 160) }, { status: 503 });
    }
  }

  return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, POST' } });
}
