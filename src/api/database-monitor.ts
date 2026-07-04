/**
 * Database Monitor
 * Monitors database operations and broadcasts them via WebSocket.
 * Also maintains cumulative operation counters (since server start) and a
 * rolling ops-per-minute window, exposed through the /api/database routes.
 */

import { getDatabase } from '../lib/database.js';
import { broadcastDatabaseOperation } from './websocket.js';
import { getLogger } from '../lib/logger.js';

const logger = getLogger('database-monitor');

interface TableRowCount {
  [table: string]: number;
}

export type TableCategory = 'market' | 'trading' | 'algorithm' | 'system';

export interface TableMetadata {
  label: string;
  category: TableCategory;
}

export interface TableOperationCounters {
  inserts: number;
  updates: number;
  deletes: number;
  total: number;
  opsPerMinute: number;
  lastOperationAt: number | null;
}

export interface OperationStatistics {
  startedAt: number | null;
  totalOperations: number;
  opsPerMinute: number;
  byTable: { [table: string]: TableOperationCounters };
}

export interface TableStatisticsEntry {
  name: string;
  label: string;
  category: TableCategory;
  rowCount: number;
  latestRows: Record<string, unknown>[];
}

let monitorInterval: NodeJS.Timeout | null = null;
let lastRowCounts: TableRowCount = {};

const TABLES_TO_MONITOR = [
  'quotes',
  'ema_history',
  'volatility_history',
  'rsi_history',
  'px_stats',
  'fills',
  'lots',
  'realizations',
  'algorithm_executions',
  'events',
  'config_history',
  'metrics',
];

/**
 * Static, human-readable metadata for each monitored table.
 */
export const TABLE_METADATA: Record<string, TableMetadata> = {
  quotes: { label: 'Price Quotes', category: 'market' },
  ema_history: { label: 'EMA History', category: 'market' },
  volatility_history: { label: 'Volatility History', category: 'market' },
  rsi_history: { label: 'RSI History', category: 'market' },
  px_stats: { label: 'Price Statistics', category: 'market' },
  fills: { label: 'Trade Fills', category: 'trading' },
  lots: { label: 'Position Lots', category: 'trading' },
  realizations: { label: 'P&L Realizations', category: 'trading' },
  algorithm_executions: { label: 'Algorithm Executions', category: 'algorithm' },
  events: { label: 'System Events', category: 'system' },
  config_history: { label: 'Config History', category: 'system' },
  metrics: { label: 'Metrics', category: 'system' },
};

// ---------------------------------------------------------------------------
// Cumulative operation counters (since server start)
// ---------------------------------------------------------------------------

/** Rolling window used for the ops-per-minute figure. */
const ROLLING_WINDOW_MS = 60_000;

interface OpCounters {
  inserts: number;
  updates: number;
  deletes: number;
  lastOperationAt: number | null;
}

let monitorStartedAt: number | null = null;
const opCounters: Record<string, OpCounters> = {};
/** Recent operations, pruned to the rolling window. */
let recentOps: Array<{ ts: number; table: string; count: number }> = [];

function getOrCreateCounters(table: string): OpCounters {
  let counters = opCounters[table];
  if (!counters) {
    counters = { inserts: 0, updates: 0, deletes: 0, lastOperationAt: null };
    opCounters[table] = counters;
  }
  return counters;
}

function pruneRecentOps(now: number): void {
  const cutoff = now - ROLLING_WINDOW_MS;
  if (recentOps.length > 0 && recentOps[0]!.ts < cutoff) {
    recentOps = recentOps.filter((op) => op.ts >= cutoff);
  }
}

/**
 * Record an observed database operation in the cumulative counters and the
 * rolling ops-per-minute window.
 */
function recordOperation(
  table: string,
  operation: 'INSERT' | 'UPDATE' | 'DELETE',
  rowCount: number
): void {
  const now = Date.now();
  const counters = getOrCreateCounters(table);

  if (operation === 'INSERT') {
    counters.inserts += rowCount;
  } else if (operation === 'UPDATE') {
    counters.updates += rowCount;
  } else {
    counters.deletes += rowCount;
  }
  counters.lastOperationAt = now;

  pruneRecentOps(now);
  recentOps.push({ ts: now, table, count: rowCount });
}

