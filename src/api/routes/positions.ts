/**
 * Positions Routes
 * Endpoints for position tracking, lots, and P&L
 */

import { Router, type Request, type Response } from 'express';
import {
  BASE_TX_FEE_LAMPORTS,
  computeLotThresholds,
  estimateFeeAllowancePct,
} from '../../algorithm/edge-gate.js';
import { loadConfig } from '../../lib/config-loader.js';
import { getDatabase } from '../../lib/database.js';
import { getLogger } from '../../lib/logger.js';
import { getSimulationMode } from '../../lib/state-manager.js';
import type { ApiResponse, PositionResponse, LotDetails } from '../../types/api.js';
import type { Lot, PositionSummary, TradePerformance } from '../../types/trade.js';

const logger = getLogger('api:positions');

// Positions are scoped to the current mode: lots via their opening fill's
// simulated flag, realizations via their sell fill's, so paper results never
// leak into live P&L (and vice versa).
function currentSimulatedFlag(): 0 | 1 {
  return getSimulationMode() ? 1 : 0;
}

interface ThresholdGate {
  minExitProfitPct: number;
  stopLossPct: number;
  feeAllowancePct: number;
}

/**
 * Gate parameters for per-lot threshold prices, built from live config with
 * the SAME fee-allowance math the trading runner's SELL profit gate uses
 * (estimateFeeAllowancePct over min_trade_usdc; tip lamports only when live
 * with JITO enabled). Returns null when config cannot be loaded — the lots
 * payload then carries null threshold fields instead of failing the request.
 */
function loadThresholdGate(currentPrice: number): ThresholdGate | null {
  try {
    const config = loadConfig();
    const tipLamports =
      !getSimulationMode() && config.jito.enabled ? config.jito.tip_lamports_min : 0;

    return {
      minExitProfitPct: config.risk.min_exit_profit_pct,
      stopLossPct: config.risk.stop_loss_pct,
      feeAllowancePct: estimateFeeAllowancePct({
        price: currentPrice,
        feeLamportsPerTx: config.execution.priority_fee_lamports + BASE_TX_FEE_LAMPORTS,
        tipLamports,
        minTradeUsdc: config.execution.min_trade_usdc,
      }),
    };
  } catch (error) {
    logger.warn({ error }, 'Failed to load config for lot threshold prices');
    return null;
  }
}

/**
 * Per-lot threshold fields (additive): the profit-gate sell target, the
 * stop-loss floor, whether the lot is sellable at currentPrice (the exact
 * comparison PositionManager.getSellableLots applies), and the signed
 * percent move from currentPrice to the target. Null when not computable
 * (no quote yet, or config unavailable).
 */
function lotThresholdFields(
  avgCostPerBase: number,
  currentPrice: number,
  gate: ThresholdGate | null
): Pick<LotDetails, 'sell_target_price' | 'stop_loss_price' | 'sellable_now' | 'pct_to_target'> {
  const fields: Pick<
    LotDetails,
    'sell_target_price' | 'stop_loss_price' | 'sellable_now' | 'pct_to_target'
  > = {
    sell_target_price: null,
    stop_loss_price: null,
    sellable_now: null,
    pct_to_target: null,
  };

  if (!gate || !Number.isFinite(avgCostPerBase)) {
    return fields;
  }

  const thresholds = computeLotThresholds({
    avgCostPerBase,
    minExitProfitPct: gate.minExitProfitPct,
    feeAllowancePct: gate.feeAllowancePct,
    stopLossPct: gate.stopLossPct,
  });

  if (Number.isFinite(thresholds.stopLossPrice)) {
    fields.stop_loss_price = thresholds.stopLossPrice;
  }

  if (Number.isFinite(thresholds.sellTargetPrice) && currentPrice > 0) {
    fields.sell_target_price = thresholds.sellTargetPrice;
    // Same inclusive comparison the engine's profit gate applies
    fields.sellable_now = currentPrice >= thresholds.sellTargetPrice;
    fields.pct_to_target = ((thresholds.sellTargetPrice - currentPrice) / currentPrice) * 100;
  }

  return fields;
}

