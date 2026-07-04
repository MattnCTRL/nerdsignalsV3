/**
 * Market Data Broadcaster
 * Polls database for latest market data and broadcasts via WebSocket
 */

import { getDatabase } from '../lib/database.js';
import { getLogger } from '../lib/logger.js';
import { broadcastQuoteUpdate } from './websocket.js';
import type { Quote, EMARecord, VolatilityRecord } from '../types/market.js';

const logger = getLogger('market-broadcaster');

interface LatestData {
  lastQuoteTimestamp: number;
  lastEmaTimestamp: number;
  lastVolatilityTimestamp: number;
}

let intervalId: NodeJS.Timeout | null = null;
let lastData: LatestData = {
  lastQuoteTimestamp: 0,
  lastEmaTimestamp: 0,
  lastVolatilityTimestamp: 0,
};

/**
 * Start broadcasting market data updates
 */
export function startMarketBroadcaster(intervalMs: number = 1000): void {
  if (intervalId) {
    logger.warn('Market broadcaster already running');
    return;
  }

  logger.info({ intervalMs }, 'Starting market data broadcaster');

  // Run immediately, then on interval
  broadcastLatestData();

  intervalId = setInterval(() => {
    broadcastLatestData();
  }, intervalMs);
}

/**
 * Stop broadcasting market data updates
 */
export function stopMarketBroadcaster(): void {
  if (intervalId) {
    clearInterval(intervalId);
    intervalId = null;
    logger.info('Market data broadcaster stopped');
  }
}

/**
 * Broadcast latest market data if there are updates
 */
function broadcastLatestData(): void {
  try {
    const db = getDatabase();

    // Get latest quote. quotes.spread_pct is stored as a PERCENT of mid
    // (see jupiter-client getCurrentPrice), so basis points = spread_pct * 100.
    const quote = db
      .prepare(`
        SELECT
          id,
          timestamp,
          sell_price as priceBid,
          buy_price as priceAsk,
          mid_price as priceMid,
          spread_pct * 100 as spreadBps,
          route_info as routeInfo,
          created_at as createdAt
        FROM quotes
        ORDER BY timestamp DESC
        LIMIT 1
      `)
      .get() as Quote | undefined;

    // Get latest EMA
    const ema = db
      .prepare(`
        SELECT
          id,
          timestamp,
          ema_value as emaValue,
          window_seconds as windowSeconds,
          price_count as priceCount,
          created_at as createdAt
        FROM ema_history
        ORDER BY timestamp DESC
        LIMIT 1
      `)
      .get() as EMARecord | undefined;

    // Get latest volatility
    const volatility = db
      .prepare(`
        SELECT
          id,
          timestamp,
          volatility,
          window_seconds as windowSeconds,
          returns_count as returnsCount,
          created_at as createdAt
        FROM volatility_history
        ORDER BY timestamp DESC
        LIMIT 1
      `)
      .get() as VolatilityRecord | undefined;

    // Check if there are any new updates
    let hasUpdates = false;

    if (quote && quote.timestamp > lastData.lastQuoteTimestamp) {
      hasUpdates = true;
      lastData.lastQuoteTimestamp = quote.timestamp;
    }

    if (ema && ema.timestamp > lastData.lastEmaTimestamp) {
      hasUpdates = true;
      lastData.lastEmaTimestamp = ema.timestamp;
    }

    if (volatility && volatility.timestamp > lastData.lastVolatilityTimestamp) {
      hasUpdates = true;
      lastData.lastVolatilityTimestamp = volatility.timestamp;
    }

    // Broadcast if there are updates
    if (hasUpdates && quote) {
      broadcastQuoteUpdate(
        quote,
        ema?.emaValue,
        volatility?.volatility
      );

      logger.debug(
        {
          quoteTimestamp: quote.timestamp,
          emaValue: ema?.emaValue,
          volatility: volatility?.volatility,
        },
        'Broadcasted market data update'
      );
    }
  } catch (error) {
    logger.error({ error }, 'Failed to broadcast market data');
  }
}
