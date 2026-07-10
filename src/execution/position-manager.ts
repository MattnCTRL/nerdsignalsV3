/**
 * Position Manager
 * Manages lot-based position tracking and P&L calculation
 */

import { computeLotThresholds } from '../algorithm/edge-gate.js';
import { getDatabase } from '../lib/database.js';
import { getLogger } from '../lib/logger.js';

const logger = getLogger('position-manager');

/** Sell remainder above this (SOL) is an oversold position, not float noise. */
const OVERSOLD_DUST_SOL = 0.001;

/**
 * Below this remaining quantity (1 lamport) a lot is fully consumed: binary
 * float subtraction of a multi-fill consumption rarely cancels to exactly 0
 * (e.g. 0.607665693 - 0.565172623 - 0.04249307 leaves ~3.5e-16). An
 * exact-zero close check stranded such residues as phantom PARTIAL lots that
 * linger in the open-lots list forever (lot 2071, 2026-07-04).
 */
const QTY_EPSILON_SOL = 1e-9;

/**
 * Lots with less than this quantity remaining are dust: residue of a
 * value-capped sell against an appreciated lot. Dust must not anchor the
 * entry-spacing gate, count toward max_open_lots, or trigger stop-loss
 * sells — but it stays sellable so profitable exits sweep it up.
 */
export const DUST_LOT_SOL = 0.01;

export interface Lot {
  id: number;
  opened_fill_id: number;
  opened_at: number;
  cost_basis: number;
  qty_original: number;
  qty_remaining: number;
  avg_cost_per_base: number;
  status: 'OPEN' | 'CLOSED' | 'PARTIAL';
  closed_at: number | null;
}

export interface Fill {
  id: number;
  signature: string;
  timestamp: number;
  side: 'BUY' | 'SELL';
  base_qty: number;
  quote_qty: number;
  price: number;
  slot: number | null;
  fee: number;
}

export interface PositionSummary {
  totalQty: number;
  totalCost: number;
  avgCost: number;
  openLots: number;
  currentPrice: number;
  unrealizedPnL: number;
  unrealizedPnLPct: number;
}

export interface Realization {
  id: number;
  sell_fill_id: number;
  lot_id: number;
  qty_sold: number;
  proceeds_quote: number;
  cost_quote: number;
  realized_pnl: number;
  realized_pnl_pct: number;
  hold_duration_seconds: number;
}

/**
 * How reduceLots picks which lots a SELL fill consumes.
 * - 'cheapest-first': lowest avg_cost_per_base first (historical behavior,
 *   and the DEFAULT when no selection is given).
 * - 'sellable-highest-cost-first': ONLY lots passing the profit gate at the
 *   given price, most expensive first — sells the priciest lot that is still
 *   profitable, minimizing the cost basis left at risk.
 * - 'highest-cost-first': no profit filter, highest cost basis first. The
 *   stop-loss and flatten paths MUST use this: a loss-cutting sell has to
 *   consume the breaching (deepest-loss) lot. The cheapest-first default is
 *   never correct there — it realizes losses on shallow lots while leaving
 *   the breaching lot open, re-triggering the stop every loop until the
 *   entire book is liquidated.
 */
export interface LotSelection {
  mode: 'cheapest-first' | 'sellable-highest-cost-first' | 'highest-cost-first' | 'explicit-ids';
  /** Profit gate: minimum profit over cost basis, percent (sellable mode) */
  minExitProfitPct?: number;
  /** Profit gate: fee allowance, percent of notional (sellable mode) */
  feeAllowancePct?: number;
  /**
   * Exact lots to consume, in order ('explicit-ids' mode). The runner
   * selects lots at DECISION time and the trader consumes exactly those:
   * re-running a price-dependent filter at consumption time races the
   * executed price — a lot that barely cleared the profit gate at the
   * sizing mid dropped out at the executed bid, the sell settled against
   * the wallet with zero lots consumed, and the ghost lot corrupted
   * reconciliation (OVERSOLD_POSITION, 2026-07-07..09).
   */
  lotIds?: number[];
}

export class PositionManager {
  private simulationMode: boolean = false;

  constructor(simulationMode?: boolean) {
    this.simulationMode = simulationMode || false;
    logger.info({ simulationMode: this.simulationMode }, 'PositionManager initialized');
  }

