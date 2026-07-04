/**
 * Trader simulation-path cost model tests: execution price must include
 * HALF the spread per side (mid sits in the middle of the bid/ask gap) plus
 * slippage, the per-transaction fee must be deducted from the simulated SOL
 * balance and recorded on the fill as feeUsd, and any trade that would drive
 * a simulated balance negative must be rejected before mutating anything.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type Database from 'better-sqlite3';
import { createTestDb } from './test-db.js';
import { Trader } from '../../src/execution/trader.js';
import { PositionManager } from '../../src/execution/position-manager.js';
import type { ExecutionConfig, SimulationConfig } from '../../src/types/config.js';

const dbHolder = vi.hoisted(() => ({ db: null as any }));

vi.mock('../../src/lib/database.js', () => ({
  getDatabase: () => {
    if (!dbHolder.db) throw new Error('Test database not initialized');
    return dbHolder.db;
  },
}));

const MID_PRICE = 150;
const SPREAD_PCT = 0.1; // percent → 0.001 fraction → 0.0005 half-spread per side
const SLIPPAGE_BPS = 50; // → 0.005 fraction
const PRIORITY_FEE_LAMPORTS = 100_000;
const FEE_LAMPORTS = PRIORITY_FEE_LAMPORTS + 5000;
const FEE_SOL = FEE_LAMPORTS / 1e9; // 0.000105
const INITIAL_SOL = 10;
const INITIAL_USDC = 10_000;

const executionConfig: ExecutionConfig = {
  loop_interval_seconds: 30,
  min_trade_usdc: 10,
  max_trade_usdc: 1000,
  max_slippage_bps: 50,
  priority_fee_lamports: PRIORITY_FEE_LAMPORTS,
  confirmation: { commitment: 'confirmed', timeout_seconds: 30, max_retries: 3 },
  cooldown_seconds: 60,
  max_orders_per_loop: 1,
  max_trades_per_hour: 12,
};

function simConfig(overrides: Partial<SimulationConfig> = {}): SimulationConfig {
  return {
    enabled: true,
    initial_sol_balance: INITIAL_SOL,
    initial_usdc_balance: INITIAL_USDC,
    use_real_slippage: false,
    slippage_bps_override: SLIPPAGE_BPS,
    simulate_transaction_failures: false,
    failure_rate_pct: 0,
    trade_delay_ms: 0,
    ...overrides,
  };
}

function makeTrader(config: SimulationConfig): Trader {
  return new Trader(
    {} as any, // JupiterClient — never touched in simulation mode
    {} as any, // SolanaClient — never touched in simulation mode
    new PositionManager(true),
    executionConfig,
    undefined,
    undefined,
    true,
    config
  );
}

function getSimWallet(db: Database.Database): { sol_balance: number; usdc_balance: number } {
  return db
    .prepare('SELECT sol_balance, usdc_balance FROM simulated_wallet WHERE id = 1')
    .get() as { sol_balance: number; usdc_balance: number };
}

describe('Trader simulation path — honest cost model', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = createTestDb();
    dbHolder.db = db;

    db.prepare(
      'UPDATE simulated_wallet SET sol_balance = ?, usdc_balance = ?, last_updated = ? WHERE id = 1'
    ).run(INITIAL_SOL, INITIAL_USDC, Date.now());

    db.prepare(
      `INSERT INTO quotes (timestamp, buy_price, sell_price, mid_price, spread_pct)
       VALUES (?, ?, ?, ?, ?)`
    ).run(Date.now(), MID_PRICE * 1.001, MID_PRICE * 0.999, MID_PRICE, SPREAD_PCT);
  });

  afterEach(() => {
    dbHolder.db = null;
    db.close();
  });

  it('BUY: price includes half-spread + slippage and fee is deducted from SOL balance', async () => {
    const trader = makeTrader(simConfig());
    const result = await trader.executeTrade({ side: 'BUY', notionalUsdc: 100 });

    expect(result.success).toBe(true);
    expect(result.error).toBeNull();

    // Execution price = mid * (1 + spread/2) * (1 + slippage)
    const expectedPrice = MID_PRICE * 1.0005 * 1.005; // 150.8288...
    expect(result.executedPrice).toBeCloseTo(expectedPrice, 4);
    expect(result.executedPrice).toBeGreaterThan(MID_PRICE);

    const expectedQty = 100 / expectedPrice;
    expect(result.executedQty).toBeCloseTo(expectedQty, 8);

    // feeUsd = (priority + 5000 lamports) in SOL * execution price
    const expectedFeeUsd = FEE_SOL * result.executedPrice;
    expect(result.feeUsd).toBeCloseTo(expectedFeeUsd, 8);

    // Simulated wallet: SOL += qty - feeSol, USDC -= notional
    const wallet = getSimWallet(db);
    expect(wallet.sol_balance).toBeCloseTo(INITIAL_SOL + result.executedQty - FEE_SOL, 9);
    expect(wallet.usdc_balance).toBeCloseTo(INITIAL_USDC - 100, 6);

    // Fill records feeUsd + lamport fee breakdown and is flagged simulated
    const fill = db.prepare('SELECT * FROM fills WHERE id = ?').get(result.fillId) as any;
    expect(fill.side).toBe('BUY');
    expect(fill.simulated).toBe(1);
    expect(fill.fee).toBeCloseTo(expectedFeeUsd, 8);
    expect(fill.fee_lamports).toBe(FEE_LAMPORTS);
    expect(fill.tip_lamports).toBe(0);
    expect(fill.base_qty).toBeCloseTo(expectedQty, 8);
    expect(fill.price).toBeCloseTo(expectedPrice, 4);

    // Lot was created
    const lots = db.prepare("SELECT * FROM lots WHERE status IN ('OPEN','PARTIAL')").all();
    expect(lots).toHaveLength(1);
  });

  it('SELL: price includes half-spread + slippage (worse than mid) and fee is deducted', async () => {
    const trader = makeTrader(simConfig());
    const result = await trader.executeTrade({ side: 'SELL', notionalUsdc: 100 });

    expect(result.success).toBe(true);

    // Execution price = mid * (1 - spread/2) * (1 - slippage)
    const expectedPrice = MID_PRICE * 0.9995 * 0.995; // 149.1754...
    expect(result.executedPrice).toBeCloseTo(expectedPrice, 4);
    expect(result.executedPrice).toBeLessThan(MID_PRICE);

    // SOL sold is sized from mid price
    const expectedQty = 100 / MID_PRICE;
    expect(result.executedQty).toBeCloseTo(expectedQty, 8);

    const expectedFeeUsd = FEE_SOL * result.executedPrice;
    expect(result.feeUsd).toBeCloseTo(expectedFeeUsd, 8);

    // Simulated wallet: SOL -= qty + feeSol, USDC += proceeds
    const expectedProceeds = expectedQty * expectedPrice;
    const wallet = getSimWallet(db);
    expect(wallet.sol_balance).toBeCloseTo(INITIAL_SOL - result.executedQty - FEE_SOL, 9);
    expect(wallet.usdc_balance).toBeCloseTo(INITIAL_USDC + expectedProceeds, 4);

    const fill = db.prepare('SELECT * FROM fills WHERE id = ?').get(result.fillId) as any;
    expect(fill.side).toBe('SELL');
    expect(fill.simulated).toBe(1);
    expect(fill.fee).toBeCloseTo(expectedFeeUsd, 8);
    expect(fill.fee_lamports).toBe(FEE_LAMPORTS);
    expect(fill.tip_lamports).toBe(0);
  });

  it('uses half the spread only when no slippage override is configured', async () => {
    const trader = makeTrader(simConfig({ slippage_bps_override: null }));
    const result = await trader.executeTrade({ side: 'BUY', notionalUsdc: 100 });

    expect(result.success).toBe(true);
    expect(result.executedPrice).toBeCloseTo(MID_PRICE * 1.0005, 4);
  });

  it('round trip is net-negative when the price does not move (costs are real)', async () => {
    const trader = makeTrader(simConfig());

    const buy = await trader.executeTrade({ side: 'BUY', notionalUsdc: 100 });
    expect(buy.success).toBe(true);

    const sell = await trader.executeTrade({ side: 'SELL', notionalUsdc: 100 });
    expect(sell.success).toBe(true);

    // Flat market + spread + slippage + fees ⇒ SELL must realize a loss.
    const realizations = db.prepare('SELECT * FROM realizations').all() as any[];
    expect(realizations.length).toBeGreaterThan(0);
    const totalPnl = realizations.reduce((sum, r) => sum + r.realized_pnl, 0);
    expect(totalPnl).toBeLessThan(0);
  });

  it('rejects a SELL that would drive the simulated SOL balance negative', async () => {
    // 0.11 SOL cannot cover a $100 notional SELL (~0.667 SOL at mid 150).
    db.prepare('UPDATE simulated_wallet SET sol_balance = ? WHERE id = 1').run(0.11);

    const trader = makeTrader(simConfig());
    const result = await trader.executeTrade({ side: 'SELL', notionalUsdc: 100 });

    expect(result.success).toBe(false);
    expect(result.fillId).toBeNull();
    expect(result.error).toMatch(/Insufficient simulated SOL balance/);

    // Nothing was mutated: no fill, no lots, wallet untouched.
    expect(db.prepare('SELECT COUNT(*) AS n FROM fills').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM lots').get()).toEqual({ n: 0 });
    const wallet = getSimWallet(db);
    expect(wallet.sol_balance).toBeCloseTo(0.11, 9);
    expect(wallet.usdc_balance).toBeCloseTo(INITIAL_USDC, 6);
  });

  it('rejects a BUY that would drive the simulated USDC balance negative', async () => {
    db.prepare('UPDATE simulated_wallet SET usdc_balance = ? WHERE id = 1').run(50);

    const trader = makeTrader(simConfig());
    const result = await trader.executeTrade({ side: 'BUY', notionalUsdc: 100 });

    expect(result.success).toBe(false);
    expect(result.fillId).toBeNull();
    expect(result.error).toMatch(/Insufficient simulated USDC balance/);

    expect(db.prepare('SELECT COUNT(*) AS n FROM fills').get()).toEqual({ n: 0 });
    const wallet = getSimWallet(db);
    expect(wallet.sol_balance).toBeCloseTo(INITIAL_SOL, 9);
    expect(wallet.usdc_balance).toBeCloseTo(50, 6);
  });

  it('rejects trades outside min/max notional', async () => {
    const trader = makeTrader(simConfig());

    const tooSmall = await trader.executeTrade({ side: 'BUY', notionalUsdc: 1 });
    expect(tooSmall.success).toBe(false);
    expect(tooSmall.error).toMatch(/below minimum/);

    const tooBig = await trader.executeTrade({ side: 'BUY', notionalUsdc: 100_000 });
    expect(tooBig.success).toBe(false);
    expect(tooBig.error).toMatch(/exceeds maximum/);

    expect(db.prepare('SELECT COUNT(*) AS n FROM fills').get()).toEqual({ n: 0 });
  });
});
