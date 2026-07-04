-- Migration: Add simulated trading support
-- Date: 2026-01-14
-- Description: Adds simulated column to fills table and creates simulated_wallet table

-- Add simulated column to fills table
ALTER TABLE fills ADD COLUMN simulated INTEGER DEFAULT 0 CHECK(simulated IN (0, 1));

-- Create index on simulated column for efficient filtering
CREATE INDEX IF NOT EXISTS idx_fills_simulated ON fills(simulated);

-- Create simulated_wallet table (singleton for paper trading balances)
CREATE TABLE IF NOT EXISTS simulated_wallet (
  id INTEGER PRIMARY KEY CHECK (id = 1), -- Singleton table
  sol_balance REAL NOT NULL DEFAULT 10.0,
  usdc_balance REAL NOT NULL DEFAULT 10000.0,
  last_updated INTEGER NOT NULL,
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);

-- Seed initial simulated balances
INSERT OR IGNORE INTO simulated_wallet (id, sol_balance, usdc_balance, last_updated)
VALUES (1, 10.0, 10000.0, strftime('%s', 'now') * 1000);
