/**
 * Price Ingestor Service
 * Polls Jupiter for SOL/USDC quotes and stores them in the database
 */

import { loadConfig } from '../lib/config-loader.js';
import { initializeDatabase, getDatabase } from '../lib/database.js';
import { getLogger } from '../lib/logger.js';
import { JupiterClient } from '../execution/jupiter-client.js';
import { SettingsReloadWatcher } from '../lib/settings-reload.js';
import { createErrorHandler, setupGlobalErrorHandlers, ErrorCategory, ErrorSeverity } from '../lib/error-handler.js';
import { createOperationLogger, OperationType } from '../lib/operation-logger.js';
import { updateServiceHealth } from '../lib/state-manager.js';
import { priceIngestorLog, logHeader } from '../lib/console-logger.js';
import { fileURLToPath } from 'url';
import { resolve as pathResolve } from 'path';

const __filename = fileURLToPath(import.meta.url);

const logger = getLogger('price-ingestor');
const errorHandler = createErrorHandler('price-ingestor');
const opLogger = createOperationLogger('price-ingestor');

// Setup global error handlers
setupGlobalErrorHandlers('price-ingestor');

interface PriceRecord {
  timestamp: number;
  buyPrice: number;
  sellPrice: number;
  midPrice: number;
  spreadPct: number;
}

class PriceIngestorService {
  private config: ReturnType<typeof loadConfig>;
  private jupiterClient: JupiterClient;
  private intervalId: NodeJS.Timeout | null = null;
  private running: boolean = false;
  private reloadWatcher!: SettingsReloadWatcher;

  constructor() {
    const opId = opLogger.start(OperationType.SERVICE_START, {
      service: 'price-ingestor',
      version: '3.0.0'
    });

    try {
      logger.info('Initializing Price Ingestor Service');
      priceIngestorLog.info('Initializing service...');

      // Load configuration
      logger.debug('Loading configuration...');
      this.config = loadConfig();
      logger.debug({
        intervalSeconds: this.config.services.price_ingestor.interval_seconds,
        jupiterUrl: this.config.jupiter.api_url
      }, 'Configuration loaded successfully');

      // Initialize database
      logger.debug('Initializing database...');
      initializeDatabase(this.config);
      logger.debug('Database initialized successfully');

      // Initialize Jupiter client
      logger.debug('Initializing Jupiter client...');
      this.jupiterClient = new JupiterClient(this.config.jupiter);
      logger.debug('Jupiter client initialized successfully');

      // Rebuild the Jupiter client when a new API URL/key is saved, without
      // restarting this process.
      this.reloadWatcher = new SettingsReloadWatcher('price-ingestor', () => {
        this.config = loadConfig();
        this.jupiterClient = new JupiterClient(this.config.jupiter);
      });

      logger.info('Price Ingestor Service initialized successfully');
      priceIngestorLog.success('Service initialized and ready', {
        pollInterval: `${this.config.services.price_ingestor.interval_seconds}s`
      });
      opLogger.success(opId);
    } catch (error) {
      logger.error({ error }, 'Failed to initialize Price Ingestor Service');
      priceIngestorLog.error('Failed to initialize service', {
        error: error instanceof Error ? error.message : String(error)
      });
      errorHandler.handle(
        error as Error,
        ErrorCategory.SERVICE_START,
        ErrorSeverity.FATAL,
        { operation: 'constructor' }
      );
      opLogger.failure(opId, error);
      throw error;
    }
  }

