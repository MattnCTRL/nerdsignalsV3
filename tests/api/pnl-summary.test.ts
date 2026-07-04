/**
 * P&L endpoint tests: per-trade realized P&L (gross + net of allocated fees)
 * on /api/trades and /api/trades/recent/latest, and the extended
 * /api/trades/summary (gross/net/fees/winRate/today/24h/unrealized) against a
 * seeded in-memory database with hand-computed expectations. Also verifies
 * COALESCE behavior: an empty database must yield zeros, never null/NaN.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import { createTestDb } from '../execution/test-db.js';

const dbHolder = vi.hoisted(() => ({ db: null as any }));
const modeHolder = vi.hoisted(() => ({ simMode: false }));

vi.mock('../../src/lib/database.js', () => ({
  getDatabase: () => {
    if (!dbHolder.db) throw new Error('Test database not initialized');
    return dbHolder.db;
  },
}));

vi.mock('../../src/lib/state-manager.js', () => ({
  getSimulationMode: () => modeHolder.simMode,
}));

import { createTradesRouter } from '../../src/api/routes/trades.js';

let server: Server;
let baseUrl: string;

const NOW = Date.now();
const HOUR = 60 * 60 * 1000;

async function get(path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${path}`);
  return { status: res.status, body: await res.json() };
}

/**
 * Live-mode dataset (simulated = 0), all numbers chosen for exact hand math:
 *
 *   Fill 1  BUY  2.0 @ 100 = 200, fee 0.50, 100h ago  -> lot 1 (CLOSED)
 *   Fill 2  BUY  1.0 @ 110 = 110, fee 0.30,   2h ago  -> lot 2 (PARTIAL, 0.5 left)
 *   Fill 3  SELL 2.5 @ 120 = 300, fee 0.40,   1h ago
 *     r1: lot 1, qty 2.0, proceeds 240, cost 200, pnl +40  (created now)
 *     r2: lot 2, qty 0.5, proceeds  60, cost  55, pnl  +5  (created now)
 *   Fill 4  BUY  1.0 @ 130 = 130, fee 0.20,  50h ago  -> lot 3 (CLOSED)
 *   Fill 5  SELL 1.0 @ 125 = 125, fee 0.20,  49h ago
 *     r3: lot 3, qty 1.0, proceeds 125, cost 130, pnl  -5  (created 49h ago)
 *
 * Net per realization (fees allocated pro rata):
 *   r1: 40 - (2.0/2.5)*0.40 - (2.0/2.0)*0.50 = 39.18
 *   r2:  5 - (0.5/2.5)*0.40 - (0.5/1.0)*0.30 =  4.77
 *   r3: -5 - (1.0/1.0)*0.20 - (1.0/1.0)*0.20 = -5.40
 *
 * Simulated dataset (simulated = 1), must never leak into live scope:
 *   Fill 6  BUY  1.0 @ 100 = 100, fee 5.00, 1h ago    -> lot 4 (PARTIAL, 0.5 left)
 *   Fill 7  SELL 0.5 @ 200 = 100, fee 1.00, 30m ago
 *     r4: lot 4, qty 0.5, proceeds 100, cost 50, pnl +50 (created now)
 *   r4 net: 50 - (0.5/0.5)*1.00 - (0.5/1.0)*5.00 = 46.50
 *
 * Latest quote mid_price = 120.
 */
