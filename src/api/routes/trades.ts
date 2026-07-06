/**
 * Trades Routes
 * Endpoints for trade history, fills, and realizations
 */

import { Router, type Request, type Response } from 'express';
import type Database from 'better-sqlite3';
import { getDatabase } from '../../lib/database.js';
import { getLogger } from '../../lib/logger.js';
import { getSimulationMode } from '../../lib/state-manager.js';
import type { PaginatedResponse, ApiResponse, TradesQueryParams, FillWithDetails, TradesSummary } from '../../types/api.js';
import type { Fill, Realization } from '../../types/trade.js';

const logger = getLogger('api:trades');

type FillRow = Fill & { simulated: number };

/**
 * SQL expression for a realization's NET P&L (fees allocated from the fills
 * that carry them). realizations.realized_pnl is GROSS of fees, so:
 *
 *   net = realized_pnl
 *       - (qty_sold / sell_fill.base_qty)  x sell_fill.fee   (this sell's fee share)
 *       - (qty_sold / lot.qty_original)    x buy_fill.fee    (opening fee share)
 *
 * Lots map 1:1 to their opening BUY fill (qty_original = the fill's base
 * qty), so the buy-side attribution is exact, not an approximation.
 * Requires aliases: r = realizations, sf = sell fill, l = lot, bf = buy fill.
 */
const NET_PNL_SQL = `
  r.realized_pnl
    - COALESCE((r.qty_sold / NULLIF(sf.base_qty, 0)) * COALESCE(sf.fee, 0), 0)
    - COALESCE((r.qty_sold / NULLIF(l.qty_original, 0)) * COALESCE(bf.fee, 0), 0)
`;

/**
 * Compute gross and net realized P&L for one SELL fill from its realizations.
 * Returns zeros for a SELL with no realization rows (nothing was realized).
 */
function computeSellFillPnl(
  db: Database.Database,
  fillId: number,
  sellFee: number | null | undefined
): { realizedPnl: number; realizedPnlNet: number } {
  const row = db
    .prepare(`
      SELECT
        COALESCE(SUM(r.realized_pnl), 0) as gross,
        COALESCE(SUM(
          COALESCE((r.qty_sold / NULLIF(l.qty_original, 0)) * COALESCE(bf.fee, 0), 0)
        ), 0) as buyFees
      FROM realizations r
      INNER JOIN lots l ON r.lot_id = l.id
      LEFT JOIN fills bf ON l.opened_fill_id = bf.id
      WHERE r.sell_fill_id = ?
    `)
    .get(fillId) as { gross: number; buyFees: number } | undefined;

  const gross = row?.gross ?? 0;
  const buyFees = row?.buyFees ?? 0;

  return {
    realizedPnl: gross,
    realizedPnlNet: gross - (sellFee ?? 0) - buyFees,
  };
}

/**
 * Attach per-fill P&L: SELL fills get gross/net realized P&L, BUY fills get
 * explicit nulls (a buy realizes nothing by itself).
 */
function withFillPnl(db: Database.Database, fill: FillRow): FillWithDetails {
  if (fill.side !== 'SELL') {
    return { ...fill, realizedPnl: null, realizedPnlNet: null };
  }
  return { ...fill, ...computeSellFillPnl(db, fill.id as number, fill.fee) };
}

/**
 * Resolve the simulated-fill filter for a request. Explicit ?simulated=0|1
 * wins; ?simulated=all disables filtering; when absent the endpoint scopes to
 * the CURRENT mode so simulated and live fills never mix silently.
 * Returns null for "no filter", or an Error-shaped string for invalid input.
 */
function resolveSimulatedFilter(req: Request): { filter: 0 | 1 | null } | { error: string } {
  const raw = req.query.simulated;
  if (raw === undefined) {
    return { filter: getSimulationMode() ? 1 : 0 };
  }
  if (raw === '0') return { filter: 0 };
  if (raw === '1') return { filter: 1 };
  if (raw === 'all') return { filter: null };
  return { error: 'simulated must be 0, 1, or all' };
}

