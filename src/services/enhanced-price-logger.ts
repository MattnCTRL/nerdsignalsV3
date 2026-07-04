/**
 * Enhanced Price Logger Service
 *
 * Migrated from Python px_logger.py - Provides robust price fetching with:
 * - Circuit breaker pattern for API failures
 * - Multiple fallback price sources (Jupiter, CoinGecko, Binance)
 * - Price caching with TTL
 * - Rate limiting
 * - Outlier detection and filtering
 */

import axios from 'axios';
import { getDatabase } from '../lib/database.js';
import { getLogger } from '../lib/logger.js';
import { SettingsReloadWatcher } from '../lib/settings-reload.js';
import { Config } from '../types/config.js';

const logger = getLogger('enhanced-price-logger');

// Token mint addresses
const SOL_MINT = 'So11111111111111111111111111111111111111112';

// API endpoints
// Jupiter Price API v3 (the legacy price.jup.ag/v4 host is DNS-dead).
// Free tier via lite-api; pro host is used when JUPITER_API_KEY env is set.
// API keys come from the environment ONLY — never hardcode them.
const JUPITER_PRICE_API_PATH = '/price/v3';

/**
 * Read Jupiter auth at call time (not module load) so a key rotated through
 * the Settings API — which refreshes process.env via reloadEnvFromDisk — takes
 * effect on the next price fetch without restarting this process.
 */
function jupiterAuth(): { apiKey: string | undefined; base: string } {
  const apiKey = process.env.JUPITER_API_KEY?.trim() || undefined;
  return { apiKey, base: apiKey ? 'https://api.jup.ag' : 'https://lite-api.jup.ag' };
}
const COINGECKO_API_URL = 'https://api.coingecko.com/api/v3/simple/price';
const BINANCE_API_URL = 'https://api.binance.com/api/v3/ticker/price';

interface CircuitBreakerState {
  failures: number;
  lastFailure: number;
  open: boolean;
  nextAttempt: number;
}

interface PriceCache {
  data: any;
  timestamp: number;
}

interface PriceSnapshot {
  pSell: number;      // USDC per SOL when selling
  pBuy: number;       // USDC per SOL when buying
  mid: number;        // Mid price
  spreadPct: number;  // Spread as percentage
  routeSell?: string;
  routeBuy?: string;
  minOutSell?: string;
  minOutBuy?: string;
}

class EnhancedPriceLogger {
  private circuitBreaker: CircuitBreakerState = {
    failures: 0,
    lastFailure: 0,
    open: false,
    nextAttempt: 0
  };

  private priceCache = new Map<string, PriceCache>();
  private lastPriceApiCall = 0;
  private isRunning = false;
  private intervalHandle?: NodeJS.Timeout;

  // Refresh process.env when the Jupiter key is rotated via the Settings API.
  // jupiterAuth() reads the key fresh per request, so no client rebuild is
  // needed — the watcher just needs to re-read .env into this process.
  private readonly reloadWatcher = new SettingsReloadWatcher(
    'enhanced-price-logger',
    () => {}
  );

  constructor(
    private config: Config,
    private cacheTtlSeconds: number = 2.0,
    private useOutlierFilter: boolean = false
  ) {}

  /**
   * Check if circuit breaker allows request
   */
  private circuitBreakerCheck(): boolean {
    const now = Date.now() / 1000;

    // Reset if enough time has passed
    if (this.circuitBreaker.open && now > this.circuitBreaker.nextAttempt) {
      this.circuitBreaker.open = false;
      this.circuitBreaker.failures = 0;
      logger.info('[EnhancedPriceLogger] Circuit breaker reset - allowing requests');
    }

    return !this.circuitBreaker.open;
  }

  /**
   * Record a failure in circuit breaker
   */
  private circuitBreakerRecordFailure(): void {
    this.circuitBreaker.failures += 1;
    this.circuitBreaker.lastFailure = Date.now() / 1000;

    // Open circuit after 5 failures
    if (this.circuitBreaker.failures >= 5) {
      this.circuitBreaker.open = true;
      // Exponential backoff: 30s, 60s, 120s, 300s max
      const backoff = Math.min(30 * Math.pow(2, this.circuitBreaker.failures - 5), 300);
      this.circuitBreaker.nextAttempt = Date.now() / 1000 + backoff;
      logger.warn(`[EnhancedPriceLogger] Circuit breaker opened - backing off for ${backoff}s`);
    }
  }

  /**
   * Record a success in circuit breaker
   */
  private circuitBreakerRecordSuccess(): void {
    if (this.circuitBreaker.failures > 0) {
      this.circuitBreaker.failures = Math.max(0, this.circuitBreaker.failures - 1);
    }
  }

