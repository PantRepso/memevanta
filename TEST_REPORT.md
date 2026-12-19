# MEMEVANTA V3.5 test report

Run on Node 22 (17 Dec 2026). `npm run check && npm test` all pass.

| Area | What was verified |
|---|---|
| Hub (`tests/hub.test.mjs`, real SQLite behind a Durable Object storage shim, fake clock, fake providers) | Cold-start fill in one request; 3 simulated hours of cron ticks: GeckoTerminal never above 9 calls in any rolling 60 s (max 8, average 4.67/min), Solana feeds never older than 60 s before a refresh; on-demand bursts throttled; 429 → global back-off, no hammering, stale data still served, automatic recovery; HTTP 500 and invalid JSON never overwrite good data; state survives object eviction without a refresh stampede; Jupiter key sent only to Jupiter. |
| Real Workers runtime (`wrangler dev`, workerd) | SQLite Durable Object, `/api/feed`, `/api/health`, cron handler (`/cdn-cgi/handler/scheduled`) all run; provider outage (sandbox has no provider access) is handled with recorded failures, no 500s. `wrangler deploy --dry-run` accepts the config and bindings. |
| Browser (Playwright/Chromium against a mock snapshot server) | 160 pools from 4 chains rendered in the screener ~0.6 s after load, no page errors; snapshot endpoint down → no errors, legacy loops take over after 15 s. |
| Security (`tests/smoke.mjs`, `tests/security-check.mjs`) | Allowlists (incl. new Jupiter category paths with strict `limit`), redirect/size guards, per-visitor throttle in front of the Hub, Hub-only provider access, `since` sanitising, secret scan, DexScreener default-off. |

Not verifiable from the build sandbox: live calls to GeckoTerminal/Jupiter/PumpPortal and a real Cloudflare deployment (outbound access to those hosts is blocked here). Run `node tests/verify-deploy.mjs https://YOUR-SITE` after deploying.


## V3.6
- `npm run check`, `npm test` (smoke + hub + secret scan) lulus; smoke kini mencakup /api/lookup dan path provider baru.
- Playwright (mock server): pencarian PUNGIN & AgenC menampilkan hasil, klik menambah baris ter-pin, tanpa error halaman.
- `wrangler deploy --dry-run` OK.
- Tidak bisa diuji dari sandbox: endpoint live GeckoTerminal/Jupiter/RugCheck, field holder Gecko `/info`, RPC publik.