  /**
   * Create a new lot from a BUY fill
   */
  createLot(fillId: number): void {
    const db = getDatabase();

    try {
      // Get fill details
      const fill = db
        .prepare('SELECT * FROM fills WHERE id = ?')
        .get(fillId) as Fill | undefined;

      if (!fill) {
        throw new Error(`Fill ${fillId} not found`);
      }

      if (fill.side !== 'BUY') {
        throw new Error(`Fill ${fillId} is not a BUY`);
      }

      // Create lot
      const stmt = db.prepare(`
        INSERT INTO lots (
          opened_fill_id,
          opened_at,
          cost_basis,
          qty_original,
          qty_remaining,
          avg_cost_per_base,
          status
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);

      const avgCost = fill.quote_qty / fill.base_qty;

      stmt.run(
        fillId,
        fill.timestamp,
        fill.quote_qty,
        fill.base_qty,
        fill.base_qty, // Initially remaining = original
        avgCost,
        'OPEN'
      );

      logger.debug(
        {
          fillId,
          qty: fill.base_qty,
          cost: fill.quote_qty,
          avgCost: avgCost.toFixed(2),
        },
        'Lot created'
      );
    } catch (error) {
      logger.error({ error, fillId }, 'Failed to create lot');
      throw error;
    }
  }

  /**
   * Reduce lots on SELL.
   *
   * lotSelection controls which lots the fill consumes (default
   * 'cheapest-first', the historical behavior). With
   * 'sellable-highest-cost-first' ONLY lots passing the profit gate at
   * currentPrice are consumed, most expensive first; the gate parameters are
   * taken from lotSelection.
   */
  reduceLots(fillId: number, currentPrice: number, lotSelection?: LotSelection): Realization[] {
    const db = getDatabase();
    const realizations: Realization[] = [];

    try {
      // Get fill details
      const fill = db
        .prepare('SELECT * FROM fills WHERE id = ?')
        .get(fillId) as Fill | undefined;

      if (!fill) {
        throw new Error(`Fill ${fillId} not found`);
      }

      if (fill.side !== 'SELL') {
        throw new Error(`Fill ${fillId} is not a SELL`);
      }

      let remainingToSell = fill.base_qty;

      // Select the lots this fill may consume, in consumption order.
      // Filter by simulation mode to ensure we only close lots from the same mode
      let openLots: Lot[];
      if (lotSelection?.mode === 'explicit-ids') {
        // Consume exactly the lots the runner selected at decision time, in
        // the given order. No price-dependent re-filtering here — that
        // re-check is the race that created ghost lots.
        const ids = lotSelection.lotIds ?? [];
        const fetched =
          ids.length === 0
            ? []
            : (db
                .prepare(`
                  SELECT l.* FROM lots l
                  INNER JOIN fills f ON l.opened_fill_id = f.id
                  WHERE l.id IN (${ids.map(() => '?').join(',')})
                    AND l.status IN ('OPEN', 'PARTIAL')
                    AND f.simulated = ?
                `)
                .all(...ids, this.simulationMode ? 1 : 0) as Lot[]);
        const byId = new Map(fetched.map((l) => [l.id, l]));
        openLots = ids.map((id) => byId.get(id)).filter((l): l is Lot => l !== undefined);
      } else if (lotSelection?.mode === 'sellable-highest-cost-first') {
        openLots = this.getSellableLots(
          currentPrice,
          lotSelection.minExitProfitPct ?? 0,
          lotSelection.feeAllowancePct ?? 0
        );
      } else {
        openLots = db
          .prepare(`
            SELECT l.* FROM lots l
            INNER JOIN fills f ON l.opened_fill_id = f.id
            WHERE l.status IN ('OPEN', 'PARTIAL')
              AND f.simulated = ?
            ORDER BY l.avg_cost_per_base ${lotSelection?.mode === 'highest-cost-first' ? 'DESC' : 'ASC'}
          `)
          .all(this.simulationMode ? 1 : 0) as Lot[];
      }

      for (const lot of openLots) {
        if (remainingToSell <= 0) break;

        const qtyToSell = Math.min(remainingToSell, lot.qty_remaining);
        const costBasis = (lot.cost_basis * qtyToSell) / lot.qty_original;
        const proceeds = qtyToSell * fill.price;
        const pnl = proceeds - costBasis;
        const pnlPct = (pnl / costBasis) * 100;
        const holdDuration = Math.floor((fill.timestamp - lot.opened_at) / 1000);

        // Create realization record
        const realizationStmt = db.prepare(`
          INSERT INTO realizations (
            sell_fill_id,
            lot_id,
            qty_sold,
            proceeds_quote,
            cost_quote,
            realized_pnl,
            realized_pnl_pct,
            hold_duration_seconds
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);

        const result = realizationStmt.run(
          fillId,
          lot.id,
          qtyToSell,
          proceeds,
          costBasis,
          pnl,
          pnlPct,
          holdDuration
        );

        realizations.push({
          id: result.lastInsertRowid as number,
          sell_fill_id: fillId,
          lot_id: lot.id,
          qty_sold: qtyToSell,
          proceeds_quote: proceeds,
          cost_quote: costBasis,
          realized_pnl: pnl,
          realized_pnl_pct: pnlPct,
          hold_duration_seconds: holdDuration,
        });

        // Update lot. A remainder below QTY_EPSILON_SOL is float residue of
        // full consumption, not real inventory — close the lot and store an
        // exact 0 (an exact-zero equality check here stranded phantom
        // PARTIAL lots with ~1e-16 remaining).
        const rawRemaining = lot.qty_remaining - qtyToSell;
        const fullyConsumed = rawRemaining < QTY_EPSILON_SOL;
        const newQtyRemaining = fullyConsumed ? 0 : rawRemaining;
        const newStatus = fullyConsumed ? 'CLOSED' : 'PARTIAL';
        const closedAt = fullyConsumed ? fill.timestamp : null;

        const updateLotStmt = db.prepare(`
          UPDATE lots
          SET qty_remaining = ?,
              status = ?,
              closed_at = ?
          WHERE id = ?
        `);

        updateLotStmt.run(newQtyRemaining, newStatus, closedAt, lot.id);

        remainingToSell -= qtyToSell;

        logger.debug(
          {
            lotId: lot.id,
            qtyToSell,
            pnl: pnl.toFixed(2),
            pnlPct: pnlPct.toFixed(2),
          },
          'Lot reduced'
        );
      }

      if (remainingToSell > OVERSOLD_DUST_SOL) {
        // The fill already landed on chain, so throwing here cannot undo it —
        // record the oversell loudly instead. The runner clamps sell sizing
        // to open inventory upstream; reaching this means that gate failed.
        logger.error(
          { fillId, remainingToSell, simulated: this.simulationMode },
          'OVERSOLD POSITION: sell quantity exceeds open lot inventory'
        );
        db.prepare(
          `INSERT INTO events (timestamp, event_type, severity, message, data, service)
           VALUES (?, 'OVERSOLD_POSITION', 'ERROR', ?, ?, 'position-manager')`
        ).run(
          Date.now(),
          `SELL fill ${fillId} exceeds open lot inventory by ${remainingToSell.toFixed(9)} SOL`,
          JSON.stringify({
            fillId,
            unmatchedQty: remainingToSell,
            sellQty: fill.base_qty,
            simulated: this.simulationMode,
          })
        );
      }

      return realizations;
    } catch (error) {
      logger.error({ error, fillId }, 'Failed to reduce lots');
      throw error;
    }
  }

