/**
 * Open-lots threshold-field tests: GET /api/positions/lots must carry the
 * additive per-lot gate fields (sell_target_price, stop_loss_price,
 * sellable_now, pct_to_target), computed server-side from live config via
 * the SAME shared helper the engine's profit gate uses — and degrade to
 * nulls (never 500) when no quote or no config is available.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import { createTestDb } from '../execution/test-db.js';
import {
  BASE_TX_FEE_LAMPORTS,
  computeLotThresholds,
  estimateFeeAllowancePct,
} from '../../src/algorithm/edge-gate.js';

const dbHolder = vi.hoisted(() => ({ db: null as any }));
const modeHolder = vi.hoisted(() => ({ simMode: false }));
const configHolder = vi.hoisted(() => ({
  config: null as any,
}));

vi.mock('../../src/lib/database.js', () => ({
  getDatabase: () => {
    if (!dbHolder.db) throw new Error('Test database not initialized');
    return dbHolder.db;
  },
}));

vi.mock('../../src/lib/state-manager.js', () => ({
  getSimulationMode: () => modeHolder.simMode,
}));

vi.mock('../../src/lib/config-loader.js', () => ({
  loadConfig: () => {
    if (!configHolder.config) throw new Error('config unavailable (test)');
    return configHolder.config;
  },
}));

import { createPositionsRouter } from '../../src/api/routes/positions.js';

let server: Server;
let baseUrl: string;

const MIN_EXIT_PROFIT_PCT = 0.15;
const STOP_LOSS_PCT = 2.0;
const PRIORITY_FEE_LAMPORTS = 10_000;
const MIN_TRADE_USDC = 10;
const QUOTE_MID = 120;

function freshConfig(): any {
  return {
    risk: {
      min_exit_profit_pct: MIN_EXIT_PROFIT_PCT,
      stop_loss_pct: STOP_LOSS_PCT,
    },
    execution: {
      priority_fee_lamports: PRIORITY_FEE_LAMPORTS,
      min_trade_usdc: MIN_TRADE_USDC,
    },
    jito: {
      enabled: false,
      tip_lamports_min: 100_000,
    },
  };
}

async function get(path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${path}`);
  return { status: res.status, body: await res.json() };
}

/** Seed a BUY fill + open lot at the given cost; returns the lot id. */
let fillCounter = 0;
function seedLot(cost: number, qty: number = 1, simulated: number = 0): number {
  fillCounter += 1;
  const fill = dbHolder.db
    .prepare(
      `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, confirmed_at, simulated)
       VALUES (?, ?, 'BUY', ?, ?, ?, 0, 0, ?, ?)`
    )
    .run(`SIG_LOT_${fillCounter}`, 1000 + fillCounter, qty, qty * cost, cost, 1000, simulated);

  const lot = dbHolder.db
    .prepare(
      `INSERT INTO lots (opened_fill_id, opened_at, cost_basis, qty_original, qty_remaining, avg_cost_per_base, status)
       VALUES (?, ?, ?, ?, ?, ?, 'OPEN')`
    )
    .run(fill.lastInsertRowid, 1000 + fillCounter, qty * cost, qty, qty, cost);

  return lot.lastInsertRowid as number;
}

