# MEMEVANTA V3.9 — Cloudflare Pages ready, fast data for new coins, shared server processing, AI Tracker

Built on V3.6 (nothing rewritten; every V3.6 feature is kept). V3.9 = the V3.8 work (DexScreener search, tracker, AI) plus the Pages fixes below.

## Why coins showed N/A on pages.dev
Cloudflare Pages cannot host a Durable Object or a cron trigger (Cloudflare docs: "You cannot create and deploy a Durable Object within a Pages project"). V3.6/V3.8 put the Hub in the same project, so on pages.dev it did not exist and the site fell back to "Browser fallback mode": every tab called the providers itself, slowly, with rate limits. V3.9 moves the Hub into its own Worker (`hub-worker/`, name `memevanta-hub`) that Pages binds as `HUB`. Follow `PANDUAN_PAGES_ID.md`.

## Data fixes for new coins (all deployments)
* PumpPortal `create` events carry market cap, curve reserves and the dev buy; they were thrown away. They now appear immediately.
* New `GET /api/tokens` (Hub, one batched DexScreener call for up to 30 tokens, 15 s shared cache): coins that still lack price, market cap, liquidity or volume are filled within seconds with 5m/1h/6h/24h volume, transactions and price change. Pump.fun-only entries are converted to USD.
* GeckoTerminal often returns no `market_cap_usd` for new pools; FDV is now used (as DexScreener does) instead of N/A.
* Dashboard 6H/24H volume and 24H TXNs: previously the sum used whichever pool of a token was seen first, including stale ones. Now one pool per token (the deepest liquidity) and only data updated in the last 20 minutes. Values still come from GeckoTerminal/DexScreener pool data, so they can differ slightly from another site that sums all pools or uses a different timestamp.

## Audit of V3.6 (what was found)
| Finding | Status in V3.8 |
|---|---|
| Search used GeckoTerminal (10 calls/min shared with the feeds) + Jupiter; a search burst could starve the screener feeds | DexScreener is now the primary search (text, ticker, contract, all chains); GeckoTerminal is only the fallback. Still one cached answer for every visitor. |
| Per-IP limiters in `lookup`, `provider`, `solana-rpc` live in isolate memory (not consistent between isolates) | `/lookup`, `/through`, `/tracker`, `/ai` are now limited inside the Hub (one object = globally consistent, no database writes). The older per-isolate limiters remain as a first layer. |
| Every open tab polled `/api/feed` every 30 s, hidden tabs every 90 s, cases every 90 s | Visible 45 s, hidden 5 min, cases 5 min and paused in hidden tabs. `solp()` no longer calls Gecko while the server snapshot is alive (price already in the feed). |
| FxTwitter profile lookups were per browser | Now go through the Hub: one shared 15-minute cache for all visitors. |
| `SAFE_CHECKED` can be misread as a safety certificate | Internal value unchanged (UI already shows "Checked"); AI answers are never allowed to say safe (see below). |
| PumpPortal WebSocket runs per open tab only | Unchanged (a free-plan Durable Object cannot hold a socket 24/7 economically). Jupiter `recent`, Gecko `new_pools` and DexScreener search cover Pump.fun tokens meanwhile. |
| Telegram call-outs use per-user channel lists in each browser | Unchanged (settings are per user). |

## New
* **Server tracker** (Hub): every refresh it reads the 8 discovery feeds and computes, once for everyone, a board of the top 30 tokens with deterministic signals: `LIQUIDITY_DROP`, `PRICE_CRASH`, `SELL_PRESSURE`, `THIN_LIQUIDITY`, `VOLUME_SPIKE`, `NEW_POOL`, plus the RugCheck / Honeypot.is / GoPlus result. History is stored in 5-minute buckets for 3 days.
* **AI Tracker page** (`#ai-tracker`) + `GET /api/tracker` and `GET /api/ai`.
* **AI analysis** (Workers AI, default `@cf/google/gemma-4-26b-a4b-it`): the server builds one evidence packet, the model answers a strict JSON verdict (`insufficient_data | watch | caution | high_risk`), the answer is validated, cached 30 min and shared. Guard rails: token names are sanitised and travel only as data; the model is told it can never call a token safe; a high-severity server signal can never end up as plain "watch"; unusable answers are discarded; parsing accepts both `choices[0].message.content` and `response`; thinking mode is switched off so the token budget is not consumed before the JSON.
* **Automatic AI triage**: at most one report every 5 minutes, only for a token with an active high-severity signal and no fresh report, capped by `AI_AUTO_MAX` (default 12/day).
* **Budget guards**: `AI_DAILY_MAX` (default 60/day), 30-minute pause after a Cloudflare quota error, per-visitor limits (4/min, 25/h), tracker writes capped at 50,000 rows/day.
* `/api/ai` accepts only same-site browser requests (checked in the Worker, not against the internal Hub URL). This only blocks embedding by other sites; real protection is the Hub limits above.

## Deploy
1. Replace the repository files with this package and push. `wrangler.jsonc` already contains `"ai": {"binding": "AI"}` (Workers AI works on the Free plan, 10,000 Neurons/day). No secret is required.
2. Open `/api/health`: `ai.bound` should be `true`; `searchDexScreener` `true`.
3. Optional variables: `AI_MODEL`, `AI_DAILY_MAX`, `AI_AUTO_MAX`, `DISABLE_AI=true`, `DISABLE_DEXSCREENER=true`.
4. To run without AI, delete the `"ai"` line in `wrangler.jsonc`; the tracker and signals keep working.

## Free-plan numbers (simulation, not a live measurement)
* Database rows written: about 24,600 per day for all tables together (limit 100,000). Re-measure on the Cloudflare dashboard after deploy.
* Provider calls: GeckoTerminal average unchanged at about 4.7/min (cap 9). DexScreener is capped at 100/min inside the Hub; its documentation lists 60/min only for profile endpoints and no figure for search/pairs, so we stay far below 300/min.
* Workers AI: one report is roughly a thousand input and a few hundred output tokens; at the model's listed price that is a few dozen Neurons, so 60 reports/day stays well under 10,000 Neurons. Verify in the Workers AI dashboard.

## Honest limits
* Signals are rules over provider data, not proof of fraud. AI reads the same evidence; it does not see holders, wallet identities or off-chain facts (listed in `dataGaps` in each packet).
* DexScreener's documentation page shows no terms of use; the Hub uses it server-side only, cached and rate-limited. Set `DISABLE_DEXSCREENER=true` if you want GeckoTerminal + Jupiter only.
* The Gemma model's behaviour with `enable_thinking:false` could not be tested against the live service from here; the parser falls back gracefully and unusable answers are discarded, but run one analysis after deploying.
