# MEMEVANTA V3.9 — Cloudflare Workers (static assets + 24/7 Hub) + GitHub

> **Deploy default = ONE Worker** (`wrangler.jsonc`, command `npx wrangler deploy`). The Pages variant is `wrangler.pages.jsonc` (see `PANDUAN_PAGES_ID.md`).
>
> **V3.9**: Cloudflare Pages guide (`PANDUAN_PAGES_ID.md`), fast data for new coins, DexScreener-first search, server tracker and AI Tracker. See `CHANGES_V3_9.md`.


MEMEVANTA is a read-only meme-coin discovery, security-signal and on-chain research dashboard. The frontend (`public/`) is served as static assets and the `/api/*` endpoints run in one Worker (`src/worker.js`, which reuses the handlers in `functions/api/`). Deployed with Cloudflare **Workers Builds** (Git integration), whose default deploy command is `npx wrangler deploy`.

> No scanner can promise to discover every token or pool. The app reports provider gaps and stale data rather than inventing results. This is not a security certification.

## 1. Repository structure (must be at the repository root)

```text
.github/workflows/ci.yml     # optional CI (hidden dot-folder)
.gitignore                   # hidden dot-file
dev.vars.example             # blank example for local dev
package.json
wrangler.jsonc               # Cloudflare config (Worker + static assets)
schema.sql                   # optional D1 schema
src/worker.js                # Worker entry: routes /api/*, serves assets, cron trigger
src/hub.js                   # Hub Durable Object: 24/7 feed refresh + global provider rate limiter
functions/api/               # API handlers: _middleware, health, feed, provider, solana-rpc, cases
public/                      # index.html + _headers (static site)
tests/                       # check, smoke, structure and live verification scripts
README.md  PANDUAN_DEPLOY_ID.md  SECURITY.md  COVERAGE.md  RESEARCH_NOTES.md  TEST_REPORT.md
```

If GitHub shows one extra folder (e.g. `memevanta/`) at the first level, either move the files to the root or set **Root directory** to that folder in Cloudflare (section 3).

**Hidden files:** `.github` and `.gitignore` start with a dot and are skipped by many file pickers. Cloudflare does not need them, but CI and secret protection do. Use `git add -A && git push`, or create them via GitHub **Add file → Create new file** (type `.github/workflows/ci.yml`).

## 2. Upload to GitHub

```bash
git init -b main
git add -A
git commit -m "MEMEVANTA V3.4"
git remote add origin https://github.com/YOUR-USER/memevanta.git
git push -u origin main
```

The browser uploader accepts up to 100 files per upload and 25 MiB per file; this package has ~27 files. Never upload `.dev.vars`, `.env`, API keys, private RPC URLs, wallet secrets or seed phrases.

## 3. Deploy with Cloudflare Workers Builds

In Cloudflare: **Workers & Pages → Create → connect GitHub → select the repository.** Use:

| Setting | Value |
|---|---|
| Project / Worker name | `memevanta` (must equal `name` in `wrangler.jsonc`) |
| Production branch | `main` |
| Root directory | blank (or the folder that contains `wrangler.jsonc`, e.g. `memevanta`) |
| Build command | leave blank |
| Deploy command | `npx wrangler deploy` (the default) |

Deploy. The site is served at `https://memevanta.<your-subdomain>.workers.dev`. Then verify:

```bash
node tests/verify-deploy.mjs https://memevanta.<your-subdomain>.workers.dev
```

or open `/` and `/api/health` in a browser (`/api/health` must return JSON with booleans only).

If the Worker name in the dashboard differs from `name` in `wrangler.jsonc`, either rename the project or edit `name` in `wrangler.jsonc` to match, then commit.

## 4. First deployment: keep it safe and simple

Do not bind D1, keep `ENABLE_PUBLIC_CASE_WRITES` and `ALLOW_DEXSCREENER` unset or `false`, and add no API credentials until the no-secret deployment works. `keep_vars` is enabled in `wrangler.jsonc`, so variables you add in the dashboard survive later deployments.

## 5. Optional secrets

Worker → **Settings → Variables and Secrets**, type **Secret**: `JUPITER_API_KEY`, `HELIUS_API_KEY` or `SOLANA_RPC_URL` (one is enough), `GOPLUS_ACCESS_TOKEN`. Never place credentials in GitHub files. After changing secrets, trigger a new deployment if the values are not picked up.

## 6. Protections and limits

- Provider proxy: fixed HTTPS hosts, paths and query parameters; redirects rejected; responses capped at 2 MB; keys injected server-side only.
- Solana RPC proxy: three read-only methods; transaction submission rejected.
- D1 optional; public case writes disabled by default.
- Security headers: static pages via `public/_headers`; API responses via `functions/api/_middleware.js`.
- In-memory rate limits are per isolate, not global; add Cloudflare edge rate limiting before heavy public use. The Cache API only works on custom domains, so provider caching is best-effort on `workers.dev`.
- Local history lives in the browser; use the JSON backup in Settings.

Free plan quotas change; check the current Workers limits (requests/day, CPU time, subrequests) in Cloudflare docs before scaling. See [SECURITY.md](SECURITY.md), [COVERAGE.md](COVERAGE.md), [RESEARCH_NOTES.md](RESEARCH_NOTES.md), [TEST_REPORT.md](TEST_REPORT.md).

