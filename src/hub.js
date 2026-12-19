// MEMEVANTA Hub — one Durable Object (SQLite-backed, available on the Workers Free plan).
//
// Why it exists: every provider rate limit (GeckoTerminal ~10 calls/min, Jupiter 0.5-1 req/s) is
// enforced per client IP. When each visitor's browser polls providers on its own, the dashboard is
// slow to fill and quickly hits 429. The Hub is the ONLY place that calls those providers:
//   * a cron trigger (every minute) refreshes a fixed set of discovery feeds and stores the raw JSON;
//   * browsers read the stored snapshot from /api/feed, so the screener fills on the first request;
//   * a global rolling-window limiter guarantees we stay under each provider's free limit no matter
//     how many visitors there are, and honours 429/Retry-After with back-off;
//   * stale data is served (and labelled) instead of an error whenever a provider is unavailable.

import { BASE58 as _B58, EVMADDR as _EVM, DEX_CHAIN, poolsFromGecko, pairsToMetrics, computeSignals, levelOf, heatOf, sevRank, buildEvidence, AI_SYSTEM, parseAIText, extractJSON, sanitizeReport, reconcile, validToken, normTok } from './tracker.js';

const GECKO = 'https://api.geckoterminal.com/api/v2';
const DEX = 'https://api.dexscreener.com';
const JUP = 'https://api.jup.ag/tokens/v2';
const WSOL = 'So11111111111111111111111111111111111111112';
const NETS = ['solana', 'base', 'bsc', 'eth'];
const SEARCH_TERMS = ['pump', 'pepe', 'dog', 'cat', 'ai', 'trump', 'moon', 'baby', 'meme', 'sol', 'bnb', 'bonk', 'wif', 'frog', 'elon', 'goat', 'inu', 'grok', 'agent', 'king', 'pnut', 'chill'];

// Hard provider budgets (rolling 60 s). GeckoTerminal documents 10 calls/minute for the public API;
// we never exceed 9 and keep room for on-demand reads (manual audit, trade tape).
const LIMITS = {
  gecko: { windowMs: 60_000, max: 9, onDemandMax: 7 },
  jupiter: { windowMs: 60_000, max: 24, spacingMs: 2200 }, // keyless 0.5 req/s; with a key 1 req/s
  // Security providers publish no firm free-tier numbers; these are deliberately conservative caps of our own.
  rugcheck: { windowMs: 60_000, max: 18, onDemandMax: 12 },
  goplus: { windowMs: 60_000, max: 18, onDemandMax: 12 },
  honeypot: { windowMs: 60_000, max: 18, onDemandMax: 12 },
  // DexScreener documents 60/min for profile endpoints and lists no figure for search/pairs; we stay far below 300/min.
  dexscreener: { windowMs: 60_000, max: 100, onDemandMax: 80 },
  fxtwitter: { windowMs: 60_000, max: 30, onDemandMax: 30 }
};
const TRACK_MAX = 30, BUCKET_MS = 300_000, TRACK_WRITE_CAP = 50_000;
const AI_TTL = 30 * 60_000, AI_MODEL_DEFAULT = '@cf/google/gemma-4-26b-a4b-it';
const MIN_TTL = { rugcheck: 300_000, goplus: 300_000, honeypot: 300_000, fxtwitter: 900_000 }; // shared cache for security lookups
const SEC_TTL = 30 * 60_000, SEC_RETRY = 5 * 60_000;
const BASE58 = _B58, EVMADDR = _EVM;
const CHAIN_ID = { eth: 1, bsc: 56, base: 8453 };
const MAX_BODY_BYTES = 1_500_000;
const FETCH_TIMEOUT_MS = 10_000;

export const FEEDS = [
  ...NETS.flatMap(n => ['new_pools', 'trending_pools'].map(k => ({
    key: `g:${n}:${k}`, provider: 'gecko', url: `${GECKO}/networks/${n}/${k}?include=base_token,dex`,
    ttl: n === 'solana' ? 60_000 : 180_000, pri: n === 'solana' ? 1 : 2
  }))),
  { key: 'g:solprice', provider: 'gecko', url: `${GECKO}/simple/networks/solana/token_price/${WSOL}`, ttl: 300_000, pri: 3 },
  { key: 'j:recent', provider: 'jupiter', url: `${JUP}/recent`, ttl: 120_000, pri: 2 },
  { key: 'j:toptrending', provider: 'jupiter', url: `${JUP}/toptrending/1h?limit=50`, ttl: 120_000, pri: 2 }
];
const FEED_BY_URL = new Map(FEEDS.map(f => [f.url, f]));
const PROVIDER_HOST = { 'api.geckoterminal.com': 'gecko', 'api.jup.ag': 'jupiter', 'api.rugcheck.xyz': 'rugcheck', 'api.gopluslabs.io': 'goplus', 'api.honeypot.is': 'honeypot', 'api.dexscreener.com': 'dexscreener', 'api.fxtwitter.com': 'fxtwitter' };

const now = () => Date.now();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra } });

export class Hub {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.sql = state.storage.sql;
    this.mem = new Map();            // on-demand response cache: url -> {body,status,at,ttl}
    this.inflight = new Map();       // url -> Promise (single-flight)
    const names = Object.keys(LIMITS);
    this.calls = Object.fromEntries(names.map(n => [n, []]));   // timestamps of recent outbound calls
    this.blocked = Object.fromEntries(names.map(n => [n, 0]));  // provider-wide back-off (429 / Retry-After)
    this.block429 = Object.fromEntries(names.map(n => [n, 0]));
    this.nextJup = 0;
    this.running = null;
    this.rl = new Map();             // per-client rolling counters (global because the Hub is a single object)
    this.board = [];                 // latest tracked tokens (computed in memory, persisted every 5 minutes)
    this.tkSeen = 0; this.tkAt = 0; this.lastBucket = 0; this.sigSeen = new Map(); this.boardCache = null;
    this.tcache = new Map();         // net:address -> {pair, at}: shared market data for tokens that visitors ask about
    this.trackWrites = { day: '', n: 0 }; this.aiBlockedUntil = 0; this.aiAutoAt = 0;
    this.state.blockConcurrencyWhile(async () => this.init());
  }

  init() {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS feed (
      key TEXT PRIMARY KEY, provider TEXT NOT NULL, url TEXT NOT NULL, body TEXT, status INTEGER,
      ok_at INTEGER NOT NULL DEFAULT 0, tried_at INTEGER NOT NULL DEFAULT 0, fails INTEGER NOT NULL DEFAULT 0, err TEXT)`);
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT)');
    this.sql.exec(`CREATE TABLE IF NOT EXISTS sec (
      key TEXT PRIMARY KEY, net TEXT NOT NULL, token TEXT NOT NULL, status TEXT NOT NULL, flags TEXT, source TEXT,
      extra TEXT, at INTEGER NOT NULL, err TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS track (key TEXT PRIMARY KEY, net TEXT NOT NULL, token TEXT NOT NULL, sym TEXT, name TEXT, seen_at INTEGER NOT NULL, level TEXT, heat REAL, m TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS thist (b INTEGER NOT NULL, key TEXT NOT NULL, px REAL, liq REAL, vol REAL, buys INTEGER, sells INTEGER, PRIMARY KEY (b, key)) WITHOUT ROWID`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS signals (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL, sym TEXT, kind TEXT NOT NULL, sev TEXT NOT NULL, at INTEGER NOT NULL, detail TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS ai (key TEXT PRIMARY KEY, at INTEGER NOT NULL, model TEXT, trigger_kind TEXT, verdict TEXT, report TEXT)`);
    // Seed the rolling windows from the last attempts so a freshly evicted object cannot burst.
    const t = now();
    for (const r of this.sql.exec('SELECT provider, tried_at FROM feed WHERE tried_at > ?', t - 60_000)) {
      if (this.calls[r.provider]) this.calls[r.provider].push(r.tried_at);
    }
  }

  // ---------- limiter ----------
  used(provider) {
    const { windowMs } = LIMITS[provider];
    const t = now();
    const arr = this.calls[provider] = this.calls[provider].filter(x => t - x < windowMs);
    return arr.length;
  }
  canCall(provider, onDemand) {
    const t = now();
    if (this.blocked[provider] > t) return false;
    const cap = onDemand ? (LIMITS[provider].onDemandMax ?? LIMITS[provider].max) : LIMITS[provider].max;
    return this.used(provider) < cap;
  }
  reserve(provider) { this.calls[provider].push(now()); }

  // Per-client limiter. Consistent for every visitor because there is exactly one Hub; lives in memory (no database writes).
  tooMany(ip, bucket, max, windowMs = 60_000) {
    const t = now(), k = bucket + ':' + ip;
    let e = this.rl.get(k);
    if (!e || t - e.s >= windowMs) e = { s: t, n: 0 };
    e.n++; this.rl.set(k, e);
    if (this.rl.size > 4000) for (const [kk, v] of this.rl) if (t - v.s > 3_700_000) this.rl.delete(kk);
    return e.n > max;
  }

  // ---------- meta ----------
  getMeta(k) { const r = [...this.sql.exec('SELECT v FROM meta WHERE k = ?', k)][0]; return r ? r.v : null; }
  setMeta(k, v) { this.sql.exec('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, String(v)); }

  // ---------- upstream fetch ----------
  headersFor(provider) {
    const h = { Accept: provider === 'gecko' ? 'application/json;version=20230203' : 'application/json', 'User-Agent': 'memevanta-hub/3.9 (+read-only meme coin dashboard)' };
    if (provider === 'jupiter' && this.env.JUPITER_API_KEY) h['x-api-key'] = this.env.JUPITER_API_KEY;
    return h;
  }

  // Performs exactly one outbound request. Caller has already checked and reserved the budget.
  async upstream(provider, url) {
    if (provider === 'jupiter') {
      // Serialise Jupiter calls: >=2.2 s apart keyless, >=1.1 s with a key.
      const spacing = this.env.JUPITER_API_KEY ? LIMITS.jupiter.spacingMs / 2 : LIMITS.jupiter.spacingMs;
      const slot = Math.max(now(), this.nextJup);
      this.nextJup = slot + spacing;
      if (slot - now() > 0) await sleep(slot - now());
    }
    const res = await fetch(url, { method: 'GET', headers: this.headersFor(provider), redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (res.status >= 300 && res.status < 400) return { ok: false, status: 502, err: 'redirect rejected' };
    if (res.status === 429) {
      const ra = Number(res.headers.get('Retry-After')) || 0;
      // Escalate once per blocking episode (parallel in-flight requests that all get 429 must not compound it).
      if (this.blocked[provider] <= now()) {
        this.block429[provider] = Math.min(600_000, Math.max(60_000, (this.block429[provider] || 30_000) * 2));
        this.blocked[provider] = now() + Math.max(ra * 1000, this.block429[provider]);
      }
      return { ok: false, status: 429, err: 'provider rate limited' };
    }
    const announced = Number(res.headers.get('Content-Length') || 0);
    if (announced > MAX_BODY_BYTES) return { ok: false, status: 502, err: 'response too large' };
    const text = await res.text();
    if (text.length > MAX_BODY_BYTES) return { ok: false, status: 502, err: 'response too large' };
    if (!res.ok) return { ok: false, status: res.status, err: `HTTP ${res.status}` };
    try { JSON.parse(text); } catch { return { ok: false, status: 502, err: 'invalid JSON' }; }
    this.block429[provider] = 0;
    return { ok: true, status: res.status, body: text };
  }

  async refreshFeed(f) {
    this.reserve(f.provider);
    let r;
    try { r = await this.upstream(f.provider, f.url); }
    catch (e) { r = { ok: false, status: 0, err: String(e?.name === 'TimeoutError' ? 'timeout' : e?.message || e).slice(0, 120) }; }
    const t = now(); // completion time: lets clients use `since` without missing parallel updates
    if (r.ok) {
      this.sql.exec(`INSERT INTO feed (key, provider, url, body, status, ok_at, tried_at, fails, err) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL)
        ON CONFLICT(key) DO UPDATE SET body = excluded.body, status = excluded.status, ok_at = excluded.ok_at, tried_at = excluded.tried_at, fails = 0, err = NULL, url = excluded.url`,
        f.key, f.provider, f.url, r.body, r.status, t, t);
    } else {
      this.sql.exec(`INSERT INTO feed (key, provider, url, body, status, ok_at, tried_at, fails, err) VALUES (?, ?, ?, NULL, ?, 0, ?, 1, ?)
        ON CONFLICT(key) DO UPDATE SET status = excluded.status, tried_at = excluded.tried_at, fails = fails + 1, err = excluded.err`,
        f.key, f.provider, f.url, r.status, t, r.err);
    }
    return r.ok;
  }

  rows() {
    const out = new Map();
    for (const r of this.sql.exec('SELECT key, provider, url, status, ok_at, tried_at, fails, err FROM feed')) out.set(r.key, r);
    return out;
  }

  // Which feeds should be refreshed now? Oldest-relative-to-TTL first; failing feeds back off.
  dueFeeds(rows, t, force = false) {
    const due = [];
    for (const f of FEEDS) {
      const r = rows.get(f.key);
      const age = r?.ok_at ? t - r.ok_at : Infinity;
      const since = r?.tried_at ? t - r.tried_at : Infinity;
      const backoff = r?.fails ? Math.min(300_000, 20_000 * 2 ** Math.min(r.fails, 4)) : 0;
      if (since < backoff) continue;
      if (!force && age < f.ttl * 0.85) continue;
      due.push({ f, score: (age === Infinity ? 1e9 : age / f.ttl) - f.pri * 0.01 });
    }
    return due.sort((a, b) => b.score - a.score).map(x => x.f);
  }

  // Token ids for one shared Jupiter enrichment call (Solana pools + Jupiter trending), max 100.
  enrichIds() {
    const ids = new Set();
    const take = key => {
      const r = [...this.sql.exec('SELECT body FROM feed WHERE key = ?', key)][0];
      if (!r?.body) return;
      let j; try { j = JSON.parse(r.body); } catch { return; }
      if (Array.isArray(j)) { for (const z of j) if (z?.id) ids.add(z.id); return; }
      for (const p of j?.data || []) {
        const id = p?.relationships?.base_token?.data?.id || '';
        if (id.startsWith('solana_')) ids.add(id.slice(7));
      }
    };
    take('j:toptrending'); take('g:solana:trending_pools'); take('g:solana:new_pools');
    return [...ids].filter(x => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(x)).slice(0, 100);
  }

  async runRefresh(reason) {
    const t0 = now();
    let rows = this.rows();
    const cold = ![...rows.values()].some(r => r.ok_at);
    const due = this.dueFeeds(rows, t0, false);
    const maxGecko = cold ? 8 : 5; // keep room under the 9-per-minute hard cap
    const geckoRoom = this.blocked.gecko > t0 ? 0 : Math.max(0, Math.min(maxGecko, LIMITS.gecko.max - this.used('gecko')));
    const jupRoom = this.blocked.jupiter > t0 ? 0 : Math.max(0, Math.min(3, LIMITS.jupiter.max - this.used('jupiter')));
    const jobs = [];
    let gecko = 0, jup = 0;
    for (const f of due) {
      if (f.provider === 'gecko') { if (gecko >= geckoRoom) continue; gecko++; jobs.push(f); }
      else { if (jup >= jupRoom) continue; jup++; jobs.push(f); }
    }
    // Gecko calls are independent; run them in parallel. Jupiter calls are serialised by upstream().
    await Promise.allSettled(jobs.map(f => this.refreshFeed(f)));

    // Rotating pool search (replaces the old per-browser search loop). One call per ~2 minutes.
    rows = this.rows();
    const sr = rows.get('g:search');
    const searchDue = !sr?.tried_at || t0 - sr.tried_at >= 120_000;
    if (searchDue && this.canCall('gecko', false) && this.used('gecko') <= 6) {
      const n = Number(this.getMeta('search_i') || 0);
      const term = SEARCH_TERMS[n % SEARCH_TERMS.length];
      this.setMeta('search_i', n + 1);
      await this.refreshFeed({ key: 'g:search', provider: 'gecko', url: `${GECKO}/search/pools?query=${encodeURIComponent(term)}` });
    }

    // Shared Jupiter enrichment for the tokens shown in the feeds above (one call, up to 100 mints).
    const er = this.rows().get('j:enrich');
    if ((!er?.ok_at || t0 - er.ok_at >= 110_000) && (!er?.tried_at || t0 - er.tried_at >= 20_000) && this.canCall('jupiter', false)) {
      const ids = this.enrichIds();
      if (ids.length) await this.refreshFeed({ key: 'j:enrich', provider: 'jupiter', url: `${JUP}/search?query=${ids.join(',')}` });
    }

    try { await this.runSecScan(); } catch { /* scanner problems must not break the feed refresh */ }
    try { this.runTracker(); } catch (e) { console.error('tracker', String(e?.message || e)); }
    try { await this.autoTriage(); } catch (e) { console.error('ai triage', String(e?.message || e)); }
    this.setMeta('refresh_at', now());
    this.setMeta('refresh_reason', reason);
    return { reason, calls: jobs.length, ms: now() - t0 };
  }

  refresh(reason) {
    if (this.running) return this.running;      // single-flight
    this.running = this.runRefresh(reason).finally(() => { this.running = null; });
    return this.running;
  }

  // ---------- read-through for on-demand calls from /api/provider ----------
  async through(url, ttl) {
    let u;
    try { u = new URL(url); } catch { return json({ error: 'bad url' }, 400); }
    const provider = PROVIDER_HOST[u.hostname];
    if (!provider || u.protocol !== 'https:') return json({ error: 'not a hub provider' }, 400);
    const t = now();
    ttl = Math.max(ttl, MIN_TTL[provider] || 0);

    const feed = FEED_BY_URL.get(u.toString());
    if (feed) {
      const r = [...this.sql.exec('SELECT body, status, ok_at FROM feed WHERE key = ?', feed.key)][0];
      if (r?.body && t - r.ok_at < Math.max(feed.ttl * 3, 300_000)) {
        return new Response(r.body, { status: 200, headers: { 'Content-Type': 'application/json', 'X-Hub-Age': String(Math.round((t - r.ok_at) / 1000)), 'X-Hub-Source': 'snapshot' } });
      }
    }
    const hit = this.mem.get(u.toString());
    if (hit && t - hit.at < ttl) return new Response(hit.body, { status: 200, headers: { 'Content-Type': 'application/json', 'X-Hub-Age': String(Math.round((t - hit.at) / 1000)), 'X-Hub-Source': 'cache' } });

    const key = u.toString();
    if (!this.inflight.has(key)) {
      const task = (async () => {
        if (!this.canCall(provider, true) || (provider === 'jupiter' && this.nextJup - now() > 8000)) return { ok: false, status: 429, err: 'hub budget used' };
        this.reserve(provider);
        try { return await this.upstream(provider, key); }
        catch (e) { return { ok: false, status: 502, err: String(e?.message || e).slice(0, 120) }; }
      })().finally(() => this.inflight.delete(key));
      this.inflight.set(key, task);
    }
    const r = await this.inflight.get(key);
    if (r.ok) {
      this.mem.set(key, { body: r.body, at: now() });
      if (this.mem.size > 200) for (const [k, v] of this.mem) { if (now() - v.at > 120_000) this.mem.delete(k); if (this.mem.size <= 150) break; }
      return new Response(r.body, { status: 200, headers: { 'Content-Type': 'application/json', 'X-Hub-Age': '0', 'X-Hub-Source': 'upstream' } });
    }
    if (hit) return new Response(hit.body, { status: 200, headers: { 'Content-Type': 'application/json', 'X-Hub-Age': String(Math.round((now() - hit.at) / 1000)), 'X-Hub-Source': 'stale-cache' } });
    const retry = Math.max(5, Math.ceil(((this.blocked[provider] || 0) - now()) / 1000) || 15);
    return json({ error: r.status === 429 ? `Hub throttle for ${provider}; retry later.` : 'Provider request failed.', provider, detail: r.err }, r.status === 429 ? 429 : 502, { 'Retry-After': String(Math.min(retry, 120)) });
  }

  // ---------- 24/7 security scanner (shared by every visitor) ----------
  secCandidates() {
    const out = [], seen = new Set();
    const order = ['g:solana:trending_pools', 'g:solana:new_pools', 'g:base:trending_pools', 'g:bsc:trending_pools', 'g:eth:trending_pools', 'g:base:new_pools', 'g:bsc:new_pools', 'g:eth:new_pools'];
    for (const key of order) {
      const r = [...this.sql.exec('SELECT body FROM feed WHERE key = ?', key)][0];
      if (!r?.body) continue;
      let j; try { j = JSON.parse(r.body); } catch { continue; }
      for (const p of j?.data || []) {
        const id = p?.relationships?.base_token?.data?.id || '', i = id.indexOf('_');
        if (i < 1) continue;
        const net = id.slice(0, i); let tok = id.slice(i + 1);
        if (net === 'solana' ? !BASE58.test(tok) : !(CHAIN_ID[net] && EVMADDR.test(tok))) continue;
        if (net !== 'solana') tok = tok.toLowerCase();
        const k = `${net}:${tok}`;
        if (!seen.has(k)) { seen.add(k); out.push({ net, tok, key: k }); }
      }
    }
    return out;
  }

  async guarded(provider, url) {
    if (!this.canCall(provider, false)) return { ok: false, status: 429, err: 'budget' };
    this.reserve(provider);
    try { return await this.upstream(provider, url); } catch (e) { return { ok: false, status: 0, err: String(e?.message || e).slice(0, 100) }; }
  }

  async scanToken({ net, tok, key }) {
    let res;
    if (net === 'solana') {
      let r = await this.guarded('rugcheck', `https://api.rugcheck.xyz/v1/tokens/${tok}/report/summary`);
      if (!r.ok && r.status !== 429 && r.status !== 0) r = await this.guarded('rugcheck', `https://api.rugcheck.xyz/v1/tokens/${tok}/report`);
      res = r.ok ? classifySolana(JSON.parse(r.body)) : { status: 'API_ERROR', err: r.err || `HTTP ${r.status}` };
      res.source = 'RugCheck';
    } else {
      const ci = CHAIN_ID[net];
      const hp = await this.guarded('honeypot', `https://api.honeypot.is/v2/IsHoneypot?address=${tok}&chainID=${ci}`);
      const gp = await this.guarded('goplus', `https://api.gopluslabs.io/api/v1/token_security/${ci}?contract_addresses=${tok}`);
      res = hp.ok ? classifyEvm(JSON.parse(hp.body), gp.ok ? JSON.parse(gp.body) : null, tok) : { status: 'API_ERROR', err: hp.err || `HTTP ${hp.status}` };
      res.source = 'Honeypot.is';
    }
    this.sql.exec(`INSERT INTO sec (key, net, token, status, flags, source, extra, at, err) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET status = excluded.status, flags = excluded.flags, source = excluded.source, extra = excluded.extra, at = excluded.at, err = excluded.err`,
      key, net, tok, res.status, JSON.stringify(res.flags || []), res.source, JSON.stringify(res.extra || null), now(), res.err || null);
    return res.status;
  }

  async runSecScan() {
    const t = now();
    const have = new Map();
    for (const r of this.sql.exec('SELECT key, status, at FROM sec')) have.set(r.key, r);
    const due = this.secCandidates().filter(c => {
      const r = have.get(c.key);
      if (!r) return true;
      return t - r.at > (r.status === 'API_ERROR' ? SEC_RETRY : SEC_TTL);
    });
    const sol = due.filter(c => c.net === 'solana').slice(0, 2), evm = due.filter(c => c.net !== 'solana').slice(0, 1);
    for (const c of [...sol, ...evm]) {
      try { await this.scanToken(c); } catch (e) { /* one bad token must never stop the scan */ }
    }
    this.sql.exec('DELETE FROM sec WHERE at < ?', t - 6 * 3_600_000);
    return sol.length + evm.length;
  }

  // ---------- search / contract lookup (one cached answer for every visitor) ----------
  async lookup(q) {
    q = String(q || '').trim().slice(0, 80);
    if (q.length < 2) return json({ error: 'query too short' }, 400);
    const ck = 'lk:' + q.toLowerCase();
    const hit = this.mem.get(ck);
    if (hit && now() - hit.at < 60_000) return new Response(hit.body, { headers: { 'Content-Type': 'application/json', 'X-Hub-Source': 'cache' } });
    if (this.inflight.has(ck)) { const b = await this.inflight.get(ck); return new Response(b, { headers: { 'Content-Type': 'application/json', 'X-Hub-Source': 'shared' } }); }
    const task = (async () => {
      const fetchBody = async url => { const r = await this.through(url, 60_000); return r.ok ? await r.text() : { error: r.status === 429 ? 'throttled' : 'unavailable' }; };
      const isMint = BASE58.test(q), isEvm = EVMADDR.test(q);
      const dexOn = this.env.DISABLE_DEXSCREENER !== 'true';
      // DexScreener is the primary search (text, ticker and contract on every chain, one call). GeckoTerminal is the
      // fallback when it fails or finds nothing, which also keeps the scarce 10/min Gecko budget for the feeds.
      const jobs = {};
      if (dexOn) jobs.dexscreener = fetchBody(`${DEX}/latest/dex/search?q=${encodeURIComponent(q)}`);
      if (!isEvm) jobs.jupiter = fetchBody(`${JUP}/search?query=${encodeURIComponent(q)}`);
      const keys = Object.keys(jobs), vals = await Promise.all(Object.values(jobs));
      const parts = [], errs = {};
      keys.forEach((k, i) => { if (typeof vals[i] === 'string') parts.push(`${JSON.stringify(k)}:${vals[i]}`); else errs[k] = vals[i].error; });
      let dexEmpty = !dexOn;
      if (dexOn) { const di = keys.indexOf('dexscreener'); dexEmpty = typeof vals[di] !== 'string' || !/"pairs":\s*\[\s*\{/.test(vals[di].slice(0, 400)); }
      if (dexEmpty) {
        const g = await fetchBody(`${GECKO}/search/pools?query=${encodeURIComponent(q)}`);
        if (typeof g === 'string') parts.push(`"gecko":${g}`); else errs.gecko = g.error;
      }
      return `{"ok":true,"q":${JSON.stringify(q)},"kind":${JSON.stringify(isMint ? 'mint' : isEvm ? 'evm' : 'text')},"at":${now()},"errors":${JSON.stringify(errs)}${parts.length ? ',' + parts.join(',') : ''}}`;
    })().finally(() => this.inflight.delete(ck));
    this.inflight.set(ck, task);
    const body = await task;
    if (!body.includes('"errors":{}')) { /* partial result: cache briefly only */ this.mem.set(ck, { body, at: now() - 45_000 }); }
    else this.mem.set(ck, { body, at: now() });
    return new Response(body, { headers: { 'Content-Type': 'application/json', 'X-Hub-Source': 'upstream' } });
  }

  // ---------- snapshot ----------
  async feedResponse(since) {
    const t = now();
    const refreshAt = Number(this.getMeta('refresh_at') || 0);
    const rows0 = this.rows();
    const empty = ![...rows0.values()].some(r => r.ok_at);
    // Lazy refresh: first ever visit, or the cron trigger has not run for >2 minutes.
    if (empty || t - refreshAt > 120_000) {
      const p = this.refresh('lazy');
      if (empty) await Promise.race([p, sleep(20_000)]); else void p.catch(() => {});
    }
    const parts = [];
    const rows = this.rows();
    let newest = 0;
    for (const f of [...FEEDS, { key: 'g:search' }, { key: 'j:enrich' }]) {
      const m = rows.get(f.key);
      if (!m) continue;
      newest = Math.max(newest, m.ok_at);
      let body = 'null';
      if (m.ok_at >= since && m.ok_at > 0) {
        const r = [...this.sql.exec('SELECT body FROM feed WHERE key = ?', f.key)][0];
        if (r?.body) body = r.body; // already validated JSON text; concatenated, never re-parsed
      }
      parts.push(`${JSON.stringify(f.key)}:{"okAt":${m.ok_at},"triedAt":${m.tried_at},"status":${m.status ?? 0},"fails":${m.fails},"err":${JSON.stringify(m.err || null)},"body":${body}}`);
    }
    const sec = {};
    for (const r of this.sql.exec('SELECT key, status, flags, source, extra, at, err FROM sec WHERE at >= ?', since)) {
      sec[r.key] = { s: r.status, f: JSON.parse(r.flags || '[]'), src: r.source, x: JSON.parse(r.extra || 'null'), at: r.at, e: r.err };
      newest = Math.max(newest, r.at);
    }
    const hub = { now: t, refreshAt: Number(this.getMeta('refresh_at') || 0), cronAt: Number(this.getMeta('cron_at') || 0), newest, since };
    return new Response(`{"ok":true,"hub":${JSON.stringify(hub)},"sec":${JSON.stringify(sec)},"feeds":{${parts.join(',')}}}`, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  }

  stats() {
    const t = now();
    const feeds = {};
    for (const r of this.rows().values()) feeds[r.key] = { ageSec: r.ok_at ? Math.round((t - r.ok_at) / 1000) : null, fails: r.fails, status: r.status, err: r.err };
    const secRows = [...this.sql.exec('SELECT status, COUNT(*) AS n FROM sec GROUP BY status')].reduce((o, r) => (o[r.status] = r.n, o), {});
    return { now: t, sec: secRows, refreshAt: Number(this.getMeta('refresh_at') || 0), cronAt: Number(this.getMeta('cron_at') || 0), budget: { gecko: this.used('gecko'), jupiter: this.used('jupiter'), rugcheck: this.used('rugcheck'), goplus: this.used('goplus'), honeypot: this.used('honeypot'), dexscreener: this.used('dexscreener') }, ai: this.aiInfo(), tracked: this.board.length, blocked: Object.fromEntries(Object.keys(LIMITS).map(n => [n, Math.max(0, this.blocked[n] - t)])), feeds };
  }


  // ---------- tracker: one server-side computation for every visitor ----------
  trackerDay() { return new Date(now()).toISOString().slice(0, 10); }
  runTracker() {
    const t = now();
    let newest = 0;
    const order = ['g:solana:trending_pools', 'g:solana:new_pools', 'g:base:trending_pools', 'g:bsc:trending_pools', 'g:eth:trending_pools', 'g:base:new_pools', 'g:bsc:new_pools', 'g:eth:new_pools'];
    const all = new Map();
    for (const key of order) {
      const r = [...this.sql.exec('SELECT body, ok_at FROM feed WHERE key = ?', key)][0];
      if (!r?.body) continue;
      newest = Math.max(newest, r.ok_at);
      let j; try { j = JSON.parse(r.body); } catch { continue; }
      for (const m of poolsFromGecko(j, key.split(':')[1])) { const o = all.get(m.key); if (!o || (m.liq || 0) > (o.liq || 0)) all.set(m.key, m); }
    }
    if (!all.size) return;
    if (newest <= this.tkSeen && t - this.tkAt < 300_000) return; // nothing new since the last pass
    this.tkSeen = newest; this.tkAt = t;
    const bucket = Math.floor(t / BUCKET_MS);
    const sec = new Map();
    for (const r of this.sql.exec('SELECT key, status, flags, source, at FROM sec')) sec.set(r.key, { status: r.status, flags: JSON.parse(r.flags || '[]'), source: r.source, at: r.at });
    const peak = new Map();
    for (const r of this.sql.exec('SELECT key, MAX(liq) AS l FROM thist WHERE b >= ? GROUP BY key', bucket - 12)) peak.set(r.key, r.l);
    const scored = [];
    for (const m of all.values()) {
      const signals = computeSignals(m, { now: t, liqMax60: peak.get(m.key) || 0, sec: sec.get(m.key) });
      scored.push({ m, signals, level: levelOf(signals), heat: heatOf(m, signals) });
    }
    scored.sort((a, b) => b.heat - a.heat);
    this.board = scored.slice(0, TRACK_MAX);
    this.boardCache = null;
    if (this.lastBucket === bucket) return;             // persist at most once per 5-minute bucket
    this.lastBucket = bucket;
    const day = this.trackerDay();
    if (this.trackWrites.day !== day) this.trackWrites = { day, n: 0 };
    if (this.trackWrites.n > TRACK_WRITE_CAP) return;    // daily write guard: keep the feed alive, pause history
    for (const e of this.board) {
      const { m } = e;
      this.sql.exec('INSERT OR REPLACE INTO thist (b, key, px, liq, vol, buys, sells) VALUES (?, ?, ?, ?, ?, ?, ?)', bucket, m.key, m.px, m.liq, m.vol1h, m.b1, m.s1);
      this.sql.exec(`INSERT INTO track (key, net, token, sym, name, seen_at, level, heat, m) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET sym = excluded.sym, name = excluded.name, seen_at = excluded.seen_at, level = excluded.level, heat = excluded.heat, m = excluded.m`,
        m.key, m.net, m.tok, m.sym, m.name, t, e.level, e.heat, JSON.stringify(m));
      this.trackWrites.n += 2;
      for (const s of e.signals) {
        if (sevRank(s.sev) < 1) continue;
        const sk = m.key + '|' + s.kind;
        if (t - (this.sigSeen.get(sk) || 0) < 30 * 60_000) continue;
        this.sigSeen.set(sk, t);
        this.sql.exec('INSERT INTO signals (key, sym, kind, sev, at, detail) VALUES (?, ?, ?, ?, ?, ?)', m.key, m.sym, s.kind, s.sev, t, s.detail);
        this.trackWrites.n++;
      }
    }
    if (this.sigSeen.size > 600) for (const [k, v] of this.sigSeen) if (t - v > 3_600_000) this.sigSeen.delete(k);
    if (bucket % 72 === 0) { // roughly every 6 hours
      this.sql.exec('DELETE FROM thist WHERE b < ?', bucket - 864); // 3 days
      this.sql.exec('DELETE FROM signals WHERE at < ?', t - 3 * 86_400_000);
      this.sql.exec('DELETE FROM track WHERE seen_at < ?', t - 24 * 3_600_000);
      this.sql.exec('DELETE FROM ai WHERE at < ?', t - 3 * 86_400_000);
    }
  }

  histFor(key, bucket) { return [...this.sql.exec('SELECT b, px, liq, vol, buys, sells FROM thist WHERE b >= ? AND key = ? ORDER BY b', bucket - 24, key)]; }
  secFor(key) { const r = [...this.sql.exec('SELECT status, flags, source, at FROM sec WHERE key = ?', key)][0]; return r ? { status: r.status, flags: JSON.parse(r.flags || '[]'), source: r.source, at: r.at } : null; }

  aiInfo() {
    const [d, n, a] = String(this.getMeta('ai_use') || '').split(':');
    const today = this.trackerDay(), used = d === today ? Number(n) || 0 : 0, auto = d === today ? Number(a) || 0 : 0;
    return { enabled: Boolean(this.env.AI) && this.env.DISABLE_AI !== 'true', model: this.env.AI_MODEL || AI_MODEL_DEFAULT, usedToday: used, autoToday: auto, dailyMax: Number(this.env.AI_DAILY_MAX) || 60, autoMax: Number(this.env.AI_AUTO_MAX) || 12, blockedSec: Math.max(0, Math.round((this.aiBlockedUntil - now()) / 1000)) };
  }
  aiCount(auto) { const i = this.aiInfo(); this.setMeta('ai_use', `${this.trackerDay()}:${i.usedToday + 1}:${i.autoToday + (auto ? 1 : 0)}`); }

  trackerResponse() {
    const t = now();
    if (this.boardCache && t - this.boardCache.at < 10_000) return new Response(this.boardCache.text, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Hub-Source': 'cache' } });
    const aiRows = new Map();
    for (const r of this.sql.exec("SELECT key, at, verdict FROM ai WHERE key LIKE '%:en' OR key LIKE '%:id'")) { const k = r.key.slice(0, r.key.lastIndexOf(':')); const o = aiRows.get(k); if (!o || r.at > o.at) aiRows.set(k, { at: r.at, verdict: r.verdict }); }
    const secRows = new Map();
    for (const r of this.sql.exec('SELECT key, status FROM sec')) secRows.set(r.key, r.status);
    const tracked = this.board.map(e => ({ key: e.m.key, net: e.m.net, token: e.m.tok, sym: e.m.sym, name: e.m.name, level: e.level, heat: e.heat, px: e.m.px, liq: e.m.liq, vol1h: e.m.vol1h, vol24: e.m.vol24, pc1h: e.m.pc1h, pc24: e.m.pc24, b1: e.m.b1, s1: e.m.s1, created: e.m.created, sec: secRows.get(e.m.key) || null, signals: e.signals.map(s => ({ k: s.kind, v: s.sev, d: s.detail })), ai: aiRows.get(e.m.key) || null }));
    const signals = [...this.sql.exec('SELECT key, sym, kind, sev, at, detail FROM signals ORDER BY id DESC LIMIT 40')];
    const text = JSON.stringify({ ok: true, now: t, trackedAt: this.tkAt, tracked, signals, ai: this.aiInfo(), note: 'Signals are deterministic rules over provider data. They flag things to review; they are not proof of fraud and not investment advice.' });
    this.boardCache = { at: t, text };
    return new Response(text, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  }

  // Batch market data for up to 30 tokens in ONE DexScreener call. Every visitor shares the per-token cache (15 s,
  // 45 s for tokens not indexed yet), so new coins get price / market cap / volume 5m-24h seconds after they appear.
  async tokensResponse(net, raw) {
    if (!DEX_CHAIN[net]) return json({ ok: false, error: 'Unsupported chain.' }, 400);
    const list = [...new Set(String(raw || '').split(',').map(x => x.trim()).filter(Boolean))].slice(0, 30);
    if (!list.length || !list.every(a => validToken(net, a))) return json({ ok: false, error: 'Provide 1-30 valid contract addresses.' }, 400);
    const addrs = list.map(a => normTok(net, a)), t = now();
    const fresh = a => { const c = this.tcache.get(`${net}:${a}`); return c && t - c.at < (c.pair ? 15_000 : 45_000); };
    const missing = addrs.filter(a => !fresh(a));
    let note = null;
    if (missing.length && this.env.DISABLE_DEXSCREENER !== 'true') {
      const r = await this.through(`${DEX}/tokens/v1/${DEX_CHAIN[net]}/${missing.join(',')}`, 10_000);
      if (r.ok) {
        let arr = []; try { arr = await r.json(); } catch { /* keep empty */ }
        const best = new Map();
        for (const x of Array.isArray(arr) ? arr : []) {
          const a = String(x?.baseToken?.address || ''), k = net === 'solana' ? a : a.toLowerCase();
          if (!k || x.chainId !== DEX_CHAIN[net]) continue;
          const o = best.get(k);
          if (!o || (Number(x.liquidity?.usd) || 0) > (Number(o.liquidity?.usd) || 0)) best.set(k, x);
        }
        for (const a of missing) {
          const x = best.get(a);
          this.tcache.set(`${net}:${a}`, { at: t, pair: x ? { chainId: x.chainId, dexId: x.dexId, pairAddress: x.pairAddress, url: x.url, baseToken: x.baseToken, priceUsd: x.priceUsd, priceChange: x.priceChange, txns: x.txns, volume: x.volume, liquidity: x.liquidity, fdv: x.fdv, marketCap: x.marketCap, pairCreatedAt: x.pairCreatedAt, info: x.info ? { imageUrl: x.info.imageUrl, websites: (x.info.websites || []).slice(0, 3), socials: (x.info.socials || []).slice(0, 4) } : null } : null });
        }
      } else note = r.status === 429 ? 'throttled' : 'unavailable';
      if (this.tcache.size > 3000) for (const [k, v] of this.tcache) if (t - v.at > 300_000) this.tcache.delete(k);
    }
    const pairs = [], none = [];
    for (const a of addrs) { const c = this.tcache.get(`${net}:${a}`); if (c?.pair) pairs.push(c.pair); else none.push(a); }
    return new Response(JSON.stringify({ ok: true, at: t, pairs, none, note }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  }

  async metricsFor(net, tok) {
    const key = `${net}:${tok}`;
    const hit = this.board.find(e => e.m.key === key);
    if (hit) return { m: hit.m, signals: hit.signals };
    const r = await this.through(`${DEX}/tokens/v1/${DEX_CHAIN[net]}/${tok}`, 120_000);
    if (!r.ok) return null;
    let j; try { j = await r.json(); } catch { return null; }
    const m = pairsToMetrics(j, net, tok);
    if (!m) return null;
    const bucket = Math.floor(now() / BUCKET_MS);
    const peak = [...this.sql.exec('SELECT MAX(liq) AS l FROM thist WHERE b >= ? AND key = ?', bucket - 12, key)][0]?.l || 0;
    return { m, signals: computeSignals(m, { now: now(), liqMax60: peak, sec: this.secFor(key) }) };
  }

  async aiResponse(net, token, lang) {
    if (!validToken(net, token)) return json({ ok: false, error: 'Use a supported chain (solana, eth, bsc, base) and a valid contract address.' }, 400);
    token = normTok(net, token);
    return this.analyze(net, token, { lang, trigger: 'user' });
  }

  // Shared AI analysis: cached for 30 minutes, single-flight per token, hard daily cap, never runs without evidence.
  async analyze(net, tok, { lang = 'en', trigger = 'user' } = {}) {
    const ck = `${net}:${tok}:${lang}`, info = this.aiInfo();
    const row = [...this.sql.exec('SELECT at, model, verdict, report, trigger_kind FROM ai WHERE key = ?', ck)][0];
    const fromRow = (stale) => json({ ok: true, cached: true, stale: Boolean(stale), at: row.at, model: row.model, trigger: row.trigger_kind, report: JSON.parse(row.report) });
    if (row && now() - row.at < AI_TTL) return fromRow(false);
    if (!info.enabled) return row ? fromRow(true) : json({ ok: false, error: 'AI analysis is not enabled on this deployment (Workers AI binding "AI" missing).' }, 503);
    const t = now();
    if (this.aiBlockedUntil > t || info.usedToday >= info.dailyMax || (trigger === 'auto' && info.autoToday >= info.autoMax)) {
      return row ? fromRow(true) : json({ ok: false, error: 'AI daily budget reached. Deterministic signals remain available; AI resumes after 00:00 UTC.' }, 429, { 'Retry-After': '600' });
    }
    const fk = 'ai:' + ck;
    if (!this.inflight.has(fk)) {
      const task = (async () => {
        const ev = await this.metricsFor(net, tok);
        if (!ev) return { status: 404, body: { ok: false, error: 'No market data found for this token yet. Brand-new or unindexed tokens cannot be analysed.' } };
        const packet = buildEvidence({ m: ev.m, hist: this.histFor(ev.m.key, Math.floor(now() / BUCKET_MS)), signals: ev.signals, sec: this.secFor(ev.m.key), now: now() });
        this.aiCount(trigger === 'auto');
        let out, tm;
        try {
          out = await Promise.race([
            this.env.AI.run(info.model, { messages: [{ role: 'system', content: AI_SYSTEM[lang] }, { role: 'user', content: JSON.stringify(packet) }], max_tokens: 900, temperature: 0.2, chat_template_kwargs: { enable_thinking: false } }),
            new Promise((_, rej) => { tm = setTimeout(() => rej(new Error('AI timeout')), 30_000); })
          ]);
          clearTimeout(tm);
        } catch (e) {
          clearTimeout(tm);
          const msg = String(e?.message || e);
          this.aiBlockedUntil = now() + (/limit|neuron|quota|capacity|4006/i.test(msg) ? 30 * 60_000 : 60_000);
          return { status: 502, body: { ok: false, error: 'AI model unavailable right now.', detail: msg.slice(0, 120) } };
        }
        const report = reconcile(sanitizeReport(extractJSON(parseAIText(out))), ev.signals);
        if (!report) return { status: 502, body: { ok: false, error: 'AI returned an unusable answer; nothing was stored.' } };
        const at = now();
        this.sql.exec(`INSERT INTO ai (key, at, model, trigger_kind, verdict, report) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET at = excluded.at, model = excluded.model, trigger_kind = excluded.trigger_kind, verdict = excluded.verdict, report = excluded.report`,
          ck, at, info.model, trigger, report.verdict, JSON.stringify(report));
        return { status: 200, body: { ok: true, cached: false, at, model: info.model, trigger, report, evidence: packet } };
      })().finally(() => this.inflight.delete(fk));
      this.inflight.set(fk, task);
    }
    const r = await this.inflight.get(fk);
    return json(r.body, r.status, r.status === 429 ? { 'Retry-After': '600' } : {});
  }

  // At most one automatic AI triage every 5 minutes, only for a token with an active high-severity signal and no fresh report.
  async autoTriage() {
    const info = this.aiInfo(), t = now();
    if (!info.enabled || info.autoToday >= info.autoMax || info.usedToday >= info.dailyMax || t - this.aiAutoAt < 300_000 || this.aiBlockedUntil > t) return;
    const pick = this.board.find(e => e.level === 'high' && ![...this.sql.exec('SELECT 1 FROM ai WHERE key = ? AND at > ?', `${e.m.key}:en`, t - 60 * 60_000)].length);
    if (!pick) return;
    this.aiAutoAt = t;
    await this.analyze(pick.m.net, pick.m.tok, { lang: 'en', trigger: 'auto' });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const ip = request.headers.get('X-Client-Ip') || 'unknown';
    const slow = (bucket, max, windowMs, retry = 60) => this.tooMany(ip, bucket, max, windowMs) ? json({ error: 'Too many requests. Please retry shortly.' }, 429, { 'Retry-After': String(retry) }) : null;
    try {
      if (url.pathname === '/tracker') return slow('trk', 60) || this.trackerResponse();
      if (url.pathname === '/tokens') return slow('tok', 20) || await this.tokensResponse(url.searchParams.get('net') || '', url.searchParams.get('addresses') || '');
      if (url.pathname === '/ai') {
        return slow('ai', 4) || slow('aih', 25, 3_600_000, 600) || await this.aiResponse(url.searchParams.get('net') || '', url.searchParams.get('token') || '', url.searchParams.get('lang') === 'id' ? 'id' : 'en');
      }
      if (url.pathname === '/lookup' && this.tooMany(ip, 'lk', 25)) return json({ ok: false, error: 'Search throttle reached. Retry in a minute.' }, 429, { 'Retry-After': '60' });
      if (url.pathname === '/through' && this.tooMany(ip, 'thr', 120)) return json({ error: 'Per-visitor throttle reached. Retry after one minute.' }, 429, { 'Retry-After': '60' });
      if (url.pathname === '/feed') return await this.feedResponse(Number(url.searchParams.get('since')) || 0);
      if (url.pathname === '/refresh') { this.setMeta('cron_at', now()); return json(await this.refresh('cron')); }
      if (url.pathname === '/through') return await this.through(url.searchParams.get('url') || '', Number(url.searchParams.get('ttl')) || 30_000);
      if (url.pathname === '/lookup') return await this.lookup(url.searchParams.get('q'));
      if (url.pathname === '/stats') return json(this.stats());
      return json({ error: 'not found' }, 404);
    } catch (e) {
      return json({ error: 'hub error', detail: String(e?.message || e).slice(0, 160) }, 500);
    }
  }
}


// ---------- classification (mirrors the browser logic; exported for tests) ----------
export function classifySolana(j) {
  const flags = []; let dangerous = false;
  if (!j || !Array.isArray(j.risks)) return { status: 'API_ERROR', err: 'RugCheck returned no verifiable risk list' };
  if (j.rugged === true) { dangerous = true; flags.push('rugged'); }
  for (const r of j.risks) {
    if (r?.level === 'danger') { dangerous = true; if (r.name) flags.push(String(r.name)); }
    else if (r?.level === 'warn' && r.name) flags.push(String(r.name));
  }
  const score = Number(j.score_normalised ?? j.score);
  return { status: dangerous ? 'DANGEROUS' : flags.length ? 'WARNING' : 'SAFE_CHECKED', flags, extra: { score: Number.isFinite(score) ? score : null } };
}

export function classifyEvm(hpJson, gpJson, tok) {
  const hr = hpJson?.honeypotResult, sim = hpJson?.simulationResult, flags = []; let dangerous = false;
  if (!hr || typeof hr !== 'object') return { status: 'API_ERROR', err: 'Honeypot.is returned no honeypot result' };
  if (hr.isHoneypot === true) { dangerous = true; flags.push('honeypot detected'); }
  const buy = Number(sim?.buyTax ?? sim?.buyTaxPercent), sell = Number(sim?.sellTax ?? sim?.sellTaxPercent);
  if (Number.isFinite(buy) && buy > 5) flags.push('buy tax ' + buy.toFixed(1) + '%');
  if (Number.isFinite(sell) && sell > 5) flags.push('sell tax ' + sell.toFixed(1) + '%');
  if (hpJson.simulationSuccess !== true || !sim) flags.push('simulation incomplete');
  const extra = { buyTax: Number.isFinite(buy) ? buy : null, sellTax: Number.isFinite(sell) ? sell : null, goplus: null };
  const gr = gpJson?.result?.[String(tok).toLowerCase()] || gpJson?.result?.[tok];
  if (gr) {
    const holders = Array.isArray(gr.holders) ? gr.holders : [];
    const raw = holders.reduce((sum, h) => sum + (Number(h.percent) || 0), 0);
    extra.goplus = { holderCount: Number(gr.holder_count) || null, holders: holders.slice(0, 10).map(h => ({ address: h.address, percent: Number(h.percent) || 0, tag: h.tag || '', isContract: h.is_contract })), top10Pct: raw <= 1.5 ? raw * 100 : raw, owner: gr.owner_address || gr.creator_address || '',
      flags: { mintable: gr.is_mintable, honeypot: gr.is_honeypot, blacklist: gr.is_blacklisted, ownerCanTakeBack: gr.can_take_back_ownership, pausable: gr.transfer_pausable } };
    if (gr.is_mintable === '1') flags.push('mint authority / mintable');
    if (gr.can_take_back_ownership === '1') flags.push('owner can take back ownership');
    if (gr.is_blacklisted === '1') flags.push('blacklist function');
    if (gr.transfer_pausable === '1') flags.push('transfers can be paused');
    if (gr.is_honeypot === '1') { dangerous = true; flags.push('GoPlus honeypot flag'); }
  }
  return { status: dangerous ? 'DANGEROUS' : flags.length ? 'WARNING' : 'SAFE_CHECKED', flags, extra };
}
