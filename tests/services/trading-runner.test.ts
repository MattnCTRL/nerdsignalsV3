/**
 * Trading Runner Service Tests
 * Focused on the new safe-loop logic:
 *  - status gate (state paused / instance paused)
 *  - market-data staleness gate (degraded health)
 *  - pending-transaction gate (live mode)
 *  - cooldown between executed trades
 *  - circuit breaker math (hourly realized loss net of fees)
 *  - at-most-one-order execution with notional clamping
 *  - flatten mode (bypass algorithm, clear when flat)
 *  - reconciliation halt (sim: lots vs simulated wallet)
 *
 * Uses a REAL in-memory better-sqlite3 database (real schema) and the REAL
 * state-manager (temp state file). Trader / Solana / Jupiter / algorithm are
 * mocked.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';

// ─── Shared mutable test state (hoisted so mock factories can reference it) ──

const h = vi.hoisted(() => ({
  db: null as any,
  config: null as any,
  statePath: '',
  executeTradeCalls: [] as Array<{
    side: 'BUY' | 'SELL';
    notionalUsdc: number;
    bypassMinSize?: boolean;
    lotSelection?: { mode: string; minExitProfitPct?: number; feeAllowancePct?: number };
  }>,
  algoCalls: [] as Array<{ inputs: any; costContext: any }>,
  makeAlgoOutput: null as null | ((inputs: any) => any),
  fillCounter: 0,
  simulatedFlag: 1,
  unresolvedPending: 0,
  resolveCalls: 0,
  walletSol: 10,
  walletUsdc: 10_000,
  walletLoadError: false,
  tradeFailure: false,
  tradeGate: null as null | Promise<void>,
  feeLamportsSinceBaseline: 0,
  feeCalls: [] as number[],
  traderCtorCount: 0,
}));

// ─── Module mocks ────────────────────────────────────────────────────────────

vi.mock('../../src/lib/logger.js', () => {
  const noop = () => {};
  const mkLogger = (): any => ({
    trace: noop,
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
    child: () => mkLogger(),
  });
  return {
    getLogger: () => mkLogger(),
    createLogger: () => mkLogger(),
    initializeLogger: () => mkLogger(),
    logger: mkLogger(),
  };
});

vi.mock('../../src/lib/config-loader.js', () => ({
  loadConfig: () => h.config,
}));

vi.mock('../../src/lib/database.js', () => ({
  initializeDatabase: () => h.db,
  getDatabase: () => {
    if (!h.db) throw new Error('Test database not initialized');
    return h.db;
  },
}));

vi.mock('../../src/execution/jupiter-client.js', () => ({
  JupiterClient: class MockJupiterClient {},
}));

vi.mock('../../src/execution/solana-client.js', () => ({
  SolanaClient: class MockSolanaClient {
    loadWallet(): void {
      if (h.walletLoadError) {
        throw new Error('Failed to load wallet keypair (test)');
      }
    }
    getWallet(): object {
      return {};
    }
    getConnection(): object {
      return {};
    }
    getWalletPublicKey(): { toBase58: () => string } {
      return { toBase58: () => 'TEST_PUBKEY' };
    }
    async getSOLBalance(): Promise<number> {
      return h.walletSol;
    }
    async getTokenBalance(): Promise<number> {
      return h.walletUsdc;
    }
  },
}));

vi.mock('../../src/execution/jito-client.js', () => ({
  JITOClient: class MockJITOClient {
    isEnabled(): boolean {
      return false;
    }
  },
}));

vi.mock('../../src/execution/trader.js', () => ({
  Trader: class MockTrader {
    /** Real PositionManager handed over by the runner (position-manager is NOT mocked) */
    private positionManager: any;

    constructor(...args: any[]) {
      h.traderCtorCount += 1;
      this.positionManager = args[2];
    }

    async executeTrade(req: {
      side: 'BUY' | 'SELL';
      notionalUsdc: number;
      bypassMinSize?: boolean;
      lotSelection?: any;
    }) {
      if (h.tradeGate) {
        await h.tradeGate;
      }
      h.executeTradeCalls.push({ ...req });

      if (h.tradeFailure) {
        return {
          success: false,
          signature: null,
          fillId: null,
          executedQty: 0,
          executedPrice: 0,
          error: 'simulated trade failure (test)',
          feeUsd: 0,
        };
      }

      // Mimic the real simulation path: execute at the latest quote mid price.
      const quote = h.db
        .prepare('SELECT mid_price FROM quotes ORDER BY timestamp DESC LIMIT 1')
        .get() as { mid_price: number } | undefined;
      const price = quote?.mid_price ?? 150;
      const qty = req.notionalUsdc / price;
      h.fillCounter += 1;
      const signature = `SIG_TEST_${h.fillCounter}`;
      // Mimic the real trader: record a fill so cooldown / trades-per-hour
      // checks observe executed trades.
      const fill = h.db
        .prepare(
          `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, confirmed_at, simulated)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(signature, Date.now(), req.side, qty, req.notionalUsdc, price, 0, 0, Date.now(), h.simulatedFlag);

      // SELLs run real lot accounting (with the runner-provided lot
      // selection) so tests can observe WHICH lots a sell consumes. BUYs
      // deliberately do NOT create lots — several tests rely on executed
      // buys leaving the book flat.
      if (req.side === 'SELL' && this.positionManager) {
        this.positionManager.reduceLots(fill.lastInsertRowid as number, price, req.lotSelection);
      }

      return {
        success: true,
        signature,
        fillId: fill.lastInsertRowid as number,
        executedQty: qty,
        executedPrice: price,
        error: null,
        feeUsd: 0,
      };
    }

    async resolvePendingTransactions(): Promise<{ unresolved: number }> {
      h.resolveCalls += 1;
      return { unresolved: h.unresolvedPending };
    }

    getLiveFeeLamportsSince(sinceTs: number): number {
      h.feeCalls.push(sinceTs);
      return h.feeLamportsSinceBaseline;
    }
  },
}));

vi.mock('../../src/algorithm/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/algorithm/index.js')>();
  return {
    ...actual,
    executeAlgorithm: (inputs: any, _config: any, costContext?: any) => {
      h.algoCalls.push({ inputs, costContext });
      if (!h.makeAlgoOutput) throw new Error('makeAlgoOutput not set in test');
      return h.makeAlgoOutput(inputs);
    },
  };
});

// Imports AFTER mocks (vi.mock is hoisted above these anyway)
import { TradingRunnerService } from '../../src/services/trading-runner.js';
import { setStatePath, loadState } from '../../src/lib/state-manager.js';

// ─── Fixtures ────────────────────────────────────────────────────────────────

const projectRoot = fileURLToPath(new URL('../..', import.meta.url));
const baseConfig = JSON.parse(readFileSync(join(projectRoot, 'config/config.json'), 'utf-8'));
const schemaSql = readFileSync(join(projectRoot, 'schema/database.sql'), 'utf-8');

function makeTestConfig(): any {
  const config = structuredClone(baseConfig);
  config.simulation.enabled = true;
  config.jito.enabled = false;
  config.strategy.rsi.enabled = false;
  config.strategy.momentum.enabled = false;
  config.services.trading_runner.enabled = true;
  config.services.price_ingestor.interval_seconds = 10; // stale threshold = 30s
  config.services.ema_calculator.interval_seconds = 30; // stale threshold = 90s
  config.services.volatility_tracker.interval_seconds = 60; // stale threshold = 180s
  config.execution.loop_interval_seconds = 20;
  config.execution.min_trade_usdc = 20;
  config.execution.max_trade_usdc = 100;
  config.execution.cooldown_seconds = 60;
  config.execution.max_trades_per_hour = 12;
  config.risk.max_position_sol = 20;
  config.risk.max_exposure_usdc = 5000;
  config.risk.max_open_lots = 8;
  config.risk.min_exit_profit_pct = 0.15;
  config.risk.stop_loss_pct = 2.0;
  config.risk.entry_spacing_pct = 0.25;
  config.risk.circuit_breakers.max_loss_per_hour_usdc = 500;
  config.risk.circuit_breakers.max_loss_per_day_usdc = 2000;
  config.risk.circuit_breakers.min_balance_sol = 0.1;
  config.risk.circuit_breakers.min_balance_usdc = 100;
  config.risk.circuit_breakers.max_mtm_drawdown_usdc = 10_000;
  config.risk.circuit_breakers.max_mtm_flatten_usdc = 10_000;
  // Legacy tests seed no ema_shadow data and hold lots — the regime gate
  // would fail closed and block their BUYs. Gate-specific tests re-enable it.
  config.risk.entry_regime_gate = false;
  config.risk.reconciliation.enabled = true;
  config.risk.reconciliation.interval_loops = 5;
  config.risk.reconciliation.tolerance_sol = 0.02;
  config.risk.reconciliation.halt_on_divergence = true;
  return config;
}

function writeState(overrides: Record<string, unknown> = {}): void {
  const state = {
    version: '3.0.0',
    status: 'running',
    is_paused: false,
    position: { x: 0, x_target: 0, open_lots: 0, total_exposure_usdc: 0 },
    market: {
      last_price: null,
      last_ema: null,
      last_volatility: null,
      last_spread_pct: null,
      last_rsi: null,
      last_momentum: null,
    },
    last_execution: {
      timestamp: null,
      u_adj: null,
      intensity: null,
      rate: null,
      flow: null,
      direction: null,
      orders_executed: 0,
    },
    balances: { sol: null, usdc: null, last_updated: null },
    health: {
      price_ingestor: 'unknown',
      ema_calculator: 'unknown',
      volatility_tracker: 'unknown',
      trading_runner: 'unknown',
      api_server: 'unknown',
    },
    updated_at: Date.now(),
    ...overrides,
  };
  writeFileSync(h.statePath, JSON.stringify(state, null, 2), 'utf-8');
}

function seedMarket(
  opts: {
    quoteTs?: number;
    emaTs?: number;
    volTs?: number;
    price?: number;
    ema?: number;
    vol?: number;
    spread?: number;
  } = {}
): void {
  const ts = opts.quoteTs ?? Date.now();
  const price = opts.price ?? 150;
  h.db
    .prepare(
      'INSERT INTO quotes (timestamp, buy_price, sell_price, mid_price, spread_pct) VALUES (?, ?, ?, ?, ?)'
    )
    .run(ts, price + 0.05, price - 0.05, price, opts.spread ?? 0.05);
  h.db
    .prepare(
      'INSERT INTO ema_history (timestamp, ema_value, window_seconds, price_count) VALUES (?, ?, ?, ?)'
    )
    .run(opts.emaTs ?? Date.now(), opts.ema ?? price + 1, 1200, 100);
  h.db
    .prepare(
      'INSERT INTO volatility_history (timestamp, volatility, window_seconds, returns_count) VALUES (?, ?, ?, ?)'
    )
    .run(opts.volTs ?? Date.now(), opts.vol ?? 0.5, 3600, 100);
}

function seedOpenLot(qtySol: number, costPerSol: number, simulated: number = 1): void {
  const ts = Date.now() - 5 * 60_000;
  h.fillCounter += 1;
  const fill = h.db
    .prepare(
      `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, confirmed_at, simulated)
       VALUES (?, ?, 'BUY', ?, ?, ?, 0, 0, ?, ?)`
    )
    .run(`SIG_SEED_BUY_${h.fillCounter}`, ts, qtySol, qtySol * costPerSol, costPerSol, ts, simulated);
  h.db
    .prepare(
      `INSERT INTO lots (opened_fill_id, opened_at, cost_basis, qty_original, qty_remaining, avg_cost_per_base, status)
       VALUES (?, ?, ?, ?, ?, ?, 'OPEN')`
    )
    .run(fill.lastInsertRowid, ts, qtySol * costPerSol, qtySol, qtySol, costPerSol);
}

/** Seed 4800s shadow EMA rows at the given ages (ms before now). */
function seedShadowEma(rows: Array<{ agoMs: number; value: number }>): void {
  const now = Date.now();
  const stmt = h.db.prepare(
    'INSERT INTO ema_shadow (timestamp, window_seconds, ema_value) VALUES (?, 4800, ?)'
  );
  for (const r of rows) stmt.run(now - r.agoMs, r.value);
}

/**
 * Seed a realized loss inside the past hour: buy fill -> closed lot -> sell
 * fill -> realization. Each of the two fills carries feePerFill (USD).
 * Net PnL observed by the circuit breaker = pnl - 2 * feePerFill.
 */
function seedLossHistory(pnl: number, feePerFill: number): void {
  const buyTs = Date.now() - 20 * 60_000;
  const sellTs = Date.now() - 10 * 60_000;

  h.fillCounter += 1;
  const buy = h.db
    .prepare(
      `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, confirmed_at, simulated)
       VALUES (?, ?, 'BUY', 1, 150, 150, 0, ?, ?, 1)`
    )
    .run(`SIG_LOSS_BUY_${h.fillCounter}`, buyTs, feePerFill, buyTs);

  const lot = h.db
    .prepare(
      `INSERT INTO lots (opened_fill_id, opened_at, cost_basis, qty_original, qty_remaining, avg_cost_per_base, status, closed_at)
       VALUES (?, ?, 150, 1, 0, 150, 'CLOSED', ?)`
    )
    .run(buy.lastInsertRowid, buyTs, sellTs);

  h.fillCounter += 1;
  const sell = h.db
    .prepare(
      `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, confirmed_at, simulated)
       VALUES (?, ?, 'SELL', 1, ?, ?, 0, ?, ?, 1)`
    )
    .run(`SIG_LOSS_SELL_${h.fillCounter}`, sellTs, 150 + pnl, 150 + pnl, feePerFill, sellTs);

  h.db
    .prepare(
      `INSERT INTO realizations (sell_fill_id, lot_id, qty_sold, proceeds_quote, cost_quote, realized_pnl, realized_pnl_pct, hold_duration_seconds)
       VALUES (?, ?, 1, ?, 150, ?, ?, 600)`
    )
    .run(sell.lastInsertRowid, lot.lastInsertRowid, 150 + pnl, pnl, (pnl / 150) * 100);
}

function buildAlgoOutput(
  inputs: any,
  opts: { side?: 'BUY' | 'SELL'; notional?: number; shouldExecute?: boolean } = {}
): any {
  const side = opts.side ?? 'BUY';
  const notional = opts.notional ?? 50;
  const shouldExecute = opts.shouldExecute !== false;
  return {
    inputs,
    signals: { Δ: 0.01, z: 0.5, mr: 0.4, rsi_term: 0, mom_term: 0, qual_term: 0 },
    pressure: { u: 0.5, u_adj: 0.45 },
    intensity: { I: 0.5, dir: side === 'BUY' ? 1 : -1 },
    rate: { λ: 0.5, n_orders: 1 },
    size: { e: 1, taper: 1, F: notional, slice_notional: notional },
    execution: {
      should_execute: shouldExecute,
      orders: shouldExecute ? [{ side, notional_usdc: notional }] : [],
    },
  };
}

// ─── Setup / teardown ────────────────────────────────────────────────────────

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'ns3-runner-test-'));
  h.statePath = join(tempDir, 'state.json');
  setStatePath(h.statePath);

  h.db = new Database(':memory:');
  h.db.exec(schemaSql);

  h.config = makeTestConfig();
  h.executeTradeCalls = [];
  h.algoCalls = [];
  h.fillCounter = 0;
  h.simulatedFlag = 1;
  h.unresolvedPending = 0;
  h.resolveCalls = 0;
  h.walletSol = 10;
  h.walletUsdc = 10_000;
  h.walletLoadError = false;
  h.tradeFailure = false;
  h.tradeGate = null;
  h.feeLamportsSinceBaseline = 0;
  h.feeCalls = [];
  h.traderCtorCount = 0;
  h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'BUY', notional: 500 });

  writeState();
});

afterEach(() => {
  h.db?.close();
  h.db = null;
  rmSync(tempDir, { recursive: true, force: true });
});

function makeService(): TradingRunnerService {
  return new TradingRunnerService();
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('TradingRunnerService.executeTradingLoop', () => {
  it('executes at most one order with notional clamped to max_trade_usdc', async () => {
    seedMarket();
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]).toEqual({ side: 'BUY', notionalUsdc: 100 });

    // Cost context is wired into the algorithm
    expect(h.algoCalls).toHaveLength(1);
    expect(h.algoCalls[0]!.costContext).toBeDefined();
    expect(h.algoCalls[0]!.costContext.estRoundTripCostPct).toBeGreaterThan(0);
    expect(Number.isFinite(h.algoCalls[0]!.costContext.estRoundTripCostPct)).toBe(true);
  });

  it('skips orders below min_trade_usdc', async () => {
    seedMarket();
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'BUY', notional: 5 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.algoCalls).toHaveLength(1);
    expect(h.executeTradeCalls).toHaveLength(0);
  });

  it('does not trade when system status is paused', async () => {
    seedMarket();
    writeState({ status: 'paused', is_paused: true });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.algoCalls).toHaveLength(0);
    expect(h.executeTradeCalls).toHaveLength(0);
  });

  it('does not trade when the service instance is paused', async () => {
    seedMarket();
    const service = makeService();
    service.pause();

    await service.executeTradingLoop();

    expect(h.algoCalls).toHaveLength(0);
    expect(h.executeTradeCalls).toHaveLength(0);
  });

  it('skips and marks health degraded when market data is stale', async () => {
    // Newest quote is older than 3x the price-ingestor interval (30s)
    seedMarket({ quoteTs: Date.now() - 31_000 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.algoCalls).toHaveLength(0);
    expect(h.executeTradeCalls).toHaveLength(0);
    expect(loadState().health.trading_runner).toBe('degraded');
  });

  it('cooldown blocks consecutive trades until it expires', async () => {
    seedMarket();
    const service = makeService();

    await service.executeTradingLoop();
    expect(h.executeTradeCalls).toHaveLength(1);

    // Second loop immediately after: fill just recorded => cooldown active
    await service.executeTradingLoop();
    expect(h.executeTradeCalls).toHaveLength(1);

    // Backdate the fill beyond the 60s cooldown => trading allowed again
    h.db.prepare('UPDATE fills SET timestamp = ?').run(Date.now() - 61_000);
    await service.executeTradingLoop();
    expect(h.executeTradeCalls).toHaveLength(2);
  });

  it('circuit breaker blocks trading when hourly realized loss net of fees exceeds the limit', async () => {
    seedMarket();
    // realized_pnl -450, fees 2 x 30 = 60 => net -510 <= -500 limit
    seedLossHistory(-450, 30);
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.algoCalls).toHaveLength(1); // algorithm ran, risk check blocked
    expect(h.executeTradeCalls).toHaveLength(0);
  });

  it('circuit breaker allows trading when net hourly loss is within the limit', async () => {
    seedMarket();
    // realized_pnl -450, fees 2 x 10 = 20 => net -470 > -500 limit
    seedLossHistory(-450, 10);
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(1);
  });

  it('MTM drawdown breaker blocks new BUYs when realized+unrealized falls below -limit', async () => {
    seedMarket();
    // All-time realized -470 net; hourly/daily limits are 500/2000 so only the
    // MTM breaker (limit 100) can be the blocker here.
    seedLossHistory(-450, 10);
    h.config.risk.circuit_breakers.max_mtm_drawdown_usdc = 100;
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.algoCalls).toHaveLength(1); // algorithm ran, MTM breaker blocked
    expect(h.executeTradeCalls).toHaveLength(0);
  });

  it('MTM drawdown breaker is disabled when the config omits it', async () => {
    seedMarket();
    seedLossHistory(-450, 10);
    delete (h.config.risk.circuit_breakers as Record<string, unknown>).max_mtm_drawdown_usdc;
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(1);
  });

  it('skips the loop while unresolved pending transactions remain (live mode)', async () => {
    seedMarket();
    h.config.simulation.enabled = false;
    h.unresolvedPending = 2;
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.resolveCalls).toBe(1);
    expect(h.algoCalls).toHaveLength(0);
    expect(h.executeTradeCalls).toHaveLength(0);
  });

  it('flatten mode sells the position, bypassing the algorithm', async () => {
    seedMarket({ price: 150 });
    seedOpenLot(0.5, 140);
    writeState({ status: 'running', flatten_mode: true });
    const service = makeService();

    await service.executeTradingLoop();

    // min(max_trade_usdc=100, 0.5 SOL * $150 = $75) => SELL 75, no algorithm run
    expect(h.algoCalls).toHaveLength(0);
    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]!.side).toBe('SELL');
    expect(h.executeTradeCalls[0]!.notionalUsdc).toBeCloseTo(75, 6);
    // Worst cost basis first: an interrupted unwind must leave the cheapest
    // inventory behind, not the deepest-loss lots
    expect(h.executeTradeCalls[0]!.lotSelection).toEqual({ mode: 'highest-cost-first' });
    // The sell unwound the whole position, so flatten completes and clears
    expect(loadState().flatten_mode).toBe(false);
  });

  it('flatten mode is subject to the cooldown', async () => {
    seedMarket({ price: 150 });
    seedOpenLot(0.5, 140);
    // A fill 10s ago keeps the 60s cooldown active
    h.fillCounter += 1;
    h.db
      .prepare(
        `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, confirmed_at, simulated)
         VALUES (?, ?, 'BUY', 0.1, 15, 150, 0, 0, ?, 1)`
      )
      .run(`SIG_RECENT_${h.fillCounter}`, Date.now() - 10_000, Date.now());
    writeState({ status: 'running', flatten_mode: true });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(0);
    expect(loadState().flatten_mode).toBe(true);
  });

  it('flatten mode clears the flag and snapshots x_target when already flat', async () => {
    seedMarket();
    writeState({ status: 'running', flatten_mode: true, position: { x: 0, x_target: 3, open_lots: 0, total_exposure_usdc: 0 } });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(0);
    const state = loadState();
    expect(state.flatten_mode).toBe(false);
    expect(state.position.x_target).toBe(0);
  });

  it('reconciliation halts trading when lots diverge from the simulated wallet', async () => {
    seedMarket();
    // Lots claim 20 SOL but the simulated wallet only holds 10 => divergence 10 SOL
    seedOpenLot(20, 140);
    h.config.risk.reconciliation.interval_loops = 1;
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(0);
    expect(h.algoCalls).toHaveLength(0);
    expect(service.getStatus().paused).toBe(true);
    const state = loadState();
    expect(state.status).toBe('paused');
    // The halt is latched: resume requires operator acknowledgement
    expect(state.halt_reason).toContain('Reconciliation divergence');
  });

  it('skips overlapping loop iterations (in-flight guard)', async () => {
    seedMarket();
    let release!: () => void;
    h.tradeGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const service = makeService();

    const first = service.executeTradingLoop();
    // Let the first iteration reach the (blocked) trade execution
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Overlapping call must skip without running the algorithm again
    await service.executeTradingLoop();
    expect(h.algoCalls).toHaveLength(1);

    release();
    await first;

    expect(h.executeTradeCalls).toHaveLength(1);
  });

  it('clamps an algorithm SELL to the held position', async () => {
    seedMarket({ price: 150 });
    seedOpenLot(0.3, 140); // 0.3 SOL * $150 = $45 held
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'SELL', notional: 100 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]!.side).toBe('SELL');
    expect(h.executeTradeCalls[0]!.notionalUsdc).toBeCloseTo(45, 6);
  });

  it('skips an algorithm SELL when there is no meaningful position', async () => {
    seedMarket();
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'SELL', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.algoCalls).toHaveLength(1);
    expect(h.executeTradeCalls).toHaveLength(0);
  });

  it('skips an algorithm SELL when the clamped notional is below min_trade_usdc', async () => {
    seedMarket({ price: 150 });
    seedOpenLot(0.1, 140); // 0.1 SOL * $150 = $15 < min 20
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'SELL', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(0);
  });

  it('skips and marks degraded when the newest EMA is stale', async () => {
    seedMarket({ emaTs: Date.now() - 91_000 }); // > 3x30s
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.algoCalls).toHaveLength(0);
    expect(h.executeTradeCalls).toHaveLength(0);
    expect(loadState().health.trading_runner).toBe('degraded');
  });

  it('skips and marks degraded when the newest volatility is stale', async () => {
    seedMarket({ volTs: Date.now() - 181_000 }); // > 3x60s
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.algoCalls).toHaveLength(0);
    expect(h.executeTradeCalls).toHaveLength(0);
    expect(loadState().health.trading_runner).toBe('degraded');
  });

  it('after 3 consecutive failed trades, failed attempts start the cooldown clock', async () => {
    seedMarket();
    h.tradeFailure = true; // failures record no fills => fill cooldown never engages
    const service = makeService();

    await service.executeTradingLoop();
    await service.executeTradingLoop();
    await service.executeTradingLoop();
    expect(h.executeTradeCalls).toHaveLength(3);

    // Backoff engaged: the recent failure now counts as the cooldown anchor
    await service.executeTradingLoop();
    expect(h.executeTradeCalls).toHaveLength(3);
  });

  it('latches a halt after 10 consecutive failed trades', async () => {
    seedMarket();
    h.tradeFailure = true;
    h.config.execution.cooldown_seconds = 0; // isolate the halt threshold from backoff
    const service = makeService();

    for (let i = 0; i < 10; i++) {
      await service.executeTradingLoop();
    }

    expect(h.executeTradeCalls).toHaveLength(10);
    expect(service.getStatus().paused).toBe(true);
    const state = loadState();
    expect(state.status).toBe('paused');
    expect(state.halt_reason).toContain('Trade failure circuit breaker');

    const evt = h.db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE event_type = 'TRADE_FAILURE_CIRCUIT_BREAKER'")
      .get() as { n: number };
    expect(evt.n).toBe(1);

    // Paused: further loops must not trade
    await service.executeTradingLoop();
    expect(h.executeTradeCalls).toHaveLength(10);
  });

  it('a successful trade resets the failure streak', async () => {
    seedMarket();
    h.tradeFailure = true;
    h.config.execution.cooldown_seconds = 0;
    const service = makeService();

    await service.executeTradingLoop();
    await service.executeTradingLoop();
    expect(h.executeTradeCalls).toHaveLength(2);

    h.tradeFailure = false;
    await service.executeTradingLoop();
    expect(h.executeTradeCalls).toHaveLength(3);

    // No halt latched despite prior failures
    expect(service.getStatus().paused).toBe(false);
    expect(loadState().halt_reason ?? null).toBeNull();
  });

  it('live reconciliation subtracts fee burn since the baseline', async () => {
    // Price 139 sits below the entry-spacing threshold of the 140-cost lot
    // (139.65) so the follow-up BUY is allowed through the entry gates.
    seedMarket({ price: 139 });
    h.config.simulation.enabled = false;
    h.config.risk.reconciliation.interval_loops = 1;
    h.simulatedFlag = 0;
    seedOpenLot(2, 140, 0); // live lot: 2 SOL

    const baselineTs = Date.now() - 60_000;
    writeState({
      position: {
        x: 2,
        x_target: 0,
        open_lots: 1,
        total_exposure_usdc: 280,
        wallet_baseline_sol: 8,
        wallet_baseline_ts: baselineTs,
      },
    });

    // Wallet reflects 0.05 SOL of fee burn: baseline 8 + lots 2 - 0.05
    h.walletSol = 9.95;
    h.feeLamportsSinceBaseline = 0.05 * 1e9;

    const service = makeService();
    await service.executeTradingLoop();

    // Fee-aware expectation matches the wallet => no halt, trade executes
    expect(h.feeCalls).toContain(baselineTs);
    expect(service.getStatus().paused).toBe(false);
    expect(h.executeTradeCalls).toHaveLength(1);
  });

  it('live reconciliation still halts when divergence exceeds fees', async () => {
    seedMarket({ price: 150 });
    h.config.simulation.enabled = false;
    h.config.risk.reconciliation.interval_loops = 1;
    h.simulatedFlag = 0;
    seedOpenLot(2, 140, 0);

    writeState({
      position: {
        x: 2,
        x_target: 0,
        open_lots: 1,
        total_exposure_usdc: 280,
        wallet_baseline_sol: 8,
        wallet_baseline_ts: Date.now() - 60_000,
      },
    });

    // 0.05 SOL missing with no fee burn to explain it
    h.walletSol = 9.95;
    h.feeLamportsSinceBaseline = 0;

    const service = makeService();
    await service.executeTradingLoop();

    expect(service.getStatus().paused).toBe(true);
    expect(h.executeTradeCalls).toHaveLength(0);
    expect(loadState().halt_reason).toContain('Reconciliation divergence');
  });

  it('allows a position-reducing SELL when over the max position cap', async () => {
    seedMarket({ price: 150 });
    seedOpenLot(25, 140); // over max_position_sol = 20
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'SELL', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]!.side).toBe('SELL');
  });

  it('blocks a BUY when over the max position cap', async () => {
    // Price 139 passes the entry-spacing gate (140-cost lot => threshold
    // 139.65) so the max-position risk check is the binding constraint.
    seedMarket({ price: 139 });
    seedOpenLot(25, 140); // over max_position_sol = 20
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'BUY', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(0);
  });

  it('allows a position-reducing SELL when over the max exposure cap', async () => {
    seedMarket({ price: 150 });
    h.config.risk.max_exposure_usdc = 1000;
    seedOpenLot(10, 140); // exposure 1400 > 1000 cap, position 10 < 20 cap
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'SELL', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]!.side).toBe('SELL');
  });

  it('flatten sells the entire below-min residual in one order', async () => {
    seedMarket({ price: 150 });
    seedOpenLot(0.1, 140); // 0.1 SOL * $150 = $15 < min 20
    writeState({ status: 'running', flatten_mode: true });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]!.side).toBe('SELL');
    expect(h.executeTradeCalls[0]!.notionalUsdc).toBeCloseTo(15, 6);
  });

  it('flatten sells are exempt from the trades-per-hour cap', async () => {
    seedMarket({ price: 150 });
    seedOpenLot(0.5, 140);
    // Fill the hourly cap with fills old enough that the cooldown is inactive
    for (let i = 0; i < 12; i++) {
      h.fillCounter += 1;
      h.db
        .prepare(
          `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, confirmed_at, simulated)
           VALUES (?, ?, 'BUY', 0.1, 15, 150, 0, 0, ?, 1)`
        )
        .run(`SIG_HOUR_${h.fillCounter}`, Date.now() - 10 * 60_000, Date.now());
    }
    writeState({ status: 'running', flatten_mode: true });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]!.side).toBe('SELL');
  });

  it('applyConfig makes a new cooldown effective on the next loop and rebuilds the trader', async () => {
    seedMarket();
    const service = makeService();

    await service.executeTradingLoop();
    expect(h.executeTradeCalls).toHaveLength(1);

    // 60s cooldown blocks the immediately-following loop
    await service.executeTradingLoop();
    expect(h.executeTradeCalls).toHaveLength(1);

    const ctorsBefore = h.traderCtorCount;
    const newConfig = structuredClone(h.config);
    newConfig.execution.cooldown_seconds = 0;
    service.applyConfig(newConfig);

    // Captured sub-configs are rebuilt even though simulation mode is unchanged
    expect(h.traderCtorCount).toBe(ctorsBefore + 1);

    await service.executeTradingLoop();
    expect(h.executeTradeCalls).toHaveLength(2);
  });

  it('constructor survives a wallet load failure in simulation mode', () => {
    h.walletLoadError = true;

    expect(() => makeService()).not.toThrow();

    const evt = h.db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE event_type = 'WALLET_LOAD_FAILED' AND severity = 'ERROR'")
      .get() as { n: number };
    expect(evt.n).toBe(1);
  });

  it('constructor rethrows a wallet load failure in live mode', () => {
    h.walletLoadError = true;
    h.config.simulation.enabled = false;

    expect(() => makeService()).toThrow(/wallet/i);
  });

  it('refuses a live start while jito.enabled is true', () => {
    h.config.simulation.enabled = false;
    h.config.jito.enabled = true;
    const service = makeService();

    expect(() => service.start()).toThrow(/jito/i);
    expect(service.getStatus().running).toBe(false);
  });

  it('stop() records status stopped in state.json', async () => {
    const service = makeService();
    service.start();
    await new Promise((resolve) => setTimeout(resolve, 5));

    service.stop();

    expect(service.getStatus().running).toBe(false);
    expect(loadState().status).toBe('stopped');
  });
});

// ─── Overnight failure replay ────────────────────────────────────────────────
// Encodes the 2026-07-03 21:56 → 07:24 session failure: 8 lots averaged down
// at 83.0-83.4 (like fills 2376-2383) while the EMA fell with the market, then
// sells fired at 82.55-82.71 (price > fallen EMA) locking in losses, and the
// cheapest-first lot consumption left the expensive lots underwater.

describe('Overnight failure replay (profit-aware trading)', () => {
  /** Lot cost ladder like fills 2376-2383 (12 buys in 13 min, 83.0-83.4) */
  const LOT_COSTS = [83.0, 83.06, 83.11, 83.17, 83.23, 83.29, 83.34, 83.4];
  const LOT_QTY_SOL = 1.2; // ~$100 buys at ~$83

  function seedOvernightLots(): void {
    for (const cost of LOT_COSTS) {
      seedOpenLot(LOT_QTY_SOL, cost);
    }
  }

  function countRealizations(): number {
    return (h.db.prepare('SELECT COUNT(*) AS n FROM realizations').get() as { n: number }).n;
  }

  it('blocks the loss-locking SELL: nothing is sellable at 82.6 below 83.x cost basis', async () => {
    // Price 82.6 is above the fallen EMA — the old EMA-only logic sold here,
    // closing 83.0-83.4 lots at a loss.
    seedMarket({ price: 82.6, ema: 82.5 });
    seedOvernightLots();
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'SELL', notional: 100 });
    const service = makeService();

    await service.executeTradingLoop();

    // The algorithm ran and asked to SELL, but the profit gate skipped it
    expect(h.algoCalls).toHaveLength(1);
    expect(h.executeTradeCalls).toHaveLength(0);
    // No realization below cost — the old behavior's loss is not recorded
    expect(countRealizations()).toBe(0);
  });

  it('sells the HIGHEST-cost profitable lot first once price recovers to 83.6', async () => {
    seedMarket({ price: 83.6 });
    seedOvernightLots();
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'SELL', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]!.side).toBe('SELL');
    // Explicit lot ids: the runner passes the exact lots it sized against
    // (highest-cost sellable first) so consumption cannot race the executed
    // price and drop a borderline lot (the ghost-lot bug).
    expect(h.executeTradeCalls[0]!.lotSelection).toMatchObject({ mode: 'explicit-ids' });
    expect((h.executeTradeCalls[0]!.lotSelection as any).lotIds?.length).toBeGreaterThan(0);

    // The sell consumed ONLY the most expensive (83.4) lot — at a profit
    const realized = h.db
      .prepare(
        `SELECT r.realized_pnl, l.avg_cost_per_base
         FROM realizations r INNER JOIN lots l ON r.lot_id = l.id`
      )
      .all() as Array<{ realized_pnl: number; avg_cost_per_base: number }>;
    expect(realized.length).toBeGreaterThan(0);
    for (const r of realized) {
      expect(r.avg_cost_per_base).toBeCloseTo(83.4, 6);
      expect(r.realized_pnl).toBeGreaterThan(0);
    }

    // The cheapest lot keeps its full quantity (no cheapest-first consumption)
    const cheapest = h.db
      .prepare('SELECT qty_remaining, status FROM lots WHERE avg_cost_per_base = 83.0')
      .get() as { qty_remaining: number; status: string };
    expect(cheapest.qty_remaining).toBeCloseTo(LOT_QTY_SOL, 9);
    expect(cheapest.status).toBe('OPEN');
  });

  it('stop-loss cuts the deepest-loss lot at 81.3 (>2% below the 83.x lots), logging STOP_LOSS_EXIT', async () => {
    seedMarket({ price: 81.3 });
    seedOvernightLots();
    // Even a BUY-happy algorithm must not run: the iteration is dedicated to the cut
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'BUY', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.algoCalls).toHaveLength(0);
    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]!.side).toBe('SELL');
    // Deepest-loss lot = highest cost (83.4): notional = min(1.2 * 81.3, 100)
    expect(h.executeTradeCalls[0]!.notionalUsdc).toBeCloseTo(LOT_QTY_SOL * 81.3, 6);
    // The sell MUST consume the breaching lot itself. Without this selection
    // the trader consumes cheapest-first: the shallow lots get sold at a
    // loss, the breaching lot stays open, and the stop re-fires every loop
    // until the entire book is liquidated (the 2026-07-04 incident).
    expect(h.executeTradeCalls[0]!.lotSelection).toEqual({ mode: 'highest-cost-first' });

    const events = h.db
      .prepare("SELECT data FROM events WHERE event_type = 'STOP_LOSS_EXIT'")
      .all() as Array<{ data: string }>;
    expect(events).toHaveLength(1);
    const data = JSON.parse(events[0]!.data);
    expect(data.lot_cost_per_base).toBeCloseTo(83.4, 6);
    expect(data.price).toBeCloseTo(81.3, 6);
    expect(data.pnl).toBeLessThan(0);
    expect(typeof data.lot_id).toBe('number');
  });

  it('blocks a BUY at 82.40 with the cheapest open lot at 82.31 (entry spacing)', async () => {
    // 82.31 * (1 - 0.25/100) = 82.104: 82.40 is not spaced far enough below
    seedMarket({ price: 82.4 });
    seedOpenLot(LOT_QTY_SOL, 82.31);
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'BUY', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.algoCalls).toHaveLength(1);
    expect(h.executeTradeCalls).toHaveLength(0);
  });

  it('allows the BUY at 82.10, spaced entry_spacing_pct below the cheapest lot', async () => {
    seedMarket({ price: 82.1 });
    seedOpenLot(LOT_QTY_SOL, 82.31);
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'BUY', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]!.side).toBe('BUY');
  });

  it('regime gate blocks BUYs while the 4800s shadow EMA is falling', async () => {
    seedMarket({ price: 82.1 });
    seedOpenLot(LOT_QTY_SOL, 82.31); // spacing satisfied at 82.10 (see test above)
    h.config.risk.entry_regime_gate = true;
    seedShadowEma([
      { agoMs: 10_000, value: 81.0 }, // now
      { agoMs: 1_800_000, value: 81.5 }, // 30m ago — higher => falling
    ]);
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'BUY', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(0);
    const row = h.db
      .prepare('SELECT blocked_by FROM algorithm_executions ORDER BY id DESC LIMIT 1')
      .get() as { blocked_by: string | null };
    expect(row.blocked_by).toMatch(/^regime_gate/);
  });

  it('regime gate allows BUYs while the 4800s shadow EMA is rising', async () => {
    seedMarket({ price: 82.1 });
    seedOpenLot(LOT_QTY_SOL, 82.31);
    h.config.risk.entry_regime_gate = true;
    seedShadowEma([
      { agoMs: 10_000, value: 81.5 },
      { agoMs: 1_800_000, value: 81.0 }, // rising
    ]);
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'BUY', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]!.side).toBe('BUY');
  });

  it('regime gate fails CLOSED with open inventory when shadow data is missing, OPEN when flat', async () => {
    // Open lots + no shadow rows => block (never add to a book whose trend is unknown)
    seedMarket({ price: 82.1 });
    seedOpenLot(LOT_QTY_SOL, 82.31);
    h.config.risk.entry_regime_gate = true;
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'BUY', notional: 50 });
    let service = makeService();
    await service.executeTradingLoop();
    expect(h.executeTradeCalls).toHaveLength(0);

    // Flat book + no shadow rows => fail open (first lot is the smallest risk unit)
    h.db.prepare('DELETE FROM lots').run();
    h.db.prepare('DELETE FROM fills').run(); // also clears cooldown
    h.executeTradeCalls = [];
    service = makeService();
    await service.executeTradingLoop();
    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]!.side).toBe('BUY');
  });

  it('crash backstop force-flattens the book when MTM breaches -max_mtm_flatten_usdc', async () => {
    seedMarket({ price: 81.3 });
    // 3 lots deep underwater: 3 x 1.2 x (81.3 - 125) ~= -157 MTM, limit 25
    seedOpenLot(LOT_QTY_SOL, 125);
    seedOpenLot(LOT_QTY_SOL, 124);
    seedOpenLot(LOT_QTY_SOL, 123);
    h.config.risk.circuit_breakers.max_mtm_flatten_usdc = 25;
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'BUY', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    // Loop dedicated to the unwind: no algorithm run, one flatten SELL,
    // consuming the worst cost basis first
    expect(h.algoCalls).toHaveLength(0);
    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]!.side).toBe('SELL');
    expect(h.executeTradeCalls[0]!.lotSelection).toEqual({ mode: 'highest-cost-first' });
    // Book bigger than max_trade_usdc => unwind continues on later loops
    expect(loadState().flatten_mode).toBe(true);

    const events = h.db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE event_type = 'CIRCUIT_BREAKER_MTM_FLATTEN'")
      .get() as { n: number };
    expect(events.n).toBe(1);
  });

  it('crash backstop stays quiet while MTM is above the limit', async () => {
    seedMarket({ price: 81.3 });
    seedOpenLot(LOT_QTY_SOL, 82.0); // mildly underwater: ~-$0.84 MTM
    h.config.risk.circuit_breakers.max_mtm_flatten_usdc = 25;
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'BUY', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(loadState().flatten_mode).not.toBe(true);
    expect(h.algoCalls).toHaveLength(1); // normal loop proceeded
  });

  it('a tripped realized-loss breaker no longer blocks exposure-reducing SELLs', async () => {
    seedMarket({ price: 81.3 });
    // Hourly net loss -510 <= -500 limit (would block a BUY)
    seedLossHistory(-450, 30);
    // A profitable sellable lot: cost 79 at price 81.3 clears the profit gate
    seedOpenLot(LOT_QTY_SOL, 79.0);
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'SELL', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]!.side).toBe('SELL');
  });

  it('blocks a BUY once max_open_lots lots are open', async () => {
    // Price 82.5 passes the spacing gate (cheapest 83.0 => threshold 82.79)
    // and triggers no stop-loss (83.4 * 0.98 = 81.73), so the open-lot cap is
    // the binding constraint for the 8 seeded lots.
    seedMarket({ price: 82.5 });
    seedOvernightLots(); // 8 lots = risk.max_open_lots
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'BUY', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.algoCalls).toHaveLength(1);
    expect(h.executeTradeCalls).toHaveLength(0);
  });

  it('the same 8-lot book buys again once max_open_lots is raised', async () => {
    seedMarket({ price: 82.5 });
    seedOvernightLots();
    h.config.risk.max_open_lots = 9;
    h.makeAlgoOutput = (inputs: any) => buildAlgoOutput(inputs, { side: 'BUY', notional: 50 });
    const service = makeService();

    await service.executeTradingLoop();

    expect(h.executeTradeCalls).toHaveLength(1);
    expect(h.executeTradeCalls[0]!.side).toBe('BUY');
  });
});