  /**
   * Start the price ingestion loop
   */
  start(): void {
    const opId = opLogger.start(OperationType.SERVICE_START, {
      operation: 'start_loop'
    });

    try {
      if (this.running) {
        logger.warn('Service already running');
        opLogger.skip(opId, 'Already running');
        return;
      }

      this.running = true;
      const intervalSeconds = this.config.services.price_ingestor.interval_seconds;

      logger.info({ intervalSeconds }, 'Starting price ingestion loop');
      priceIngestorLog.info('Starting price ingestion loop', {
        intervalSeconds: `${intervalSeconds}s`
      });

      // Run immediately, then on interval
      this.ingestPrice().catch((error) => {
        logger.error({ error }, 'Error in initial price ingestion');
        priceIngestorLog.error('Error in initial price fetch', {
          error: error instanceof Error ? error.message : String(error)
        });
        errorHandler.handle(
          error as Error,
          ErrorCategory.API,
          ErrorSeverity.ERROR,
          { operation: 'initial_ingestion' }
        );
      });

      this.intervalId = setInterval(() => {
        opLogger.event(OperationType.SERVICE_LOOP, 'Price ingestion loop tick');
        this.ingestPrice().catch((error) => {
          logger.error({ error }, 'Error in price ingestion loop');
          priceIngestorLog.error('Error fetching price', {
            error: error instanceof Error ? error.message : String(error)
          });
          errorHandler.handle(
            error as Error,
            ErrorCategory.API,
            ErrorSeverity.ERROR,
            { operation: 'loop_ingestion' }
          );
        });
      }, intervalSeconds * 1000);

      opLogger.success(opId, { intervalSeconds });
    } catch (error) {
      errorHandler.handle(
        error as Error,
        ErrorCategory.SERVICE_START,
        ErrorSeverity.ERROR,
        { operation: 'start' }
      );
      opLogger.failure(opId, error);
      throw error;
    }
  }

  /**
   * Stop the price ingestion loop
   */
  stop(): void {
    const opId = opLogger.start(OperationType.SERVICE_STOP);

    try {
      if (!this.running) {
        logger.warn('Service not running');
        opLogger.skip(opId, 'Not running');
        return;
      }

      logger.info('Stopping price ingestion loop');

      if (this.intervalId) {
        clearInterval(this.intervalId);
        this.intervalId = null;
      }

      this.running = false;

      logger.info('Price ingestion loop stopped successfully');
      opLogger.success(opId);
    } catch (error) {
      errorHandler.handle(
        error as Error,
        ErrorCategory.SERVICE_STOP,
        ErrorSeverity.ERROR,
        { operation: 'stop' }
      );
      opLogger.failure(opId, error);
      throw error;
    }
  }

  /**
   * Ingest current price and store in database
   */
  private async ingestPrice(): Promise<void> {
    const opId = opLogger.start(OperationType.DATA_FETCH, {
      source: 'jupiter',
      operation: 'fetch_price'
    });

    try {
      // Pick up a rotated Jupiter URL/key before this cycle's fetch.
      await this.reloadWatcher.check();

      logger.debug('Fetching current price from Jupiter...');

      // Get current price from Jupiter
      const priceData = await this.jupiterClient.getCurrentPrice();

      // Get rate limiter stats for monitoring
      const rateLimiterStats = this.jupiterClient.getRateLimiterStats();

      opLogger.progress(opId, {
        priceReceived: true,
        midPrice: priceData.midPrice,
        rateLimiterStats
      });

      logger.debug({
        buyPrice: priceData.buyPrice,
        sellPrice: priceData.sellPrice,
        midPrice: priceData.midPrice,
        spreadPct: priceData.spreadPct,
        rateLimiterStats
      }, 'Price data received from Jupiter');

      // Store in database
      const record: PriceRecord = {
        timestamp: Date.now(),
        buyPrice: priceData.buyPrice,
        sellPrice: priceData.sellPrice,
        midPrice: priceData.midPrice,
        spreadPct: priceData.spreadPct,
      };

      logger.debug('Storing price quote in database...');
      this.storePriceQuote(record);

      opLogger.success(opId, {
        midPrice: priceData.midPrice.toFixed(2),
        spreadPct: priceData.spreadPct.toFixed(4),
        timestamp: record.timestamp
      });

      opLogger.metrics('price_ingestion', {
        midPrice: priceData.midPrice,
        spreadPct: priceData.spreadPct
      });

      logger.info(
        {
          midPrice: priceData.midPrice.toFixed(2),
          spreadPct: priceData.spreadPct.toFixed(4),
          rateLimiterStats
        },
        'Price ingested successfully'
      );

      priceIngestorLog.success('Price ingested successfully', {
        midPrice: priceData.midPrice,
        spreadPct: priceData.spreadPct,
        nextRequestIn: `${rateLimiterStats.currentIntervalSeconds}s`
      });

      // Update health status to healthy
      updateServiceHealth('price_ingestor', 'healthy');
    } catch (error) {
      // Get rate limiter stats even on error for monitoring
      const rateLimiterStats = this.jupiterClient.getRateLimiterStats();

      logger.error({
        error,
        rateLimiterStats
      }, 'Failed to ingest price');

      errorHandler.handle(
        error as Error,
        ErrorCategory.API,
        ErrorSeverity.ERROR,
        {
          operation: 'ingestPrice',
          service: 'price-ingestor',
          data: {
            source: 'jupiter',
            rateLimiterStats
          }
        }
      );

      opLogger.failure(opId, error);

      // Log error to events table
      this.logEvent('PRICE_INGESTION_ERROR', 'ERROR', 'Failed to ingest price', {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
        rateLimiterStats
      });

      // Update health status to unhealthy
      updateServiceHealth('price_ingestor', 'unhealthy');

      // Re-throw to be caught by interval handler
      throw error;
    }
  }

