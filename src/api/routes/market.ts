/**
 * Market Data Routes
 * Endpoints for price, EMA, volatility, and market state
 */

import { Router, type Request, type Response } from 'express';
import { getDatabase } from '../../lib/database.js';
import { getLogger } from '../../lib/logger.js';
import type { ApiResponse, LatestMarketData, MarketHistory, MarketHistoryParams } from '../../types/api.js';
import type { Quote, EMARecord, VolatilityRecord, RSIRecord } from '../../types/market.js';

const logger = getLogger('api:market');

export function createMarketRouter(): Router {
  const router = Router();

  /**
   * GET /api/market/latest
   * Get latest market data (price, EMA, volatility, RSI)
   */
  router.get('/latest', (_req: Request, res: Response): void => {
    try {
      const db = getDatabase();

      // Get latest quote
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

      // Get latest RSI
      const rsi = db
        .prepare(`
          SELECT
            id,
            timestamp,
            rsi_value as rsiValue,
            period,
            created_at as createdAt
          FROM rsi_history
          ORDER BY timestamp DESC
          LIMIT 1
        `)
        .get() as RSIRecord | undefined;

      // Calculate momentum (price change over last 60 seconds)
      let momentum: number | null = null;
      if (quote) {
        const oldQuote = db
          .prepare('SELECT mid_price as priceMid FROM quotes WHERE timestamp <= ? ORDER BY timestamp DESC LIMIT 1')
          .get(quote.timestamp - 60000) as { priceMid: number } | undefined;

        if (oldQuote) {
          momentum = (quote.priceMid - oldQuote.priceMid) / oldQuote.priceMid;
        }
      }

      // Calculate delta (price - ema) / ema
      let delta: number | null = null;
      if (quote && ema) {
        delta = (quote.priceMid - ema.emaValue) / ema.emaValue;
      }

      const data: LatestMarketData = {
        quote: quote || null,
        ema: ema || null,
        volatility: volatility || null,
        rsi: rsi || null,
        momentum,
        delta,
        timestamp: Date.now(),
      };

      const response: ApiResponse<LatestMarketData> = {
        success: true,
        data,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get latest market data');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve market data',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/market/history
   * Get historical market data
   * Query params: from, to, limit
   */
  router.get('/history', (req: Request, res: Response): void => {
    try {
      const params: MarketHistoryParams = {
        from: req.query.from ? parseInt(req.query.from as string) : undefined,
        to: req.query.to ? parseInt(req.query.to as string) : undefined,
        limit: req.query.limit ? parseInt(req.query.limit as string) : 1000,
      };

      // Validate params
      if (params.limit && (params.limit < 1 || params.limit > 10000)) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 10000',
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();

      // Build WHERE clause
      const conditions: string[] = [];
      const quoteParams: any[] = [];
      const emaParams: any[] = [];
      const volParams: any[] = [];
      const rsiParams: any[] = [];

      if (params.from) {
        conditions.push('timestamp >= ?');
        quoteParams.push(params.from);
        emaParams.push(params.from);
        volParams.push(params.from);
        rsiParams.push(params.from);
      }

      if (params.to) {
        conditions.push('timestamp <= ?');
        quoteParams.push(params.to);
        emaParams.push(params.to);
        volParams.push(params.to);
        rsiParams.push(params.to);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      // Add limit
      quoteParams.push(params.limit);
      emaParams.push(params.limit);
      volParams.push(params.limit);
      rsiParams.push(params.limit);

      // Get quotes
      const quotes = db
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
          ${whereClause}
          ORDER BY timestamp DESC
          LIMIT ?
        `)
        .all(...quoteParams) as Quote[];

      // Get EMA history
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
          ${whereClause}
          ORDER BY timestamp DESC
          LIMIT ?
        `)
        .all(...emaParams) as EMARecord[];

      // Get volatility history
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
          ${whereClause}
          ORDER BY timestamp DESC
          LIMIT ?
        `)
        .all(...volParams) as VolatilityRecord[];

      // Get RSI history
      const rsi = db
        .prepare(`
          SELECT
            id,
            timestamp,
            rsi_value as rsiValue,
            period,
            created_at as createdAt
          FROM rsi_history
          ${whereClause}
          ORDER BY timestamp DESC
          LIMIT ?
        `)
        .all(...rsiParams) as RSIRecord[];

      const data: MarketHistory = {
        quotes: quotes.reverse(), // Return in chronological order
        ema: ema.reverse(),
        volatility: volatility.reverse(),
        rsi: rsi.reverse(),
      };

      const response: ApiResponse<MarketHistory> = {
        success: true,
        data,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get market history');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve market history',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/market/quotes
   * Get recent quotes only
   */
  router.get('/quotes', (req: Request, res: Response): void => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;

      if (limit < 1 || limit > 10000) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 10000',
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();
      const quotes = db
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
          LIMIT ?
        `)
        .all(limit) as Quote[];

      const response: ApiResponse<Quote[]> = {
        success: true,
        data: quotes.reverse(),
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get quotes');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve quotes',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/market/ema
   * Get recent EMA values
   */
  router.get('/ema', (req: Request, res: Response): void => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;

      if (limit < 1 || limit > 10000) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 10000',
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();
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
          LIMIT ?
        `)
        .all(limit) as EMARecord[];

      const response: ApiResponse<EMARecord[]> = {
        success: true,
        data: ema.reverse(),
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get EMA history');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve EMA history',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/market/volatility
   * Get recent volatility values
   */
  router.get('/volatility', (req: Request, res: Response): void => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;

      if (limit < 1 || limit > 10000) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 10000',
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();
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
          LIMIT ?
        `)
        .all(limit) as VolatilityRecord[];

      const response: ApiResponse<VolatilityRecord[]> = {
        success: true,
        data: volatility.reverse(),
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get volatility history');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve volatility history',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/market/rsi
   * Get recent RSI values
   */
  router.get('/rsi', (req: Request, res: Response): void => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;

      if (limit < 1 || limit > 10000) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 10000',
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();
      const rsi = db
        .prepare(`
          SELECT
            id,
            timestamp,
            rsi_value as rsiValue,
            period,
            created_at as createdAt
          FROM rsi_history
          ORDER BY timestamp DESC
          LIMIT ?
        `)
        .all(limit) as RSIRecord[];

      const response: ApiResponse<RSIRecord[]> = {
        success: true,
        data: rsi.reverse(),
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get RSI history');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve RSI history',
        timestamp: Date.now(),
      });
    }
  });

  return router;
}
