# MEMEVANTA V3.2 — provider and platform research notes

Research checked: 17 December 2026. Provider policies and quotas can change; verify the official docs again before increasing traffic or turning on optional providers.

## Discovery and data providers

### GeckoTerminal

- Public API V2 is marked Beta and may change.
- The official docs currently describe approximately 10 calls/minute, with request data cached for about one minute. A confirmed transaction can take a few seconds to appear, subject to indexing/network availability.
- MEMEVANTA uses a conservative per-browser pacing and server proxy limit. Those controls cannot guarantee a global shared quota across all Cloudflare isolates or users.
- This is a pool indexer, not a guarantee that every new token, chain, DEX or launchpad is indexed.
- Official docs: https://api.geckoterminal.com/docs/index.html

### PumpPortal

- Its WebSocket documentation says `subscribeNewToken` and `subscribeMigration` are free.
- `subscribeTokenTrade` and `subscribeAccountTrade` are metered at 0.01 SOL per 10,000 events and require an API key plus a linked funded wallet.
- This build uses only the free new-token and migration event subscriptions. It does not open a per-token/per-wallet trade stream or incur those metered stream charges.
- Official docs: https://pumpportal.fun/data-api/real-time/

### Jupiter Tokens V2

- Keyless API access is currently available at 0.5 requests/second; a free Developer Platform key raises the documented free rate to 1 request/second.
- Tokens V2 is part of Jupiter's Solana platform. It is not a cross-chain token index.
- The API key is optional for initial low-rate testing and must be held server-side if configured.
- Official docs: https://developers.jup.ag/ and https://developers.jup.ag/docs/tokens

### GoPlus

- GoPlus maintains its own supported-chain list and API documentation; chain support can change over time.
- MEMEVANTA's current EVM security adapter paths are configured for Ethereum, BNB Chain and Base. A chain ID accepted in code does not guarantee the provider currently returns complete data for every token/DEX.
- Unsupported or failed checks must stay visibly unknown/unverified.
- Official docs: https://docs.gopluslabs.io/ and https://docs.gopluslabs.io/reference/tokensecurityusingget_1

### Honeypot.is

- The public documentation describes the endpoint and supported-chain information. Actual simulation depends on supported chain, token and DEX/pool combinations.
- A successful simulation is only one risk signal; it is not a guarantee against malicious behavior, later upgrades, liquidity removal, or market manipulation.
- Official docs: https://docs.honeypot.is/ and https://docs.honeypot.is/chains

### RugCheck and Helius / Solana RPC

- RugCheck is used as a Solana token report source. Public endpoint availability, rate limits and freshness are not guaranteed.
- Optional Helius/private RPC is used for a bounded holder-account sample. The interface requests at most the largest 20 token accounts for the relevant audit. This cannot be called a full holder census or complete wallet investigation.
- Helius pricing and endpoint behavior may change. Avoid scanning many full wallet histories under a free quota without measuring credits.
- Docs: https://api.rugcheck.xyz/swagger/index.html and https://www.helius.dev/pricing

### DexScreener

- The current adapter is disabled by default. The API terms may restrict competitive use and redistribution.
- Keep `ALLOW_DEXSCREENER` unset or false unless the intended use has been reviewed and is permitted.
- Terms: https://docs.dexscreener.com/api/api-terms-and-conditions

## Cloudflare research

### Pages Git integration

- Pages Git integration accepts GitHub or GitLab and can deploy automatically on pushes.
- Cloudflare's current docs show the Pages flow as Workers & Pages → Create application → Continue to Pages → Import an existing Git repository.
- A no-build project should leave the build command blank and point the build output directory at `public`.
- The `/functions` directory must be at the repository root. Dashboard Direct Upload does not deploy `/functions`; use Git integration or Wrangler CLI.
- Cloudflare says a Git-integrated Pages project cannot later be switched to a Direct Upload project.
- Official docs: https://developers.cloudflare.com/pages/get-started/git-integration/ and https://developers.cloudflare.com/pages/functions/get-started/

### Workers Free / D1 Free

- Workers Free currently documents 100,000 requests/day, 10 ms CPU per request and 50 subrequests per invocation.
- D1 Free currently documents 5 million rows read/day, 100,000 rows written/day, 5 GB total account storage and a 500 MB per-database maximum; Free Time Travel is 7 days.
- D1 daily read/write limits are enforced; exceeding them can make queries fail until reset. Stored data is not deleted merely because the daily quota was reached.
- These quotas are not unlimited and may change.
- Official docs: https://developers.cloudflare.com/workers/platform/limits/ , https://developers.cloudflare.com/d1/platform/pricing/ and https://developers.cloudflare.com/d1/platform/limits/

## Architecture decisions

- Do not add a dependency on undocumented scraping, unverified services, or an API with unresolved redistribution terms.
- Do not store API keys in frontend variables, localStorage, HTML, JSON, or Git history.
- Keep D1 public writes disabled until server-side user/abuse protection exists.
- Do not label the dashboard as a universal all-chain monitor. Show provider coverage, timestamps, errors and unknown states.
- Never infer ownership/insider status from wallet correlation alone.

## V3.5 addendum (checked 17 December 2026)

- DexScreener API terms: commercial and non-commercial use allowed, but no use to build/enhance/market a product whose primary purpose is to compete directly with DexScreener, and no making the API available to third parties. The prototype's fast loading came from calling DexScreener directly from every browser; that is the part that cannot be kept for a public screener, so the Hub uses GeckoTerminal + Jupiter instead. Rate limits for DexScreener are not published on the terms page.
- GeckoTerminal public API: 10 calls/minute (official page). The Hub never exceeds 9 calls in any rolling 60 s and averages ≈4–5.
- Jupiter Tokens V2: keyless 0.5 req/s, free key 1 req/s (`x-api-key`); endpoints used: `/recent`, `/toptrending/1h`, `/search` (≤100 mints per call).
- Cloudflare Workers Free: 100,000 requests/day, 10 ms CPU per request / per cron trigger, 5 cron triggers per account. SQLite-backed Durable Objects are available on Free (100,000 requests/day, 13,000 GB-s/day, 100,000 rows written/day). The Hub writes roughly 10–20k rows/day.
- Why a Durable Object rather than KV: KV Free allows only 1,000 writes/day (a once-a-minute snapshot needs 1,440), D1 needs manual database creation; a SQLite Durable Object needs only the migration in `wrangler.jsonc`.


## V3.6 addendum
- DexPaprika: keyless 15 rpm / 10k credit per IP per 30 hari; belum diverifikasi ToS & skema -> tidak diaktifkan.
- Blockscout: 300 rpm/IP keyless, tetapi akses per-instance akan dihentikan -> tidak diaktifkan.
- RugCheck, Honeypot.is, GoPlus dipakai hanya lewat Hub (server-side, dengan kuota & cache >= 5 menit).
- RPC Solana publik (publicnode, mainnet-beta) hanya sebagai fallback best-effort; untuk produksi gunakan SOLANA_RPC_URL / HELIUS_API_KEY sebagai Worker secret.
