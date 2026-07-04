/**
 * Fee-accounting migration tests: an EXISTING database created before
 * migration 005 must gain fills.fee_lamports / fills.tip_lamports and
 * pending_transactions.fee_lamports at initialization, idempotently.
 * Uses the real database module (no mocks).
 */

import { describe, it, expect, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { initializeDatabase, closeDatabase } from '../../src/lib/database.js';
import type { Config } from '../../src/types/config.js';

const OLD_SCHEMA = `
  CREATE TABLE quotes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp INTEGER NOT NULL,
    buy_price REAL NOT NULL,
    sell_price REAL NOT NULL,
    mid_price REAL NOT NULL,
    spread_pct REAL NOT NULL,
    route_sell TEXT,
    route_buy TEXT,
    min_out_sell TEXT,
    min_out_buy TEXT,
    route_info TEXT,
    created_at INTEGER
  );
  CREATE TABLE fills (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    signature TEXT UNIQUE NOT NULL,
    timestamp INTEGER NOT NULL,
    side TEXT NOT NULL CHECK(side IN ('BUY', 'SELL')),
    base_qty REAL NOT NULL,
    quote_qty REAL NOT NULL,
    price REAL NOT NULL,
    slot INTEGER,
    fee REAL DEFAULT 0,
    jupiter_route TEXT,
    confirmed_at INTEGER,
    simulated INTEGER DEFAULT 0 CHECK(simulated IN (0, 1)),
    created_at INTEGER
  );
  CREATE TABLE pending_transactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    signature TEXT UNIQUE NOT NULL,
    side TEXT NOT NULL CHECK (side IN ('BUY','SELL')),
    notional_usdc REAL NOT NULL,
    quote_json TEXT,
    last_valid_block_height INTEGER,
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    resolution TEXT CHECK (resolution IN ('confirmed','failed','expired'))
  );
`;

function columnNames(db: Database.Database, table: string): string[] {
  return (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map((c) => c.name);
}

function makeConfig(dbPath: string): Config {
  return {
    environment: 'test',
    database: { path: dbPath, wal_mode: false, busy_timeout_ms: 1000 },
  } as unknown as Config;
}

describe('applyMigrations — fee accounting columns (migration 005)', () => {
  let dir: string;

  afterEach(() => {
    closeDatabase();
    rmSync(dir, { recursive: true, force: true });
  });

  it('adds the lamport fee columns to a pre-005 database and is idempotent', () => {
    dir = mkdtempSync(join(tmpdir(), 'nerdsignals-migration-'));
    const dbPath = join(dir, 'old.db');

    // Build a database as it existed before migration 005.
    const seed = new Database(dbPath);
    seed.exec(OLD_SCHEMA);
    seed
      .prepare(
        `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, simulated)
         VALUES ('legacy-fill', 1, 'BUY', 1, 150, 150, 1, 0.03, 0)`
      )
      .run();
    seed.close();

    const db = initializeDatabase(makeConfig(dbPath));

    expect(columnNames(db, 'fills')).toEqual(
      expect.arrayContaining(['fee_lamports', 'tip_lamports'])
    );
    expect(columnNames(db, 'pending_transactions')).toEqual(
      expect.arrayContaining(['fee_lamports'])
    );

    // Legacy rows survive with NULL lamport columns.
    const legacy = db
      .prepare('SELECT fee_lamports, tip_lamports FROM fills WHERE signature = ?')
      .get('legacy-fill') as any;
    expect(legacy.fee_lamports).toBeNull();
    expect(legacy.tip_lamports).toBeNull();

    // New-style inserts work post-migration.
    db.prepare(
      `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, fee_lamports, tip_lamports, simulated)
       VALUES ('new-fill', 2, 'BUY', 1, 150, 150, 2, 0.03, 105000, 100000, 0)`
    ).run();

    // Re-initialization must not attempt duplicate ALTERs.
    closeDatabase();
    const db2 = initializeDatabase(makeConfig(dbPath));
    expect(columnNames(db2, 'fills')).toEqual(
      expect.arrayContaining(['fee_lamports', 'tip_lamports'])
    );
    const row = db2
      .prepare('SELECT fee_lamports, tip_lamports FROM fills WHERE signature = ?')
      .get('new-fill') as any;
    expect(row).toEqual({ fee_lamports: 105000, tip_lamports: 100000 });
  });
});
