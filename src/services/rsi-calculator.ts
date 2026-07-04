/**
 * RSI Calculator Service
 * Calculates Relative Strength Index from price history
 */

import { loadConfig } from '../lib/config-loader.js';
import { initializeDatabase, getDatabase } from '../lib/database.js';
import { getLogger } from '../lib/logger.js';
import { calculateRSI } from '../lib/math-utils.js';
import { createErrorHandler, setupGlobalErrorHandlers, ErrorCategory, ErrorSeverity } from '../lib/error-handler.js';
import { createOperationLogger, OperationType } from '../lib/operation-logger.js';
import { fileURLToPath } from 'url';
import { resolve as pathResolve } from 'path';

const __filename = fileURLToPath(import.meta.url);

const logger = getLogger('rsi-calculator');
const errorHandler = createErrorHandler('rsi-calculator');
const opLogger = createOperationLogger('rsi-calculator');

// Setup global error handlers
setupGlobalErrorHandlers('rsi-calculator');

interface Quote {
  mid_price: number;
}

interface RSIRecord {
  timestamp: number;
  rsiValue: number;
  period: number;
}

class RSICalculatorService {
  private config: ReturnType<typeof loadConfig>;
  private intervalId: NodeJS.Timeout | null = null;
  private running: boolean = false;
  private lastRSI: number | null = null;

  constructor() {
    const opId = opLogger.start(OperationType.SERVICE_START, { service: 'rsi-calculator' });

    try {
      logger.info('Initializing RSI Calculator Service');

      // Load configuration
      logger.debug('Loading configuration...');
      this.config = loadConfig();
      logger.debug({
        period: this.config.strategy.rsi.period,
        intervalSeconds: this.config.services.ema_calculator.interval_seconds // Reuse EMA interval
      }, 'Configuration loaded successfully');

      // Initialize database
      logger.debug('Initializing database...');
      initializeDatabase(this.config);
      logger.debug('Database initialized successfully');

      logger.info('RSI Calculator Service initialized successfully');
      opLogger.success(opId);
    } catch (error) {
      logger.error({ error }, 'Failed to initialize RSI Calculator Service');
      errorHandler.handle(error as Error, ErrorCategory.SERVICE_START, ErrorSeverity.FATAL, { operation: 'constructor' });
      opLogger.failure(opId, error);
      throw error;
    }
  }

  /**
   * Start the RSI calculation loop
   */
  start(): void {
    if (this.running) {
      logger.warn('Service already running');
      return;
    }

    this.running = true;
    // Reuse EMA calculator interval for RSI calculations
    const intervalSeconds = this.config.services.ema_calculator.interval_seconds;

    logger.info({ intervalSeconds }, 'Starting RSI calculation loop');

    // Run immediately, then on interval
    this.calculateRSI().catch((error) => {
      logger.error({ error }, 'Error in initial RSI calculation');
    });

    this.intervalId = setInterval(() => {
      this.calculateRSI().catch((error) => {
        logger.error({ error }, 'Error in RSI calculation loop');
      });
    }, intervalSeconds * 1000);
  }

  /**
   * Stop the RSI calculation loop
   */
  stop(): void {
    if (!this.running) {
      logger.warn('Service not running');
      return;
    }

    logger.info('Stopping RSI calculation loop');

    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    this.running = false;
  }

