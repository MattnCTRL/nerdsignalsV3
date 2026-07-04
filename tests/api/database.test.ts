/**
 * Database monitor + /api/database route tests.
 *
 * Covers:
 * - cumulative operation counters since server start (per-table
 *   inserts/deletes plus rolling ops-per-minute), fed by the polling monitor
 * - the enriched GET /api/database/stats payload: table names with
 *   human-readable labels and categories, accurate row counts, latest rows
 * - backward compatibility of GET /api/database/tables (flat name -> count)
 * - additive stats attached to broadcast database_operation events
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import type Database from 'better-sqlite3';
import { createTestDb } from '../execution/test-db.js';

const dbHolder = vi.hoisted(() => ({ db: null as any }));
const wsMocks = vi.hoisted(() => ({ broadcastDatabaseOperation: vi.fn() }));

vi.mock('../../src/lib/database.js', () => ({
  getDatabase: () => {
    if (!dbHolder.db) throw new Error('Test database not initialized');
    return dbHolder.db;
  },
}));

vi.mock('../../src/api/websocket.js', () => ({
  broadcastDatabaseOperation: wsMocks.broadcastDatabaseOperation,
}));

import databaseRouter from '../../src/api/routes/database.js';
import {
  startDatabaseMonitor,
  stopDatabaseMonitor,
  getOperationStatistics,
  resetOperationStatistics,
  getTableStatistics,
  getEnhancedTableStatistics,
  TABLE_METADATA,
} from '../../src/api/database-monitor.js';

let db: Database.Database;

function insertQuote(price: number): void {
  db.prepare(
    `INSERT INTO quotes (timestamp, buy_price, sell_price, mid_price, spread_pct)
     VALUES (?, ?, ?, ?, ?)`
  ).run(Date.now(), price + 0.01, price - 0.01, price, 0.02);
}

function insertFill(signature: string): void {
  db.prepare(
    `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, simulated)
     VALUES (?, ?, 'BUY', 1.5, 120, 80, 1)`
  ).run(signature, Date.now());
}

beforeEach(() => {
  db = createTestDb();
  dbHolder.db = db;
  wsMocks.broadcastDatabaseOperation.mockClear();
  resetOperationStatistics();
});

afterEach(() => {
  stopDatabaseMonitor();
  vi.useRealTimers();
  dbHolder.db = null;
  db.close();
});

describe('database monitor cumulative counters', () => {
  it('accumulates per-table inserts and deletes across poll ticks', () => {
    vi.useFakeTimers();
    insertQuote(80); // pre-existing row: must NOT count as an operation

    startDatabaseMonitor(500);
    expect(getOperationStatistics().totalOperations).toBe(0);

    insertQuote(81);
    insertQuote(82);
    insertFill('SIG_A');
    vi.advanceTimersByTime(500);

    let stats = getOperationStatistics();
    expect(stats.totalOperations).toBe(3);
    expect(stats.byTable.quotes!.inserts).toBe(2);
    expect(stats.byTable.fills!.inserts).toBe(1);
    expect(stats.byTable.quotes!.lastOperationAt).not.toBeNull();

    // Counters are cumulative: a second tick adds to the same totals
    insertQuote(83);
    db.prepare('DELETE FROM fills').run();
    vi.advanceTimersByTime(500);

    stats = getOperationStatistics();
    expect(stats.byTable.quotes!.inserts).toBe(3);
    expect(stats.byTable.fills!.deletes).toBe(1);
    expect(stats.byTable.fills!.total).toBe(2);
    expect(stats.totalOperations).toBe(5);
    expect(stats.startedAt).not.toBeNull();
  });

  it('reports ops-per-minute over a rolling 60s window', () => {
    vi.useFakeTimers();
    startDatabaseMonitor(500);

    insertQuote(80);
    vi.advanceTimersByTime(500);
    expect(getOperationStatistics().opsPerMinute).toBe(1);
    expect(getOperationStatistics().byTable.quotes!.opsPerMinute).toBe(1);

    // After the window passes, the rolling rate decays but cumulative stays
    vi.advanceTimersByTime(61_000);
    const stats = getOperationStatistics();
    expect(stats.opsPerMinute).toBe(0);
    expect(stats.byTable.quotes!.opsPerMinute).toBe(0);
    expect(stats.byTable.quotes!.inserts).toBe(1);
  });

  it('keeps cumulative counters across a monitor stop/start', () => {
    vi.useFakeTimers();
    startDatabaseMonitor(500);
    insertQuote(80);
    vi.advanceTimersByTime(500);
    stopDatabaseMonitor();

    expect(getOperationStatistics().totalOperations).toBe(1);

    startDatabaseMonitor(500);
    insertQuote(81);
    vi.advanceTimersByTime(500);
    expect(getOperationStatistics().totalOperations).toBe(2);
  });

  it('broadcasts database_operation events with additive stats fields', () => {
    vi.useFakeTimers();
    startDatabaseMonitor(500);

    insertQuote(80);
    insertQuote(81);
    vi.advanceTimersByTime(500);

    const call = wsMocks.broadcastDatabaseOperation.mock.calls.find(
      (args) => args[0] === 'quotes'
    );
    expect(call).toBeDefined();
    const [table, operation, rowData, rowCount, stats] = call!;
    expect(table).toBe('quotes');
    expect(operation).toBe('INSERT');
    expect(rowData).toMatchObject({ mid_price: 81 });
    expect(rowCount).toBe(2);
    expect(stats).toMatchObject({ tableRowCount: 2, totalOpsSinceStart: 2 });
    expect(stats.opsPerMinute).toBeGreaterThanOrEqual(2);
  });
});

describe('enhanced table statistics', () => {
  it('returns names, labels, categories, accurate counts, and latest rows', () => {
    insertQuote(80);
    insertQuote(81);
    insertQuote(82);
    insertFill('SIG_B');

    const tables = getEnhancedTableStatistics(2);
    expect(tables).toHaveLength(Object.keys(TABLE_METADATA).length);

    const quotes = tables.find((t) => t.name === 'quotes')!;
    expect(quotes.label).toBe('Price Quotes');
    expect(quotes.category).toBe('market');
    expect(quotes.rowCount).toBe(3);
    // Latest rows, most recent first, capped at the requested limit
    expect(quotes.latestRows).toHaveLength(2);
    expect(quotes.latestRows[0]).toMatchObject({ mid_price: 82 });
    expect(quotes.latestRows[1]).toMatchObject({ mid_price: 81 });

    const fills = tables.find((t) => t.name === 'fills')!;
    expect(fills.category).toBe('trading');
    expect(fills.rowCount).toBe(1);

    // The schema seeds one SYSTEM_INIT row into events
    const events = tables.find((t) => t.name === 'events')!;
    expect(events.category).toBe('system');
    expect(events.rowCount).toBe(1);

    const metrics = tables.find((t) => t.name === 'metrics')!;
    expect(metrics.category).toBe('system');
    expect(metrics.rowCount).toBe(0);
    expect(metrics.latestRows).toEqual([]);
  });
});

describe('/api/database routes', () => {
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    const app = express();
    app.use('/api/database', databaseRouter);
    await new Promise<void>((resolveListen) => {
      server = app.listen(0, () => resolveListen());
    });
    const address = server.address();
    if (typeof address === 'object' && address) {
      baseUrl = `http://127.0.0.1:${address.port}`;
    }
  });

  afterEach(async () => {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  });

  it('GET /tables keeps the original flat name -> count shape', async () => {
    insertQuote(80);
    insertQuote(81);

    const res = await fetch(`${baseUrl}/api/database/tables`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data.quotes).toBe(2);
    expect(body.data.fills).toBe(0);
    // Flat numeric map — no nested objects (backward compatibility)
    for (const value of Object.values(body.data)) {
      expect(typeof value).toBe('number');
    }
    expect(getTableStatistics().quotes).toBe(2);
  });

  it('GET /stats returns totals, operation counters, and enriched tables', async () => {
    // Accumulate one observed operation before hitting the endpoint
    vi.useFakeTimers();
    startDatabaseMonitor(500);
    insertQuote(80);
    vi.advanceTimersByTime(500);
    stopDatabaseMonitor();
    vi.useRealTimers();

    insertFill('SIG_C');

    const res = await fetch(`${baseUrl}/api/database/stats`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);

    const { totals, operations, tables, startedAt } = body.data;
    expect(startedAt).not.toBeNull();
    expect(totals.tables).toBe(Object.keys(TABLE_METADATA).length);
    expect(totals.rows).toBe(3); // 1 quote + 1 fill + 1 seeded SYSTEM_INIT event
    expect(totals.operationsSinceStart).toBe(1);
    expect(typeof totals.opsPerMinute).toBe('number');

    expect(operations.quotes.inserts).toBe(1);
    expect(operations.quotes.total).toBe(1);
    expect(operations.fills.total).toBe(0);

    const quotes = tables.find((t: any) => t.name === 'quotes');
    expect(quotes).toMatchObject({
      name: 'quotes',
      label: 'Price Quotes',
      category: 'market',
      rowCount: 1,
    });
    expect(quotes.latestRows).toHaveLength(1);
    expect(quotes.latestRows[0].mid_price).toBe(80);
  });
});