  /**
   * Get current position summary
   */
  getPositionSummary(currentPrice: number): PositionSummary {
    const db = getDatabase();

    try {
      const result = db
        .prepare(`
          SELECT
            COUNT(*) AS open_lots,
            SUM(l.qty_remaining) AS total_qty,
            SUM(l.cost_basis * (l.qty_remaining / l.qty_original)) AS total_cost
          FROM lots l
          INNER JOIN fills f ON l.opened_fill_id = f.id
          WHERE l.status IN ('OPEN', 'PARTIAL')
            AND f.simulated = ?
        `)
        .get(this.simulationMode ? 1 : 0) as {
        open_lots: number;
        total_qty: number | null;
        total_cost: number | null;
      };

      const totalQty = result.total_qty || 0;
      const totalCost = result.total_cost || 0;
      const avgCost = totalQty > 0 ? totalCost / totalQty : 0;
      const currentValue = totalQty * currentPrice;
      const unrealizedPnL = currentValue - totalCost;
      const unrealizedPnLPct = totalCost > 0 ? (unrealizedPnL / totalCost) * 100 : 0;

      return {
        totalQty,
        totalCost,
        avgCost,
        openLots: result.open_lots,
        currentPrice,
        unrealizedPnL,
        unrealizedPnLPct,
      };
    } catch (error) {
      logger.error({ error }, 'Failed to get position summary');
      throw error;
    }
  }

