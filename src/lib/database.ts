/**
 * Database Client (SQLite with better-sqlite3)
 */

import Database from 'better-sqlite3';
import { readFileSync, existsSync, mkdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { type Config } from '../types/config.js';
import { getLogger } from './logger.js';
import { createErrorHandler, ErrorCategory, ErrorSeverity } from './error-handler.js';
import { createOperationLogger, OperationType } from './operation-logger.js';

const logger = getLogger('database');
let errorHandler: ReturnType<typeof createErrorHandler> | null = null;
const opLogger = createOperationLogger('database');

let db: Database.Database | null = null;

/**
 * Lazy initialization of error handler to avoid circular dependency
 */
function getErrorHandler() {
  if (!errorHandler) {
    errorHandler = createErrorHandler('database');
  }
  return errorHandler;
}

/**
 * Initialize database connection
 */
export function initializeDatabase(config: Config): Database.Database {
  const opId = opLogger.start(OperationType.DB_TRANSACTION, { operation: 'initializeDatabase' });
  const dbPath = resolve(process.cwd(), config.database.path);

  logger.info({ path: dbPath }, 'Initializing database');

  try {
    // Check if database file exists
    const isNewDatabase = !existsSync(dbPath);

    // Ensure directory exists
    const dataDir = dirname(dbPath);
    if (!existsSync(dataDir)) {
      logger.info({ dir: dataDir }, 'Creating data directory');
      try {
        mkdirSync(dataDir, { recursive: true });
      } catch (err) {
        getErrorHandler().handle(
          err as Error,
          ErrorCategory.DATABASE_CONNECTION,
          ErrorSeverity.FATAL,
          { operation: 'createDataDirectory', data: { dataDir } }
        );
        throw err;
      }
    }

    // Create database connection
    try {
      db = new Database(dbPath, {
        verbose: config.environment === 'development' ? (msg?: any) => logger.debug(msg) : undefined,
        fileMustExist: false, // Allow creation of new database
      });
    } catch (err) {
      getErrorHandler().handle(
        err as Error,
        ErrorCategory.DATABASE_CONNECTION,
        ErrorSeverity.FATAL,
        { operation: 'createDatabaseConnection', data: { dbPath } }
      );
      throw err;
    }

    // Enable WAL mode for better concurrency (do this first)
    if (config.database.wal_mode) {
      try {
        db.pragma('journal_mode = WAL');
        logger.debug('WAL mode enabled');
      } catch (err) {
        getErrorHandler().handle(
          err as Error,
          ErrorCategory.DATABASE_CONNECTION,
          ErrorSeverity.ERROR,
          { operation: 'enableWALMode' }
        );
        // Don't throw, WAL mode is not critical
      }
    }

    // Configure pragmas for optimal performance and safety
    try {
      db.pragma('synchronous = NORMAL'); // Balance between safety and performance
      db.pragma('foreign_keys = ON'); // Enforce foreign key constraints
      db.pragma(`busy_timeout = ${config.database.busy_timeout_ms}`); // Wait up to N ms when locked
      db.pragma('cache_size = -64000'); // 64MB cache (negative = kibibytes)
      db.pragma('temp_store = MEMORY'); // Store temp tables/indexes in memory
      db.pragma('mmap_size = 268435456'); // 256MB memory-mapped I/O
      db.pragma('page_size = 4096'); // Optimal page size for most systems
      logger.debug('Database pragmas configured');
    } catch (err) {
      getErrorHandler().handle(
        err as Error,
        ErrorCategory.DATABASE_CONNECTION,
        ErrorSeverity.WARNING,
        { operation: 'configurePragmas' }
      );
      // Don't throw, some pragmas might fail but database can still work
    }

    // If new database, automatically apply schema
    if (isNewDatabase) {
      logger.info('New database detected, applying schema...');
      try {
        runSchema();
      } catch (err) {
        getErrorHandler().handle(
          err as Error,
          ErrorCategory.DATABASE_INTEGRITY,
          ErrorSeverity.FATAL,
          { operation: 'applySchema', data: { isNewDatabase: true } }
        );
        throw err;
      }
    } else {
      // For existing databases, apply any pending migrations
      try {
        applyMigrations();
      } catch (err) {
        getErrorHandler().handle(
          err as Error,
          ErrorCategory.DATABASE_INTEGRITY,
          ErrorSeverity.ERROR,
          { operation: 'applyMigrations' }
        );
        // Don't throw if migrations fail, the database might still be usable
        logger.warn('Failed to apply migrations, but continuing with existing schema');
      }
    }

    logger.info('Database initialized successfully');
    opLogger.success(opId, { dbPath, isNewDatabase });

    return db;
  } catch (error) {
    logger.fatal({ error }, 'Failed to initialize database');
    opLogger.failure(opId, error);
    getErrorHandler().handle(
      error as Error,
      ErrorCategory.DATABASE_CONNECTION,
      ErrorSeverity.FATAL,
      { operation: 'initializeDatabase', data: { dbPath } }
    );
    throw error;
  }
}

/**
 * Get database instance (throws if not initialized)
 */
export function getDatabase(): Database.Database {
  if (!db) {
    const err = new Error('Database not initialized. Call initializeDatabase() first.');
    // Don't use error handler here to avoid infinite recursion
    // The error handler itself calls getDatabase() to persist errors
    // Use debug level since this is expected during early startup
    logger.debug({ operation: 'getDatabase' }, err.message);
    throw err;
  }

  // Verify connection is still active by testing it
  try {
    db.prepare('SELECT 1').get();
  } catch (error) {
    logger.error({ error }, 'Database connection test failed - connection may be stale');
    // Log but don't use error handler to avoid circular dependency
    throw new Error('Database connection is not responsive');
  }

  return db;
}

/**
 * Run database schema initialization
 */
export function runSchema(): void {
  const opId = opLogger.start(OperationType.DB_TRANSACTION, { operation: 'runSchema' });
  const db = getDatabase();
  const schemaPath = resolve(process.cwd(), 'schema/database.sql');

  logger.info({ path: schemaPath }, 'Running database schema');

  try {
    // Read schema file
    let schema: string;
    try {
      schema = readFileSync(schemaPath, 'utf-8');
    } catch (err) {
      getErrorHandler().handle(
        err as Error,
        ErrorCategory.DATABASE_INTEGRITY,
        ErrorSeverity.FATAL,
        { operation: 'readSchemaFile', data: { schemaPath } }
      );
      throw err;
    }

    // Execute schema
    try {
      db.exec(schema);
      logger.info('Database schema applied successfully');
      opLogger.success(opId, { schemaPath });
    } catch (err) {
      getErrorHandler().handle(
        err as Error,
        ErrorCategory.DATABASE_QUERY,
        ErrorSeverity.FATAL,
        { operation: 'executeSchema', data: { schemaPath } }
      );
      throw err;
    }
  } catch (error) {
    logger.error({ error }, 'Failed to run database schema');
    opLogger.failure(opId, error);
    throw error;
  }
}

/**
 * Apply database migrations for existing databases
 */
export function applyMigrations(): void {
  const opId = opLogger.start(OperationType.DB_TRANSACTION, { operation: 'applyMigrations' });
  const db = getDatabase();

  logger.info('Checking for required database migrations');

  try {
    // Migration 1: Add route_sell, route_buy, min_out_sell, min_out_buy columns to quotes table
    // Check if columns exist before adding
    let tableInfo: Array<{ name: string }>;
    try {
      tableInfo = db.pragma('table_info(quotes)') as Array<{ name: string }>;
    } catch (err) {
      getErrorHandler().handle(
        err as Error,
        ErrorCategory.DATABASE_QUERY,
        ErrorSeverity.ERROR,
        { operation: 'getTableInfo', data: { table: 'quotes' } }
      );
      throw err;
    }

    const columnNames = tableInfo.map((col) => col.name);

    const columnsToAdd = [
      { name: 'route_sell', type: 'TEXT' },
      { name: 'route_buy', type: 'TEXT' },
      { name: 'min_out_sell', type: 'TEXT' },
      { name: 'min_out_buy', type: 'TEXT' },
    ];

    let migrationsApplied = 0;
    for (const column of columnsToAdd) {
      if (!columnNames.includes(column.name)) {
        logger.info({ column: column.name }, 'Adding missing column to quotes table');
        try {
          db.exec(`ALTER TABLE quotes ADD COLUMN ${column.name} ${column.type}`);
          migrationsApplied++;
        } catch (err) {
          getErrorHandler().handle(
            err as Error,
            ErrorCategory.DATABASE_QUERY,
            ErrorSeverity.ERROR,
            { operation: 'addColumn', data: { table: 'quotes', column: column.name } }
          );
          throw err;
        }
      }
    }

    // Migration 2: Create simulated_wallet table if it doesn't exist
    try {
      const tableExists = db.prepare(`
        SELECT name FROM sqlite_master WHERE type='table' AND name='simulated_wallet'
      `).get();

      if (!tableExists) {
        logger.info('Creating simulated_wallet table');
        db.exec(`
          CREATE TABLE IF NOT EXISTS simulated_wallet (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            sol_balance REAL NOT NULL DEFAULT 10.0,
            usdc_balance REAL NOT NULL DEFAULT 10000.0,
            last_updated INTEGER NOT NULL,
            created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
          );

          INSERT OR IGNORE INTO simulated_wallet (id, sol_balance, usdc_balance, last_updated)
          VALUES (1, 10.0, 10000.0, strftime('%s', 'now') * 1000);
        `);
        migrationsApplied++;
        logger.info('simulated_wallet table created successfully');
      }
    } catch (err) {
      getErrorHandler().handle(
        err as Error,
        ErrorCategory.DATABASE_QUERY,
        ErrorSeverity.ERROR,
        { operation: 'createSimulatedWalletTable' }
      );
      throw err;
    }

    // Migration 3: Create settings_profiles table if it doesn't exist
    try {
      const tableExists = db.prepare(`
        SELECT name FROM sqlite_master WHERE type='table' AND name='settings_profiles'
      `).get();

      if (!tableExists) {
        logger.info('Creating settings_profiles table');
        db.exec(`
          CREATE TABLE IF NOT EXISTS settings_profiles (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            profile_name TEXT UNIQUE NOT NULL,
            description TEXT,
            config_snapshot TEXT NOT NULL,
            is_active INTEGER DEFAULT 0 CHECK(is_active IN (0, 1)),
            created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
            updated_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
          );

          CREATE INDEX IF NOT EXISTS idx_settings_profiles_name ON settings_profiles(profile_name);
          CREATE INDEX IF NOT EXISTS idx_settings_profiles_active ON settings_profiles(is_active);
          CREATE INDEX IF NOT EXISTS idx_settings_profiles_created_at ON settings_profiles(created_at DESC);
        `);
        migrationsApplied++;
        logger.info('settings_profiles table created successfully');
      }
    } catch (err) {
      getErrorHandler().handle(
        err as Error,
        ErrorCategory.DATABASE_QUERY,
        ErrorSeverity.ERROR,
        { operation: 'createSettingsProfilesTable' }
      );
      throw err;
    }

    // Migration 4: Create pending_transactions table if it doesn't exist
    // (schema/migrations/004_pending_transactions.sql — tracks submitted but
    // unconfirmed live transactions; must exist before any live trading)
    try {
      const tableExists = db.prepare(`
        SELECT name FROM sqlite_master WHERE type='table' AND name='pending_transactions'
      `).get();

      if (!tableExists) {
        logger.info('Creating pending_transactions table');
        migrationsApplied++;
      }

      // Idempotent DDL: also heals a missing index on an existing table
      db.exec(`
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
      `);

      if (!tableExists) {
        logger.info('pending_transactions table created successfully');
      }
    } catch (err) {
      getErrorHandler().handle(
        err as Error,
        ErrorCategory.DATABASE_QUERY,
        ErrorSeverity.ERROR,
        { operation: 'createPendingTransactionsTable' }
      );
      throw err;
    }

    // Migration 5: Add lamport-level fee accounting columns
    // (schema/migrations/005_fee_accounting.sql — fills.fee_lamports/tip_lamports
    // for chain-truth fee burn, pending_transactions.fee_lamports for
    // landed-but-failed transactions counted by fee-aware reconciliation)
    try {
      const feeColumnsToAdd: Array<{ table: string; column: string }> = [
        { table: 'fills', column: 'fee_lamports' },
        { table: 'fills', column: 'tip_lamports' },
        { table: 'pending_transactions', column: 'fee_lamports' },
      ];

      for (const { table, column } of feeColumnsToAdd) {
        const info = db.pragma(`table_info(${table})`) as Array<{ name: string }>;
        if (!info.some((col) => col.name === column)) {
          logger.info({ table, column }, 'Adding fee accounting column');
          db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} INTEGER`);
          migrationsApplied++;
        }
      }
    } catch (err) {
      getErrorHandler().handle(
        err as Error,
        ErrorCategory.DATABASE_QUERY,
        ErrorSeverity.ERROR,
        { operation: 'addFeeAccountingColumns' }
      );
      throw err;
    }

    // Migration 6: Observability + data hygiene + shadow signals
    // - algorithm_executions.blocked_by: which gate stopped the loop from
    //   trading (edge gate reason, entry spacing, risk cap, cooldown, ...).
    //   NULL means the loop traded or predates this column. Note that
    //   orders_executed records the ALGORITHM's post-edge-gate emission,
    //   before the runner's own gates — blocked_by disambiguates the rest.
    // - quotes.suspect: 1 when a quote's mid deviates >0.4% from BOTH
    //   neighbors (despike flag; live consumers ignore it, parameter fitting
    //   filters on suspect=0).
    // - ema_shadow: candidate EMA windows logged alongside the live one for
    //   the pre-registered window comparison. A separate table on purpose:
    //   every ema_history reader takes the latest row without filtering
    //   window_seconds, so shadow rows there would corrupt the live signal.
    try {
      const observabilityColumns: Array<{ table: string; column: string; type: string }> = [
        { table: 'algorithm_executions', column: 'blocked_by', type: 'TEXT' },
        { table: 'quotes', column: 'suspect', type: 'INTEGER DEFAULT 0' },
      ];

      for (const { table, column, type } of observabilityColumns) {
        const info = db.pragma(`table_info(${table})`) as Array<{ name: string }>;
        if (!info.some((col) => col.name === column)) {
          logger.info({ table, column }, 'Adding observability column');
          db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
          migrationsApplied++;
        }
      }

      const shadowExists = db
        .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='ema_shadow'`)
        .get();
      if (!shadowExists) {
        logger.info('Creating ema_shadow table');
        db.exec(`
          CREATE TABLE IF NOT EXISTS ema_shadow (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp INTEGER NOT NULL,
            window_seconds INTEGER NOT NULL,
            ema_value REAL NOT NULL,
            created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
          );
          CREATE INDEX IF NOT EXISTS idx_ema_shadow_window_ts
            ON ema_shadow(window_seconds, timestamp DESC);
        `);
        migrationsApplied++;
      }
    } catch (err) {
      getErrorHandler().handle(
        err as Error,
        ErrorCategory.DATABASE_QUERY,
        ErrorSeverity.ERROR,
        { operation: 'addObservabilityMigrations' }
      );
      throw err;
    }

    if (migrationsApplied > 0) {
      logger.info({ count: migrationsApplied }, 'Database migrations applied successfully');
      opLogger.success(opId, { migrationsApplied });
    } else {
      logger.info('No migrations needed, database schema is up to date');
      opLogger.success(opId, { migrationsApplied: 0 });
    }
  } catch (error) {
    logger.error({ error }, 'Failed to apply database migrations');
    opLogger.failure(opId, error);
    getErrorHandler().handle(
      error as Error,
      ErrorCategory.DATABASE_QUERY,
      ErrorSeverity.ERROR,
      { operation: 'applyMigrations' }
    );
    throw error;
  }
}

/**
 * Close database connection
 */
export function closeDatabase(): void {
  const opId = opLogger.start(OperationType.DB_TRANSACTION, { operation: 'closeDatabase' });
  if (db) {
    logger.info('Closing database connection');
    try {
      db.close();
      db = null;
      opLogger.success(opId);
    } catch (error) {
      opLogger.failure(opId, error);
      getErrorHandler().handle(
        error as Error,
        ErrorCategory.DATABASE_CONNECTION,
        ErrorSeverity.ERROR,
        { operation: 'closeDatabase' }
      );
      throw error;
    }
  } else {
    opLogger.skip(opId, 'Database already closed or not initialized');
  }
}

/**
 * Begin transaction
 */
export function beginTransaction(): Database.Transaction {
  const opId = opLogger.start(OperationType.DB_TRANSACTION, { operation: 'beginTransaction' });
  try {
    const db = getDatabase();
    const transaction = db.transaction(() => {});
    opLogger.success(opId);
    return transaction;
  } catch (error) {
    opLogger.failure(opId, error);
    getErrorHandler().handle(
      error as Error,
      ErrorCategory.DATABASE_QUERY,
      ErrorSeverity.ERROR,
      { operation: 'beginTransaction' }
    );
    throw error;
  }
}

/**
 * Execute within transaction
 */
export function withTransaction<T>(fn: () => T): T {
  const opId = opLogger.start(OperationType.DB_TRANSACTION, { operation: 'withTransaction' });
  try {
    const db = getDatabase();
    const transaction = db.transaction(fn);
    const result = transaction();
    opLogger.success(opId);
    return result;
  } catch (error) {
    opLogger.failure(opId, error);
    getErrorHandler().handle(
      error as Error,
      ErrorCategory.DATABASE_QUERY,
      ErrorSeverity.ERROR,
      { operation: 'withTransaction' }
    );
    throw error;
  }
}

/**
 * Checkpoint WAL
 */
export function checkpoint(): void {
  const opId = opLogger.start(OperationType.DB_TRANSACTION, { operation: 'checkpoint' });
  try {
    const db = getDatabase();
    db.pragma('wal_checkpoint(RESTART)');
    opLogger.success(opId);
  } catch (error) {
    opLogger.failure(opId, error);
    getErrorHandler().handle(
      error as Error,
      ErrorCategory.DATABASE_QUERY,
      ErrorSeverity.WARNING,
      { operation: 'checkpoint' }
    );
    throw error;
  }
}

/**
 * Optimize database
 */
export function optimize(): void {
  const opId = opLogger.start(OperationType.DB_TRANSACTION, { operation: 'optimize' });
  try {
    const db = getDatabase();
    db.pragma('optimize');
    opLogger.success(opId);
  } catch (error) {
    opLogger.failure(opId, error);
    getErrorHandler().handle(
      error as Error,
      ErrorCategory.DATABASE_QUERY,
      ErrorSeverity.WARNING,
      { operation: 'optimize' }
    );
    throw error;
  }
}

/**
 * Get database statistics
 */
export function getStats(): {
  pageCount: number;
  pageSize: number;
  freePages: number;
  walSize: number;
} {
  const opId = opLogger.start(OperationType.DB_QUERY, { operation: 'getStats' });
  try {
    const db = getDatabase();

    const stats = {
      pageCount: db.pragma('page_count', { simple: true }) as number,
      pageSize: db.pragma('page_size', { simple: true }) as number,
      freePages: db.pragma('freelist_count', { simple: true }) as number,
      walSize: db.pragma('wal_autocheckpoint', { simple: true }) as number,
    };

    opLogger.success(opId, stats);
    return stats;
  } catch (error) {
    opLogger.failure(opId, error);
    getErrorHandler().handle(
      error as Error,
      ErrorCategory.DATABASE_QUERY,
      ErrorSeverity.WARNING,
      { operation: 'getStats' }
    );
    throw error;
  }
}

export { Database };
