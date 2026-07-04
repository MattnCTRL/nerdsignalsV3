/**
 * Database API Routes
 * Provides endpoints for database statistics and monitoring
 */

import { Router, type Request, type Response } from 'express';
import { getDatabase } from '../../lib/database.js';
import {
  getTableStatistics,
  getEnhancedTableStatistics,
  getOperationStatistics,
} from '../database-monitor.js';
import { getLogger } from '../../lib/logger.js';

const logger = getLogger('api:database');
const router = Router();

/**
 * Get table statistics
 */
router.get('/tables', async (_req: Request, res: Response): Promise<void> => {
  try {
    logger.info('Fetching table statistics');
    const stats = getTableStatistics();
    logger.info({ stats }, 'Table statistics retrieved');
    res.json({ success: true, data: stats });
  } catch (error) {
    logger.error({ error }, 'Failed to get table statistics');
    res.status(500).json({ success: false, error: 'Failed to get table statistics' });
  }
});

/**
 * Get enriched database statistics: per-table metadata (name, label,
 * category), accurate row counts, latest rows, and cumulative operation
 * counters since server start with a rolling ops-per-minute figure.
 *
 * This endpoint is additive — /tables keeps its original flat shape for
 * older clients.
 */
router.get('/stats', async (_req: Request, res: Response): Promise<void> => {
  try {
    const tables = getEnhancedTableStatistics(2);
    const operations = getOperationStatistics();
    const totalRows = tables.reduce((sum, table) => sum + table.rowCount, 0);

    res.json({
      success: true,
      data: {
        generatedAt: Date.now(),
        startedAt: operations.startedAt,
        totals: {
          tables: tables.length,
          rows: totalRows,
          operationsSinceStart: operations.totalOperations,
          opsPerMinute: operations.opsPerMinute,
        },
        operations: operations.byTable,
        tables,
      },
    });
  } catch (error) {
    logger.error({ error }, 'Failed to get database stats');
    res.status(500).json({ success: false, error: 'Failed to get database stats' });
  }
});

/**
 * Get table schema information
 */
router.get('/schema/:table', async (req: Request, res: Response): Promise<void> => {
  try {
    const { table } = req.params;
    const db = getDatabase();

    // Get column information
    const columns = db.prepare(`PRAGMA table_info(${table})`).all();

    // Get index information
    const indexes = db.prepare(`PRAGMA index_list(${table})`).all();

    res.json({
      success: true,
      data: {
        table,
        columns,
        indexes,
      },
    });
  } catch (error) {
    logger.error({ error, table: req.params.table }, 'Failed to get table schema');
    res.status(500).json({ success: false, error: 'Failed to get table schema' });
  }
});

/**
 * Get recent rows from a table
 */
router.get('/tables/:table/recent', async (req: Request, res: Response): Promise<void> => {
  try {
    const { table } = req.params;
    const limit = Math.min(parseInt(req.query.limit as string) || 10, 100);
    const db = getDatabase();

    // Validate table exists
    if (!table) {
      res.status(400).json({ success: false, error: 'Table name is required' });
      return;
    }

    // Validate table name (prevent SQL injection)
    const allowedTables = [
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

    if (!allowedTables.includes(table)) {
      res.status(400).json({ success: false, error: 'Invalid table name' });
      return;
    }

    // Check if table exists
    const tableExists = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
      .get(table);

    if (!tableExists) {
      res.json({
        success: true,
        data: {
          table,
          rows: [],
          count: 0,
        },
      });
      return;
    }

    // Get column information to determine the correct ordering column
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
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

    const query = `SELECT * FROM ${table} ORDER BY ${orderBy} DESC LIMIT ?`;
    const rows = db.prepare(query).all(limit);

    res.json({
      success: true,
      data: {
        table,
        rows,
        count: rows.length,
      },
    });
  } catch (error) {
    logger.error({ error, table: req.params.table }, 'Failed to get recent rows');
    res.status(500).json({ success: false, error: 'Failed to get recent rows' });
  }
});

export default router;
