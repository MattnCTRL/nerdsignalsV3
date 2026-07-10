/**
 * PositionManager lot-selection tests:
 *  - getSellableLots: profit gate (cost basis + fees + min exit profit) and
 *    highest-cost-first ordering
 *  - getStopLossLots: stop threshold and deepest-loss-first ordering
 *  - getCheapestOpenLotCost: min open/partial cost, null when flat
 *  - reduceLots lot selection: 'cheapest-first' (default, historical) vs
 *    'sellable-highest-cost-first' (only profit-gate-passing lots consumed)
 *
 * Uses a REAL in-memory better-sqlite3 database (real schema).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type Database from 'better-sqlite3';
import { createTestDb } from './test-db.js';
import { PositionManager } from '../../src/execution/position-manager.js';
import { computeLotThresholds } from '../../src/algorithm/edge-gate.js';

const dbHolder = vi.hoisted(() => ({ db: null as any }));

vi.mock('../../src/lib/database.js', () => ({
  getDatabase: () => {
    if (!dbHolder.db) throw new Error('Test database not initialized');
    return dbHolder.db;
  },
}));

let db: Database.Database;
let fillCounter = 0;

/** Insert a BUY fill and its lot; returns the lot id. */
function seedLot(opts: {
  qty: number;
  cost: number;
  simulated?: number;
  status?: 'OPEN' | 'PARTIAL' | 'CLOSED';
  qtyRemaining?: number;
}): number {
  const { qty, cost } = opts;
  const simulated = opts.simulated ?? 1;
  const status = opts.status ?? 'OPEN';
  const qtyRemaining = opts.qtyRemaining ?? (status === 'CLOSED' ? 0 : qty);
  const ts = Date.now() - 10 * 60_000;

  fillCounter += 1;
  const fill = db
    .prepare(
      `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, confirmed_at, simulated)
       VALUES (?, ?, 'BUY', ?, ?, ?, 0, 0, ?, ?)`
    )
    .run(`SIG_PM_BUY_${fillCounter}`, ts, qty, qty * cost, cost, ts, simulated);

  const lot = db
    .prepare(
      `INSERT INTO lots (opened_fill_id, opened_at, cost_basis, qty_original, qty_remaining, avg_cost_per_base, status, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      fill.lastInsertRowid,
      ts,
      qty * cost,
      qty,
      qtyRemaining,
      cost,
      status,
      status === 'CLOSED' ? ts : null
    );

  return lot.lastInsertRowid as number;
}

/** Insert a SELL fill; returns the fill id. */
function seedSellFill(qty: number, price: number, simulated: number = 1): number {
  fillCounter += 1;
  const fill = db
    .prepare(
      `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, confirmed_at, simulated)
       VALUES (?, ?, 'SELL', ?, ?, ?, 0, 0, ?, ?)`
    )
    .run(`SIG_PM_SELL_${fillCounter}`, Date.now(), qty, qty * price, price, Date.now(), simulated);
  return fill.lastInsertRowid as number;
}

function getLot(lotId: number): { qty_remaining: number; status: string } {
  return db
    .prepare('SELECT qty_remaining, status FROM lots WHERE id = ?')
    .get(lotId) as { qty_remaining: number; status: string };
}

beforeEach(() => {
  db = createTestDb();
  dbHolder.db = db;
  fillCounter = 0;
});

afterEach(() => {
  dbHolder.db = null;
  db.close();
});

describe('PositionManager.getSellableLots', () => {
  it('returns only lots clearing cost basis + fees + min profit, highest cost first', () => {
    const pm = new PositionManager(true);
    seedLot({ qty: 1, cost: 100 });
    seedLot({ qty: 1, cost: 101 });
    seedLot({ qty: 1, cost: 102 });
    seedLot({ qty: 1, cost: 103 });

    // Gate: price >= cost * (1 + (0.15 + 0.05)/100) = cost * 1.002
    // 102.5 clears 100/101/102 (102 * 1.002 = 102.204) but not 103 (103.206)
    const sellable = pm.getSellableLots(102.5, 0.15, 0.05);

    expect(sellable.map((l) => l.avg_cost_per_base)).toEqual([102, 101, 100]);
  });

  it('returns nothing when price is below every lot cost (overnight 82.6 vs 83.x)', () => {
    const pm = new PositionManager(true);
    seedLot({ qty: 1.2, cost: 83.0 });
    seedLot({ qty: 1.2, cost: 83.2 });
    seedLot({ qty: 1.2, cost: 83.4 });

    expect(pm.getSellableLots(82.6, 0.15, 0.05)).toEqual([]);
  });

  it('excludes CLOSED lots and lots from the other simulation flag', () => {
    const pm = new PositionManager(true);
    const open = seedLot({ qty: 1, cost: 100 });
    seedLot({ qty: 1, cost: 99, status: 'CLOSED' });
    seedLot({ qty: 1, cost: 98, simulated: 0 });

    const sellable = pm.getSellableLots(150, 0.15, 0.05);

    expect(sellable.map((l) => l.id)).toEqual([open]);
  });

  it('includes PARTIAL lots', () => {
    const pm = new PositionManager(true);
    const partial = seedLot({ qty: 1, cost: 100, status: 'PARTIAL', qtyRemaining: 0.4 });

    const sellable = pm.getSellableLots(150, 0.15, 0.05);

    expect(sellable.map((l) => l.id)).toEqual([partial]);
    expect(sellable[0]!.qty_remaining).toBeCloseTo(0.4, 9);
  });
});

describe('PositionManager.getStopLossLots', () => {
  it('returns only lots at least stopLossPct underwater, deepest loss first', () => {
    const pm = new PositionManager(true);
    seedLot({ qty: 1, cost: 100 });
    seedLot({ qty: 1, cost: 103 });
    seedLot({ qty: 1, cost: 105 });

    // Trigger: price <= cost * (1 - 2/100). At 100.9: 103 * 0.98 = 100.94 and
    // 105 * 0.98 = 102.9 trigger; 100 * 0.98 = 98 does not.
    const stopLots = pm.getStopLossLots(100.9, 2.0);

    expect(stopLots.map((l) => l.avg_cost_per_base)).toEqual([105, 103]);
  });

  it('returns nothing while every lot is within the stop', () => {
    const pm = new PositionManager(true);
    seedLot({ qty: 1.2, cost: 83.0 });
    seedLot({ qty: 1.2, cost: 83.4 });

    // 82.6 is < 1% below 83.4 — no stop at 2%
    expect(pm.getStopLossLots(82.6, 2.0)).toEqual([]);
  });

  it('excludes CLOSED lots and lots from the other simulation flag', () => {
    const pm = new PositionManager(true);
    const deep = seedLot({ qty: 1, cost: 105 });
    seedLot({ qty: 1, cost: 110, status: 'CLOSED' });
    seedLot({ qty: 1, cost: 110, simulated: 0 });

    expect(pm.getStopLossLots(90, 2.0).map((l) => l.id)).toEqual([deep]);
  });
});

describe('PositionManager.getCheapestOpenLotCost', () => {
  it('returns null when flat', () => {
    const pm = new PositionManager(true);
    expect(pm.getCheapestOpenLotCost()).toBeNull();
  });

  it('returns the minimum avg_cost_per_base across open and partial lots', () => {
    const pm = new PositionManager(true);
    seedLot({ qty: 1, cost: 84.1 });
    seedLot({ qty: 1, cost: 82.31, status: 'PARTIAL', qtyRemaining: 0.5 });
    seedLot({ qty: 1, cost: 80.0, status: 'CLOSED' }); // ignored
    seedLot({ qty: 1, cost: 79.0, simulated: 0 }); // other mode — ignored

    expect(pm.getCheapestOpenLotCost()).toBeCloseTo(82.31, 9);
  });
});

describe('PositionManager.reduceLots lot selection', () => {
  it('default (cheapest-first) consumes the lowest-cost lots — historical behavior', () => {
    const pm = new PositionManager(true);
    const cheap = seedLot({ qty: 1, cost: 100 });
    const dear = seedLot({ qty: 1, cost: 102 });
    const sellFill = seedSellFill(1.5, 105);

    const realizations = pm.reduceLots(sellFill, 105);

    expect(realizations.map((r) => r.lot_id)).toEqual([cheap, dear]);
    expect(realizations[0]!.qty_sold).toBeCloseTo(1.0, 9);
    expect(realizations[1]!.qty_sold).toBeCloseTo(0.5, 9);
    expect(getLot(cheap).status).toBe('CLOSED');
    expect(getLot(dear).status).toBe('PARTIAL');
    expect(getLot(dear).qty_remaining).toBeCloseTo(0.5, 9);
  });

  it('closes a lot fully consumed across two fills despite float residue — lot 2071 phantom regression', () => {
    // The incident numbers: 0.607665693 - 0.565172623 - 0.04249307 leaves
    // ~3.5e-16 in binary. The old exact-zero check kept the lot PARTIAL
    // forever; the epsilon close must mark it CLOSED with exactly 0 left.
    const pm = new PositionManager(true);
    const lot = seedLot({ qty: 0.607665693, cost: 82.2820846659184 });

    const firstSell = seedSellFill(0.565172623, 80.6);
    pm.reduceLots(firstSell, 80.6, { mode: 'highest-cost-first' });
    expect(getLot(lot).status).toBe('PARTIAL');

    const secondSell = seedSellFill(0.04249307, 80.53);
    pm.reduceLots(secondSell, 80.53, { mode: 'highest-cost-first' });

    expect(getLot(lot).status).toBe('CLOSED');
    expect(getLot(lot).qty_remaining).toBe(0);
  });

  it('closeResidualLots heals stranded phantom lots and leaves real inventory alone', () => {
    const pm = new PositionManager(true);
    const phantom = seedLot({ qty: 0.6, cost: 82.28, status: 'PARTIAL', qtyRemaining: 3.5e-16 });
    const real = seedLot({ qty: 0.61, cost: 81.71 });
    const liveModePhantom = seedLot({
      qty: 0.5,
      cost: 80,
      status: 'PARTIAL',
      qtyRemaining: 1e-12,
      simulated: 0,
    });

    const healed = pm.closeResidualLots();

    expect(healed).toBe(1);
    expect(getLot(phantom).status).toBe('CLOSED');
    expect(getLot(phantom).qty_remaining).toBe(0);
    expect(getLot(real).status).toBe('OPEN');
    expect(getLot(real).qty_remaining).toBeCloseTo(0.61, 9);
    // Other mode untouched (a sim-mode engine must not edit live lots)
    expect(getLot(liveModePhantom).status).toBe('PARTIAL');

    const events = db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE event_type = 'LOT_RESIDUE_CLOSED'")
      .get() as { n: number };
    expect(events.n).toBe(1);
    // Idempotent: a second pass finds nothing
    expect(pm.closeResidualLots()).toBe(0);
  });

  it('highest-cost-first consumes the deepest-loss (breaching) lot, leaving shallow lots open — 2026-07-04 stop-loss regression', () => {
    // Reproduces the incident book: the 82.28 lot breaches the -2% stop at
    // price 80.55; the shallower lots must NOT be consumed. The old default
    // (cheapest-first) sold the 80.90 lot instead, left the breaching lot
    // open, and re-triggered the stop every loop until the whole book was
    // liquidated at a loss.
    const pm = new PositionManager(true);
    const shallow = seedLot({ qty: 0.61, cost: 80.9 });
    const middle = seedLot({ qty: 0.61, cost: 82.0 });
    const breaching = seedLot({ qty: 0.61, cost: 82.28 }); // -2.1% at 80.55
    const sellFill = seedSellFill(0.61, 80.55); // one lot's worth

    const realizations = pm.reduceLots(sellFill, 80.55, { mode: 'highest-cost-first' });

    // Exactly the breaching lot is consumed, nothing else
    expect(realizations.map((r) => r.lot_id)).toEqual([breaching]);
    expect(getLot(breaching).status).toBe('CLOSED');
    expect(getLot(middle).status).toBe('OPEN');
    expect(getLot(middle).qty_remaining).toBeCloseTo(0.61, 9);
    expect(getLot(shallow).status).toBe('OPEN');
    expect(getLot(shallow).qty_remaining).toBeCloseTo(0.61, 9);
  });

  it('explicit-ids consumes the sized lot even when the executed price is a hair below its gate threshold — ghost-lot regression (fill 2630)', () => {
    // The incident numbers: lot cost 77.941, gate threshold ~78.077. Sized at
    // mid 78.08 (clears), executed at bid 78.0735 (does not). The old
    // sellable re-filter consumed NOTHING, settling the sell against the
    // wallet and leaving a ghost lot; explicit ids must consume the lot.
    const pm = new PositionManager(true);
    const lot = seedLot({ qty: 0.641511, cost: 77.941 });
    const sellFill = seedSellFill(0.641511, 78.0735);

    const realizations = pm.reduceLots(sellFill, 78.0735, {
      mode: 'explicit-ids',
      lotIds: [lot],
    });

    expect(realizations.map((r) => r.lot_id)).toEqual([lot]);
    expect(getLot(lot).status).toBe('CLOSED');
    expect(getLot(lot).qty_remaining).toBe(0);
  });

  it('explicit-ids respects the given order and skips closed/unknown ids', () => {
    const pm = new PositionManager(true);
    const a = seedLot({ qty: 0.5, cost: 100 });
    const b = seedLot({ qty: 0.5, cost: 102 });
    const closed = seedLot({ qty: 0.5, cost: 101, status: 'CLOSED', qtyRemaining: 0 });
    const sellFill = seedSellFill(0.75, 105);

    const realizations = pm.reduceLots(sellFill, 105, {
      mode: 'explicit-ids',
      lotIds: [b, closed, 99999, a],
    });

    // b fully, then a partially; closed/unknown ids ignored
    expect(realizations.map((r) => r.lot_id)).toEqual([b, a]);
    expect(getLot(b).status).toBe('CLOSED');
    expect(getLot(a).status).toBe('PARTIAL');
    expect(getLot(a).qty_remaining).toBeCloseTo(0.25, 9);
  });

  it('sellable-highest-cost-first consumes ONLY profit-gate-passing lots, priciest first', () => {
    const pm = new PositionManager(true);
    const cheap = seedLot({ qty: 1, cost: 100 });
    const mid = seedLot({ qty: 1, cost: 102 });
    const underwater = seedLot({ qty: 1, cost: 104 }); // 104 * 1.002 > 103 — not sellable
    const sellFill = seedSellFill(1.5, 103);

    const realizations = pm.reduceLots(sellFill, 103, {
      mode: 'sellable-highest-cost-first',
      minExitProfitPct: 0.15,
      feeAllowancePct: 0.05,
    });

    // Most expensive PROFITABLE lot first: 102 fully, then 100 partially
    expect(realizations.map((r) => r.lot_id)).toEqual([mid, cheap]);
    for (const r of realizations) {
      expect(r.realized_pnl).toBeGreaterThan(0);
    }
    expect(getLot(mid).status).toBe('CLOSED');
    expect(getLot(cheap).status).toBe('PARTIAL');
    expect(getLot(cheap).qty_remaining).toBeCloseTo(0.5, 9);
    // The underwater lot is untouched — never realized at a loss
    expect(getLot(underwater).status).toBe('OPEN');
    expect(getLot(underwater).qty_remaining).toBeCloseTo(1.0, 9);
  });

  it('sellable-highest-cost-first never dips into unprofitable lots on oversell', () => {
    const pm = new PositionManager(true);
    const profitable = seedLot({ qty: 1, cost: 100 });
    const underwater = seedLot({ qty: 1, cost: 104 });
    const sellFill = seedSellFill(1.5, 103); // 0.5 SOL more than is sellable

    const realizations = pm.reduceLots(sellFill, 103, {
      mode: 'sellable-highest-cost-first',
      minExitProfitPct: 0.15,
      feeAllowancePct: 0.05,
    });

    expect(realizations.map((r) => r.lot_id)).toEqual([profitable]);
    expect(realizations[0]!.qty_sold).toBeCloseTo(1.0, 9);
    expect(getLot(underwater).qty_remaining).toBeCloseTo(1.0, 9);

    // The unmatched remainder is recorded loudly, exactly like an oversell
    const events = db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE event_type = 'OVERSOLD_POSITION'")
      .get() as { n: number };
    expect(events.n).toBe(1);
  });
});

describe('dust lot handling', () => {
  it('dust lots do not anchor entry gates or trigger stop-loss, but stay sellable', () => {
    const pm = new PositionManager(true);
    seedLot({ qty: 0.0015, cost: 82.06 }); // dust remainder from a capped sell
    seedLot({ qty: 1.2, cost: 83.0 });     // real lot

    // Entry gates ignore dust: cheapest cost comes from the real lot,
    // and the tradable count excludes the dust lot entirely.
    expect(pm.getCheapestOpenLotCost()).toBeCloseTo(83.0, 6);
    expect(pm.getTradableLotCount()).toBe(1);

    // Stop-loss ignores dust even when it is deeply underwater
    const stopLots = pm.getStopLossLots(80.0, 2.0);
    expect(stopLots.map((l) => l.avg_cost_per_base)).toEqual([83.0]);

    // Profitable exits still sweep dust along
    const sellable = pm.getSellableLots(83.5, 0.15, 0.05);
    expect(sellable.some((l) => l.qty_remaining < 0.01)).toBe(true);
  });

  it('a book holding only dust reports flat to the entry gates', () => {
    const pm = new PositionManager(true);
    seedLot({ qty: 0.002, cost: 82.0 });

    expect(pm.getCheapestOpenLotCost()).toBeNull();
    expect(pm.getTradableLotCount()).toBe(0);
  });
});

describe('computeLotThresholds pins the lot-selection gates', () => {
  // The dashboard displays computeLotThresholds output as each lot's gate
  // prices, so the helper's boundary semantics must match the selection
  // queries exactly: sellable iff price >= sellTargetPrice (inclusive),
  // stop-loss eligible iff price <= stopLossPrice (inclusive).

  it('a lot exactly AT its sell target is sellable; a cent below is not', () => {
    const pm = new PositionManager(true);
    const minExitProfitPct = 0.15;
    const feeAllowancePct = 0.036;
    // Deliberately non-round cost so the target is not exactly representable
    const cost = 153.2789;
    const lotId = seedLot({ qty: 1, cost });

    const { sellTargetPrice } = computeLotThresholds({
      avgCostPerBase: cost,
      minExitProfitPct,
      feeAllowancePct,
      stopLossPct: 2.0,
    });

    const atTarget = pm.getSellableLots(sellTargetPrice, minExitProfitPct, feeAllowancePct);
    expect(atTarget.map((l) => l.id)).toEqual([lotId]);

    const centBelow = pm.getSellableLots(
      sellTargetPrice - 0.01,
      minExitProfitPct,
      feeAllowancePct
    );
    expect(centBelow).toEqual([]);
  });

  it('the sell target splits sellable from unsellable across many costs', () => {
    const pm = new PositionManager(true);
    const minExitProfitPct = 0.15;
    const feeAllowancePct = 0.045;
    const costs = [83.17, 100, 119.99, 153.2789, 250.5];

    for (const cost of costs) {
      seedLot({ qty: 1, cost });
      const { sellTargetPrice } = computeLotThresholds({
        avgCostPerBase: cost,
        minExitProfitPct,
        feeAllowancePct,
        stopLossPct: 2.0,
      });

      const at = pm.getSellableLots(sellTargetPrice, minExitProfitPct, feeAllowancePct);
      expect(at.map((l) => l.avg_cost_per_base)).toContain(cost);

      const below = pm.getSellableLots(sellTargetPrice - 0.01, minExitProfitPct, feeAllowancePct);
      expect(below.map((l) => l.avg_cost_per_base)).not.toContain(cost);
    }
  });

  it('a lot exactly AT its stop-loss floor is cut-eligible; a cent above is not', () => {
    const pm = new PositionManager(true);
    const stopLossPct = 2.0;
    const cost = 153.2789;
    const lotId = seedLot({ qty: 1, cost });

    const { stopLossPrice } = computeLotThresholds({
      avgCostPerBase: cost,
      minExitProfitPct: 0.15,
      feeAllowancePct: 0.036,
      stopLossPct,
    });

    const atFloor = pm.getStopLossLots(stopLossPrice, stopLossPct);
    expect(atFloor.map((l) => l.id)).toEqual([lotId]);

    const centAbove = pm.getStopLossLots(stopLossPrice + 0.01, stopLossPct);
    expect(centAbove).toEqual([]);
  });

  it('an Infinity fee allowance (failed-closed price) makes nothing sellable', () => {
    const pm = new PositionManager(true);
    seedLot({ qty: 1, cost: 100 });

    expect(pm.getSellableLots(1_000_000, 0.15, Infinity)).toEqual([]);
  });
});