function seedQuote(mid: number): void {
  dbHolder.db
    .prepare(
      `INSERT INTO quotes (timestamp, buy_price, sell_price, mid_price, spread_pct)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(5000, mid + 0.1, mid - 0.1, mid, 0.17);
}

/** The fee allowance the runner's gate would apply at the given price. */
function expectedFeeAllowancePct(price: number, tipLamports: number = 0): number {
  return estimateFeeAllowancePct({
    price,
    feeLamportsPerTx: PRIORITY_FEE_LAMPORTS + BASE_TX_FEE_LAMPORTS,
    tipLamports,
    minTradeUsdc: MIN_TRADE_USDC,
  });
}

beforeEach(async () => {
  dbHolder.db = createTestDb();
  modeHolder.simMode = false;
  configHolder.config = freshConfig();
  fillCounter = 0;

  const app = express();
  app.use('/api/positions', createPositionsRouter());
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve, reject) =>
    server.close((err) => (err ? reject(err) : resolve()))
  );
  dbHolder.db?.close();
  dbHolder.db = null;
});

describe('GET /api/positions/lots threshold fields', () => {
  it('adds sell_target_price / stop_loss_price / sellable_now / pct_to_target per lot', async () => {
    seedQuote(QUOTE_MID);
    seedLot(90); // deep in profit — sellable at 120
    seedLot(130); // above the market — not sellable at 120

    const { status, body } = await get('/api/positions/lots');
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(2);

    const feeAllowancePct = expectedFeeAllowancePct(QUOTE_MID);
    // Hand check: (15000 lamports / 1e9) * $120 = $0.0018/tx; 2 tx over $10 = 0.036%
    expect(feeAllowancePct).toBeCloseTo(0.036, 12);

    const byCost = new Map<number, any>(body.data.map((l: any) => [l.avgCostPerBase, l]));

    const winner = byCost.get(90);
    const loser = byCost.get(130);
    expect(winner).toBeDefined();
    expect(loser).toBeDefined();

    // The route must emit EXACTLY the shared helper's numbers (same code path
    // as the engine's profit gate), not a reimplementation.
    const winnerThresholds = computeLotThresholds({
      avgCostPerBase: 90,
      minExitProfitPct: MIN_EXIT_PROFIT_PCT,
      feeAllowancePct,
      stopLossPct: STOP_LOSS_PCT,
    });
    expect(winner.sell_target_price).toBe(winnerThresholds.sellTargetPrice);
    expect(winner.stop_loss_price).toBe(winnerThresholds.stopLossPrice);
    // Hand check: 90 * (1 + (0.15 + 0.036) / 100) = 90.1674; 90 * 0.98 = 88.2
    expect(winner.sell_target_price).toBeCloseTo(90.1674, 8);
    expect(winner.stop_loss_price).toBeCloseTo(88.2, 10);
    expect(winner.sellable_now).toBe(true);
    // 120 is above the target: signed distance is negative
    expect(winner.pct_to_target).toBeCloseTo(
      ((winnerThresholds.sellTargetPrice - QUOTE_MID) / QUOTE_MID) * 100,
      12
    );
    expect(winner.pct_to_target).toBeLessThan(0);

    const loserThresholds = computeLotThresholds({
      avgCostPerBase: 130,
      minExitProfitPct: MIN_EXIT_PROFIT_PCT,
      feeAllowancePct,
      stopLossPct: STOP_LOSS_PCT,
    });
    expect(loser.sell_target_price).toBe(loserThresholds.sellTargetPrice);
    // Hand check: 130 * 1.00186 = 130.2418; 130 * 0.98 = 127.4
    expect(loser.sell_target_price).toBeCloseTo(130.2418, 8);
    expect(loser.stop_loss_price).toBeCloseTo(127.4, 10);
    expect(loser.sellable_now).toBe(false);
    expect(loser.pct_to_target).toBeGreaterThan(0);
  });

  it('keeps the existing fields intact (additive change only)', async () => {
    seedQuote(QUOTE_MID);
    seedLot(90);

    const { body } = await get('/api/positions/lots');
    const lot = body.data[0];

    expect(lot.avgCostPerBase).toBe(90);
    expect(lot.qtyRemaining).toBe(1);
    expect(lot.currentPrice).toBe(QUOTE_MID);
    expect(lot.unrealizedPnl).toBeCloseTo(30, 10);
    expect(lot.unrealizedPnlPct).toBeCloseTo((30 / 90) * 100, 10);
  });

  it('includes the JITO tip in the fee allowance only in live mode with JITO enabled', async () => {
    configHolder.config.jito.enabled = true;
    seedQuote(QUOTE_MID);
    seedLot(90);

    const live = await get('/api/positions/lots');
    const liveTarget = live.body.data[0].sell_target_price;
    expect(liveTarget).toBe(
      computeLotThresholds({
        avgCostPerBase: 90,
        minExitProfitPct: MIN_EXIT_PROFIT_PCT,
        feeAllowancePct: expectedFeeAllowancePct(QUOTE_MID, 100_000),
        stopLossPct: STOP_LOSS_PCT,
      }).sellTargetPrice
    );

    // Simulation mode never pays tips — target drops back to the tipless one.
    // (Lots are re-scoped by mode, so seed a simulated lot at the same cost.)
    modeHolder.simMode = true;
    seedLot(90, 1, 1);
    const sim = await get('/api/positions/lots');
    const simTarget = sim.body.data[0].sell_target_price;
    expect(simTarget).toBe(
      computeLotThresholds({
        avgCostPerBase: 90,
        minExitProfitPct: MIN_EXIT_PROFIT_PCT,
        feeAllowancePct: expectedFeeAllowancePct(QUOTE_MID, 0),
        stopLossPct: STOP_LOSS_PCT,
      }).sellTargetPrice
    );
    expect(simTarget).toBeLessThan(liveTarget);
  });

  it('nulls the price-dependent fields when no quote exists (stop loss still known)', async () => {
    seedLot(90); // no quote seeded — currentPrice falls back to 0

    const { status, body } = await get('/api/positions/lots');
    expect(status).toBe(200);

    const lot = body.data[0];
    expect(lot.sell_target_price).toBeNull();
    expect(lot.sellable_now).toBeNull();
    expect(lot.pct_to_target).toBeNull();
    // The stop-loss floor is price-independent
    expect(lot.stop_loss_price).toBeCloseTo(88.2, 10);
  });

  it('nulls all threshold fields (still 200) when config cannot be loaded', async () => {
    configHolder.config = null;
    seedQuote(QUOTE_MID);
    seedLot(90);

    const { status, body } = await get('/api/positions/lots');
    expect(status).toBe(200);
    expect(body.success).toBe(true);

    const lot = body.data[0];
    expect(lot.sell_target_price).toBeNull();
    expect(lot.stop_loss_price).toBeNull();
    expect(lot.sellable_now).toBeNull();
    expect(lot.pct_to_target).toBeNull();
    // Existing behavior untouched
    expect(lot.unrealizedPnl).toBeCloseTo(30, 10);
  });

  it('computes sellable_now as currentPrice >= sell_target_price (inclusive, boundary-safe)', async () => {
    seedQuote(QUOTE_MID);
    const feeAllowancePct = expectedFeeAllowancePct(QUOTE_MID);
    const pctFactor = 1 + (MIN_EXIT_PROFIT_PCT + feeAllowancePct) / 100;
    // A cost whose sell target lands within one ulp of the quote — the route
    // must resolve the boundary with the exact inclusive comparison the
    // engine's profit gate (getSellableLots) applies, whichever side the
    // float round-trip lands on.
    const boundaryCost = QUOTE_MID / pctFactor;
    seedLot(boundaryCost);

    const { body } = await get('/api/positions/lots');
    const lot = body.data[0];

    const expected = computeLotThresholds({
      avgCostPerBase: boundaryCost,
      minExitProfitPct: MIN_EXIT_PROFIT_PCT,
      feeAllowancePct,
      stopLossPct: STOP_LOSS_PCT,
    });
    expect(lot.sell_target_price).toBe(expected.sellTargetPrice);
    expect(lot.sellable_now).toBe(QUOTE_MID >= expected.sellTargetPrice);
    expect(lot.pct_to_target).toBe(
      ((expected.sellTargetPrice - QUOTE_MID) / QUOTE_MID) * 100
    );
  });
});
