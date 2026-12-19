CREATE TABLE IF NOT EXISTS cases (
  event_id TEXT PRIMARY KEY,
  chain TEXT NOT NULL,
  token TEXT NOT NULL,
  kind TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  event_json TEXT NOT NULL,
  saved_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_cases_occurred_at ON cases(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_cases_token_occurred ON cases(token, occurred_at DESC);

CREATE TABLE IF NOT EXISTS wallet_observations (
  observation_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  wallet TEXT NOT NULL,
  chain TEXT NOT NULL,
  token TEXT NOT NULL,
  role TEXT NOT NULL,
  buy_usd REAL NOT NULL DEFAULT 0,
  sell_usd REAL NOT NULL DEFAULT 0,
  tx_count INTEGER NOT NULL DEFAULT 0,
  observed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wallet_observations_wallet ON wallet_observations(wallet, chain, observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_observations_time ON wallet_observations(observed_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_observations_event ON wallet_observations(event_id);