## 6b. How it stays real-time 24/7 (V3.5)

```text
cron (every minute, runs with nobody online)
        │
        ▼
 Hub Durable Object ── the ONLY caller of GeckoTerminal / Jupiter ── global limiter (≤9 Gecko calls/min, Jupiter ≥2.2 s apart)
        │  stores the raw JSON snapshot in its SQLite storage
        ▼
 /api/feed  ◄── browser reads it on load (screener fills at once) and every 20 s
 PumpPortal WebSocket (free new-token + migration stream) ── straight to the browser
```

- First visit, new deploy or a missed cron: `/api/feed` refreshes on demand (lazy refresh), so the screener is never empty.
- Provider 429/5xx/invalid JSON: old data keeps being served and is labelled stale; the Hub backs off (honours `Retry-After`) and recovers by itself.
- If `/api/feed` is unreachable the browser automatically falls back to the older direct polling loops.
- Per minute the Hub uses ≈4–5 GeckoTerminal calls (documented public limit: 10/min) and ≈1–2 Jupiter calls; it never exceeds 9 / 24.
- Workers Free budget: cron 1,440 invocations/day + visitors. Each open tab polls `/api/feed` every 30 s (≈2,900 requests/day per tab that stays open all day; hidden tabs poll every 90 s). With the 100,000 requests/day Workers Free quota, plan for roughly 30 tabs open 24 h, or many more short visits. Static files (HTML) are free and unlimited. Beyond that use the $5 Workers Paid plan or add a custom domain with Cloudflare caching.
- Optional but recommended: a free Jupiter key (https://portal.jup.ag) as the `JUPITER_API_KEY` secret (1 req/s instead of 0.5).
- Optional monitoring: the `uptime.yml` GitHub workflow checks `/api/health` every 15 minutes and emails you through GitHub if data goes stale. Set the repository variable `SITE_URL`.

## 7. Local development (Node.js 20+, no install needed)

```bash
npm run check && npm test
cp dev.vars.example .dev.vars
npm run dev          # npx wrangler@4 dev
```

## 8. Optional D1

```bash
npx wrangler d1 create memevanta
npx wrangler d1 execute memevanta --remote --file=schema.sql
```

Add the `d1_databases` entry shown (commented) in `wrangler.jsonc` with binding `MEMEVANTA_DB` and the real `database_id`, commit, and confirm `/api/health` shows `"d1": true`. Keep public writes disabled until Turnstile or Cloudflare Access protects the endpoint.

## 9. Troubleshooting

| Symptom | Fix |
|---|---|
| Build error: `wrangler.jsonc` not found | Root directory is wrong; point it at the folder that contains `wrangler.jsonc`. |
| Build warns about a name mismatch | Make the dashboard project name equal `name` in `wrangler.jsonc`. |
| Dashboard hides/does not show a Pages option | Expected: Cloudflare now prefers Workers for new projects. This repo is built for that path. |
| `/api/health` returns 404 or HTML | Deployed an older commit, or `run_worker_first` was removed from `wrangler.jsonc`. |
| `/api/provider` 429 | Local per-IP throttle or the provider's own limit; wait one minute. |
| `/api/provider` 451 for DexScreener | Intentional default. DexScreener's API terms forbid products whose primary purpose competes with DexScreener (a screener is exactly that) and forbid making the API available to third parties, so it stays off. |
| Screener empty right after deploy | Open `/api/health`: `hub.bound` must be `true`. If `false`, the Durable Object migration did not deploy: redeploy the latest commit. The first `/api/feed` call fills the data (up to ~20 s once). |
| Source chip says "server snapshot stale" | Look at `/api/health` → `hub.feeds[...].fails` and `err`. A provider is rate-limiting or down; data refreshes by itself when it recovers. |
| Jupiter chip red / HTTP 401 | Add a free `JUPITER_API_KEY` secret. |
| CSP errors in the console | Add the host to `connect-src` in `public/_headers`, or route it through `/api/provider`. |


## 6c. V3.6 – Pencarian, deteksi keamanan, lab forensik, visual

- **Search bar** kini mencari ke server (`/api/lookup?q=`): GeckoTerminal `search/pools` (semua chain) + Jupiter search (nama/ticker/mint), di-cache 60 dtk di Hub, batas 40/menit/IP. Hasil dipilih -> koin masuk tabel dan di-pin (tetap tampil 6 jam), lalu diaudit otomatis.
- **Scanner keamanan 24/7** di Hub (cron tiap menit): RugCheck (Solana) + Honeypot.is & GoPlus (EVM), cache 30 menit, kuota per-provider konservatif. Hasil dikirim lewat `/api/feed` (`sec`).
- **Lab Forensik**: "Scan holders (multi-source)" memakai Gecko token info, RPC Solana publik (fallback otomatis jika tidak ada `SOLANA_RPC_URL`/`HELIUS_API_KEY`), RugCheck topHolders, GoPlus (EVM), dan menampilkan status tiap sumber. Audit manual kini mencari base *dan* quote token.
- **Visual**: hero + globe neon, strip statistik, kartu KPI ber-sparkline, chip filter, score ring, kartu status server.
- Dievaluasi tapi TIDAK diaktifkan: DexScreener (ToS melarang), DexPaprika & Blockscout (ToS/format respons belum terverifikasi).