  /**
   * Get all open lots
   */
  /**
   * Self-heal phantom lots: close any OPEN/PARTIAL lot (current mode) whose
   * remaining quantity is below QTY_EPSILON_SOL — float residue of a full
   * consumption stranded by the old exact-zero close check. Idempotent;
   * called at engine startup so historical phantoms clear without anyone
   * hand-editing the live database. Returns the number closed.
   */
  closeResidualLots(): number {
    try {
      const db = getDatabase();
      const residual = db
        .prepare(`
          SELECT l.id, l.qty_remaining FROM lots l
          INNER JOIN fills f ON l.opened_fill_id = f.id
          WHERE l.status IN ('OPEN', 'PARTIAL')
            AND l.qty_remaining < ?
            AND f.simulated = ?
        `)
        .all(QTY_EPSILON_SOL, this.simulationMode ? 1 : 0) as Array<{
        id: number;
        qty_remaining: number;
      }>;

      if (residual.length === 0) return 0;

      const close = db.prepare(
        `UPDATE lots SET qty_remaining = 0, status = 'CLOSED', closed_at = ? WHERE id = ?`
      );
      const logStmt = db.prepare(
        `INSERT INTO events (timestamp, event_type, severity, message, data, service)
         VALUES (?, 'LOT_RESIDUE_CLOSED', 'WARN', ?, ?, 'position-manager')`
      );

      for (const lot of residual) {
        close.run(Date.now(), lot.id);
        logger.warn(
          { lotId: lot.id, residue: lot.qty_remaining },
          'Closed phantom lot: float residue of a fully consumed lot'
        );
        logStmt.run(
          Date.now(),
          `Lot ${lot.id} closed: residue ${lot.qty_remaining} SOL is float noise, not inventory`,
          JSON.stringify({ lot_id: lot.id, residue: lot.qty_remaining })
        );
      }

      return residual.length;
    } catch (error) {
      logger.error({ error }, 'Failed to close residual lots');
      return 0;
    }
  }

  getOpenLots(): Lot[] {
    const db = getDatabase();

    try {
      const lots = db
        .prepare(`
          SELECT l.* FROM lots l
          INNER JOIN fills f ON l.opened_fill_id = f.id
          WHERE l.status IN ('OPEN', 'PARTIAL')
            AND f.simulated = ?
          ORDER BY l.opened_at ASC
        `)
        .all(this.simulationMode ? 1 : 0) as Lot[];

      return lots;
    } catch (error) {
      logger.error({ error }, 'Failed to get open lots');
      throw error;
    }
  }

  /**
   * Open/partial lots that can be sold at currentPrice while clearing cost
   * basis plus fees by at least minExitProfitPct:
   *   currentPrice >= avg_cost_per_base * (1 + (minExitProfitPct + feeAllowancePct) / 100)
   * The threshold math lives in computeLotThresholds — the shared helper the
   * open-lots endpoint also uses — so the sell targets shown on the dashboard
   * are exactly what this gate enforces.
   * Ordered HIGHEST avg_cost_per_base first — selling the most expensive lot
   * that is still profitable minimizes the cost basis left at risk.
   */
  getSellableLots(
    currentPrice: number,
    minExitProfitPct: number,
    feeAllowancePct: number
  ): Lot[] {
    try {
      return this.getOpenLots()
        .filter((lot) => {
          const { sellTargetPrice } = computeLotThresholds({
            avgCostPerBase: lot.avg_cost_per_base,
            minExitProfitPct,
            feeAllowancePct,
            stopLossPct: 0,
          });
          return currentPrice >= sellTargetPrice;
        })
        .sort((a, b) => b.avg_cost_per_base - a.avg_cost_per_base);
    } catch (error) {
      logger.error({ error }, 'Failed to get sellable lots');
      throw error;
    }
  }

  /**
   * Open/partial lots whose cost basis is at least stopLossPct above
   * currentPrice:
   *   currentPrice <= avg_cost_per_base * (1 - stopLossPct / 100)
   * The floor price comes from computeLotThresholds (shared with the
   * open-lots endpoint). Dust lots never trigger stop-loss sells.
   * Ordered deepest loss first (highest avg_cost_per_base first).
   */
  getStopLossLots(currentPrice: number, stopLossPct: number): Lot[] {
    const db = getDatabase();

    try {
      const lots = db
        .prepare(`
          SELECT l.* FROM lots l
          INNER JOIN fills f ON l.opened_fill_id = f.id
          WHERE l.status IN ('OPEN', 'PARTIAL')
            AND l.qty_remaining >= ${DUST_LOT_SOL}
            AND f.simulated = ?
        `)
        .all(this.simulationMode ? 1 : 0) as Lot[];

      return lots
        .filter((lot) => {
          const { stopLossPrice } = computeLotThresholds({
            avgCostPerBase: lot.avg_cost_per_base,
            minExitProfitPct: 0,
            feeAllowancePct: 0,
            stopLossPct,
          });
          return currentPrice <= stopLossPrice;
        })
        .sort((a, b) => b.avg_cost_per_base - a.avg_cost_per_base);
    } catch (error) {
      logger.error({ error }, 'Failed to get stop-loss lots');
      throw error;
    }
  }

