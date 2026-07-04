/**
 * Price Analyzer Service
 *
 * Migrated from Python px_analyzer.py - Provides real-time price statistics:
 * - Exponential Moving Average (EMA) calculation
 * - Average, min, max spread tracking
 * - Statistical analysis over configurable windows
 */

import { getDatabase } from '../lib/database.js';
import { getLogger } from '../lib/logger.js';

const logger = getLogger('price-analyzer');

interface QuoteRow {
  ts_ms: number;
  mid: number;
  spread_pct: number;
}

interface PriceStats {
  timestamp: number;
  window: number;
  alpha: number;
  midNow: number;
  midEma: number;
  midAvg: number;
  spreadAvg: number;
  spreadMin: number;
  spreadMax: number;
}

class PriceAnalyzer {
  private isRunning = false;
  private intervalHandle?: NodeJS.Timeout;

  constructor(
    private window: number = 120,
    private alpha: number = 0.3,
    private refreshSeconds: number = 30,
    private writeToDb: boolean = true
  ) {}

  /**
   * Fetch recent quotes from database
   */
  private fetchRecent(limit: number): QuoteRow[] {
    try {
      const db = getDatabase();
      const stmt = db.prepare(`
        SELECT timestamp as ts_ms, mid_price as mid, spread_pct
        FROM quotes
        ORDER BY timestamp DESC
        LIMIT ?
      `);

      const rows = stmt.all(limit) as Array<{
        ts_ms: number;
        mid: number;
        spread_pct: number;
      }>;

      // Return in oldest → newest order
      return rows.reverse();
    } catch (error) {
      logger.error(`[PriceAnalyzer] Failed to fetch recent quotes: ${error}`);
      return [];
    }
  }

  /**
   * Calculate Exponential Moving Average
   */
  private calculateEma(values: number[], alpha: number): number | null {
    if (values.length === 0) {
      return null;
    }

    let ema: number = values[0]!;
    for (let i = 1; i < values.length; i++) {
      ema = alpha * values[i]! + (1 - alpha) * ema;
    }

    return ema;
  }

  /**
   * Calculate average
   */
  private average(values: number[]): number {
    if (values.length === 0) return 0;
    return values.reduce((sum, val) => sum + val, 0) / values.length;
  }

  /**
   * Ensure px_stats table exists
   */
  private ensureStatsTable(): void {
    try {
      const db = getDatabase();
      db.exec(`
        CREATE TABLE IF NOT EXISTS px_stats (
          ts_ms        INTEGER NOT NULL,
          window       INTEGER NOT NULL,
          alpha        REAL    NOT NULL,
          mid_now      REAL    NOT NULL,
          mid_ema      REAL    NOT NULL,
          mid_avg      REAL    NOT NULL,
          spread_avg   REAL    NOT NULL,
          spread_min   REAL    NOT NULL,
          spread_max   REAL    NOT NULL,
          PRIMARY KEY (ts_ms, window)
        );
        CREATE INDEX IF NOT EXISTS idx_px_stats_ts ON px_stats(ts_ms);
      `);
    } catch (error) {
      logger.error(`[PriceAnalyzer] Failed to create px_stats table: ${error}`);
    }
  }

