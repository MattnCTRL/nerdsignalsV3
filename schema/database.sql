-- NerdSignals V3 Database Schema
-- SQLite3 with WAL mode for concurrent access
-- Created: 2026-01-11

-- Enable WAL mode for better concurrency
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

-- =============================================================================
-- MARKET DATA TABLES
-- =============================================================================

-- Price quotes from Jupiter (Enhanced with DNS pricing support)
CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,           -- Unix timestamp in milliseconds
  buy_price REAL NOT NULL,              -- Price to buy SOL (USDC per SOL)
  sell_price REAL NOT NULL,             -- Price to sell SOL (USDC per SOL)
  mid_price REAL NOT NULL,              -- (buy_price + sell_price) / 2
  spread_pct REAL NOT NULL,             -- Spread as percentage of mid
  route_sell TEXT,                      -- Route for sell side
  route_buy TEXT,                       -- Route for buy side
  min_out_sell TEXT,                    -- Minimum output for sell
  min_out_buy TEXT,                     -- Minimum output for buy
  route_info TEXT,                      -- JSON: Jupiter route details (legacy)
  suspect INTEGER DEFAULT 0,            -- 1 = mid deviates >0.4% from both neighbors (despike flag; exclude from fitting)
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE INDEX IF NOT EXISTS idx_quotes_timestamp ON quotes(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_quotes_created_at ON quotes(created_at DESC);

-- EMA (Exponential Moving Average) history
CREATE TABLE IF NOT EXISTS ema_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,           -- Unix timestamp in milliseconds
  ema_value REAL NOT NULL,              -- Calculated EMA value
  window_seconds INTEGER NOT NULL,      -- EMA window (e.g., 1200 = 20 min)
  price_count INTEGER DEFAULT 0,        -- Number of prices used
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE INDEX IF NOT EXISTS idx_ema_timestamp ON ema_history(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_ema_window ON ema_history(window_seconds, timestamp DESC);

-- Volatility history (σ)
CREATE TABLE IF NOT EXISTS volatility_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,           -- Unix timestamp in milliseconds
  volatility REAL NOT NULL,             -- Realized volatility (σ)
  window_seconds INTEGER NOT NULL,      -- Calculation window
  returns_count INTEGER DEFAULT 0,      -- Number of returns used
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE INDEX IF NOT EXISTS idx_volatility_timestamp ON volatility_history(timestamp DESC);

-- RSI (Relative Strength Index) history
CREATE TABLE IF NOT EXISTS rsi_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,           -- Unix timestamp in milliseconds
  rsi_value REAL NOT NULL,              -- RSI value [0-100]
  period INTEGER NOT NULL DEFAULT 14,   -- RSI period
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE INDEX IF NOT EXISTS idx_rsi_timestamp ON rsi_history(timestamp DESC);

-- Price statistics (from px_analyzer - DNS pricing support)
CREATE TABLE IF NOT EXISTS px_stats (
  ts_ms        INTEGER NOT NULL,        -- Timestamp in milliseconds
  window       INTEGER NOT NULL,        -- Window size for calculation
  alpha        REAL    NOT NULL,        -- EMA alpha parameter
  mid_now      REAL    NOT NULL,        -- Current mid price
  mid_ema      REAL    NOT NULL,        -- EMA of mid price
  mid_avg      REAL    NOT NULL,        -- Average mid price
  spread_avg   REAL    NOT NULL,        -- Average spread (as fraction)
  spread_min   REAL    NOT NULL,        -- Minimum spread (as fraction)
  spread_max   REAL    NOT NULL,        -- Maximum spread (as fraction)
  PRIMARY KEY (ts_ms, window)
);

CREATE INDEX IF NOT EXISTS idx_px_stats_ts ON px_stats(ts_ms DESC);
CREATE INDEX IF NOT EXISTS idx_px_stats_window ON px_stats(window, ts_ms DESC);

-- =============================================================================
-- TRADING TABLES
-- =============================================================================

-- Executed trades (fills)
CREATE TABLE IF NOT EXISTS fills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  signature TEXT UNIQUE NOT NULL,       -- Solana transaction signature
  timestamp INTEGER NOT NULL,           -- Trade execution time (ms)
  side TEXT NOT NULL CHECK(side IN ('BUY', 'SELL')),
  base_qty REAL NOT NULL,               -- SOL amount
  quote_qty REAL NOT NULL,              -- USDC amount
  price REAL NOT NULL,                  -- Execution price (USDC per SOL)
  slot INTEGER,                         -- Solana slot number
  fee REAL DEFAULT 0,                   -- Transaction fee in USD (fee + tip valued at execution price)
  fee_lamports INTEGER,                 -- meta.fee (base + priority) in lamports
  tip_lamports INTEGER,                 -- Jito tip in lamports (0 when none)
  jupiter_route TEXT,                   -- JSON: Jupiter route used
  confirmed_at INTEGER,                 -- Confirmation timestamp (ms)
  simulated INTEGER DEFAULT 0 CHECK(simulated IN (0, 1)),  -- Simulation mode flag
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE INDEX IF NOT EXISTS idx_fills_timestamp ON fills(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_fills_side ON fills(side);
CREATE INDEX IF NOT EXISTS idx_fills_signature ON fills(signature);
CREATE INDEX IF NOT EXISTS idx_fills_confirmed_at ON fills(confirmed_at DESC);
CREATE INDEX IF NOT EXISTS idx_fills_simulated ON fills(simulated);

-- Position lots (inventory tracking)
CREATE TABLE IF NOT EXISTS lots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  opened_fill_id INTEGER NOT NULL,      -- Reference to opening trade
  opened_at INTEGER NOT NULL,           -- Opening timestamp (ms)
  cost_basis REAL NOT NULL,             -- Total cost in USDC
  qty_original REAL NOT NULL,           -- Original SOL quantity
  qty_remaining REAL NOT NULL,          -- Remaining SOL quantity
  avg_cost_per_base REAL NOT NULL,      -- Average cost per SOL
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN', 'CLOSED', 'PARTIAL')),
  closed_at INTEGER,                    -- Closing timestamp (ms)
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
  FOREIGN KEY (opened_fill_id) REFERENCES fills(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_lots_status ON lots(status);
CREATE INDEX IF NOT EXISTS idx_lots_opened_at ON lots(opened_at DESC);
CREATE INDEX IF NOT EXISTS idx_lots_avg_cost ON lots(avg_cost_per_base ASC);

-- P&L realizations (closed positions)
CREATE TABLE IF NOT EXISTS realizations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sell_fill_id INTEGER NOT NULL,        -- Reference to sell trade
  lot_id INTEGER NOT NULL,              -- Reference to lot
  qty_sold REAL NOT NULL,               -- SOL quantity sold
  proceeds_quote REAL NOT NULL,         -- USDC received
  cost_quote REAL NOT NULL,             -- USDC cost basis
  realized_pnl REAL NOT NULL,           -- Profit/loss in USDC
  realized_pnl_pct REAL NOT NULL,       -- Profit/loss as percentage
  hold_duration_seconds INTEGER,        -- Time held (seconds)
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
  FOREIGN KEY (sell_fill_id) REFERENCES fills(id) ON DELETE CASCADE,
  FOREIGN KEY (lot_id) REFERENCES lots(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_realizations_created_at ON realizations(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_realizations_lot_id ON realizations(lot_id);
CREATE INDEX IF NOT EXISTS idx_realizations_pnl ON realizations(realized_pnl DESC);

-- Pending (submitted but unconfirmed) transactions.
-- Every live submission is recorded here BEFORE send; rows are resolved
-- (confirmed / failed / expired via lastValidBlockHeight) before any new
-- trade may execute. Never resubmit on ambiguity.
CREATE TABLE IF NOT EXISTS pending_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  signature TEXT UNIQUE NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  notional_usdc REAL NOT NULL,
  quote_json TEXT,
  last_valid_block_height INTEGER,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolution TEXT CHECK (resolution IN ('confirmed','failed','expired')),
  fee_lamports INTEGER                  -- fee burned by a landed-but-failed tx (set on 'failed' resolution)
);
CREATE INDEX IF NOT EXISTS idx_pending_tx_unresolved ON pending_transactions (resolved_at) WHERE resolved_at IS NULL;

-- =============================================================================
-- ALGORITHM STATE TABLES
-- =============================================================================

-- Algorithm execution history
CREATE TABLE IF NOT EXISTS algorithm_executions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,           -- Execution timestamp (ms)
  loop_interval_ms INTEGER NOT NULL,    -- Loop interval used

  -- Inputs
  price REAL NOT NULL,                  -- Current price (P)
  ema REAL NOT NULL,                    -- EMA value
  delta REAL NOT NULL,                  -- Normalized deviation (Δ)
  volatility REAL NOT NULL,             -- Volatility (σ)
  spread_pct REAL NOT NULL,             -- Spread (S)
  rsi REAL,                             -- RSI value
  momentum REAL,                        -- Momentum (m)
  position REAL NOT NULL,               -- Current position (x)
  target_position REAL NOT NULL,        -- Target position (x_target)

  -- Computed values
  signal_mr REAL NOT NULL,              -- Mean-reversion term
  signal_rsi REAL,                      -- RSI term
  signal_mom REAL,                      -- Momentum term
  pressure_u REAL NOT NULL,             -- Raw pressure (u)
  pressure_u_adj REAL NOT NULL,         -- Adjusted pressure (u_adj)
  intensity REAL NOT NULL,              -- Execution intensity (I)
  direction INTEGER NOT NULL,           -- Direction (1=buy, -1=sell, 0=none)

  -- Execution parameters
  rate_lambda REAL NOT NULL,            -- Order rate (λ)
  n_orders INTEGER NOT NULL,            -- Number of orders
  flow_f REAL NOT NULL,                 -- Notional flow (F)
  slice_notional REAL NOT NULL,         -- Per-slice notional

  -- Results
  orders_executed INTEGER DEFAULT 0,    -- Orders EMITTED by the algorithm (post-edge-gate, BEFORE runner gates)
  total_volume REAL DEFAULT 0,          -- Total volume traded
  error_message TEXT,                   -- Error if any
  blocked_by TEXT,                      -- Gate that stopped this loop from trading (NULL = traded / pre-column)

  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE INDEX IF NOT EXISTS idx_algo_timestamp ON algorithm_executions(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_algo_direction ON algorithm_executions(direction);

-- =============================================================================
-- SYSTEM TABLES
-- =============================================================================

-- System events log
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,           -- Event timestamp (ms)
  event_type TEXT NOT NULL,             -- Event type (e.g., 'SYSTEM_START')
  severity TEXT NOT NULL DEFAULT 'INFO' CHECK(severity IN ('TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR', 'FATAL')),
  message TEXT NOT NULL,                -- Human-readable message
  data TEXT,                            -- JSON: Additional data
  service TEXT,                         -- Service name
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE INDEX IF NOT EXISTS idx_events_timestamp ON events(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_events_type ON events(event_type);
CREATE INDEX IF NOT EXISTS idx_events_severity ON events(severity);
CREATE INDEX IF NOT EXISTS idx_events_service ON events(service);

-- Configuration change history
CREATE TABLE IF NOT EXISTS config_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,           -- Change timestamp (ms)
  config_before TEXT NOT NULL,          -- JSON: Config before change
  config_after TEXT NOT NULL,           -- JSON: Config after change
  changed_by TEXT,                      -- User/system that made change
  reason TEXT,                          -- Reason for change
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE INDEX IF NOT EXISTS idx_config_history_timestamp ON config_history(timestamp DESC);

-- System metrics (optional - for monitoring)
CREATE TABLE IF NOT EXISTS metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,           -- Metric timestamp (ms)
  metric_name TEXT NOT NULL,            -- Metric name
  metric_value REAL NOT NULL,           -- Metric value
  metric_type TEXT NOT NULL DEFAULT 'GAUGE' CHECK(metric_type IN ('GAUGE', 'COUNTER', 'HISTOGRAM')),
  tags TEXT,                            -- JSON: Tags/labels
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE INDEX IF NOT EXISTS idx_metrics_timestamp ON metrics(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_metrics_name ON metrics(metric_name, timestamp DESC);

-- Simulated wallet balances (for paper trading mode)
CREATE TABLE IF NOT EXISTS simulated_wallet (
  id INTEGER PRIMARY KEY CHECK (id = 1), -- Singleton table
  sol_balance REAL NOT NULL DEFAULT 10.0,
  usdc_balance REAL NOT NULL DEFAULT 10000.0,
  last_updated INTEGER NOT NULL,
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);

-- Seed initial simulated balances (only if not exists)
INSERT OR IGNORE INTO simulated_wallet (id, sol_balance, usdc_balance, last_updated)
VALUES (1, 10.0, 10000.0, strftime('%s', 'now') * 1000);

-- Settings profiles for testing and backtesting
CREATE TABLE IF NOT EXISTS settings_profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  profile_name TEXT UNIQUE NOT NULL,        -- User-defined profile name
  description TEXT,                         -- Optional description
  config_snapshot TEXT NOT NULL,            -- JSON: Full config snapshot
  is_active INTEGER DEFAULT 0 CHECK(is_active IN (0, 1)),  -- Currently active profile
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
  updated_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);

CREATE INDEX IF NOT EXISTS idx_settings_profiles_name ON settings_profiles(profile_name);
CREATE INDEX IF NOT EXISTS idx_settings_profiles_active ON settings_profiles(is_active);
CREATE INDEX IF NOT EXISTS idx_settings_profiles_created_at ON settings_profiles(created_at DESC);

-- =============================================================================
-- VIEWS FOR COMMON QUERIES
-- =============================================================================

-- Latest market state
CREATE VIEW IF NOT EXISTS v_latest_market AS
SELECT
  q.timestamp,
  q.mid_price,
  q.spread_pct,
  e.ema_value,
  v.volatility,
  r.rsi_value,
  (e.ema_value - q.mid_price) / e.ema_value AS delta
FROM quotes q
LEFT JOIN ema_history e ON e.id = (
  SELECT id FROM ema_history
  WHERE window_seconds = 1200
  ORDER BY timestamp DESC LIMIT 1
)
LEFT JOIN volatility_history v ON v.id = (
  SELECT id FROM volatility_history
  ORDER BY timestamp DESC LIMIT 1
)
LEFT JOIN rsi_history r ON r.id = (
  SELECT id FROM rsi_history
  ORDER BY timestamp DESC LIMIT 1
)
ORDER BY q.timestamp DESC
LIMIT 1;

-- Open positions summary
CREATE VIEW IF NOT EXISTS v_open_positions AS
SELECT
  COUNT(*) AS open_lots,
  SUM(qty_remaining) AS total_qty,
  SUM(cost_basis * (qty_remaining / qty_original)) AS total_cost,
  AVG(avg_cost_per_base) AS avg_cost,
  MIN(avg_cost_per_base) AS best_cost,
  MAX(avg_cost_per_base) AS worst_cost
FROM lots
WHERE status IN ('OPEN', 'PARTIAL');

-- Recent P&L summary
CREATE VIEW IF NOT EXISTS v_recent_pnl AS
SELECT
  DATE(created_at / 1000, 'unixepoch') AS date,
  COUNT(*) AS num_trades,
  SUM(qty_sold) AS total_qty_sold,
  SUM(realized_pnl) AS total_pnl,
  AVG(realized_pnl) AS avg_pnl,
  SUM(CASE WHEN realized_pnl > 0 THEN 1 ELSE 0 END) AS wins,
  SUM(CASE WHEN realized_pnl < 0 THEN 1 ELSE 0 END) AS losses,
  AVG(hold_duration_seconds) AS avg_hold_seconds
FROM realizations
GROUP BY date
ORDER BY date DESC;

-- Trading performance metrics
CREATE VIEW IF NOT EXISTS v_performance_metrics AS
SELECT
  COUNT(*) AS total_trades,
  SUM(CASE WHEN realized_pnl > 0 THEN 1 ELSE 0 END) AS winning_trades,
  SUM(CASE WHEN realized_pnl < 0 THEN 1 ELSE 0 END) AS losing_trades,
  CAST(SUM(CASE WHEN realized_pnl > 0 THEN 1 ELSE 0 END) AS REAL) / COUNT(*) AS win_rate,
  SUM(realized_pnl) AS total_pnl,
  AVG(realized_pnl) AS avg_pnl,
  AVG(CASE WHEN realized_pnl > 0 THEN realized_pnl END) AS avg_win,
  AVG(CASE WHEN realized_pnl < 0 THEN realized_pnl END) AS avg_loss,
  AVG(CASE WHEN realized_pnl > 0 THEN realized_pnl END) /
    ABS(AVG(CASE WHEN realized_pnl < 0 THEN realized_pnl END)) AS profit_factor,
  MAX(realized_pnl) AS max_win,
  MIN(realized_pnl) AS max_loss,
  AVG(hold_duration_seconds) AS avg_hold_seconds
FROM realizations
WHERE created_at >= (strftime('%s', 'now') - 86400) * 1000;  -- Last 24 hours

-- =============================================================================
-- SEED DATA / INITIAL STATE
-- =============================================================================

-- Insert initial system event
INSERT OR IGNORE INTO events (timestamp, event_type, severity, message, service)
VALUES (
  strftime('%s', 'now') * 1000,
  'SYSTEM_INIT',
  'INFO',
  'Database schema initialized',
  'database'
);

-- =============================================================================
-- Shadow EMAs: candidate window lengths logged alongside the live EMA for the
-- pre-registered window comparison. Separate from ema_history because its
-- readers take the latest row without filtering window_seconds.
-- =============================================================================
CREATE TABLE IF NOT EXISTS ema_shadow (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,
  window_seconds INTEGER NOT NULL,
  ema_value REAL NOT NULL,
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);
CREATE INDEX IF NOT EXISTS idx_ema_shadow_window_ts ON ema_shadow(window_seconds, timestamp DESC);