  /**
   * Store price quote in database
   */
  private storePriceQuote(record: PriceRecord): void {
    const opId = opLogger.start(OperationType.DB_INSERT, {
      table: 'quotes',
      timestamp: record.timestamp
    });

    try {
      const db = getDatabase();

      const stmt = db.prepare(`
        INSERT INTO quotes (timestamp, buy_price, sell_price, mid_price, spread_pct)
        VALUES (?, ?, ?, ?, ?)
      `);

      const result = stmt.run(
        record.timestamp,
        record.buyPrice,
        record.sellPrice,
        record.midPrice,
        record.spreadPct
      );

      // Despike (data hygiene): with the current quote written, the previous
      // quote in the TABLE now has both neighbors — flag it suspect when its
      // mid deviates >0.4% from both, the signature of an isolated bad tick
      // (e.g. a disagreeing source) rather than a real move. Flag-only and
      // one tick delayed: the live path never rejects or delays a quote;
      // parameter fitting and backtests filter on suspect=0.
      this.flagSuspectQuote();

      logger.debug({
        rowId: result.lastInsertRowid,
        timestamp: record.timestamp
      }, 'Price quote stored in database');

      opLogger.success(opId, {
        rowId: result.lastInsertRowid
      });
    } catch (error) {
      logger.error({ error, record }, 'Failed to store price quote in database');

      errorHandler.handle(
        error as Error,
        ErrorCategory.DATABASE_QUERY,
        ErrorSeverity.ERROR,
        {
          operation: 'storePriceQuote',
          data: { record }
        }
      );

      opLogger.failure(opId, error);
      throw error;
    }
  }