  /**
   * Write statistics to database
   */
  private writeStats(stats: PriceStats): void {
    try {
      const db = getDatabase();
      const stmt = db.prepare(`
        INSERT OR REPLACE INTO px_stats (
          ts_ms, window, alpha, mid_now, mid_ema, mid_avg,
          spread_avg, spread_min, spread_max
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      stmt.run(
        stats.timestamp,
        stats.window,
        stats.alpha,
        stats.midNow,
        stats.midEma,
        stats.midAvg,
        stats.spreadAvg,
        stats.spreadMin,
        stats.spreadMax
      );

      logger.debug(`[PriceAnalyzer] Wrote stats: mid_now=${stats.midNow.toFixed(6)}, ema=${stats.midEma.toFixed(6)}, avg=${stats.midAvg.toFixed(6)}`);
    } catch (error) {
      logger.error(`[PriceAnalyzer] Failed to write stats: ${error}`);
    }
  }

  /**
   * Analyze prices and compute statistics
   */
  private async analyze(): Promise<void> {
    try {
      const rows = this.fetchRecent(this.window);

      if (rows.length < 2) {
        logger.debug('[PriceAnalyzer] Waiting for data… (need at least 2 quotes)');
        return;
      }

      const tsLatest = rows[rows.length - 1]!.ts_ms;
      const mids = rows.map(r => r.mid);

      // spread_pct in DB is stored as PERCENT; normalize to FRACTION
      const spreads = rows.map(r => r.spread_pct / 100.0);

      const midNow = mids[mids.length - 1]!;
      const midAvg = this.average(mids);
      const midEma = this.calculateEma(mids, this.alpha) ?? midNow;
      const spreadAvg = this.average(spreads);
      const spreadMin = Math.min(...spreads);
      const spreadMax = Math.max(...spreads);

      const stats: PriceStats = {
        timestamp: tsLatest,
        window: this.window,
        alpha: this.alpha,
        midNow,
        midEma,
        midAvg,
        spreadAvg,
        spreadMin,
        spreadMax
      };

      if (this.writeToDb) {
        this.writeStats(stats);
      }

      // Log to console
      const tsDate = new Date(tsLatest);
      logger.info(
        `[PriceAnalyzer] [${tsDate.toISOString()}] ` +
        `mid_now=${midNow.toFixed(6)}  EMA=${midEma.toFixed(6)}  ` +
        `avg=${midAvg.toFixed(6)}  ` +
        `spread(avg=${(spreadAvg * 100).toFixed(3)}%, min=${(spreadMin * 100).toFixed(3)}%, max=${(spreadMax * 100).toFixed(3)}%)`
      );
    } catch (error) {
      logger.error(`[PriceAnalyzer] Error in analysis: ${error}`);
    }
  }

  /**
   * Start the price analyzer service
   */
  async start(): Promise<void> {
    if (this.isRunning) {
      logger.warn('[PriceAnalyzer] Service already running');
      return;
    }

    this.isRunning = true;

    if (this.writeToDb) {
      this.ensureStatsTable();
    }

    logger.info(
      `[PriceAnalyzer] Starting service ` +
      `(window=${this.window}, refresh=${this.refreshSeconds}s, alpha=${this.alpha}, write=${this.writeToDb})`
    );

    // Run immediately
    await this.analyze();

    // Then run on interval
    this.intervalHandle = setInterval(async () => {
      await this.analyze();
    }, this.refreshSeconds * 1000);
  }

  /**
   * Stop the price analyzer service
   */
  stop(): void {
    if (!this.isRunning) {
      return;
    }

    logger.info('[PriceAnalyzer] Stopping service');

    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = undefined;
    }

    this.isRunning = false;
  }

  /**
   * Get latest statistics (query from DB)
   */
  getLatestStats(): PriceStats | null {
    try {
      const db = getDatabase();
      const stmt = db.prepare(`
        SELECT ts_ms, window, alpha, mid_now, mid_ema, mid_avg,
               spread_avg, spread_min, spread_max
        FROM px_stats
        WHERE window = ?
        ORDER BY ts_ms DESC
        LIMIT 1
      `);

      const row = stmt.get(this.window) as any;
      if (!row) return null;

      return {
        timestamp: row.ts_ms,
        window: row.window,
        alpha: row.alpha,
        midNow: row.mid_now,
        midEma: row.mid_ema,
        midAvg: row.mid_avg,
        spreadAvg: row.spread_avg,
        spreadMin: row.spread_min,
        spreadMax: row.spread_max
      };
    } catch (error) {
      logger.error(`[PriceAnalyzer] Failed to get latest stats: ${error}`);
      return null;
    }
  }

  /**
   * Get historical statistics
   */
  getHistoricalStats(
    startTime?: number,
    endTime?: number,
    limit: number = 1000
  ): PriceStats[] {
    try {
      const db = getDatabase();

      let query = `
        SELECT ts_ms, window, alpha, mid_now, mid_ema, mid_avg,
               spread_avg, spread_min, spread_max
        FROM px_stats
        WHERE window = ?
      `;

      const params: any[] = [this.window];

      if (startTime !== undefined) {
        query += ` AND ts_ms >= ?`;
        params.push(startTime);
      }

      if (endTime !== undefined) {
        query += ` AND ts_ms <= ?`;
        params.push(endTime);
      }

      query += ` ORDER BY ts_ms DESC LIMIT ?`;
      params.push(limit);

      const stmt = db.prepare(query);
      const rows = stmt.all(...params) as any[];

      return rows.map(row => ({
        timestamp: row.ts_ms,
        window: row.window,
        alpha: row.alpha,
        midNow: row.mid_now,
        midEma: row.mid_ema,
        midAvg: row.mid_avg,
        spreadAvg: row.spread_avg,
        spreadMin: row.spread_min,
        spreadMax: row.spread_max
      }));
    } catch (error) {
      logger.error(`[PriceAnalyzer] Failed to get historical stats: ${error}`);
      return [];
    }
  }
}

export { PriceAnalyzer };
export type { PriceStats };