  /**
   * Lowest avg_cost_per_base among open/partial lots, or null when flat.
   */
  getCheapestOpenLotCost(): number | null {
    const db = getDatabase();

    try {
      const row = db
        .prepare(`
          SELECT MIN(l.avg_cost_per_base) AS min_cost
          FROM lots l
          INNER JOIN fills f ON l.opened_fill_id = f.id
          WHERE l.status IN ('OPEN', 'PARTIAL')
            AND l.qty_remaining >= ${DUST_LOT_SOL}
            AND f.simulated = ?
        `)
        .get(this.simulationMode ? 1 : 0) as { min_cost: number | null };

      return row.min_cost;
    } catch (error) {
      logger.error({ error }, 'Failed to get cheapest open lot cost');
      throw error;
    }
  }

  /**
   * Open/partial lots above the dust threshold — the count that entry
   * gating (max_open_lots) should see.
   */
  getTradableLotCount(): number {
    const db = getDatabase();

    try {
      const row = db
        .prepare(`
          SELECT COUNT(*) AS n
          FROM lots l
          INNER JOIN fills f ON l.opened_fill_id = f.id
          WHERE l.status IN ('OPEN', 'PARTIAL')
            AND l.qty_remaining >= ${DUST_LOT_SOL}
            AND f.simulated = ?
        `)
        .get(this.simulationMode ? 1 : 0) as { n: number };

      return row.n;
    } catch (error) {
      logger.error({ error }, 'Failed to count tradable lots');
      throw error;
    }
  }

  /**
   * Get recent realizations
   */
  getRecentRealizations(limit: number = 100): Realization[] {
    const db = getDatabase();

    try {
      const realizations = db
        .prepare(`
          SELECT * FROM realizations
          ORDER BY created_at DESC
          LIMIT ?
        `)
        .all(limit) as Realization[];

      return realizations;
    } catch (error) {
      logger.error({ error }, 'Failed to get recent realizations');
      throw error;
    }
  }

  /**
   * Get total realized P&L
   */
  getTotalRealizedPnL(): { totalPnL: number; numTrades: number } {
    const db = getDatabase();

    try {
      const result = db
        .prepare(`
          SELECT
            SUM(realized_pnl) AS total_pnl,
            COUNT(*) AS num_trades
          FROM realizations
        `)
        .get() as { total_pnl: number | null; num_trades: number };

      return {
        totalPnL: result.total_pnl || 0,
        numTrades: result.num_trades,
      };
    } catch (error) {
      logger.error({ error }, 'Failed to get total realized P&L');
      throw error;
    }
  }

  /**
   * Get performance metrics
   */
  getPerformanceMetrics(): {
    totalTrades: number;
    winningTrades: number;
    losingTrades: number;
    winRate: number;
    totalPnL: number;
    avgPnL: number;
    avgWin: number;
    avgLoss: number;
    profitFactor: number;
  } {
    const db = getDatabase();

    try {
      const result = db
        .prepare(`
          SELECT
            COUNT(*) AS total_trades,
            SUM(CASE WHEN realized_pnl > 0 THEN 1 ELSE 0 END) AS winning_trades,
            SUM(CASE WHEN realized_pnl < 0 THEN 1 ELSE 0 END) AS losing_trades,
            SUM(realized_pnl) AS total_pnl,
            AVG(realized_pnl) AS avg_pnl,
            AVG(CASE WHEN realized_pnl > 0 THEN realized_pnl END) AS avg_win,
            AVG(CASE WHEN realized_pnl < 0 THEN realized_pnl END) AS avg_loss
          FROM realizations
        `)
        .get() as {
        total_trades: number;
        winning_trades: number;
        losing_trades: number;
        total_pnl: number | null;
        avg_pnl: number | null;
        avg_win: number | null;
        avg_loss: number | null;
      };

      const totalTrades = result.total_trades || 0;
      const winningTrades = result.winning_trades || 0;
      const losingTrades = result.losing_trades || 0;
      const totalPnL = result.total_pnl || 0;
      const avgPnL = result.avg_pnl || 0;
      const avgWin = result.avg_win || 0;
      const avgLoss = result.avg_loss || 0;

      const winRate = totalTrades > 0 ? winningTrades / totalTrades : 0;
      const profitFactor = avgLoss !== 0 ? Math.abs(avgWin / avgLoss) : 0;

      return {
        totalTrades,
        winningTrades,
        losingTrades,
        winRate,
        totalPnL,
        avgPnL,
        avgWin,
        avgLoss,
        profitFactor,
      };
    } catch (error) {
      logger.error({ error }, 'Failed to get performance metrics');
      throw error;
    }
  }
}