function seed(db: any): void {
  const insertFill = db.prepare(`
    INSERT INTO fills (id, signature, timestamp, side, base_qty, quote_qty, price, fee, simulated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertFill.run(1, 'live-buy-1', NOW - 100 * HOUR, 'BUY', 2.0, 200, 100, 0.5, 0);
  insertFill.run(2, 'live-buy-2', NOW - 2 * HOUR, 'BUY', 1.0, 110, 110, 0.3, 0);
  insertFill.run(3, 'live-sell-1', NOW - 1 * HOUR, 'SELL', 2.5, 300, 120, 0.4, 0);
  insertFill.run(4, 'live-buy-3', NOW - 50 * HOUR, 'BUY', 1.0, 130, 130, 0.2, 0);
  insertFill.run(5, 'live-sell-2', NOW - 49 * HOUR, 'SELL', 1.0, 125, 125, 0.2, 0);
  insertFill.run(6, 'SIM_buy-1', NOW - 1 * HOUR, 'BUY', 1.0, 100, 100, 5.0, 1);
  insertFill.run(7, 'SIM_sell-1', NOW - 0.5 * HOUR, 'SELL', 0.5, 100, 200, 1.0, 1);

  const insertLot = db.prepare(`
    INSERT INTO lots (id, opened_fill_id, opened_at, cost_basis, qty_original, qty_remaining, avg_cost_per_base, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertLot.run(1, 1, NOW - 100 * HOUR, 200, 2.0, 0.0, 100, 'CLOSED');
  insertLot.run(2, 2, NOW - 2 * HOUR, 110, 1.0, 0.5, 110, 'PARTIAL');
  insertLot.run(3, 4, NOW - 50 * HOUR, 130, 1.0, 0.0, 130, 'CLOSED');
  insertLot.run(4, 6, NOW - 1 * HOUR, 100, 1.0, 0.5, 100, 'PARTIAL');

  const insertRealization = db.prepare(`
    INSERT INTO realizations (id, sell_fill_id, lot_id, qty_sold, proceeds_quote, cost_quote, realized_pnl, realized_pnl_pct, hold_duration_seconds, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertRealization.run(1, 3, 1, 2.0, 240, 200, 40, 20, 60, NOW);
  insertRealization.run(2, 3, 2, 0.5, 60, 55, 5, 9.09, 60, NOW);
  insertRealization.run(3, 5, 3, 1.0, 125, 130, -5, -3.85, 60, NOW - 49 * HOUR);
  insertRealization.run(4, 7, 4, 0.5, 100, 50, 50, 100, 60, NOW);

  db.prepare(`
    INSERT INTO quotes (timestamp, buy_price, sell_price, mid_price, spread_pct)
    VALUES (?, ?, ?, ?, ?)
  `).run(NOW, 120.05, 119.95, 120, 0.083);
}

async function startServer(): Promise<void> {
  const app = express();
  app.use('/api/trades', createTradesRouter());
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
}

beforeEach(async () => {
  dbHolder.db = createTestDb();
  modeHolder.simMode = false;
  await startServer();
});

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  dbHolder.db?.close();
  dbHolder.db = null;
});

describe('GET /api/trades/summary (seeded)', () => {
  beforeEach(() => seed(dbHolder.db));

  it('reports exact gross, fees, and net realized P&L for live scope', async () => {
    const { status, body } = await get('/api/trades/summary');
    expect(status).toBe(200);
    const s = body.data;

    expect(s.totalTrades).toBe(5);
    expect(s.totalBuys).toBe(3);
    expect(s.totalSells).toBe(2);
    expect(s.totalVolume).toBe(865);
    expect(s.avgTradeSize).toBeCloseTo(173, 8);

    expect(s.realizedPnlGross).toBeCloseTo(40, 8); // 40 + 5 - 5
    expect(s.totalPnl).toBeCloseTo(40, 8); // legacy alias of gross
    expect(s.feesTotal).toBeCloseTo(1.6, 8); // 0.5 + 0.3 + 0.4 + 0.2 + 0.2
    expect(s.realizedPnlNet).toBeCloseTo(38.55, 8); // 39.18 + 4.77 - 5.40
  });

  it('reports net-of-fees P&L for today only (since local midnight)', async () => {
    const { body } = await get('/api/trades/summary');
    // r1 + r2 were created "now"; r3 was created 49h ago (before any midnight)
    expect(body.data.realizedPnlNetToday).toBeCloseTo(43.95, 8);
  });

  it('counts only fills from the last 24 hours', async () => {
    const { body } = await get('/api/trades/summary');
    // fills 2 (2h) and 3 (1h); fills 1/4/5 are older, sim fills out of scope
    expect(body.data.tradeCount24h).toBe(2);
  });

  it('computes winRate as the share of realizations with NET > 0', async () => {
    const { body } = await get('/api/trades/summary');
    // r1 and r2 are net-positive, r3 is net-negative -> 2/3
    expect(body.data.winRate).toBeCloseTo(2 / 3, 8);
  });

  it('marks open lots against the latest quote mid price', async () => {
    const { body } = await get('/api/trades/summary');
    const u = body.data.unrealized;
    expect(u.qty).toBeCloseTo(0.5, 8); // lot 2 remaining
    expect(u.avgCost).toBeCloseTo(110, 8);
    expect(u.currentPrice).toBe(120);
    expect(u.unrealizedPnl).toBeCloseTo(5, 8); // 0.5 * 120 - 55
  });

  it('scopes everything to simulated fills when simulation mode is on', async () => {
    modeHolder.simMode = true;
    const { body } = await get('/api/trades/summary');
    const s = body.data;

    expect(s.totalTrades).toBe(2);
    expect(s.realizedPnlGross).toBeCloseTo(50, 8);
    expect(s.feesTotal).toBeCloseTo(6.0, 8);
    expect(s.realizedPnlNet).toBeCloseTo(46.5, 8);
    expect(s.winRate).toBe(1);
    expect(s.tradeCount24h).toBe(2);
    expect(s.unrealized.qty).toBeCloseTo(0.5, 8); // lot 4 remaining
    expect(s.unrealized.unrealizedPnl).toBeCloseTo(10, 8); // 0.5 * 120 - 50
  });
});

describe('GET /api/trades/summary (empty database)', () => {
  it('returns zeros for every field — never null or NaN', async () => {
    const { status, body } = await get('/api/trades/summary');
    expect(status).toBe(200);
    expect(body.success).toBe(true);

    const s = body.data;
    for (const key of [
      'totalTrades',
      'totalBuys',
      'totalSells',
      'totalVolume',
      'totalPnl',
      'avgTradeSize',
      'realizedPnlGross',
      'feesTotal',
      'realizedPnlNet',
      'realizedPnlNetToday',
      'tradeCount24h',
      'winRate',
    ]) {
      expect(s[key], key).toBe(0);
    }
    for (const key of ['qty', 'avgCost', 'currentPrice', 'unrealizedPnl']) {
      expect(s.unrealized[key], `unrealized.${key}`).toBe(0);
    }
  });
});

describe('per-trade realized P&L on /api/trades', () => {
  beforeEach(() => seed(dbHolder.db));

  it('joins gross and net P&L onto SELL fills and nulls onto BUY fills', async () => {
    const { status, body } = await get('/api/trades?limit=100');
    expect(status).toBe(200);

    const bySig = Object.fromEntries(body.data.map((f: any) => [f.signature, f]));

    // SELL 3: gross 40 + 5; net = 45 - 0.40 (own fee) - 0.65 (buy fee shares)
    expect(bySig['live-sell-1'].realizedPnl).toBeCloseTo(45, 8);
    expect(bySig['live-sell-1'].realizedPnlNet).toBeCloseTo(43.95, 8);
    // SELL 5: gross -5; net = -5 - 0.20 - 0.20
    expect(bySig['live-sell-2'].realizedPnl).toBeCloseTo(-5, 8);
    expect(bySig['live-sell-2'].realizedPnlNet).toBeCloseTo(-5.4, 8);

    for (const sig of ['live-buy-1', 'live-buy-2', 'live-buy-3']) {
      expect(bySig[sig].realizedPnl).toBeNull();
      expect(bySig[sig].realizedPnlNet).toBeNull();
    }

    // The detailed realizations array is still attached to SELLs
    expect(bySig['live-sell-1'].realizations).toHaveLength(2);
  });

  it('exposes the same P&L on /api/trades/recent/latest', async () => {
    const { status, body } = await get('/api/trades/recent/latest?limit=100');
    expect(status).toBe(200);

    const bySig = Object.fromEntries(body.data.map((f: any) => [f.signature, f]));
    expect(bySig['live-sell-1'].realizedPnl).toBeCloseTo(45, 8);
    expect(bySig['live-sell-1'].realizedPnlNet).toBeCloseTo(43.95, 8);
    expect(bySig['live-buy-2'].realizedPnl).toBeNull();
    expect(bySig['live-buy-2'].realizedPnlNet).toBeNull();
  });

  it('exposes P&L on the single-fill endpoint too', async () => {
    const sell = await get('/api/trades/3');
    expect(sell.body.data.realizedPnl).toBeCloseTo(45, 8);
    expect(sell.body.data.realizedPnlNet).toBeCloseTo(43.95, 8);

    const buy = await get('/api/trades/1');
    expect(buy.body.data.realizedPnl).toBeNull();
    expect(buy.body.data.realizedPnlNet).toBeNull();
  });

  it('uses the simulated sell fill P&L when scoped to simulation', async () => {
    modeHolder.simMode = true;
    const { body } = await get('/api/trades');
    const sell = body.data.find((f: any) => f.signature === 'SIM_sell-1');
    expect(sell.realizedPnl).toBeCloseTo(50, 8);
    expect(sell.realizedPnlNet).toBeCloseTo(46.5, 8);
  });
});