  /**
   * Fetch SOL price from CoinGecko (fallback)
   */
  private async fetchCoinGeckoPrice(): Promise<number | null> {
    try {
      logger.info('[EnhancedPriceLogger] Attempting to fetch from CoinGecko');
      const response = await axios.get(COINGECKO_API_URL, {
        params: { ids: 'solana', vs_currencies: 'usd' },
        timeout: 10000
      });

      const price = response.data?.solana?.usd;
      if (price && price > 0) {
        logger.info(`[EnhancedPriceLogger] Using CoinGecko fallback price: $${price}`);
        return price;
      }
      logger.warn('[EnhancedPriceLogger] CoinGecko returned invalid price data');
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      logger.warn(`[EnhancedPriceLogger] CoinGecko fallback failed: ${errorMsg}`);
    }
    return null;
  }

  /**
   * Fetch SOL price from Binance (fallback)
   */
  private async fetchBinancePrice(): Promise<number | null> {
    try {
      logger.info('[EnhancedPriceLogger] Attempting to fetch from Binance');
      const response = await axios.get(BINANCE_API_URL, {
        params: { symbol: 'SOLUSDT' },
        timeout: 10000
      });

      const price = response.data?.price;
      if (price && parseFloat(price) > 0) {
        logger.info(`[EnhancedPriceLogger] Using Binance fallback price: $${price}`);
        return parseFloat(price);
      }
      logger.warn('[EnhancedPriceLogger] Binance returned invalid price data');
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : String(error);
      logger.warn(`[EnhancedPriceLogger] Binance fallback failed: ${errorMsg}`);
    }
    return null;
  }

