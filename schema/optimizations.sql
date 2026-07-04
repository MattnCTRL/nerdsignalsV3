-- NerdSignals V3 Database Optimizations
-- Additional indexes and query performance enhancements
-- Created: 2026-01-11 (Phase 5)

-- =============================================================================
-- COMPOSITE INDEXES FOR COMMON QUERIES
-- =============================================================================

-- Composite index for filtering fills by side and timestamp
-- Used in volume analysis and side-specific trade queries
CREATE INDEX IF NOT EXISTS idx_fills_side_timestamp ON fills(side, timestamp DESC);

-- Composite index for lot status and opened_at
-- Used for finding open lots and sorting by age
CREATE INDEX IF NOT EXISTS idx_lots_status_opened ON lots(status, opened_at DESC);

-- Composite index for realizations by created_at (for P&L history)
CREATE INDEX IF NOT EXISTS idx_realizations_created_lot ON realizations(created_at DESC, lot_id);

-- =============================================================================
-- COVERING INDEXES (Include frequently accessed columns)
-- =============================================================================

-- Covering index for quote retrieval (includes all commonly accessed columns)
-- Allows index-only scans for price queries
CREATE INDEX IF NOT EXISTS idx_quotes_timestamp_price ON quotes(timestamp DESC, mid_price, spread_pct);

-- Covering index for EMA queries with value
CREATE INDEX IF NOT EXISTS idx_ema_timestamp_value ON ema_history(timestamp DESC, ema_value);

-- =============================================================================
-- PARTIAL INDEXES (Filter specific subsets)
-- =============================================================================

-- Partial index for open lots only (significantly faster than filtering all lots)
CREATE INDEX IF NOT EXISTS idx_lots_open_only ON lots(opened_at DESC) WHERE status = 'OPEN';

-- Partial index for recent quotes (last 24 hours)
-- Helps with hot data queries
CREATE INDEX IF NOT EXISTS idx_quotes_recent ON quotes(timestamp DESC, mid_price)
  WHERE timestamp > (strftime('%s', 'now', '-1 day') * 1000);

-- =============================================================================
-- ALGORITHM EXECUTION INDEXES
-- =============================================================================

-- Index for finding recent algorithm executions
CREATE INDEX IF NOT EXISTS idx_algo_exec_timestamp ON algorithm_executions(timestamp DESC);

-- Index for algorithm executions with specific parameters
CREATE INDEX IF NOT EXISTS idx_algo_exec_direction ON algorithm_executions(direction, timestamp DESC);

-- =============================================================================
-- EVENT AND METRICS INDEXES
-- =============================================================================

-- Index for events by type and timestamp
CREATE INDEX IF NOT EXISTS idx_events_type_timestamp ON events(event_type, timestamp DESC);

-- Index for metrics by timestamp
CREATE INDEX IF NOT EXISTS idx_metrics_timestamp ON metrics(timestamp DESC);

-- =============================================================================
-- ANALYZE STATISTICS
-- =============================================================================

-- Update SQLite query planner statistics
-- Run this periodically to maintain optimal query plans
ANALYZE;

-- =============================================================================
-- VACUUM AND MAINTENANCE
-- =============================================================================

-- Note: Run these commands periodically (not in this script)
-- VACUUM; -- Rebuilds database file, reclaims space
-- PRAGMA optimize; -- Analyzes and optimizes based on recent queries

-- =============================================================================
-- QUERY OPTIMIZATION HINTS
-- =============================================================================

-- For developers: Common query patterns that benefit from these indexes:
--
-- 1. Latest market data:
--    SELECT * FROM quotes ORDER BY timestamp DESC LIMIT 1;
--    Uses: idx_quotes_timestamp
--
-- 2. Open positions:
--    SELECT * FROM lots WHERE status = 'OPEN' ORDER BY opened_at DESC;
--    Uses: idx_lots_open_only (partial index)
--
-- 3. Recent trades by side:
--    SELECT * FROM fills WHERE side = 'BUY' ORDER BY timestamp DESC LIMIT 100;
--    Uses: idx_fills_side_timestamp (composite index)
--
-- 4. Volume analysis:
--    SELECT side, SUM(base_qty) FROM fills
--    WHERE timestamp > ? GROUP BY side;
--    Uses: idx_fills_side_timestamp
--
-- 5. P&L history:
--    SELECT * FROM realizations ORDER BY created_at DESC LIMIT 100;
--    Uses: idx_realizations_created_lot
