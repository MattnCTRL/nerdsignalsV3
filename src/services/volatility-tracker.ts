/**
 * Volatility Tracker Service
 * Calculates realized volatility (σ) from price returns
 */

import { loadConfig } from '../lib/config-loader.js';
import { initializeDatabase, getDatabase } from '../lib/database.js';
import { getLogger } from '../lib/logger.js';
import { calculateVolatility } from '../lib/math-utils.js';
import { updateServiceHealth } from '../lib/state-manager.js';
import { fileURLToPath } from 'url';
import { resolve as pathResolve } from 'path';

const __filename = fileURLToPath(import.meta.url);

const logger = getLogger('volatility-tracker');

interface Quote {
  timestamp: number;
  mid_price: number;
}

interface VolatilityRecord {
  timestamp: number;
  volatility: number;
  windowSeconds: number;
  returnsCount: number;
}

class VolatilityTrackerService {
  private config: ReturnType<typeof loadConfig>;
  private intervalId: NodeJS.Timeout | null = null;
  private running: boolean = false;
  private lastVolatility: number | null = null;

  constructor() {
    logger.info('Initializing Volatility Tracker Service');

    // Load configuration
    this.config = loadConfig();

    // Initialize database
    initializeDatabase(this.config);

    logger.info('Volatility Tracker Service initialized');
  }

  /**
   * Start the volatility tracking loop
   */
  start(): void {
    if (this.running) {
      logger.warn('Service already running');
      return;
    }

    this.running = true;
    const intervalSeconds = this.config.services.volatility_tracker.interval_seconds;

    logger.info({ intervalSeconds }, 'Starting volatility tracking loop');

    // Run immediately, then on interval
    this.calculateVolatility().catch((error) => {
      logger.error({ error }, 'Error in initial volatility calculation');
    });

    this.intervalId = setInterval(() => {
      this.calculateVolatility().catch((error) => {
        logger.error({ error }, 'Error in volatility tracking loop');
      });
    }, intervalSeconds * 1000);
  }

  /**
   * Stop the volatility tracking loop
   */
  stop(): void {
    if (!this.running) {
      logger.warn('Service not running');
      return;
    }

    logger.info('Stopping volatility tracking loop');

    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    this.running = false;
  }

  /**
   * Calculate volatility from recent price history
   */
  private async calculateVolatility(): Promise<void> {
    const startTime = Date.now();

    try {
      const windowSeconds = this.config.strategy.volatility.window_seconds;
      const minSamples = this.config.strategy.volatility.min_samples;
      const currentTime = Date.now();
      const windowStart = currentTime - windowSeconds * 1000;

      // Get recent prices from database
      const quotes = this.getRecentQuotes(windowStart);

      if (quotes.length < minSamples) {
        logger.warn(
          { available: quotes.length, required: minSamples },
          'Insufficient quotes for volatility calculation'
        );
        return;
      }

      // Extract prices
      const prices = quotes.map((q) => q.mid_price);

      // Calculate realized volatility
      const volatility = calculateVolatility(prices);

      // Store in database
      const record: VolatilityRecord = {
        timestamp: currentTime,
        volatility,
        windowSeconds,
        returnsCount: prices.length - 1, // Returns = prices - 1
      };

      this.storeVolatility(record);

      // Update last volatility
      this.lastVolatility = volatility;

      const duration = Date.now() - startTime;

      logger.debug(
        {
          volatility: volatility.toFixed(6),
          returnsCount: record.returnsCount,
          duration,
        },
        'Volatility calculated successfully'
      );

      // Update health status to healthy
      updateServiceHealth('volatility_tracker', 'healthy');
    } catch (error) {
      logger.error({ error }, 'Failed to calculate volatility');

      // Log error to events table
      this.logEvent('VOLATILITY_CALCULATION_ERROR', 'ERROR', 'Failed to calculate volatility', {
        error: error instanceof Error ? error.message : String(error),
      });

      // Update health status to unhealthy
      updateServiceHealth('volatility_tracker', 'unhealthy');
    }
  }

  /**
   * Get recent quotes from database
   */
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
   * Store volatility in database
   */
  private storeVolatility(record: VolatilityRecord): void {
    const db = getDatabase();

    const stmt = db.prepare(`
      INSERT INTO volatility_history (timestamp, volatility, window_seconds, returns_count)
      VALUES (?, ?, ?, ?)
    `);

    stmt.run(
      record.timestamp,
      record.volatility,
      record.windowSeconds,
      record.returnsCount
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
        'volatility-tracker',
        data ? JSON.stringify(data) : null
      );
    } catch (error) {
      logger.error({ error }, 'Failed to log event to database');
    }
  }

  /**
   * Get service health
   */
  async getHealth(): Promise<{
    healthy: boolean;
    lastVolatilityTime: number | null;
    lastVolatilityValue: number | null;
  }> {
    try {
      const db = getDatabase();

      const result = db
        .prepare('SELECT timestamp, volatility FROM volatility_history ORDER BY timestamp DESC LIMIT 1')
        .get() as { timestamp: number; volatility: number } | undefined;

      const lastVolatilityTime = result?.timestamp || null;
      const lastVolatilityValue = result?.volatility || null;
      const healthy = lastVolatilityTime ? Date.now() - lastVolatilityTime < 120000 : false;

      return { healthy, lastVolatilityTime, lastVolatilityValue };
    } catch (error) {
      logger.error({ error }, 'Failed to get health status');
      return { healthy: false, lastVolatilityTime: null, lastVolatilityValue: null };
    }
  }

  /**
   * Get current volatility value
   */
  getCurrentVolatility(): number | null {
    return this.lastVolatility;
  }
}

// ============================================================================
// Main execution when run directly
// ============================================================================

function main() {
  logger.info('Starting Volatility Tracker Service');

  const service = new VolatilityTrackerService();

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
  stmt.run(Date.now(), 'SERVICE_START', 'INFO', 'Volatility Tracker Service started', 'volatility-tracker');
}

// Run ONLY when executed directly. The old check compared import.meta.url
// against itself and was always true, so importing this module would have
// started the service as a side effect.
const isRunDirectly =
  typeof process.argv[1] === 'string' && pathResolve(process.argv[1]) === __filename;

if (isRunDirectly) {
  main();
}

export { VolatilityTrackerService };
