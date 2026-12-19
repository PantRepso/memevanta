# MEMEVANTA discovery and analysis coverage

## What the current build actually monitors

| Source | Current function | Important boundary |
|---|---|---|
| PumpPortal | Browser WebSocket for Pump.fun new-token and migration events | Pump.fun-specific. It is not all-chain discovery. Token/account trade streams are deliberately not subscribed to because those streams are metered. |
| GeckoTerminal | New pools, trending pools, pool search, pool trades and reference price | Public API is Beta, cached, rate-limited and not a universal index of every chain, launchpad, DEX or pool. |
| Jupiter Tokens V2 | Solana recent token index, metadata, verification and token-related indicators | Solana-only. Keyless access is rate-limited; it is not a cross-chain discovery service. |
| RugCheck | Solana token report | A failed/absent report is UNVERIFIED, not safe. |
| GoPlus | Token security / top-holder sample on configured EVM chain adapters | Coverage and supported chains can change. This build configures Ethereum, BNB Chain and Base paths; provider responses decide actual availability. |
| Honeypot.is | EVM honeypot simulation on configured supported chains | Simulation is not a guarantee; DEX/pool compatibility and provider support vary. |
| Helius / configured Solana RPC | Largest token-account sample and parsed owner lookup | At most the top 20 token accounts used here. Not a complete holder census, wallet-history crawl or beneficial-owner attribution. |
| Telegram / FxTwitter convenience fetch | Public page-derived social context | Best effort, unofficial endpoints; may fail and must not be treated as proof of legitimacy. |

## Enabled networks in the interface

- Solana
- BNB Chain (GeckoTerminal network id `bsc`)
- Ethereum (GeckoTerminal network id `eth`)
- Base

This is a small set of configured networks, not a claim of complete coverage for these networks. Individual DEXes, pools, tokens, token standards, launchpads, and provider indexing policies can still be missing.

## Why a coin may not appear

- The token or pool has not yet been indexed by the provider.
- The token is on an unsupported chain, DEX, launchpad, or token standard.
- The token exists but has no indexed pool or its liquidity is too new/thin for a source feed.
- The feed is paginated or limited to a subset such as trending/new pools.
- A provider has cached data, rate-limited the request, changed its API, or is temporarily unavailable.
- The browser tab is closed, suspended, offline, or its WebSocket has disconnected.
- A search term is not part of the current rotating discovery query set.

**Not found does not mean nonexistent, safe, scam, or inactive.** The interface should show source freshness/errors and use `UNVERIFIED`, `STALE_DATA`, `API_ERROR`, or `UNSUPPORTED` rather than infer a result.

## Real-time and forensic boundaries

- GeckoTerminal and Jupiter feeds are refreshed 24/7 by the Hub (cron every minute) and served to every visitor from one shared snapshot. PumpPortal's WebSocket still runs in each open browser tab, so Pump.fun create/migration events are only seen while a tab is open (Jupiter's recent list and GeckoTerminal new pools cover Pump.fun tokens in the meantime). This is not a mempool listener.
- GeckoTerminal data is based on indexed pools and confirmed transactions; it is not a universal pending-transaction feed.
- PumpPortal free new-token/migration streams do not provide free all-token/all-wallet trade surveillance. Metered streams are not enabled.
- Wallet-flow summaries are limited to observations that reach the app's active trade-tape/session data. Complete wallet histories, recursive funding graph traversal, sybil attribution, and owner identity are not included as guaranteed services.
- Wallet correlation is a lead for investigation, not proof of shared ownership, manipulation, or insider activity.
- Liquidity locks, LP ownership, creator/developer identity, and contract verification are not always available. Unknown stays unknown.

## Suggested status interpretation

- `PASS` / `SAFE_CHECKED`: only the specifically queried checks returned no flagged risk; not a global safety certification.
- `WARNING`: an observed signal needs manual review.
- `DANGEROUS`: a specific provider or evidence source returned a high-risk signal; inspect the raw evidence and timestamp.
- `UNVERIFIED`: no reliable result, unsupported source, or no evidence.
- `STALE_DATA`: evidence is older than the freshness policy.
- `API_ERROR` / `RATE_LIMITED`: provider request failed or was throttled.
- `UNSUPPORTED`: no adapter/coverage for that chain, protocol, DEX, or token type.