function opsInWindow(table?: string): number {
  pruneRecentOps(Date.now());
  let sum = 0;
  for (const op of recentOps) {
    if (table === undefined || op.table === table) {
      sum += op.count;
    }
  }
  return sum;
}

/**
 * Cumulative operation statistics since server start, plus rolling
 * ops-per-minute figures.
 */
export function getOperationStatistics(): OperationStatistics {
  const byTable: { [table: string]: TableOperationCounters } = {};
  let totalOperations = 0;

  for (const table of TABLES_TO_MONITOR) {
    const counters = opCounters[table];
    const inserts = counters?.inserts ?? 0;
    const updates = counters?.updates ?? 0;
    const deletes = counters?.deletes ?? 0;
    const total = inserts + updates + deletes;
    totalOperations += total;

    byTable[table] = {
      inserts,
      updates,
      deletes,
      total,
      opsPerMinute: opsInWindow(table),
      lastOperationAt: counters?.lastOperationAt ?? null,
    };
  }

  return {
    startedAt: monitorStartedAt,
    totalOperations,
    opsPerMinute: opsInWindow(),
    byTable,
  };
}

/**
 * Reset cumulative counters. Intended for tests only — production counters
 * are meant to live for the entire server process.
 */
export function resetOperationStatistics(): void {
  for (const table of Object.keys(opCounters)) {
    delete opCounters[table];
  }
  recentOps = [];
  monitorStartedAt = null;
}

// ---------------------------------------------------------------------------
// Row-count polling
// ---------------------------------------------------------------------------

/**
 * Get current row count for a table
 */
function getTableRowCount(tableName: string): number {
  try {
    const db = getDatabase();

    // First check if table exists
    const tableExists = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
      .get(tableName);

    if (!tableExists) {
      logger.debug({ table: tableName }, 'Table does not exist yet');
      return 0;
    }

    // Get row count
    const result = db.prepare(`SELECT COUNT(*) as count FROM ${tableName}`).get() as { count: number };
    logger.debug({ table: tableName, count: result.count }, 'Row count retrieved');
    return result.count;
  } catch (error) {
    logger.error({ error, table: tableName }, 'Failed to get row count');
    return 0;
  }
}

/**
 * Get latest rows from a table (most recent first)
 */
function getLatestRows(tableName: string, limit: number): Record<string, unknown>[] {
  try {
    const db = getDatabase();

    // Check if table exists
    const tableExists = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
      .get(tableName);

    if (!tableExists) {
      return [];
    }

    // Get column information to determine the correct ordering column
    const columns = db.prepare(`PRAGMA table_info(${tableName})`).all() as Array<{ name: string }>;
    const columnNames = columns.map((col) => col.name);

    // Determine the ORDER BY clause based on available columns
    let orderBy = 'ROWID'; // Default to ROWID which always exists
    if (columnNames.includes('id')) {
      orderBy = 'id';
    } else if (columnNames.includes('timestamp')) {
      orderBy = 'timestamp';
    } else if (columnNames.includes('ts_ms')) {
      orderBy = 'ts_ms';
    } else if (columnNames.includes('created_at')) {
      orderBy = 'created_at';
    }

    const query = `SELECT * FROM ${tableName} ORDER BY ${orderBy} DESC LIMIT ?`;
    return db.prepare(query).all(limit) as Record<string, unknown>[];
  } catch (error) {
    logger.error({ error, table: tableName }, 'Failed to get latest rows');
    return [];
  }
}

/**
 * Get latest row from a table
 */
function getLatestRow(tableName: string): Record<string, unknown> | null {
  const rows = getLatestRows(tableName, 1);
  return rows.length > 0 ? rows[0]! : null;
}

/**
 * Check for database changes and broadcast updates
 */