export function createPositionsRouter(): Router {
  const router = Router();

  /**
   * GET /api/positions/summary
   * Get current position summary
   */
  router.get('/summary', (_req: Request, res: Response): void => {
    try {
      const db = getDatabase();

      // Get current price
      const latestQuote = db
        .prepare('SELECT mid_price as midPrice FROM quotes ORDER BY timestamp DESC LIMIT 1')
        .get() as { midPrice: number } | undefined;

      const currentPrice = latestQuote?.midPrice || 0;

      // Get position summary (scoped to the current mode)
      const openLots = db
        .prepare(`
          SELECT
            l.id,
            l.opened_fill_id as openedFillId,
            l.opened_at as openedAt,
            l.cost_basis as costBasis,
            l.qty_original as qtyOriginal,
            l.qty_remaining as qtyRemaining,
            l.avg_cost_per_base as avgCostPerBase,
            l.status,
            l.closed_at as closedAt,
            l.created_at as createdAt
          FROM lots l
          INNER JOIN fills f ON l.opened_fill_id = f.id
          WHERE l.status IN ('OPEN', 'PARTIAL')
            AND f.simulated = ?
          ORDER BY l.opened_at ASC
        `)
        .all(currentSimulatedFlag()) as Lot[];

      let totalQty = 0;
      let totalCost = 0;
      let bestCost = Infinity;
      let worstCost = 0;

      for (const lot of openLots) {
        totalQty += lot.qtyRemaining;
        const cost = lot.qtyRemaining * lot.avgCostPerBase;
        totalCost += cost;
        bestCost = Math.min(bestCost, lot.avgCostPerBase);
        worstCost = Math.max(worstCost, lot.avgCostPerBase);
      }

      const avgCost = totalQty > 0 ? totalCost / totalQty : 0;
      const unrealizedPnl = totalQty * (currentPrice - avgCost);
      const unrealizedPnlPct = avgCost > 0 ? (unrealizedPnl / totalCost) * 100 : 0;

      const summary: PositionSummary = {
        openLots: openLots.length,
        totalQty,
        totalCost,
        avgCost,
        bestCost: bestCost === Infinity ? 0 : bestCost,
        worstCost,
        currentPrice,
        unrealizedPnl,
        unrealizedPnlPct,
      };

      // Get performance metrics
      const performanceRow = db
        .prepare(`
          SELECT
            COUNT(*) as totalTrades,
            SUM(CASE WHEN r.realized_pnl > 0 THEN 1 ELSE 0 END) as winningTrades,
            SUM(CASE WHEN r.realized_pnl < 0 THEN 1 ELSE 0 END) as losingTrades,
            SUM(r.realized_pnl) as totalPnl,
            AVG(r.realized_pnl) as avgPnl,
            AVG(CASE WHEN r.realized_pnl > 0 THEN r.realized_pnl END) as avgWin,
            AVG(CASE WHEN r.realized_pnl < 0 THEN r.realized_pnl END) as avgLoss,
            MAX(r.realized_pnl) as maxWin,
            MIN(r.realized_pnl) as maxLoss,
            AVG(r.hold_duration_seconds) as avgHoldSeconds
          FROM realizations r
          INNER JOIN fills f ON r.sell_fill_id = f.id
          WHERE f.simulated = ?
        `)
        .get(currentSimulatedFlag()) as any;

      const totalWins = performanceRow?.avgWin ? (performanceRow.winningTrades * Math.abs(performanceRow.avgWin)) : 0;
      const totalLosses = performanceRow?.avgLoss ? Math.abs(performanceRow.losingTrades * performanceRow.avgLoss) : 0;

      const performance: TradePerformance = {
        totalTrades: performanceRow?.totalTrades || 0,
        winningTrades: performanceRow?.winningTrades || 0,
        losingTrades: performanceRow?.losingTrades || 0,
        winRate: performanceRow?.totalTrades > 0 ? (performanceRow.winningTrades / performanceRow.totalTrades) * 100 : 0,
        totalPnl: performanceRow?.totalPnl || 0,
        avgPnl: performanceRow?.avgPnl || 0,
        avgWin: performanceRow?.avgWin || 0,
        avgLoss: performanceRow?.avgLoss || 0,
        profitFactor: totalLosses > 0 ? totalWins / totalLosses : 0,
        maxWin: performanceRow?.maxWin || 0,
        maxLoss: performanceRow?.maxLoss || 0,
        avgHoldSeconds: performanceRow?.avgHoldSeconds || 0,
      };

      const data: PositionResponse = {
        summary,
        openLots,
        performance,
        timestamp: Date.now(),
      };

      const response: ApiResponse<PositionResponse> = {
        success: true,
        data,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get position summary');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve position summary',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/positions/lots
   * Get all open lots with details
   */
  router.get('/lots', (_req: Request, res: Response): void => {
    try {
      const db = getDatabase();

      // Get current price
      const latestQuote = db
        .prepare('SELECT mid_price as midPrice FROM quotes ORDER BY timestamp DESC LIMIT 1')
        .get() as { midPrice: number } | undefined;

      const currentPrice = latestQuote?.midPrice || 0;

      // Get open lots (scoped to the current mode via the opening fill)
      const openLots = db
        .prepare(`
          SELECT
            l.id,
            l.opened_fill_id as openedFillId,
            l.opened_at as openedAt,
            l.cost_basis as costBasis,
            l.qty_original as qtyOriginal,
            l.qty_remaining as qtyRemaining,
            l.avg_cost_per_base as avgCostPerBase,
            l.status,
            l.closed_at as closedAt,
            l.created_at as createdAt
          FROM lots l
          INNER JOIN fills f ON l.opened_fill_id = f.id
          WHERE l.status IN ('OPEN', 'PARTIAL')
            AND f.simulated = ?
          ORDER BY l.opened_at ASC
        `)
        .all(currentSimulatedFlag()) as Lot[];

      // Gate parameters for per-lot threshold prices (same math as the
      // trading runner's SELL profit gate / stop-loss step)
      const thresholdGate = loadThresholdGate(currentPrice);

      // Add unrealized P&L and engine gate thresholds to each lot
      const lotsWithDetails: LotDetails[] = openLots.map((lot) => {
        const unrealizedPnl = lot.qtyRemaining * (currentPrice - lot.avgCostPerBase);
        const costBasis = lot.qtyRemaining * lot.avgCostPerBase;
        const unrealizedPnlPct = costBasis > 0 ? (unrealizedPnl / costBasis) * 100 : 0;

        return {
          ...lot,
          currentPrice,
          unrealizedPnl,
          unrealizedPnlPct,
          ...lotThresholdFields(lot.avgCostPerBase, currentPrice, thresholdGate),
        };
      });

      const response: ApiResponse<LotDetails[]> = {
        success: true,
        data: lotsWithDetails,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get lots');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve lots',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/positions/lots/:id
   * Get specific lot by ID
   */
  router.get('/lots/:id', (req: Request, res: Response): void => {
    try {
      const lotId = parseInt(req.params.id as string);

      if (isNaN(lotId)) {
        res.status(400).json({
          success: false,
          error: 'Invalid lot ID',
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();

      // Get lot
      const lot = db
        .prepare(`
          SELECT
            id,
            opened_fill_id as openedFillId,
            opened_at as openedAt,
            cost_basis as costBasis,
            qty_original as qtyOriginal,
            qty_remaining as qtyRemaining,
            avg_cost_per_base as avgCostPerBase,
            status,
            closed_at as closedAt,
            created_at as createdAt
          FROM lots
          WHERE id = ?
        `)
        .get(lotId) as Lot | undefined;

      if (!lot) {
        res.status(404).json({
          success: false,
          error: 'Lot not found',
          timestamp: Date.now(),
        });
        return;
      }

      // Get current price
      const latestQuote = db
        .prepare('SELECT mid_price as midPrice FROM quotes ORDER BY timestamp DESC LIMIT 1')
        .get() as { midPrice: number } | undefined;

      const currentPrice = latestQuote?.midPrice || 0;

      // Calculate unrealized P&L
      const unrealizedPnl = lot.qtyRemaining * (currentPrice - lot.avgCostPerBase);
      const costBasis = lot.qtyRemaining * lot.avgCostPerBase;
      const unrealizedPnlPct = costBasis > 0 ? (unrealizedPnl / costBasis) * 100 : 0;

      const lotDetails: LotDetails = {
        ...lot,
        currentPrice,
        unrealizedPnl,
        unrealizedPnlPct,
      };

      const response: ApiResponse<LotDetails> = {
        success: true,
        data: lotDetails,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get lot');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve lot',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/positions/performance
   * Get trading performance metrics
   */
  router.get('/performance', (_req: Request, res: Response): void => {
    try {
      const db = getDatabase();

      const performanceRow = db
        .prepare(`
          SELECT
            COUNT(*) as totalTrades,
            SUM(CASE WHEN r.realized_pnl > 0 THEN 1 ELSE 0 END) as winningTrades,
            SUM(CASE WHEN r.realized_pnl < 0 THEN 1 ELSE 0 END) as losingTrades,
            SUM(r.realized_pnl) as totalPnl,
            AVG(r.realized_pnl) as avgPnl,
            AVG(CASE WHEN r.realized_pnl > 0 THEN r.realized_pnl END) as avgWin,
            AVG(CASE WHEN r.realized_pnl < 0 THEN r.realized_pnl END) as avgLoss,
            MAX(r.realized_pnl) as maxWin,
            MIN(r.realized_pnl) as maxLoss,
            AVG(r.hold_duration_seconds) as avgHoldSeconds
          FROM realizations r
          INNER JOIN fills f ON r.sell_fill_id = f.id
          WHERE f.simulated = ?
        `)
        .get(currentSimulatedFlag()) as any;

      const totalWins = performanceRow?.avgWin ? (performanceRow.winningTrades * Math.abs(performanceRow.avgWin)) : 0;
      const totalLosses = performanceRow?.avgLoss ? Math.abs(performanceRow.losingTrades * performanceRow.avgLoss) : 0;

      const performance: TradePerformance = {
        totalTrades: performanceRow?.totalTrades || 0,
        winningTrades: performanceRow?.winningTrades || 0,
        losingTrades: performanceRow?.losingTrades || 0,
        winRate: performanceRow?.totalTrades > 0 ? (performanceRow.winningTrades / performanceRow.totalTrades) * 100 : 0,
        totalPnl: performanceRow?.totalPnl || 0,
        avgPnl: performanceRow?.avgPnl || 0,
        avgWin: performanceRow?.avgWin || 0,
        avgLoss: performanceRow?.avgLoss || 0,
        profitFactor: totalLosses > 0 ? totalWins / totalLosses : 0,
        maxWin: performanceRow?.maxWin || 0,
        maxLoss: performanceRow?.maxLoss || 0,
        avgHoldSeconds: performanceRow?.avgHoldSeconds || 0,
      };

      const response: ApiResponse<TradePerformance> = {
        success: true,
        data: performance,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get performance metrics');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve performance metrics',
        timestamp: Date.now(),
      });
    }
  });

  return router;
}
