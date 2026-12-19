# MEMEVANTA security and data-protection notes

This package is hardened for a read-only public research dashboard. It is not a formal security audit and no web application can be guaranteed leak-proof or immune to every exploit.

## Defaults that reduce exposure

- Provider requests go through the Worker (`/api/provider`) with a fixed HTTPS host/path/query allowlist. Arbitrary URL proxying is rejected.
- GeckoTerminal and Jupiter are called only by the Hub Durable Object: one global rolling-window limiter (Gecko ≤9/min, Jupiter ≥2.2 s apart, back-off on 429/Retry-After), so anonymous visitors cannot exhaust a provider quota or get the site's egress IP banned. Per-visitor throttle (40 req/min) sits in front of it.
- The Hub validates upstream JSON before storing it, never overwrites good data with a failed response, and stores no user data. `/api/feed` is read-only GET; `since` is validated as digits only.
- Redirects are rejected; provider responses are capped at 2 MB; requests have timeouts.
- Provider API credentials are read only from Cloudflare server-side environment bindings. The HTML bundle contains no API keys by design.
- Solana RPC accepts only `getTokenLargestAccounts`, `getTokenSupply`, and `getMultipleAccounts`, with validated address parameters. It does not expose signing, swaps, or transaction submission.
- Public shared-case writes are disabled unless `ENABLE_PUBLIC_CASE_WRITES=true`; leave this unset/false in the first deployment.
- `public/_headers` adds browser security headers, including frame restrictions, no-sniff, referrer policy, permissions policy, and a Content Security Policy. Inline scripts are retained by this legacy single-file UI, so the CSP is not equivalent to a strict nonce/hash-only policy.
- `.dev.vars`, `.dev.vars.*`, `.env*`, `.wrangler`, and `node_modules` are excluded by `.gitignore`.
- GitHub Actions runs syntax, smoke, and public-bundle secret-pattern checks on pushes and pull requests.

## Required operator practices

1. Never put an API key, private RPC URL with credentials, wallet secret, seed phrase, or service token in `public/`, source HTML, README, GitHub issue, or chat.
2. Add optional credentials only in Cloudflare Worker **Settings → Variables and Secrets**, using secret type where available. Do not expose them as `PUBLIC_*` or build-time browser variables.
3. Keep the repository private unless there is a reason to publish its source. A public repository exposes all committed history, not just the latest files.
4. Enable GitHub two-factor authentication and restrict Cloudflare's GitHub App repository access to this repository only.
5. Keep `ENABLE_PUBLIC_CASE_WRITES=false`. This release does not implement server-side Turnstile verification. The in-memory throttle is best-effort per isolate, not global abuse prevention.
6. Add a Cloudflare edge rate-limiting rule before exposing the provider endpoints to significant traffic. The code's own rate limiter is a secondary per-isolate control.
7. Keep the DexScreener adapter disabled. Its API terms (checked 17 Dec 2026) prohibit using the API for a product whose primary purpose competes directly with DexScreener and prohibit making the API available to third parties; MEMEVANTA is a screener, so enabling it would risk a terms violation and API suspension.
8. Export local data to a downloaded JSON backup and store it outside the browser. IndexedDB recovery is same-browser convenience, not an off-device backup.
9. Review Cloudflare deployment logs, API errors, rate limits, and usage after launch. Rotate a credential immediately if it may have been exposed; deleting it from the latest commit does not remove it from Git history.

## Data retention and recovery

- Browser-local data is stored in localStorage and a same-origin IndexedDB recovery copy. The recovery copy is periodically refreshed while the app is open.
- The dashboard provides JSON export, import-and-merge, and same-browser recovery restore.
- Browser recovery data can be lost if the browser/site storage is cleared, private browsing ends, storage is evicted, or the device is lost. JSON export is the independent backup.
- Market feeds and in-memory token records are not a guaranteed archive of every token/pool. They refresh from providers; they are not all persistently saved.
- D1 is optional and is not bound in the default configuration. Do not assume a D1 database exists until its binding has been configured and `/api/health` confirms it.
- D1 Time Travel on the Free plan has a limited retention window; it is not a substitute for independent exports.

## Reporting

If a security issue is found, do not publish credentials or exploit details publicly. First disable the affected endpoint or rotate exposed credentials, then privately review the deployment and repository history.