function checkForChanges(): void {
  for (const table of TABLES_TO_MONITOR) {
    const currentCount = getTableRowCount(table);
    const previousCount = lastRowCounts[table] || 0;

    if (currentCount > previousCount) {
      // New rows inserted
      const latestRow = getLatestRow(table);
      const newRowCount = currentCount - previousCount;

      logger.debug(
        { table, previousCount, currentCount, newRowCount },
        'Detected database insert'
      );

      recordOperation(table, 'INSERT', newRowCount);
      broadcastDatabaseOperation(table, 'INSERT', latestRow, newRowCount, {
        tableRowCount: currentCount,
        totalOpsSinceStart: getTotalOperations(),
        opsPerMinute: opsInWindow(),
      });
      lastRowCounts[table] = currentCount;
    } else if (currentCount < previousCount) {
      // Rows deleted
      logger.debug(
        { table, previousCount, currentCount },
        'Detected database delete'
      );

      recordOperation(table, 'DELETE', previousCount - currentCount);
      broadcastDatabaseOperation(table, 'DELETE', null, previousCount - currentCount, {
        tableRowCount: currentCount,
        totalOpsSinceStart: getTotalOperations(),
        opsPerMinute: opsInWindow(),
      });
      lastRowCounts[table] = currentCount;
    }
  }
}

/** Total cumulative operations across all tables. */
function getTotalOperations(): number {
  let total = 0;
  for (const counters of Object.values(opCounters)) {
    total += counters.inserts + counters.updates + counters.deletes;
  }
  return total;
}

/**
 * Initialize row counts
 */
function initializeRowCounts(): void {
  logger.info('Initializing database row counts');

  for (const table of TABLES_TO_MONITOR) {
    lastRowCounts[table] = getTableRowCount(table);
  }

  logger.info({ rowCounts: lastRowCounts }, 'Row counts initialized');
}

/**
 * Start monitoring database operations
 */
export function startDatabaseMonitor(intervalMs: number = 500): void {
  if (monitorInterval) {
    logger.warn('Database monitor already running');
    return;
  }

  logger.info({ intervalMs }, 'Starting database monitor');

  // Cumulative counters run from the first start in this process.
  if (monitorStartedAt === null) {
    monitorStartedAt = Date.now();
  }

  // Initialize row counts
  initializeRowCounts();

  // Start monitoring
  monitorInterval = setInterval(() => {
    try {
      checkForChanges();
    } catch (error) {
      logger.error({ error }, 'Error checking for database changes');
    }
  }, intervalMs);

  logger.info('Database monitor started');
}

/**
 * Stop monitoring database operations
 */
export function stopDatabaseMonitor(): void {
  if (!monitorInterval) {
    logger.warn('Database monitor not running');
    return;
  }

  logger.info('Stopping database monitor');
  clearInterval(monitorInterval);
  monitorInterval = null;
  lastRowCounts = {};
  // Cumulative operation counters intentionally survive a stop: they track
  // activity since server start, not since the last monitor (re)start.
  logger.info('Database monitor stopped');
}

/**
 * Get current table statistics (flat name -> row count map).
 * Kept for backward compatibility with the /api/database/tables route.
 */
export function getTableStatistics(): TableRowCount {
  const stats: TableRowCount = {};

  logger.debug('Getting table statistics...');

  for (const table of TABLES_TO_MONITOR) {
    const count = getTableRowCount(table);
    stats[table] = count;
    logger.debug({ table, count }, 'Table row count retrieved');
  }

  logger.debug({ stats }, 'All table statistics retrieved');
  return stats;
}

/**
 * Get enriched per-table statistics: name, human-readable label, category,
 * accurate row count, and the latest rows.
 */
export function getEnhancedTableStatistics(latestRowLimit: number = 2): TableStatisticsEntry[] {
  return TABLES_TO_MONITOR.map((table) => {
    const metadata = TABLE_METADATA[table] ?? { label: table, category: 'system' as TableCategory };
    return {
      name: table,
      label: metadata.label,
      category: metadata.category,
      rowCount: getTableRowCount(table),
      latestRows: getLatestRows(table, latestRowLimit),
    };
  });
}