export function createTradesRouter(): Router {
  const router = Router();

  /**
   * GET /api/trades
   * Get trade history with pagination
   * Query params: page, limit, side, from, to
   */
  router.get('/', (req: Request, res: Response) => {
    try {
      const params: TradesQueryParams = {
        page: req.query.page ? parseInt(req.query.page as string) : 1,
        limit: req.query.limit ? parseInt(req.query.limit as string) : 50,
        side: req.query.side as 'BUY' | 'SELL' | 'ALL' | undefined,
        from: req.query.from ? parseInt(req.query.from as string) : undefined,
        to: req.query.to ? parseInt(req.query.to as string) : undefined,
      };

      // Validate params
      if (params.page && params.page < 1) {
        res.status(400).json({
          success: false,
          error: 'Page must be >= 1',
          timestamp: Date.now(),
        });
        return;
      }

      if (params.limit && (params.limit < 1 || params.limit > 1000)) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 1000',
          timestamp: Date.now(),
        });
        return;
      }

      if (params.side && !['BUY', 'SELL', 'ALL'].includes(params.side)) {
        res.status(400).json({
          success: false,
          error: 'Side must be BUY, SELL, or ALL',
          timestamp: Date.now(),
        });
        return;
      }

      const simulatedFilter = resolveSimulatedFilter(req);
      if ('error' in simulatedFilter) {
        res.status(400).json({
          success: false,
          error: simulatedFilter.error,
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();

      // Build WHERE clause
      const conditions: string[] = [];
      const queryParams: any[] = [];

      if (params.side && params.side !== 'ALL') {
        conditions.push('side = ?');
        queryParams.push(params.side);
      }

      if (params.from) {
        conditions.push('timestamp >= ?');
        queryParams.push(params.from);
      }

      if (params.to) {
        conditions.push('timestamp <= ?');
        queryParams.push(params.to);
      }

      if (simulatedFilter.filter !== null) {
        conditions.push('simulated = ?');
        queryParams.push(simulatedFilter.filter);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      // Get total count
      const countRow = db
        .prepare(`SELECT COUNT(*) as total FROM fills ${whereClause}`)
        .get(...queryParams) as { total: number };

      const total = countRow.total;
      const totalPages = Math.ceil(total / (params.limit || 50));

      // Get fills with pagination
      const offset = ((params.page || 1) - 1) * (params.limit || 50);
      const fills = db
        .prepare(`
          SELECT
            id,
            signature,
            timestamp,
            side,
            base_qty as baseQty,
            quote_qty as quoteQty,
            price,
            slot,
            fee,
            jupiter_route as jupiterRoute,
            confirmed_at as confirmedAt,
            simulated,
            created_at as createdAt
          FROM fills
          ${whereClause}
          ORDER BY timestamp DESC
          LIMIT ? OFFSET ?
        `)
        .all(...queryParams, params.limit, offset) as FillRow[];

      // Get realizations and per-fill P&L for SELL fills
      const fillsWithDetails: FillWithDetails[] = fills.map((fill) => {
        if (fill.side === 'SELL') {
          const realizations = db
            .prepare(`
              SELECT
                id,
                lot_id as lotId,
                qty_sold as qtySold,
                realized_pnl as realizedPnl,
                realized_pnl_pct as realizedPnlPct
              FROM realizations
              WHERE sell_fill_id = ?
            `)
            .all(fill.id) as any[];

          return {
            ...withFillPnl(db, fill),
            realizations,
          };
        }
        return withFillPnl(db, fill);
      });

      const response: PaginatedResponse<FillWithDetails> = {
        success: true,
        data: fillsWithDetails,
        pagination: {
          page: params.page || 1,
          limit: params.limit || 50,
          total,
          totalPages,
        },
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get trades');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve trades',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/trades/summary
   * Get trade summary statistics
   */
  router.get('/summary', (req: Request, res: Response) => {
    try {
      const simulatedFilter = resolveSimulatedFilter(req);
      if ('error' in simulatedFilter) {
        res.status(400).json({
          success: false,
          error: simulatedFilter.error,
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();

      const fillsWhere = simulatedFilter.filter !== null ? 'WHERE simulated = ?' : '';
      const fillsParams = simulatedFilter.filter !== null ? [simulatedFilter.filter] : [];

      const summaryRow = db
        .prepare(`
          SELECT
            COUNT(*) as totalTrades,
            SUM(CASE WHEN side = 'BUY' THEN 1 ELSE 0 END) as totalBuys,
            SUM(CASE WHEN side = 'SELL' THEN 1 ELSE 0 END) as totalSells,
            SUM(quote_qty) as totalVolume,
            AVG(quote_qty) as avgTradeSize
          FROM fills
          ${fillsWhere}
        `)
        .get(...fillsParams) as any;

      // Total transaction fees (USD) across all fills in scope
      const feesRow = db
        .prepare(`SELECT COALESCE(SUM(fee), 0) as feesTotal FROM fills ${fillsWhere}`)
        .get(...fillsParams) as { feesTotal: number };

      // Fills executed in the last 24 hours
      const count24hRow = db
        .prepare(`
          SELECT COUNT(*) as tradeCount24h
          FROM fills
          ${fillsWhere ? `${fillsWhere} AND` : 'WHERE'} timestamp >= ?
        `)
        .get(...fillsParams, Date.now() - 24 * 60 * 60 * 1000) as { tradeCount24h: number };

      // Realized P&L, gross and net of allocated fees, plus win rate on NET
      // (scoped via the sell fill's mode). See NET_PNL_SQL for the fee
      // allocation formula. Local midnight bounds "today".
      const midnightMs = new Date().setHours(0, 0, 0, 0);
      const realizationsWhere = simulatedFilter.filter !== null ? 'WHERE sf.simulated = ?' : '';
      const pnlRow = db
        .prepare(`
          SELECT
            COALESCE(SUM(gross_pnl), 0) as realizedPnlGross,
            COALESCE(SUM(net_pnl), 0) as realizedPnlNet,
            COALESCE(SUM(CASE WHEN created_at >= ? THEN net_pnl ELSE 0 END), 0) as realizedPnlNetToday,
            COUNT(*) as realizationCount,
            COALESCE(SUM(CASE WHEN net_pnl > 0 THEN 1 ELSE 0 END), 0) as netWins
          FROM (
            SELECT
              r.realized_pnl as gross_pnl,
              (${NET_PNL_SQL}) as net_pnl,
              r.created_at as created_at
            FROM realizations r
            INNER JOIN fills sf ON r.sell_fill_id = sf.id
            INNER JOIN lots l ON r.lot_id = l.id
            LEFT JOIN fills bf ON l.opened_fill_id = bf.id
            ${realizationsWhere}
          )
        `)
        .get(midnightMs, ...fillsParams) as {
        realizedPnlGross: number;
        realizedPnlNet: number;
        realizedPnlNetToday: number;
        realizationCount: number;
        netWins: number;
      };

      // Unrealized P&L: open lots (scoped via the opening fill's mode)
      // marked against the latest quote mid price
      const lotsWhere = simulatedFilter.filter !== null ? 'AND f.simulated = ?' : '';
      const openLotsRow = db
        .prepare(`
          SELECT
            COALESCE(SUM(l.qty_remaining), 0) as qty,
            COALESCE(SUM(
              COALESCE(l.cost_basis * (l.qty_remaining / NULLIF(l.qty_original, 0)), 0)
            ), 0) as remainingCost
          FROM lots l
          INNER JOIN fills f ON l.opened_fill_id = f.id
          WHERE l.status IN ('OPEN', 'PARTIAL')
            ${lotsWhere}
        `)
        .get(...fillsParams) as { qty: number; remainingCost: number };

      const latestQuote = db
        .prepare('SELECT mid_price as midPrice FROM quotes ORDER BY timestamp DESC LIMIT 1')
        .get() as { midPrice: number } | undefined;

      const unrealizedQty = openLotsRow?.qty || 0;
      const remainingCost = openLotsRow?.remainingCost || 0;
      const currentPrice = latestQuote?.midPrice || 0;

      const realizedPnlGross = pnlRow?.realizedPnlGross || 0;
      const realizationCount = pnlRow?.realizationCount || 0;

      const summary: TradesSummary = {
        totalTrades: summaryRow?.totalTrades || 0,
        totalBuys: summaryRow?.totalBuys || 0,
        totalSells: summaryRow?.totalSells || 0,
        totalVolume: summaryRow?.totalVolume || 0,
        totalPnl: realizedPnlGross,
        avgTradeSize: summaryRow?.avgTradeSize || 0,
        realizedPnlGross,
        feesTotal: feesRow?.feesTotal || 0,
        realizedPnlNet: pnlRow?.realizedPnlNet || 0,
        realizedPnlNetToday: pnlRow?.realizedPnlNetToday || 0,
        tradeCount24h: count24hRow?.tradeCount24h || 0,
        winRate: realizationCount > 0 ? (pnlRow?.netWins || 0) / realizationCount : 0,
        unrealized: {
          qty: unrealizedQty,
          avgCost: unrealizedQty > 0 ? remainingCost / unrealizedQty : 0,
          currentPrice,
          // With no quote there is no honest mark — report 0, not -cost
          unrealizedPnl: currentPrice > 0 ? unrealizedQty * currentPrice - remainingCost : 0,
        },
      };

      const response: ApiResponse<TradesSummary> = {
        success: true,
        data: summary,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get trade summary');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve trade summary',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/trades/chart-markers?since_ms=...
   * Buy/sell markers and lot buy->sell tracer segments for the price chart.
   *
   * - fills: every fill in the window (timestamp, side, price) — plotted as
   *   green (BUY) / red (SELL) dots.
   * - traces: one segment per realization, from the lot's opening BUY fill
   *   to the SELL fill that realized it, with NET P&L — the segment's slope
   *   is the gain trajectory. A trace is included when its SELL is inside
   *   the window (the buy end may predate it; the client clips).
   *
   * Dust realizations (< $1 notional) are skipped: the dust-overshoot path
   * creates near-zero slivers that would draw duplicate tracer lines.
   *
   * NOTE: registered before /:id — a literal path after that catch-all
   * would never match.
   */
  router.get('/chart-markers', (req: Request, res: Response) => {
    try {
      const sinceMs = req.query.since_ms
        ? parseInt(req.query.since_ms as string)
        : Date.now() - 6 * 3600_000;

      if (!Number.isFinite(sinceMs) || sinceMs < 0) {
        res.status(400).json({
          success: false,
          error: 'since_ms must be a non-negative epoch-ms integer',
          timestamp: Date.now(),
        });
        return;
      }

      const simulatedFilter = resolveSimulatedFilter(req);
      if ('error' in simulatedFilter) {
        res.status(400).json({
          success: false,
          error: simulatedFilter.error,
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();
      const simWhere = simulatedFilter.filter !== null ? 'AND f.simulated = ?' : '';
      const simParams = simulatedFilter.filter !== null ? [simulatedFilter.filter] : [];

      const fills = db
        .prepare(
          `SELECT f.timestamp, f.side, f.price
           FROM fills f
           WHERE f.timestamp >= ? ${simWhere}
           ORDER BY f.timestamp ASC`
        )
        .all(sinceMs, ...simParams) as Array<{ timestamp: number; side: string; price: number }>;

      const traceSimWhere = simulatedFilter.filter !== null ? 'AND sf.simulated = ?' : '';
      const traces = db
        .prepare(
          `SELECT
             bf.timestamp AS buy_ts,
             bf.price     AS buy_price,
             sf.timestamp AS sell_ts,
             sf.price     AS sell_price,
             r.qty_sold   AS qty,
             (${NET_PNL_SQL}) AS pnl_net
           FROM realizations r
           INNER JOIN fills sf ON sf.id = r.sell_fill_id
           INNER JOIN lots l   ON l.id = r.lot_id
           INNER JOIN fills bf ON bf.id = l.opened_fill_id
           WHERE sf.timestamp >= ?
             AND r.qty_sold * sf.price >= 1.0
             ${traceSimWhere}
           ORDER BY sf.timestamp ASC`
        )
        .all(sinceMs, ...simParams) as Array<{
        buy_ts: number;
        buy_price: number;
        sell_ts: number;
        sell_price: number;
        qty: number;
        pnl_net: number;
      }>;

      res.json({
        success: true,
        data: { fills, traces },
        timestamp: Date.now(),
      });
    } catch (error) {
      logger.error({ error }, 'Failed to get chart markers');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve chart markers',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/trades/:id
   * Get specific trade by ID
   */
  router.get('/:id', (req: Request, res: Response) => {
    try {
      const fillId = parseInt(req.params.id as string);

      if (isNaN(fillId)) {
        res.status(400).json({
          success: false,
          error: 'Invalid fill ID',
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();

      const fill = db
        .prepare(`
          SELECT
            id,
            signature,
            timestamp,
            side,
            base_qty as baseQty,
            quote_qty as quoteQty,
            price,
            slot,
            fee,
            jupiter_route as jupiterRoute,
            confirmed_at as confirmedAt,
            simulated,
            created_at as createdAt
          FROM fills
          WHERE id = ?
        `)
        .get(fillId) as FillRow | undefined;

      if (!fill) {
        res.status(404).json({
          success: false,
          error: 'Trade not found',
          timestamp: Date.now(),
        });
        return;
      }

      // Get realizations and per-fill P&L if SELL
      let fillWithDetails: FillWithDetails = withFillPnl(db, fill);
      if (fill.side === 'SELL') {
        const realizations = db
          .prepare(`
            SELECT
              id,
              lot_id as lotId,
              qty_sold as qtySold,
              realized_pnl as realizedPnl,
              realized_pnl_pct as realizedPnlPct
            FROM realizations
            WHERE sell_fill_id = ?
          `)
          .all(fill.id) as any[];

        fillWithDetails = {
          ...fillWithDetails,
          realizations,
        };
      }

      const response: ApiResponse<FillWithDetails> = {
        success: true,
        data: fillWithDetails,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get trade');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve trade',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/trades/realizations
   * Get all P&L realizations
   */
  router.get('/realizations/all', (req: Request, res: Response) => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;

      if (limit < 1 || limit > 1000) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 1000',
          timestamp: Date.now(),
        });
        return;
      }

      const simulatedFilter = resolveSimulatedFilter(req);
      if ('error' in simulatedFilter) {
        res.status(400).json({
          success: false,
          error: simulatedFilter.error,
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();

      const realizationsWhere = simulatedFilter.filter !== null ? 'WHERE f.simulated = ?' : '';
      const realizationsParams = simulatedFilter.filter !== null ? [simulatedFilter.filter] : [];

      const realizations = db
        .prepare(`
          SELECT
            r.id,
            r.sell_fill_id as sellFillId,
            r.lot_id as lotId,
            r.qty_sold as qtySold,
            r.proceeds_quote as proceedsQuote,
            r.cost_quote as costQuote,
            r.realized_pnl as realizedPnl,
            r.realized_pnl_pct as realizedPnlPct,
            r.hold_duration_seconds as holdDurationSeconds,
            f.simulated as simulated,
            r.created_at as createdAt
          FROM realizations r
          INNER JOIN fills f ON r.sell_fill_id = f.id
          ${realizationsWhere}
          ORDER BY r.created_at DESC
          LIMIT ?
        `)
        .all(...realizationsParams, limit) as Realization[];

      const response: ApiResponse<Realization[]> = {
        success: true,
        data: realizations,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get realizations');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve realizations',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/trades/recent
   * Get recent trades (shortcut for latest)
   */
  router.get('/recent/latest', (req: Request, res: Response) => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 20;

      if (limit < 1 || limit > 100) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 100',
          timestamp: Date.now(),
        });
        return;
      }

      const simulatedFilter = resolveSimulatedFilter(req);
      if ('error' in simulatedFilter) {
        res.status(400).json({
          success: false,
          error: simulatedFilter.error,
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();

      const fillsWhere = simulatedFilter.filter !== null ? 'WHERE simulated = ?' : '';
      const fillsParams = simulatedFilter.filter !== null ? [simulatedFilter.filter] : [];

      const fills = db
        .prepare(`
          SELECT
            id,
            signature,
            timestamp,
            side,
            base_qty as baseQty,
            quote_qty as quoteQty,
            price,
            slot,
            fee,
            jupiter_route as jupiterRoute,
            confirmed_at as confirmedAt,
            simulated,
            created_at as createdAt
          FROM fills
          ${fillsWhere}
          ORDER BY timestamp DESC
          LIMIT ?
        `)
        .all(...fillsParams, limit) as FillRow[];

      // Attach per-fill P&L (SELLs: gross/net realized; BUYs: null)
      const fillsWithPnl: FillWithDetails[] = fills.map((fill) => withFillPnl(db, fill));

      const response: ApiResponse<FillWithDetails[]> = {
        success: true,
        data: fillsWithPnl,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get recent trades');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve recent trades',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/trades/history
   * Get historical wallet transactions (SOL/USDC swaps)
   * This includes all past transactions, not just those made by the bot
   */
  router.get('/history/wallet', (req: Request, res: Response) => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 30;
      const type = req.query.type as 'buy' | 'sell' | undefined;

      if (limit < 1 || limit > 100) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 100',
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();

      // Check if historical_transactions table exists
      const tableExists = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='historical_transactions'"
        )
        .get();

      if (!tableExists) {
        res.status(404).json({
          success: false,
          error: 'Historical transactions not yet ingested. Please run the transaction-history-ingestor service.',
          timestamp: Date.now(),
        });
        return;
      }

      // Build query
      let query = `
        SELECT
          signature,
          timestamp,
          type,
          sol_amount as solAmount,
          usdc_amount as usdcAmount,
          price,
          program,
          ingested_at as ingestedAt
        FROM historical_transactions
      `;

      const queryParams: any[] = [];

      if (type) {
        query += ' WHERE type = ?';
        queryParams.push(type);
      }

      query += ' ORDER BY timestamp DESC LIMIT ?';
      queryParams.push(limit);

      const transactions = db.prepare(query).all(...queryParams) as any[];

      const response: ApiResponse<any[]> = {
        success: true,
        data: transactions,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get historical transactions');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve historical transactions',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * POST /api/trades/ingest-wallet-lot
   * Ingest the most recent wallet buy transaction as Lot 1 for testing
   */
  router.post('/ingest-wallet-lot', async (_req: Request, res: Response) => {
    try {
      const { WalletLotIngestor } = await import('../../services/wallet-lot-ingestor.js');

      // Get the latest buy transaction
      const latestBuy = WalletLotIngestor.getLatestBuyTransaction();

      if (!latestBuy) {
        res.status(404).json({
          success: false,
          error: 'No buy transactions found in wallet history. Run transaction-history-ingestor first.',
          timestamp: Date.now(),
        });
        return;
      }

      // Ingest as lot
      const result = WalletLotIngestor.ingestTransactionAsLot(latestBuy);

      logger.info({ fillId: result.fillId, lotId: result.lotId }, 'Wallet transaction ingested as lot');

      res.json({
        success: true,
        data: {
          fillId: result.fillId,
          lotId: result.lotId,
          transaction: latestBuy,
          message: 'Wallet transaction successfully ingested as Lot ' + result.lotId,
        },
        timestamp: Date.now(),
      });
    } catch (error: any) {
      logger.error({ error }, 'Failed to ingest wallet transaction as lot');
      res.status(500).json({
        success: false,
        error: error.message || 'Failed to ingest wallet transaction',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/trades/wallet-transactions
   * Get all historical wallet transactions
   */
  router.get('/wallet-transactions', async (_req: Request, res: Response) => {
    try {
      const { WalletLotIngestor } = await import('../../services/wallet-lot-ingestor.js');

      const transactions = WalletLotIngestor.getAllTransactions();

      res.json({
        success: true,
        data: transactions,
        timestamp: Date.now(),
      });
    } catch (error) {
      logger.error({ error }, 'Failed to get wallet transactions');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve wallet transactions',
        timestamp: Date.now(),
      });
    }
  });

  return router;
}
