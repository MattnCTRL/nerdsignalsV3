-- Migration 002: Add Audit Logging Table
-- Created: 2026-01-11 (Phase 5)
-- Purpose: Comprehensive audit trail for security and compliance

-- Audit logs table
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,             -- Unix timestamp in milliseconds
  event_type TEXT NOT NULL,               -- Type of event (API_ACCESS, TRADING_PAUSED, etc.)
  severity TEXT NOT NULL DEFAULT 'INFO',  -- INFO, WARNING, ERROR, CRITICAL
  user_id TEXT,                           -- User identifier (for future auth)
  ip_address TEXT,                        -- IP address of request
  user_agent TEXT,                        -- User agent string
  action TEXT NOT NULL,                   -- Description of action taken
  resource TEXT,                          -- Resource affected (config section, trade id, etc.)
  old_value TEXT,                         -- Previous value (for updates)
  new_value TEXT,                         -- New value (for updates)
  success INTEGER NOT NULL DEFAULT 1,     -- 1 = success, 0 = failure
  error_message TEXT,                     -- Error message if failed
  metadata TEXT,                          -- JSON: Additional context
  created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
);

-- Indexes for fast querying
CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_event_type ON audit_logs(event_type, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_severity ON audit_logs(severity, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(user_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_audit_success ON audit_logs(success, timestamp DESC);

-- Composite index for common queries
CREATE INDEX IF NOT EXISTS idx_audit_type_severity ON audit_logs(event_type, severity, timestamp DESC);

-- View for recent critical/error events
CREATE VIEW IF NOT EXISTS v_audit_critical_events AS
SELECT
  timestamp,
  event_type,
  severity,
  user_id,
  action,
  resource,
  error_message,
  datetime(timestamp / 1000, 'unixepoch') as event_time
FROM audit_logs
WHERE severity IN ('ERROR', 'CRITICAL')
ORDER BY timestamp DESC
LIMIT 100;

-- View for recent configuration changes
CREATE VIEW IF NOT EXISTS v_audit_config_changes AS
SELECT
  timestamp,
  user_id,
  action,
  resource,
  old_value,
  new_value,
  metadata,
  datetime(timestamp / 1000, 'unixepoch') as event_time
FROM audit_logs
WHERE event_type = 'CONFIG_UPDATED'
ORDER BY timestamp DESC
LIMIT 100;

-- View for recent control actions
CREATE VIEW IF NOT EXISTS v_audit_control_actions AS
SELECT
  timestamp,
  event_type,
  user_id,
  action,
  old_value,
  new_value,
  datetime(timestamp / 1000, 'unixepoch') as event_time
FROM audit_logs
WHERE event_type IN ('TRADING_PAUSED', 'TRADING_RESUMED', 'TRADING_STOPPED', 'TARGET_CHANGED')
ORDER BY timestamp DESC
LIMIT 100;
