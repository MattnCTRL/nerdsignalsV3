/**
 * EMA Calculator Service
 * Calculates exponential moving average from price history
 */

import { loadConfig } from '../lib/config-loader.js';
import { initializeDatabase, getDatabase } from '../lib/database.js';
import { getLogger } from '../lib/logger.js';
import { calculateEMA, alphaFromWindow, mean } from '../lib/math-utils.js';
import { createErrorHandler, setupGlobalErrorHandlers, ErrorCategory, ErrorSeverity } from '../lib/error-handler.js';
import { createOperationLogger, OperationType } from '../lib/operation-logger.js';
import { updateServiceHealth } from '../lib/state-manager.js';
import { emaCalculatorLog } from '../lib/console-logger.js';
import { fileURLToPath } from 'url';
import { resolve as pathResolve } from 'path';

const __filename = fileURLToPath(import.meta.url);

const logger = getLogger('ema-calculator');
const errorHandler = createErrorHandler('ema-calculator');
const opLogger = createOperationLogger('ema-calculator');

// Setup global error handlers
setupGlobalErrorHandlers('ema-calculator');

interface Quote {
  timestamp: number;
  mid_price: number;
}

interface EMARecord {
  timestamp: number;
  emaValue: number;
  windowSeconds: number;
  priceCount: number;
}

/**
 * Candidate EMA windows logged in parallel with the live one (into the
 * separate ema_shadow table — ema_history readers take the latest row without
 * filtering window_seconds, so shadow rows there would corrupt the live
 * signal). Purely observational: nothing reads these for trading. They exist
 * so the EMA-window decision (1200s vs longer) can be made on logged truth
 * after 1-2 weeks instead of on in-sample replays.
 */
const SHADOW_EMA_WINDOWS_SECONDS = [3600, 4800] as const;

class EMACalculatorService {
  private config: ReturnType<typeof loadConfig>;
  private intervalId: NodeJS.Timeout | null = null;
  private running: boolean = false;
  private lastEMA: number | null = null;
  /** Last EMA per shadow window (same bootstrap-then-exponential scheme) */
  private lastShadowEMA: Map<number, number> = new Map();

  constructor() {
    const opId = opLogger.start(OperationType.SERVICE_START, { service: 'ema-calculator' });

    try {
      logger.info('Initializing EMA Calculator Service');

      // Load configuration
      logger.debug('Loading configuration...');
      this.config = loadConfig();
      logger.debug({
        windowSeconds: this.config.strategy.ema.window_seconds,
        intervalSeconds: this.config.services.ema_calculator.interval_seconds
      }, 'Configuration loaded successfully');

      // Initialize database
      logger.debug('Initializing database...');
      initializeDatabase(this.config);
      logger.debug('Database initialized successfully');

      logger.info('EMA Calculator Service initialized successfully');
      opLogger.success(opId);
    } catch (error) {
      logger.error({ error }, 'Failed to initialize EMA Calculator Service');
      errorHandler.handle(error as Error, ErrorCategory.SERVICE_START, ErrorSeverity.FATAL, { operation: 'constructor' });
      opLogger.failure(opId, error);
      throw error;
    }
  }

  /**
   * Start the EMA calculation loop
   */
  start(): void {
    if (this.running) {
      logger.warn('Service already running');
      return;
    }

    this.running = true;
    const intervalSeconds = this.config.services.ema_calculator.interval_seconds;

    logger.info({ intervalSeconds }, 'Starting EMA calculation loop');

    // Run immediately, then on interval
    this.calculateEMA().catch((error) => {
      logger.error({ error }, 'Error in initial EMA calculation');
    });

    this.intervalId = setInterval(() => {
      this.calculateEMA().catch((error) => {
        logger.error({ error }, 'Error in EMA calculation loop');
      });
    }, intervalSeconds * 1000);
  }

  /**
   * Stop the EMA calculation loop
   */
  stop(): void {
    if (!this.running) {
      logger.warn('Service not running');
      return;
    }

    logger.info('Stopping EMA calculation loop');

    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    this.running = false;
  }

