-- Migration 004: Add pending_transactions table
-- Created: 2026-07-03 (live execution rebuild)
-- Purpose: Track submitted-but-unconfirmed live transactions so ambiguous
--          submissions are resolved (confirmed / failed / expired via
--          lastValidBlockHeight) before any new trade may execute.
--          Never resubmit on ambiguity.

CREATE TABLE IF NOT EXISTS pending_transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  signature TEXT UNIQUE NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
  notional_usdc REAL NOT NULL,
  quote_json TEXT,
  last_valid_block_height INTEGER,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolution TEXT CHECK (resolution IN ('confirmed','failed','expired'))
);
CREATE INDEX IF NOT EXISTS idx_pending_tx_unresolved ON pending_transactions (resolved_at) WHERE resolved_at IS NULL;