  /**
   * Calculate RSI from recent price history
   */
  private async calculateRSI(): Promise<void> {
    const opId = opLogger.start(OperationType.CALCULATION, { calculation: 'RSI' });

    try {
      const period = this.config.strategy.rsi.period;
      const currentTime = Date.now();

      logger.debug({ period }, 'Starting RSI calculation');

      // Get recent prices from database (need period + 10 for accurate calculation)
      const quotes = this.getRecentQuotes(period + 10);

      if (quotes.length < period + 1) {
        logger.warn({ quotesAvailable: quotes.length, quotesNeeded: period + 1 }, 'Not enough quotes available for RSI calculation');
        opLogger.skip(opId, `Not enough quotes (${quotes.length}/${period + 1})`);
        return;
      }

      opLogger.progress(opId, { quotesRetrieved: quotes.length });

      // Extract prices
      const prices = quotes.map((q) => q.mid_price);

      // Calculate RSI
      const rsiValue = calculateRSI(prices, period);

      if (rsiValue === null) {
        logger.warn('RSI calculation returned null');
        opLogger.skip(opId, 'RSI calculation returned null');
        return;
      }

      // Store in database
      const record: RSIRecord = {
        timestamp: currentTime,
        rsiValue,
        period,
      };

      this.storeRSI(record);

      // Update last RSI
      this.lastRSI = rsiValue;

      opLogger.success(opId, {
        rsiValue: rsiValue.toFixed(2),
        priceCount: quotes.length,
        period
      });

      opLogger.metrics('rsi_value', { rsi: rsiValue, period });

      logger.info(
        {
          rsiValue: rsiValue.toFixed(2),
          period,
          priceCount: quotes.length,
        },
        'RSI calculated successfully'
      );
    } catch (error) {
      logger.error({ error }, 'Failed to calculate RSI');

      errorHandler.handle(
        error as Error,
        ErrorCategory.CALCULATION,
        ErrorSeverity.ERROR,
        { operation: 'calculateRSI', service: 'rsi-calculator' }
      );

      opLogger.failure(opId, error);

      // Log error to events table
      this.logEvent('RSI_CALCULATION_ERROR', 'ERROR', 'Failed to calculate RSI', {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined
      });

      throw error;
    }
  }

  /**
   * Get recent quotes from database
   */
  private getRecentQuotes(limit: number): Quote[] {
    const db = getDatabase();

    const stmt = db.prepare(`
      SELECT mid_price
      FROM quotes
      ORDER BY timestamp DESC
      LIMIT ?
    `);

    // Reverse to get chronological order (oldest to newest)
    const quotes = stmt.all(limit) as Quote[];
    return quotes.reverse();
  }

  /**
   * Store RSI in database
   */
  private storeRSI(record: RSIRecord): void {
    const db = getDatabase();

    const stmt = db.prepare(`
      INSERT INTO rsi_history (timestamp, rsi_value, period)
      VALUES (?, ?, ?)
    `);

    stmt.run(
      record.timestamp,
      record.rsiValue,
      record.period
    );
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
        'rsi-calculator',
        data ? JSON.stringify(data) : null
      );
    } catch (error) {
      logger.error({ error }, 'Failed to log event to database');
    }
  }

  /**
   * Get service health
   */
  async getHealth(): Promise<{ healthy: boolean; lastRSITime: number | null; lastRSIValue: number | null }> {
    try {
      const db = getDatabase();

      const result = db
        .prepare('SELECT timestamp, rsi_value FROM rsi_history ORDER BY timestamp DESC LIMIT 1')
        .get() as { timestamp: number; rsi_value: number } | undefined;

      const lastRSITime = result?.timestamp || null;
      const lastRSIValue = result?.rsi_value || null;
      const healthy = lastRSITime ? Date.now() - lastRSITime < 120000 : false;

      return { healthy, lastRSITime, lastRSIValue };
    } catch (error) {
      logger.error({ error }, 'Failed to get health status');
      return { healthy: false, lastRSITime: null, lastRSIValue: null };
    }
  }

  /**
   * Get current RSI value
   */
  getCurrentRSI(): number | null {
    return this.lastRSI;
  }
}

// ============================================================================
// Main execution when run directly
// ============================================================================

function main() {
  logger.info('Starting RSI Calculator Service');

  const service = new RSICalculatorService();

  // Handle graceful shutdown
  const shutdown = () => {
    logger.info('Received shutdown signal');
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
  stmt.run(Date.now(), 'SERVICE_START', 'INFO', 'RSI Calculator Service started', 'rsi-calculator');
}

// Run ONLY when executed directly. The old check compared import.meta.url
// against itself and was always true, so importing this module would have
// started the service as a side effect.
const isRunDirectly =
  typeof process.argv[1] === 'string' && pathResolve(process.argv[1]) === __filename;

if (isRunDirectly) {
  main();
}

export { RSICalculatorService };