  /**
   * Two-sided despike check over the TABLE's trailing three rows (by
   * timestamp), not this writer's own inserts: quotes has more than one
   * writer (enhanced-price-logger also inserts), and a bad tick is defined
   * by disagreement with its true timestamp-adjacent neighbors in the merged
   * stream — including rows another process wrote. Marks the middle row
   * suspect when its mid deviates >0.4% from both neighbors. Best-effort —
   * hygiene must never break ingestion.
   */
  private flagSuspectQuote(): void {
    const DESPIKE_THRESHOLD = 0.004; // 0.4% vs both neighbors

    try {
      const db = getDatabase();
      const rows = db
        .prepare(
          'SELECT id, mid_price, suspect FROM quotes ORDER BY timestamp DESC, id DESC LIMIT 3'
        )
        .all() as Array<{ id: number; mid_price: number; suspect: number | null }>;

      if (rows.length < 3) return;
      const [current, middle, oldest] = rows as [
        { id: number; mid_price: number; suspect: number | null },
        { id: number; mid_price: number; suspect: number | null },
        { id: number; mid_price: number; suspect: number | null },
      ];

      if (middle.suspect === 1) return; // already flagged
      if (oldest.mid_price <= 0 || current.mid_price <= 0 || middle.mid_price <= 0) return;

      const devBefore = Math.abs(middle.mid_price / oldest.mid_price - 1);
      const devAfter = Math.abs(middle.mid_price / current.mid_price - 1);

      if (devBefore > DESPIKE_THRESHOLD && devAfter > DESPIKE_THRESHOLD) {
        db.prepare('UPDATE quotes SET suspect = 1 WHERE id = ?').run(middle.id);
        logger.warn(
          {
            rowId: middle.id,
            mid: middle.mid_price,
            neighborBefore: oldest.mid_price,
            neighborAfter: current.mid_price,
            devBeforePct: (devBefore * 100).toFixed(3),
            devAfterPct: (devAfter * 100).toFixed(3),
          },
          'Quote flagged suspect: mid deviates >0.4% from both neighbors (isolated spike)'
        );
      }
    } catch (error) {
      logger.debug({ error }, 'Despike check failed (ignored)');
    }
  }

  /**
   * Log event to database
   */
  private logEvent(
    eventType: string,
    severity: string,
    message: string,
    data?: Record<string, unknown>
  ): void {
    try {
      const db = getDatabase();

      const stmt = db.prepare(`
        INSERT INTO events (timestamp, event_type, severity, message, service, data)
        VALUES (?, ?, ?, ?, ?, ?)
      `);

      stmt.run(
        Date.now(),
        eventType,
        severity,
        message,
        'price-ingestor',
        data ? JSON.stringify(data) : null
      );
    } catch (error) {
      logger.error({ error }, 'Failed to log event to database');
    }
  }

  /**
   * Get service health
   */
  async getHealth(): Promise<{ healthy: boolean; lastPriceTime: number | null }> {
    try {
      const db = getDatabase();

      const result = db
        .prepare('SELECT timestamp FROM quotes ORDER BY timestamp DESC LIMIT 1')
        .get() as { timestamp: number } | undefined;

      const lastPriceTime = result?.timestamp || null;
      const healthy = lastPriceTime ? Date.now() - lastPriceTime < 60000 : false;

      return { healthy, lastPriceTime };
    } catch (error) {
      logger.error({ error }, 'Failed to get health status');
      return { healthy: false, lastPriceTime: null };
    }
  }
}

// ============================================================================
// Main execution when run directly
// ============================================================================

function main() {
  logHeader('PRICE INGESTOR SERVICE');
  logger.info('Starting Price Ingestor Service');

  const service = new PriceIngestorService();

  // Handle graceful shutdown
  const shutdown = () => {
    logger.info('Received shutdown signal');
    priceIngestorLog.warning('Shutting down service...');
    service.stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Start service
  service.start();

  // Log event
  const db = getDatabase();
  const stmt = db.prepare(`
    INSERT INTO events (timestamp, event_type, severity, message, service)
    VALUES (?, ?, ?, ?, ?)
  `);
  stmt.run(Date.now(), 'SERVICE_START', 'INFO', 'Price Ingestor Service started', 'price-ingestor');
}

// Run ONLY when executed directly. The old check compared import.meta.url
// against itself and was always true, so importing this module would have
// started the service as a side effect.
const isRunDirectly =
  typeof process.argv[1] === 'string' && pathResolve(process.argv[1]) === __filename;

if (isRunDirectly) {
  main();
}

export { PriceIngestorService };
