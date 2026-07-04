/**
 * Control Routes Tests
 * Focused on the control-plane safety gates:
 *  - /start-trading and /resume refuse (409) while a halt is latched, unless
 *    the operator passes acknowledge_halt:true (which clears it)
 *  - /start-trading and /resume refuse (409) while flatten_mode is set,
 *    unless the operator passes clear_flatten:true
 *  - /simulation/status reports the engine INSTANCE's mode, not state.json
 *  - /simulation/toggle persists simulation.enabled to the config file and
 *    reverts the instance when persistence fails
 *  - /simulation/reset-balances performs a full atomic simulation reset
 *
 * Uses a REAL in-memory better-sqlite3 database (real schema), the REAL
 * state-manager (temp state file) and a REAL express server on an ephemeral
 * port. The trading service instance is faked.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import express from 'express';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';
import type { Server } from 'http';
import type { AddressInfo } from 'net';

// ─── Shared mutable test state (hoisted so mock factories can reference it) ──

const h = vi.hoisted(() => ({
  db: null as any,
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

vi.mock('../../src/lib/database.js', () => ({
  initializeDatabase: () => h.db,
  getDatabase: () => {
    if (!h.db) throw new Error('Test database not initialized');
    return h.db;
  },
}));

// Imports AFTER mocks (vi.mock is hoisted above these anyway)
import {
  createControlRouter,
  setTradingServiceInstance,
  setControlConfigPath,
} from '../../src/api/routes/control.js';
import { setStatePath, loadState } from '../../src/lib/state-manager.js';

// ─── Fixtures ────────────────────────────────────────────────────────────────

const projectRoot = fileURLToPath(new URL('../..', import.meta.url));
const schemaSql = readFileSync(join(projectRoot, 'schema/database.sql'), 'utf-8');

let tempDir: string;
let statePath: string;
let configPath: string;
let server: Server;
let baseUrl: string;

interface FakeTradingService {
  running: boolean;
  paused: boolean;
  simulationMode: boolean;
  startCalls: number;
  setSimulationModeCalls: boolean[];
  getStatus(): { running: boolean; paused: boolean };
  start(): void;
  pause(): void;
  resume(): void;
  getSimulationMode(): boolean;
  setSimulationMode(enabled: boolean): void;
  getConfig(): any;
}

let fakeService: FakeTradingService;

function makeFakeService(): FakeTradingService {
  return {
    running: false,
    paused: false,
    simulationMode: true,
    startCalls: 0,
    setSimulationModeCalls: [],
    getStatus() {
      return { running: this.running, paused: this.paused };
    },
    start() {
      this.startCalls += 1;
      this.running = true;
      this.paused = false;
    },
    pause() {
      this.paused = true;
    },
    resume() {
      this.paused = false;
    },
    getSimulationMode() {
      return this.simulationMode;
    },
    setSimulationMode(enabled: boolean) {
      this.setSimulationModeCalls.push(enabled);
      this.simulationMode = enabled;
    },
    getConfig() {
      return { simulation: { enabled: this.simulationMode } };
    },
  };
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
  writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf-8');
}

function seedLot(simulated: number, qtySol: number = 1, costPerSol: number = 140): void {
  const ts = Date.now() - 5 * 60_000;
  const fill = h.db
    .prepare(
      `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, confirmed_at, simulated)
       VALUES (?, ?, 'BUY', ?, ?, ?, 0, 0, ?, ?)`
    )
    .run(`SIG_SEED_${simulated}_${Math.random().toString(36).slice(2)}`, ts, qtySol, qtySol * costPerSol, costPerSol, ts, simulated);
  h.db
    .prepare(
      `INSERT INTO lots (opened_fill_id, opened_at, cost_basis, qty_original, qty_remaining, avg_cost_per_base, status)
       VALUES (?, ?, ?, ?, ?, ?, 'OPEN')`
    )
    .run(fill.lastInsertRowid, ts, qtySol * costPerSol, qtySol, qtySol, costPerSol);
}

async function post(path: string, body: Record<string, unknown> = {}): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

async function get(path: string): Promise<{ status: number; json: any }> {
  const res = await fetch(`${baseUrl}${path}`);
  return { status: res.status, json: await res.json() };
}

// ─── Setup / teardown ────────────────────────────────────────────────────────

beforeEach(async () => {
  tempDir = mkdtempSync(join(tmpdir(), 'ns3-control-test-'));
  statePath = join(tempDir, 'state.json');
  configPath = join(tempDir, 'config.json');
  setStatePath(statePath);
  setControlConfigPath(configPath);

  writeFileSync(
    configPath,
    JSON.stringify({ version: '3.0.0', simulation: { enabled: true }, jito: { enabled: false } }, null, 2) + '\n',
    'utf-8'
  );

  h.db = new Database(':memory:');
  h.db.exec(schemaSql);

  fakeService = makeFakeService();
  setTradingServiceInstance(fakeService);

  writeState();

  const app = express();
  app.use(express.json());
  app.use('/api/control', createControlRouter());

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  h.db?.close();
  h.db = null;
  setControlConfigPath('config/config.json');
  rmSync(tempDir, { recursive: true, force: true });
});

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('control routes: flatten gating', () => {
  it('/start-trading returns 409 while flatten_mode is set', async () => {
    writeState({ status: 'stopped', flatten_mode: true });

    const res = await post('/api/control/start-trading');

    expect(res.status).toBe(409);
    expect(res.json.success).toBe(false);
    expect(res.json.flatten_mode).toBe(true);
    expect(fakeService.startCalls).toBe(0);
    expect(loadState().flatten_mode).toBe(true);
  });

  it('/start-trading clears flatten_mode only with clear_flatten:true', async () => {
    writeState({ status: 'stopped', flatten_mode: true });

    const res = await post('/api/control/start-trading', { clear_flatten: true });

    expect(res.status).toBe(200);
    expect(res.json.success).toBe(true);
    expect(loadState().flatten_mode).toBe(false);
    expect(fakeService.startCalls).toBe(1);

    const evt = h.db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE event_type = 'FLATTEN_MODE_CLEARED'")
      .get() as { n: number };
    expect(evt.n).toBe(1);
  });

  it('/resume returns 409 while flatten_mode is set', async () => {
    writeState({ status: 'paused', is_paused: true, flatten_mode: true });

    const res = await post('/api/control/resume');

    expect(res.status).toBe(409);
    expect(loadState().flatten_mode).toBe(true);
  });
});

describe('control routes: latched halts', () => {
  it('/resume returns 409 with the halt_reason while a halt is latched', async () => {
    writeState({ status: 'paused', is_paused: true, halt_reason: 'Reconciliation divergence 0.5 SOL exceeds tolerance 0.02 SOL' });

    const res = await post('/api/control/resume');

    expect(res.status).toBe(409);
    expect(res.json.success).toBe(false);
    expect(res.json.halt_reason).toContain('Reconciliation divergence');
    expect(loadState().halt_reason).toContain('Reconciliation divergence');
  });

  it('/resume with acknowledge_halt:true clears the halt and resumes', async () => {
    writeState({ status: 'paused', is_paused: true, halt_reason: 'Trade failure circuit breaker: 10 consecutive failed trades' });

    const res = await post('/api/control/resume', { acknowledge_halt: true });

    expect(res.status).toBe(200);
    expect(res.json.success).toBe(true);
    const state = loadState();
    expect(state.halt_reason ?? null).toBeNull();
    expect(state.status).toBe('running');

    const evt = h.db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE event_type = 'HALT_ACKNOWLEDGED'")
      .get() as { n: number };
    expect(evt.n).toBe(1);
  });

  it('/start-trading returns 409 while a halt is latched', async () => {
    writeState({ status: 'stopped', halt_reason: 'Trade failure circuit breaker: 10 consecutive failed trades' });

    const res = await post('/api/control/start-trading');

    expect(res.status).toBe(409);
    expect(res.json.halt_reason).toContain('circuit breaker');
    expect(fakeService.startCalls).toBe(0);
  });
});

describe('control routes: simulation', () => {
  it('/simulation/status reports the engine instance mode, not state.json', async () => {
    // state.json claims simulation; the INSTANCE is live
    writeState({ simulation: { mode: true, balances: { sol: 10, usdc: 10000, last_updated: Date.now() } } });
    fakeService.simulationMode = false;

    const res = await get('/api/control/simulation/status');

    expect(res.status).toBe(200);
    expect(res.json.enabled).toBe(false);
    expect(res.json.active).toBe(false);
  });

  it('/simulation/toggle persists simulation.enabled into the config file', async () => {
    const res = await post('/api/control/simulation/toggle', { enabled: false });

    expect(res.status).toBe(200);
    expect(res.json.success).toBe(true);
    expect(fakeService.setSimulationModeCalls).toEqual([false]);

    const persisted = JSON.parse(readFileSync(configPath, 'utf-8'));
    expect(persisted.simulation.enabled).toBe(false);
    // Untouched keys survive the read-modify-write
    expect(persisted.jito.enabled).toBe(false);
    expect(persisted.version).toBe('3.0.0');
  });

  it('/simulation/toggle reverts the instance when persistence fails', async () => {
    setControlConfigPath(join(tempDir, 'missing-config.json'));

    const res = await post('/api/control/simulation/toggle', { enabled: false });

    expect(res.status).toBe(500);
    expect(res.json.success).toBe(false);
    // Toggled to live, then reverted back to simulation
    expect(fakeService.setSimulationModeCalls).toEqual([false, true]);
    expect(fakeService.getSimulationMode()).toBe(true);
  });

  it('/simulation/reset-balances purges simulated history by default, leaving live rows untouched', async () => {
    seedLot(1, 2, 140); // simulated lot
    seedLot(1, 3, 150); // simulated lot
    seedLot(0, 1, 145); // LIVE lot — must be untouched
    h.db
      .prepare(
        `INSERT INTO pending_transactions (signature, side, notional_usdc, created_at) VALUES ('SIM_stale_1', 'BUY', 50, ?)`
      )
      .run(Date.now());
    h.db
      .prepare(
        `INSERT INTO pending_transactions (signature, side, notional_usdc, created_at) VALUES ('LiveSig1111', 'BUY', 50, ?)`
      )
      .run(Date.now());
    writeState({
      position: { x: 5, x_target: 0, open_lots: 2, total_exposure_usdc: 730 },
      simulation: { mode: true, balances: { sol: 10, usdc: 10000, last_updated: Date.now() } },
    });
    fakeService.simulationMode = true;

    const res = await post('/api/control/simulation/reset-balances', { sol: 5, usdc: 5000 });

    expect(res.status).toBe(200);
    expect(res.json.success).toBe(true);
    expect(res.json.balances).toEqual({ sol: 5, usdc: 5000 });
    expect(res.json.lots_closed).toBe(2);
    expect(res.json.pending_cleared).toBe(1);
    expect(res.json.fills_purged).toBeGreaterThan(0);

    // Entire simulated ledger deleted; live rows untouched
    expect((h.db.prepare('SELECT COUNT(*) AS n FROM fills WHERE simulated = 1').get() as { n: number }).n).toBe(0);
    expect((h.db.prepare('SELECT COUNT(*) AS n FROM fills WHERE simulated = 0').get() as { n: number }).n).toBeGreaterThan(0);
    const remainingLots = h.db
      .prepare(
        `SELECT f.simulated AS simulated FROM lots l INNER JOIN fills f ON l.opened_fill_id = f.id`
      )
      .all() as Array<{ simulated: number }>;
    expect(remainingLots).toEqual([{ simulated: 0 }]);

    // Sim pending row deleted; live pending row untouched
    expect(
      h.db.prepare("SELECT id FROM pending_transactions WHERE signature = 'SIM_stale_1'").get()
    ).toBeUndefined();
    const livePending = h.db
      .prepare("SELECT resolved_at FROM pending_transactions WHERE signature = 'LiveSig1111'")
      .get() as { resolved_at: number | null };
    expect(livePending.resolved_at).toBeNull();

    // Wallet balances reset
    const wallet = h.db
      .prepare('SELECT sol_balance, usdc_balance FROM simulated_wallet WHERE id = 1')
      .get() as { sol_balance: number; usdc_balance: number };
    expect(wallet.sol_balance).toBe(5);
    expect(wallet.usdc_balance).toBe(5000);

    // Reset event recorded
    const evt = h.db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE event_type = 'SIM_RESET'")
      .get() as { n: number };
    expect(evt.n).toBe(1);

    // State position zeroed (instance is in simulation mode)
    const state = loadState();
    expect(state.position.x).toBe(0);
    expect(state.position.open_lots).toBe(0);
    expect(state.position.total_exposure_usdc).toBe(0);
  });

  it('/simulation/reset-balances with purge_history:false keeps fills and closes lots instead', async () => {
    seedLot(1, 2, 140); // simulated lot
    h.db
      .prepare(
        `INSERT INTO pending_transactions (signature, side, notional_usdc, created_at) VALUES ('SIM_stale_2', 'BUY', 50, ?)`
      )
      .run(Date.now());
    fakeService.simulationMode = true;

    const res = await post('/api/control/simulation/reset-balances', {
      sol: 7,
      usdc: 7000,
      purge_history: false,
    });

    expect(res.status).toBe(200);
    expect(res.json.fills_purged).toBe(0);

    // History preserved: sim fills remain, lot closed rather than deleted
    expect((h.db.prepare('SELECT COUNT(*) AS n FROM fills WHERE simulated = 1').get() as { n: number }).n).toBeGreaterThan(0);
    const lot = h.db
      .prepare(
        `SELECT l.status AS status FROM lots l INNER JOIN fills f ON l.opened_fill_id = f.id WHERE f.simulated = 1`
      )
      .get() as { status: string };
    expect(lot.status).toBe('CLOSED');

    // Sim pending row expired in place, not deleted
    const pending = h.db
      .prepare("SELECT resolution FROM pending_transactions WHERE signature = 'SIM_stale_2'")
      .get() as { resolution: string | null };
    expect(pending.resolution).toBe('expired');
  });
});
