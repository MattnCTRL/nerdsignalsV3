/**
 * Database Monitor
 * Monitors database operations and broadcasts them via WebSocket
 */

import { getDatabase } from '../lib/database.js';
import { broadcastDatabaseOperation } from './websocket.js';
import { getLogger } from '../lib/logger.js';

const logger = getLogger('database-monitor');

interface TableRowCount {
  [table: string]: number;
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
 * Get latest row from a table
 */
function getLatestRow(tableName: string): any {
  try {
    const db = getDatabase();

    // Check if table exists
    const tableExists = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
      .get(tableName);

    if (!tableExists) {
      return null;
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

    const query = `SELECT * FROM ${tableName} ORDER BY ${orderBy} DESC LIMIT 1`;
    return db.prepare(query).get();
  } catch (error) {
    logger.error({ error, table: tableName }, 'Failed to get latest row');
    return null;
  }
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

      broadcastDatabaseOperation(table, 'INSERT', latestRow, newRowCount);
      lastRowCounts[table] = currentCount;
    } else if (currentCount < previousCount) {
      // Rows deleted
      logger.debug(
        { table, previousCount, currentCount },
        'Detected database delete'
      );

      broadcastDatabaseOperation(table, 'DELETE', null, previousCount - currentCount);
      lastRowCounts[table] = currentCount;
    }
  }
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
  logger.info('Database monitor stopped');
}

/**
 * Get current table statistics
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
