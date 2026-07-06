/**
 * Chart-markers endpoint tests: GET /api/trades/chart-markers must return
 * window-scoped fills plus lot buy->sell tracer segments (realization joined
 * through the lot to its opening fill), mode-filtered, with dust realizations
 * excluded — the data behind the dashboard's trade overlay.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import { createTestDb } from '../execution/test-db.js';

const dbHolder = vi.hoisted(() => ({ db: null as any }));
const modeHolder = vi.hoisted(() => ({ simMode: true }));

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

async function get(path: string): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${path}`);
  return { status: res.status, body: await res.json() };
}

let fillCounter = 0;

function seedFill(opts: {
  ts: number;
  side: 'BUY' | 'SELL';
  qty: number;
  price: number;
  simulated?: number;
}): number {
  fillCounter += 1;
  const fill = dbHolder.db
    .prepare(
      `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, confirmed_at, simulated)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0.01, ?, ?)`
    )
    .run(
      `SIG_CM_${fillCounter}`,
      opts.ts,
      opts.side,
      opts.qty,
      opts.qty * opts.price,
      opts.price,
      opts.ts,
      opts.simulated ?? 1
    );
  return fill.lastInsertRowid as number;
}

function seedLotForFill(buyFillId: number, ts: number, qty: number, cost: number): number {
  const lot = dbHolder.db
    .prepare(
      `INSERT INTO lots (opened_fill_id, opened_at, cost_basis, qty_original, qty_remaining, avg_cost_per_base, status, closed_at)
       VALUES (?, ?, ?, ?, 0, ?, 'CLOSED', ?)`
    )
    .run(buyFillId, ts, qty * cost, qty, cost, ts + 1000);
  return lot.lastInsertRowid as number;
}

function seedRealization(sellFillId: number, lotId: number, qty: number, proceeds: number, cost: number): void {
  dbHolder.db
    .prepare(
      `INSERT INTO realizations (sell_fill_id, lot_id, qty_sold, proceeds_quote, cost_quote, realized_pnl, realized_pnl_pct, hold_duration_seconds)
       VALUES (?, ?, ?, ?, ?, ?, ?, 600)`
    )
    .run(sellFillId, lotId, qty, proceeds, cost, proceeds - cost, ((proceeds - cost) / cost) * 100);
}

/** Full round trip: BUY at buyTs/buyPrice -> lot -> SELL at sellTs/sellPrice -> realization. */
function seedRoundTrip(buyTs: number, buyPrice: number, sellTs: number, sellPrice: number, qty = 0.61): {
  buyFillId: number;
  sellFillId: number;
} {
  const buyFillId = seedFill({ ts: buyTs, side: 'BUY', qty, price: buyPrice });
  const lotId = seedLotForFill(buyFillId, buyTs, qty, buyPrice);
  const sellFillId = seedFill({ ts: sellTs, side: 'SELL', qty, price: sellPrice });
  seedRealization(sellFillId, lotId, qty, qty * sellPrice, qty * buyPrice);
  return { buyFillId, sellFillId };
}

beforeEach(async () => {
  dbHolder.db = createTestDb();
  modeHolder.simMode = true;
  fillCounter = 0;

  const app = express();
  app.use('/api/trades', createTradesRouter());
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

describe('GET /api/trades/chart-markers', () => {
  it('returns window-scoped fills and a trace joining the sell back to its buy fill', async () => {
    const T = 1_000_000_000_000;
    seedRoundTrip(T + 60_000, 82.0, T + 600_000, 82.5);

    const { status, body } = await get(`/api/trades/chart-markers?since_ms=${T}`);

    expect(status).toBe(200);
    expect(body.data.fills).toHaveLength(2);
    expect(body.data.fills[0]).toMatchObject({ side: 'BUY', price: 82.0 });
    expect(body.data.fills[1]).toMatchObject({ side: 'SELL', price: 82.5 });

    expect(body.data.traces).toHaveLength(1);
    const trace = body.data.traces[0];
    expect(trace.buy_ts).toBe(T + 60_000);
    expect(trace.buy_price).toBe(82.0);
    expect(trace.sell_ts).toBe(T + 600_000);
    expect(trace.sell_price).toBe(82.5);
    expect(trace.pnl_net).toBeGreaterThan(0); // profitable round trip, net of fees
  });

  it('includes a trace whose BUY predates the window when its SELL is inside', async () => {
    const T = 1_000_000_000_000;
    seedRoundTrip(T - 3_600_000, 82.0, T + 60_000, 81.0); // losing trade, buy off-window

    const { body } = await get(`/api/trades/chart-markers?since_ms=${T}`);

    // Only the sell fill is in the window...
    expect(body.data.fills).toHaveLength(1);
    expect(body.data.fills[0].side).toBe('SELL');
    // ...but the trace still carries the original off-window buy end
    expect(body.data.traces).toHaveLength(1);
    expect(body.data.traces[0].buy_ts).toBe(T - 3_600_000);
    expect(body.data.traces[0].pnl_net).toBeLessThan(0);
  });

  it('excludes fills before the window, dust realizations, and the other mode', async () => {
    const T = 1_000_000_000_000;
    // Before the window entirely
    seedFill({ ts: T - 60_000, side: 'BUY', qty: 0.6, price: 82.0 });
    // Dust realization: qty * price < $1 must not produce a trace
    const buyFillId = seedFill({ ts: T + 1_000, side: 'BUY', qty: 0.01, price: 82.0 });
    const lotId = seedLotForFill(buyFillId, T + 1_000, 0.01, 82.0);
    const dustSell = seedFill({ ts: T + 2_000, side: 'SELL', qty: 0.01, price: 82.5 });
    seedRealization(dustSell, lotId, 0.01, 0.825, 0.82);
    // Live-mode fill invisible in sim mode
    seedFill({ ts: T + 3_000, side: 'BUY', qty: 0.6, price: 82.0, simulated: 0 });

    const { body } = await get(`/api/trades/chart-markers?since_ms=${T}`);

    expect(body.data.fills).toHaveLength(2); // the dust buy+sell fills (in window, sim)
    expect(body.data.traces).toHaveLength(0); // dust trace filtered
  });

  it('rejects a malformed since_ms', async () => {
    const { status } = await get('/api/trades/chart-markers?since_ms=notanumber');
    expect(status).toBe(400);
  });
});
