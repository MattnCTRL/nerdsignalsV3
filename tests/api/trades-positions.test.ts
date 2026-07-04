/**
 * Trades/positions route tests: simulated and live fills must never mix.
 * List endpoints default to the CURRENT mode, honor an explicit
 * ?simulated=0|1|all override, and expose the simulated flag on every fill;
 * position summaries/lots/performance are scoped through the opening/sell
 * fill's simulated flag.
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
import { createPositionsRouter } from '../../src/api/routes/positions.js';

let server: Server;
let baseUrl: string;

async function get(path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${path}`);
  return { status: res.status, body: await res.json() };
}

function seed(db: any): void {
  const insertFill = db.prepare(`
    INSERT INTO fills (id, signature, timestamp, side, base_qty, quote_qty, price, simulated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  // Live: one buy opening a lot, one sell realizing part of it
  insertFill.run(1, 'live-buy', 1000, 'BUY', 1.0, 100, 100, 0);
  insertFill.run(2, 'live-sell', 2000, 'SELL', 0.5, 55, 110, 0);
  // Simulated: same shape, different prices
  insertFill.run(3, 'SIM_buy', 3000, 'BUY', 2.0, 180, 90, 1);
  insertFill.run(4, 'SIM_sell', 4000, 'SELL', 1.0, 95, 95, 1);

  const insertLot = db.prepare(`
    INSERT INTO lots (id, opened_fill_id, opened_at, cost_basis, qty_original, qty_remaining, avg_cost_per_base, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertLot.run(1, 1, 1000, 100, 1.0, 0.5, 100, 'PARTIAL');
  insertLot.run(2, 3, 3000, 180, 2.0, 1.0, 90, 'PARTIAL');

  const insertRealization = db.prepare(`
    INSERT INTO realizations (sell_fill_id, lot_id, qty_sold, proceeds_quote, cost_quote, realized_pnl, realized_pnl_pct, hold_duration_seconds)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertRealization.run(2, 1, 0.5, 55, 50, 5, 10, 1);
  insertRealization.run(4, 2, 1.0, 95, 90, 5, 5.56, 1);

  db.prepare(`
    INSERT INTO quotes (timestamp, buy_price, sell_price, mid_price, spread_pct)
    VALUES (?, ?, ?, ?, ?)
  `).run(5000, 120.1, 119.9, 120, 0.17);
}

beforeEach(async () => {
  dbHolder.db = createTestDb();
  seed(dbHolder.db);
  modeHolder.simMode = false;

  const app = express();
  app.use('/api/trades', createTradesRouter());
  app.use('/api/positions', createPositionsRouter());
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  dbHolder.db?.close();
  dbHolder.db = null;
});

describe('GET /api/trades', () => {
  it('defaults to live fills when simulation mode is off', async () => {
    const { status, body } = await get('/api/trades');
    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data).toHaveLength(2);
    expect(body.data.map((f: any) => f.signature).sort()).toEqual(['live-buy', 'live-sell']);
    for (const fill of body.data) {
      expect(fill.simulated).toBe(0);
    }
    expect(body.pagination.total).toBe(2);
  });

  it('defaults to simulated fills when simulation mode is on', async () => {
    modeHolder.simMode = true;
    const { status, body } = await get('/api/trades');
    expect(status).toBe(200);
    expect(body.data).toHaveLength(2);
    for (const fill of body.data) {
      expect(fill.simulated).toBe(1);
    }
  });

  it('honors an explicit ?simulated=1 override in live mode', async () => {
    const { status, body } = await get('/api/trades?simulated=1');
    expect(status).toBe(200);
    expect(body.data).toHaveLength(2);
    for (const fill of body.data) {
      expect(fill.simulated).toBe(1);
    }
  });

  it('returns everything with ?simulated=all', async () => {
    const { status, body } = await get('/api/trades?simulated=all');
    expect(status).toBe(200);
    expect(body.data).toHaveLength(4);
    expect(body.pagination.total).toBe(4);
  });

  it('rejects an invalid simulated value', async () => {
    const { status, body } = await get('/api/trades?simulated=2');
    expect(status).toBe(400);
    expect(body.success).toBe(false);
  });
});

describe('GET /api/trades/summary', () => {
  it('scopes totals and P&L to the current mode', async () => {
    const live = await get('/api/trades/summary');
    expect(live.status).toBe(200);
    expect(live.body.data.totalTrades).toBe(2);
    expect(live.body.data.totalBuys).toBe(1);
    expect(live.body.data.totalSells).toBe(1);
    expect(live.body.data.totalVolume).toBe(155);
    expect(live.body.data.totalPnl).toBe(5);

    modeHolder.simMode = true;
    const sim = await get('/api/trades/summary');
    expect(sim.body.data.totalTrades).toBe(2);
    expect(sim.body.data.totalVolume).toBe(275);
    expect(sim.body.data.totalPnl).toBe(5);
  });

  it('honors ?simulated=all', async () => {
    const { body } = await get('/api/trades/summary?simulated=all');
    expect(body.data.totalTrades).toBe(4);
    expect(body.data.totalPnl).toBe(10);
  });
});

describe('GET /api/trades/recent/latest', () => {
  it('scopes to the current mode and includes the simulated flag', async () => {
    const { status, body } = await get('/api/trades/recent/latest');
    expect(status).toBe(200);
    expect(body.data).toHaveLength(2);
    for (const fill of body.data) {
      expect(fill.simulated).toBe(0);
    }
  });
});

describe('GET /api/trades/realizations/all', () => {
  it('scopes realizations through the sell fill mode', async () => {
    const live = await get('/api/trades/realizations/all');
    expect(live.status).toBe(200);
    expect(live.body.data).toHaveLength(1);
    expect(live.body.data[0].simulated).toBe(0);

    modeHolder.simMode = true;
    const sim = await get('/api/trades/realizations/all');
    expect(sim.body.data).toHaveLength(1);
    expect(sim.body.data[0].simulated).toBe(1);
  });
});

describe('GET /api/trades/:id', () => {
  it('includes the simulated flag on a single fill', async () => {
    const live = await get('/api/trades/1');
    expect(live.status).toBe(200);
    expect(live.body.data.simulated).toBe(0);

    const sim = await get('/api/trades/3');
    expect(sim.body.data.simulated).toBe(1);
  });
});

describe('GET /api/positions/summary', () => {
  it('scopes lots and performance to live mode', async () => {
    const { status, body } = await get('/api/positions/summary');
    expect(status).toBe(200);
    expect(body.data.summary.openLots).toBe(1);
    expect(body.data.summary.totalQty).toBe(0.5);
    expect(body.data.openLots[0].openedFillId).toBe(1);
    expect(body.data.performance.totalTrades).toBe(1);
    expect(body.data.performance.totalPnl).toBe(5);
  });

  it('scopes lots and performance to simulation mode', async () => {
    modeHolder.simMode = true;
    const { body } = await get('/api/positions/summary');
    expect(body.data.summary.openLots).toBe(1);
    expect(body.data.summary.totalQty).toBe(1.0);
    expect(body.data.openLots[0].openedFillId).toBe(3);
    expect(body.data.performance.totalTrades).toBe(1);
  });
});

describe('GET /api/positions/lots', () => {
  it('returns only lots opened in the current mode', async () => {
    const live = await get('/api/positions/lots');
    expect(live.status).toBe(200);
    expect(live.body.data).toHaveLength(1);
    expect(live.body.data[0].openedFillId).toBe(1);

    modeHolder.simMode = true;
    const sim = await get('/api/positions/lots');
    expect(sim.body.data).toHaveLength(1);
    expect(sim.body.data[0].openedFillId).toBe(3);
  });
});

describe('GET /api/positions/performance', () => {
  it('scopes realized performance to the current mode', async () => {
    const live = await get('/api/positions/performance');
    expect(live.status).toBe(200);
    expect(live.body.data.totalTrades).toBe(1);
    expect(live.body.data.totalPnl).toBe(5);
  });
});
