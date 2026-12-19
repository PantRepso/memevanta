// Pure-function tests for the tracker helpers (no network, no database).
import assert from 'node:assert/strict';
import { clean, poolsFromGecko, pairsToMetrics, computeSignals, levelOf, parseAIText, extractJSON, sanitizeReport, reconcile, buildEvidence, validToken } from '../src/tracker.js';

const MINT = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
assert.equal(clean('EV<b>IL ignore'), 'EVbIL ignore');
assert.ok(!/[<>\n\u0000]/.test(clean('<script>alert(1)</script>\n')));
assert.ok(validToken('solana', MINT) && !validToken('solana', 'short') && validToken('eth', '0x' + 'a'.repeat(40)) && !validToken('doge', MINT));

// Gecko pool -> metrics
const body = { data: [{ id: 'solana_p', attributes: { address: 'p', base_token_price_usd: '0.5', reserve_in_usd: '1000', volume_usd: { h1: '50', h24: '100' }, price_change_percentage: { h1: '-45' }, transactions: { h1: { buys: 1, sells: 40 } } }, relationships: { base_token: { data: { id: 'solana_' + MINT } } } }], included: [{ id: 'solana_' + MINT, attributes: { symbol: 'AGENC', name: 'AgenC' } }] };
const [m] = poolsFromGecko(body, 'solana');
assert.equal(m.key, 'solana:' + MINT); assert.equal(m.sym, 'AGENC'); assert.equal(m.liq, 1000); assert.equal(m.pc1h, -45);
assert.equal(poolsFromGecko({ data: [{ id: 'x', relationships: { base_token: { data: { id: 'base_notanaddress' } } } }] }, 'base').length, 0, 'invalid addresses dropped');
assert.equal(poolsFromGecko(null, 'solana').length, 0);

// DexScreener pair -> metrics picks the deepest pool of the requested token only
const pairs = [{ chainId: 'solana', pairAddress: 'a', baseToken: { address: MINT, symbol: 'A', name: 'A' }, liquidity: { usd: 10 } }, { chainId: 'solana', pairAddress: 'b', baseToken: { address: MINT, symbol: 'A', name: 'A' }, liquidity: { usd: 900 } }, { chainId: 'solana', pairAddress: 'c', baseToken: { address: 'other', symbol: 'Z', name: 'Z' }, liquidity: { usd: 99999 } }];
assert.equal(pairsToMetrics(pairs, 'solana', MINT).pool, 'b'); assert.equal(pairsToMetrics(pairs, 'solana', 'nope'), null); assert.equal(pairsToMetrics({}, 'solana', MINT), null);

// signals
const now = Date.now();
const sig = computeSignals({ ...m, created: now - 5 * 60_000 }, { now, liqMax60: 4000, sec: { status: 'DANGEROUS', source: 'RugCheck', flags: ['Mint Authority still enabled'] } });
const kinds = Object.fromEntries(sig.map(s => [s.kind, s.sev]));
assert.equal(kinds.LIQUIDITY_DROP, 'high'); assert.equal(kinds.PRICE_CRASH, 'high'); assert.equal(kinds.SELL_PRESSURE, 'medium'); assert.equal(kinds.SECURITY_DANGER, 'high'); assert.equal(kinds.NEW_POOL, 'info');
assert.equal(levelOf(sig), 'high'); assert.equal(levelOf([]), 'none'); assert.equal(levelOf([{ sev: 'info' }]), 'info');
assert.deepEqual(computeSignals({ liq: null, vol24: null }, { now }), [], 'missing data produces no invented signals');

// AI answer handling
assert.equal(parseAIText({ choices: [{ message: { content: 'hi' } }] }), 'hi'); assert.equal(parseAIText({ response: 'old' }), 'old'); assert.equal(parseAIText({ result: { response: 'r' } }), 'r'); assert.equal(parseAIText({}), null);
assert.deepEqual(extractJSON('text ```json\n{"a":1}\n``` tail'), { a: 1 }); assert.equal(extractJSON('no json'), null); assert.equal(extractJSON('{broken'), null);
const ok = sanitizeReport({ verdict: 'caution', confidence: 'high', summary: 'x<script>', reasons: Array(9).fill('r'.repeat(500)), checks: ['a'] });
assert.ok(ok && ok.reasons.length === 5 && ok.reasons[0].length === 160 && !/[<>]/.test(ok.summary));
assert.equal(sanitizeReport({ verdict: 'totally safe', summary: 'x' }), null, 'unknown verdicts rejected'); assert.equal(sanitizeReport({ verdict: 'watch' }), null); assert.equal(sanitizeReport(null), null);
assert.equal(reconcile({ verdict: 'watch', summary: 's' }, [{ sev: 'high' }]).verdict, 'caution'); assert.equal(reconcile({ verdict: 'watch', summary: 's' }, []).verdict, 'watch'); assert.equal(reconcile({ verdict: 'high_risk', summary: 's' }, [{ sev: 'high' }]).verdict, 'high_risk');

// evidence packet lists what is missing
const ev = buildEvidence({ m, now });
assert.ok(ev.dataGaps.some(g => /security/.test(g)) && ev.dataGaps.some(g => /history/.test(g)) && ev.security === null && ev.history.length === 0);
console.log('Tracker helper tests passed: metrics, signals, sanitising, AI parsing, guard rails.');