  /**
   * Fetch prices from Jupiter Price API with circuit breaker, rate limiting and fallback
   */
  private async jupiterPriceApi(
    tokenIds: string[],
    useCache: boolean = true
  ): Promise<Record<string, any>> {
    const cacheKey = tokenIds.sort().join(',');

    // Check cache first (extend TTL during failures)
    if (useCache && this.priceCache.has(cacheKey)) {
      const cached = this.priceCache.get(cacheKey)!;
      const effectiveTtl = this.circuitBreaker.open
        ? this.cacheTtlSeconds * 10
        : this.cacheTtlSeconds;

      if (Date.now() / 1000 - cached.timestamp < effectiveTtl) {
        return cached.data;
      }
    }

    // Circuit breaker check
    if (!this.circuitBreakerCheck()) {
      // Use stale cache if available
      if (useCache && this.priceCache.has(cacheKey)) {
        logger.info('[EnhancedPriceLogger] Circuit breaker open - using stale cache');
        return this.priceCache.get(cacheKey)!.data;
      }

      // Try fallback APIs for SOL price
      if (tokenIds.includes(SOL_MINT)) {
        const fallbackPrice = await this.fetchCoinGeckoPrice() || await this.fetchBinancePrice();
        if (fallbackPrice) {
          const fallbackData = { [SOL_MINT]: { price: fallbackPrice } };
          if (useCache) {
            this.priceCache.set(cacheKey, { data: fallbackData, timestamp: Date.now() / 1000 });
          }
          return fallbackData;
        }
      }

      throw new Error('Circuit breaker open and no fallback data available');
    }

    // Rate limiting: ensure at least 1 second between calls
    const now = Date.now() / 1000;
    const elapsed = now - this.lastPriceApiCall;
    if (elapsed < 1.0) {
      await new Promise(resolve => setTimeout(resolve, (1.0 - elapsed) * 1000));
    }

    // Fetch from API with exponential backoff
    const maxAttempts = 3;
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        // Exponential backoff: 0.5s, 1.0s, 2.0s
        if (attempt > 0) {
          const backoff = 0.5 * Math.pow(2, attempt - 1);
          logger.info(`[EnhancedPriceLogger] Price API retry ${attempt + 1}/${maxAttempts} after ${backoff}s backoff`);
          await new Promise(resolve => setTimeout(resolve, backoff * 1000));
        }

        const { apiKey, base } = jupiterAuth();
        const response = await axios.get(`${base}${JUPITER_PRICE_API_PATH}`, {
          params: { ids: tokenIds.join(',') },
          headers: {
            'accept': 'application/json',
            ...(apiKey ? { 'x-api-key': apiKey } : {})
          },
          timeout: 10000
        }).catch((error: any) => {
          // Handle DNS errors gracefully
          if (error.code === 'ENOTFOUND' || error.code === 'ENODATA') {
            logger.debug(`[EnhancedPriceLogger] Price API DNS error on attempt ${attempt + 1}: ${error.code} - ${error.message}`);
            // If all attempts fail with DNS, trigger fallback immediately
            if (attempt === maxAttempts - 1) {
              logger.info('[EnhancedPriceLogger] DNS errors detected, trying fallback APIs early');
              throw error;
            }
            throw error;
          }
          throw error;
        });

        if (response.status === 429) {
          const rateLimitBackoff = 2.0 * (attempt + 1);
          logger.warn(`[EnhancedPriceLogger] Price API rate limited, backing off ${rateLimitBackoff}s`);
          await new Promise(resolve => setTimeout(resolve, rateLimitBackoff * 1000));
          continue;
        }

        const responseData = response.data;
        logger.debug(`[EnhancedPriceLogger] Price API response: ${JSON.stringify(responseData)}`);

        // Price API v3 returns { "<mint>": { usdPrice, ... } } at the top level
        // (legacy v4 wrapped it in a "data" field). Normalize each entry to the
        // internal { price } shape used by the rest of this service and the
        // CoinGecko/Binance fallbacks. Invalid/missing prices are left undefined
        // so the validation below fails closed.
        const rawData = responseData?.data || responseData;
        let data: Record<string, any> | null = null;
        if (rawData && typeof rawData === 'object') {
          data = {};
          for (const [mint, tokenData] of Object.entries<any>(rawData)) {
            if (tokenData && typeof tokenData === 'object') {
              const price = Number(tokenData.usdPrice ?? tokenData.price);
              data[mint] = {
                ...tokenData,
                price: Number.isFinite(price) && price > 0 ? price : undefined
              };
            }
          }
        }

        if (!data || typeof data !== 'object' || Object.keys(data).length === 0) {
          const errorMsg = `Price API returned empty data. Status: ${response.status}`;
          logger.warn(`[EnhancedPriceLogger] ${errorMsg}`);

          if (attempt < maxAttempts - 1) {
            continue;
          }

          this.circuitBreakerRecordFailure();

          // Try fallback before failing completely
          if (tokenIds.includes(SOL_MINT)) {
            logger.info('[EnhancedPriceLogger] Attempting fallback APIs due to empty data');
            const fallbackPrice = await this.fetchCoinGeckoPrice() || await this.fetchBinancePrice();
            if (fallbackPrice) {
              const fallbackData = { [SOL_MINT]: { price: fallbackPrice } };
              if (useCache) {
                this.priceCache.set(cacheKey, { data: fallbackData, timestamp: Date.now() / 1000 });
              }
              return fallbackData;
            }
          }

          throw new Error(`Price API returned empty data after ${maxAttempts} attempts`);
        }

        // Validate data structure
        for (const tokenId of tokenIds) {
          if (tokenId in data) {
            const tokenData = data[tokenId];
            if (typeof tokenData !== 'object') {
              throw new Error(`Invalid data structure for token ${tokenId}: ${tokenData}`);
            }

            const price = tokenData.price;
            if (price === null || price === undefined) {
              throw new Error(`Missing price for token ${tokenId}: ${JSON.stringify(tokenData)}`);
            }

            if (typeof price !== 'number' || price <= 0) {
              throw new Error(`Invalid price for token ${tokenId}: ${price}`);
            }
          }
        }

        // Success - record it and update cache
        this.circuitBreakerRecordSuccess();

        if (useCache) {
          this.priceCache.set(cacheKey, { data, timestamp: Date.now() / 1000 });
        }

        // Update last call timestamp
        this.lastPriceApiCall = Date.now() / 1000;

        return data;

      } catch (error) {
        lastError = error as Error;
        if (axios.isAxiosError(error)) {
          if (error.code === 'ECONNABORTED') {
            logger.warn(`[EnhancedPriceLogger] Price API timeout on attempt ${attempt + 1}`);
          } else if (error.code === 'ENOTFOUND' || error.code === 'ENODATA' || error.code === 'EAI_AGAIN') {
            logger.warn(`[EnhancedPriceLogger] Price API DNS error on attempt ${attempt + 1}: ${error.code} - ${error.message}`);
            // For DNS errors, try fallback immediately instead of retrying Jupiter
            if (attempt >= 1 && tokenIds.includes(SOL_MINT)) {
              logger.info('[EnhancedPriceLogger] DNS errors detected, trying fallback APIs early');
              const fallbackPrice = await this.fetchCoinGeckoPrice() || await this.fetchBinancePrice();
              if (fallbackPrice) {
                const fallbackData = { [SOL_MINT]: { price: fallbackPrice } };
                if (useCache) {
                  this.priceCache.set(cacheKey, { data: fallbackData, timestamp: Date.now() / 1000 });
                }
                this.lastPriceApiCall = Date.now() / 1000;
                return fallbackData;
              }
            }
          } else {
            logger.warn(`[EnhancedPriceLogger] Price API request error on attempt ${attempt + 1}: ${error.message}`);
          }
        } else {
          logger.warn(`[EnhancedPriceLogger] Price API error on attempt ${attempt + 1}: ${error}`);
        }
        continue;
      }
    }

    // All attempts failed
    this.circuitBreakerRecordFailure();

    // Final attempt with fallback APIs
    if (tokenIds.includes(SOL_MINT)) {
      logger.info('[EnhancedPriceLogger] All Jupiter API attempts failed, trying fallback APIs');
      const fallbackPrice = await this.fetchCoinGeckoPrice() || await this.fetchBinancePrice();
      if (fallbackPrice) {
        const fallbackData = { [SOL_MINT]: { price: fallbackPrice } };
        if (useCache) {
          this.priceCache.set(cacheKey, { data: fallbackData, timestamp: Date.now() / 1000 });
        }
        return fallbackData;
      }
    }

    throw new Error(`Price API failed after ${maxAttempts} attempts: ${lastError?.message}`);
  }

  /**
   * Compute price snapshot using Jupiter Price API
   */
  async computeSnapshotPriceApi(): Promise<PriceSnapshot> {
    try {
      // Fetch SOL price in USD
      const priceData = await this.jupiterPriceApi([SOL_MINT]);

      if (!(SOL_MINT in priceData)) {
        const availableKeys = Object.keys(priceData);
        throw new Error(`Price API did not return data for SOL (${SOL_MINT}). Got keys: ${availableKeys.join(', ')}`);
      }

      const solData = priceData[SOL_MINT];
      const midPrice = parseFloat(solData.price);

      if (midPrice <= 0 || isNaN(midPrice)) {
        throw new Error(`Invalid price from Price API: ${midPrice}`);
      }

      // Price API doesn't give us bid/ask spread, so we estimate it
      // Based on typical SOL/USDC spreads (0.01% to 0.05%)
      // We'll use a conservative estimate of 0.02%
      const spreadEstimatePct = 0.02;
      const spreadHalf = midPrice * (spreadEstimatePct / 100.0) / 2.0;

      const pSell = midPrice - spreadHalf;  // Sell price (bid)
      const pBuy = midPrice + spreadHalf;   // Buy price (ask)

      return {
        pSell,
        pBuy,
        mid: midPrice,
        spreadPct: spreadEstimatePct,
        routeSell: 'Jupiter Price API',
        routeBuy: 'Jupiter Price API'
      };
    } catch (error: any) {
      // Only log as error if not a DNS issue (DNS issues are logged elsewhere)
      if (error?.code !== 'ENOTFOUND' && error?.code !== 'ENODATA' && !error?.message?.includes('ENOTFOUND')) {
        logger.error(`[EnhancedPriceLogger] computeSnapshotPriceApi failed: ${error}`);
      } else {
        logger.debug(`[EnhancedPriceLogger] computeSnapshotPriceApi failed due to DNS: ${error?.message || error}`);
      }
      throw error;
    }
  }

  /**
   * Get recent mids from database for outlier detection
   */
  private getRecentMids(limit: number = 240): number[] {
    try {
      const db = getDatabase();
      const stmt = db.prepare(`
        SELECT mid_price FROM quotes
        ORDER BY timestamp DESC
        LIMIT ?
      `);
      const rows = stmt.all(limit) as Array<{ mid_price: number }>;
      return rows.map(r => r.mid_price).filter(m => m !== null && !isNaN(m));
    } catch (error) {
      logger.warn(`[EnhancedPriceLogger] Failed to fetch recent mids: ${error}`);
      return [];
    }
  }

  /**
   * Calculate robust bounds using MAD (Median Absolute Deviation)
   */
  private robustBounds(
    mids: number[],
    madK: number = 6.0,
    devThreshPct: number = 5.0
  ): [number | null, number | null] {
    if (mids.length < 20) {
      return [null, null];
    }

    // Calculate median
    const sorted = [...mids].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];

    if (median === undefined) {
      return [null, null];
    }

    // Calculate MAD
    const absDeviations = mids.map(x => Math.abs(x - median));
    const madSorted = absDeviations.sort((a, b) => a - b);
    const mad = madSorted[Math.floor(madSorted.length / 2)] || 0.0;

    // Robust sigma estimation
    const robustSigma = 1.4826 * mad;

    // MAD-based bounds
    let lo = median - madK * robustSigma;
    let hi = median + madK * robustSigma;

    // Percentage deviation bounds
    const lo2 = median * (1.0 - devThreshPct / 100.0);
    const hi2 = median * (1.0 + devThreshPct / 100.0);

    // Use tighter of the two bounds
    lo = Math.max(lo, lo2);
    hi = Math.min(hi, hi2);

    return [lo, hi];
  }

  /**
   * Check if price is an outlier
   */
  private isOutlier(
    mid: number,
    spreadPct: number,
    lo: number | null,
    hi: number | null,
    maxSpreadPct: number = 3.0
  ): boolean {
    if (mid === null || spreadPct === null || isNaN(mid) || isNaN(spreadPct)) {
      return true;
    }

    if (Math.abs(spreadPct) > maxSpreadPct) {
      return true;
    }

    if (lo !== null && hi !== null && !(lo <= mid && mid <= hi)) {
      return true;
    }

    return false;
  }

  /**
   * Write snapshot to database
   */
  private writeSnapshot(snapshot: PriceSnapshot): void {
    try {
      const db = getDatabase();
      const timestamp = Date.now();

      // Insert into quotes table
      const stmt = db.prepare(`
        INSERT INTO quotes (
          timestamp, buy_price, sell_price, mid_price, spread_pct,
          route_sell, route_buy, min_out_sell, min_out_buy
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      stmt.run(
        timestamp,
        snapshot.pBuy,
        snapshot.pSell,
        snapshot.mid,
        snapshot.spreadPct,
        snapshot.routeSell || null,
        snapshot.routeBuy || null,
        snapshot.minOutSell || null,
        snapshot.minOutBuy || null
      );

      logger.debug(`[EnhancedPriceLogger] Wrote snapshot: mid=${snapshot.mid.toFixed(6)}, spread=${snapshot.spreadPct.toFixed(3)}%`);
    } catch (error) {
      logger.error(`[EnhancedPriceLogger] Failed to write snapshot: ${error}`);
      throw error;
    }
  }

  /**
   * Main logging loop
   */
  private async logPrices(): Promise<void> {
    try {
      // Pick up a rotated Jupiter key before this cycle's fetch.
      await this.reloadWatcher.check();

      const snapshot = await this.computeSnapshotPriceApi();

      // Optional outlier filter
      if (this.useOutlierFilter) {
        const recentMids = this.getRecentMids(240);
        if (recentMids.length >= 120) {
          const [lo, hi] = this.robustBounds(recentMids);
          if (this.isOutlier(snapshot.mid, snapshot.spreadPct, lo, hi)) {
            logger.info(`[EnhancedPriceLogger] Skip outlier mid=${snapshot.mid.toFixed(6)} spread=${snapshot.spreadPct.toFixed(3)}% lo=${lo?.toFixed(6)} hi=${hi?.toFixed(6)}`);
            return;
          }
        }
      }

      this.writeSnapshot(snapshot);
    } catch (error: any) {
      // Only log as error if not a DNS issue
      if (error?.code !== 'ENOTFOUND' && error?.code !== 'ENODATA' && !error?.message?.includes('ENOTFOUND') && !error?.message?.includes('DNS')) {
        logger.error(`[EnhancedPriceLogger] Error in logging loop: ${error}`);
      } else {
        logger.debug(`[EnhancedPriceLogger] Logging loop skipped due to DNS issues (fallback working)`);
      }
      // Don't throw - let the service continue running
    }
  }

  /**
   * Start the price logging service
   */
  async start(): Promise<void> {
    if (this.isRunning) {
      logger.warn('[EnhancedPriceLogger] Service already running');
      return;
    }

    this.isRunning = true;
    const intervalSeconds = this.config.services.price_ingestor.interval_seconds || 10;

    logger.info(`[EnhancedPriceLogger] Starting service (interval: ${intervalSeconds}s, cache TTL: ${this.cacheTtlSeconds}s, outlier filter: ${this.useOutlierFilter})`);

    // Run immediately
    await this.logPrices();

    // Then run on interval
    this.intervalHandle = setInterval(async () => {
      await this.logPrices();
    }, intervalSeconds * 1000);
  }

  /**
   * Stop the price logging service
   */
  stop(): void {
    if (!this.isRunning) {
      return;
    }

    logger.info('[EnhancedPriceLogger] Stopping service');

    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = undefined;
    }

    this.isRunning = false;
  }
}

export { EnhancedPriceLogger };
export type { PriceSnapshot };