  /**
   * Calculate EMA from recent price history
   */
  private async calculateEMA(): Promise<void> {
    const opId = opLogger.start(OperationType.CALCULATION, { calculation: 'EMA' });

    try {
      const windowSeconds = this.config.strategy.ema.window_seconds;
      const currentTime = Date.now();
      const windowStart = currentTime - windowSeconds * 1000;

      logger.debug({ windowSeconds, windowStart }, 'Starting EMA calculation');

      // Get recent prices from database
      const quotes = this.getRecentQuotes(windowStart);

      if (quotes.length === 0) {
        logger.warn('No quotes available for EMA calculation');
        opLogger.skip(opId, 'No quotes available');
        return;
      }

      opLogger.progress(opId, { quotesRetrieved: quotes.length });

      // Calculate EMA
      let emaValue: number;
      let alpha: number | null = null;

      if (this.lastEMA === null) {
        // Bootstrap: use simple moving average
        const prices = quotes.map((q) => q.mid_price);
        emaValue = mean(prices);
        logger.info({ emaValue, priceCount: quotes.length }, 'EMA bootstrapped with SMA');
      } else {
        // Use exponential calculation
        const latestPrice = quotes[quotes.length - 1]?.mid_price ?? this.lastEMA;

        // Calculate alpha
        alpha = this.config.strategy.ema.alpha_override ??
                alphaFromWindow(windowSeconds / this.config.services.ema_calculator.interval_seconds);

        emaValue = calculateEMA(latestPrice, this.lastEMA, alpha);

        logger.debug({
          latestPrice,
          lastEMA: this.lastEMA,
          alpha,
          newEMA: emaValue
        }, 'EMA calculated using exponential formula');
      }

      // Store in database
      const record: EMARecord = {
        timestamp: currentTime,
        emaValue,
        windowSeconds,
        priceCount: quotes.length,
      };

      this.storeEMA(record);

      // Update last EMA
      this.lastEMA = emaValue;

      // Shadow EMAs: same price stream, candidate windows, separate table.
      // Never allowed to fail the live calculation.
      try {
        this.updateShadowEMAs(currentTime, quotes[quotes.length - 1]?.mid_price ?? emaValue);
      } catch (shadowError) {
        logger.debug({ error: shadowError }, 'Shadow EMA update failed (ignored)');
      }

      opLogger.success(opId, {
        emaValue: emaValue.toFixed(2),
        priceCount: quotes.length,
        alpha: alpha?.toFixed(4)
      });

      opLogger.metrics('ema_value', { ema: emaValue, priceCount: quotes.length });

      logger.info(
        {
          emaValue: emaValue.toFixed(2),
          priceCount: quotes.length,
        },
        'EMA calculated successfully'
      );

      emaCalculatorLog.success('EMA calculated', {
        emaValue: emaValue,
        priceCount: quotes.length,
        windowSeconds: `${windowSeconds}s`
      });

      // Update health status to healthy
      updateServiceHealth('ema_calculator', 'healthy');
    } catch (error) {
      logger.error({ error }, 'Failed to calculate EMA');

      errorHandler.handle(
        error as Error,
        ErrorCategory.CALCULATION,
        ErrorSeverity.ERROR,
        { operation: 'calculateEMA', service: 'ema-calculator' }
      );

      opLogger.failure(opId, error);

      // Log error to events table
      this.logEvent('EMA_CALCULATION_ERROR', 'ERROR', 'Failed to calculate EMA', {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined
      });

      // Update health status to unhealthy
      updateServiceHealth('ema_calculator', 'unhealthy');

      throw error;
    }
  }

  /**
   * Get recent quotes from database
   */
  /**
   * Compute and persist the shadow-window EMAs. Bootstrap each window with an
   * SMA over its own lookback (like the live EMA), then update exponentially
   * with an alpha derived from that window and the service interval.
   */
  private updateShadowEMAs(timestamp: number, latestPrice: number): void {
    const db = getDatabase();
    const intervalSeconds = this.config.services.ema_calculator.interval_seconds;
    const stmt = db.prepare(
      'INSERT INTO ema_shadow (timestamp, window_seconds, ema_value) VALUES (?, ?, ?)'
    );

    for (const windowSeconds of SHADOW_EMA_WINDOWS_SECONDS) {
      let value: number;
      const last = this.lastShadowEMA.get(windowSeconds);

      if (last === undefined) {
        // Bootstrap with an SMA over this window's own lookback
        const quotes = this.getRecentQuotes(timestamp - windowSeconds * 1000);
        if (quotes.length === 0) continue;
        value = mean(quotes.map((q) => q.mid_price));
      } else {
        const alpha = alphaFromWindow(windowSeconds / intervalSeconds);
        value = calculateEMA(latestPrice, last, alpha);
      }

      this.lastShadowEMA.set(windowSeconds, value);
      stmt.run(timestamp, windowSeconds, value);
    }
  }

  private getRecentQuotes(timestampStart: number): Quote[] {
    const db = getDatabase();

    const stmt = db.prepare(`
      SELECT timestamp, mid_price
      FROM quotes
      WHERE timestamp >= ?
      ORDER BY timestamp ASC
    `);

    return stmt.all(timestampStart) as Quote[];
  }

  /**
   * Store EMA in database
   */
  private storeEMA(record: EMARecord): void {
    const db = getDatabase();

    const stmt = db.prepare(`
      INSERT INTO ema_history (timestamp, ema_value, window_seconds, price_count)
      VALUES (?, ?, ?, ?)
    `);

    stmt.run(
      record.timestamp,
      record.emaValue,
      record.windowSeconds,
      record.priceCount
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
        'ema-calculator',
        data ? JSON.stringify(data) : null
      );
    } catch (error) {
      logger.error({ error }, 'Failed to log event to database');
    }
  }

  /**
   * Get service health
   */
  async getHealth(): Promise<{ healthy: boolean; lastEMATime: number | null; lastEMAValue: number | null }> {
    try {
      const db = getDatabase();

      const result = db
        .prepare('SELECT timestamp, ema_value FROM ema_history ORDER BY timestamp DESC LIMIT 1')
        .get() as { timestamp: number; ema_value: number } | undefined;

      const lastEMATime = result?.timestamp || null;
      const lastEMAValue = result?.ema_value || null;
      const healthy = lastEMATime ? Date.now() - lastEMATime < 120000 : false;

      return { healthy, lastEMATime, lastEMAValue };
    } catch (error) {
      logger.error({ error }, 'Failed to get health status');
      return { healthy: false, lastEMATime: null, lastEMAValue: null };
    }
  }

  /**
   * Get current EMA value
   */
  getCurrentEMA(): number | null {
    return this.lastEMA;
  }
}

// ============================================================================
// Main execution when run directly
// ============================================================================

function main() {
  logger.info('Starting EMA Calculator Service');

  const service = new EMACalculatorService();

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
  stmt.run(Date.now(), 'SERVICE_START', 'INFO', 'EMA Calculator Service started', 'ema-calculator');
}

// Run ONLY when executed directly. The old check compared import.meta.url
// against itself and was always true, so importing this module would have
// started the service as a side effect.
const isRunDirectly =
  typeof process.argv[1] === 'string' && pathResolve(process.argv[1]) === __filename;

if (isRunDirectly) {
  main();
}

export { EMACalculatorService };
