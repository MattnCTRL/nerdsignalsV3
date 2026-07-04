/**
 * Pending-transaction resolution state machine tests:
 * found → ingest (chain-truth fill + lots, or 'failed' when the tx errored);
 * not found + past lastValidBlockHeight → 'expired';
 * not found otherwise → left unresolved. Idempotent across calls.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type Database from 'better-sqlite3';
import { PublicKey } from '@solana/web3.js';
import { createTestDb } from './test-db.js';
import { Trader } from '../../src/execution/trader.js';
import { PositionManager } from '../../src/execution/position-manager.js';
import type { ExecutionConfig } from '../../src/types/config.js';
import {
  WALLET,
  buildBuyFixture,
  buildSellFixture,
  buildFailedTxFixture,
} from './fixtures.js';

const dbHolder = vi.hoisted(() => ({ db: null as any }));

vi.mock('../../src/lib/database.js', () => ({
  getDatabase: () => {
    if (!dbHolder.db) throw new Error('Test database not initialized');
    return dbHolder.db;
  },
}));

const executionConfig: ExecutionConfig = {
  loop_interval_seconds: 30,
  min_trade_usdc: 10,
  max_trade_usdc: 1000,
  max_slippage_bps: 50,
  priority_fee_lamports: 100_000,
  confirmation: { commitment: 'confirmed', timeout_seconds: 30, max_retries: 3 },
  cooldown_seconds: 60,
  max_orders_per_loop: 1,
  max_trades_per_hour: 12,
};

describe('Trader.resolvePendingTransactions', () => {
  let db: Database.Database;
  let getTransactionMock: ReturnType<typeof vi.fn>;
  let getBlockHeightMock: ReturnType<typeof vi.fn>;
  let getSignatureStatusMock: ReturnType<typeof vi.fn>;
  let trader: Trader;

  function makeSolanaClientMock() {
    return {
      getConnection: () => ({ getTransaction: getTransactionMock }),
      getWalletPublicKey: () => new PublicKey(WALLET),
      getBlockHeight: getBlockHeightMock,
      getSignatureStatusWithHistory: getSignatureStatusMock,
    } as any;
  }

  function insertPending(
    signature: string,
    side: 'BUY' | 'SELL',
    lastValidBlockHeight: number | null
  ): void {
    db.prepare(
      `INSERT INTO pending_transactions
         (signature, side, notional_usdc, quote_json, last_valid_block_height, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).run(signature, side, 100, null, lastValidBlockHeight, Date.now());
  }

  function getPendingRow(signature: string): any {
    return db
      .prepare('SELECT * FROM pending_transactions WHERE signature = ?')
      .get(signature);
  }

  beforeEach(() => {
    db = createTestDb();
    dbHolder.db = db;
    getTransactionMock = vi.fn();
    getBlockHeightMock = vi.fn();
    getSignatureStatusMock = vi.fn().mockResolvedValue(null);

    trader = new Trader(
      {} as any, // JupiterClient — not used by resolution
      makeSolanaClientMock(),
      new PositionManager(false),
      executionConfig
    );
  });

  afterEach(() => {
    dbHolder.db = null;
    db.close();
  });

  it('returns 0 unresolved and touches nothing when there are no pending rows', async () => {
    const result = await trader.resolvePendingTransactions();

    expect(result).toEqual({ unresolved: 0 });
    expect(getTransactionMock).not.toHaveBeenCalled();
    expect(getBlockHeightMock).not.toHaveBeenCalled();
  });

  it('ingests a found successful BUY: chain-truth fill, lot, row confirmed', async () => {
    insertPending('buy-sig', 'BUY', 1000);
    getTransactionMock.mockResolvedValue(buildBuyFixture());

    const result = await trader.resolvePendingTransactions();
    expect(result.unresolved).toBe(0);

    const row = getPendingRow('buy-sig');
    expect(row.resolution).toBe('confirmed');
    expect(row.resolved_at).not.toBeNull();

    // Fill uses REAL chain deltas, not the quote
    const fill = db.prepare('SELECT * FROM fills WHERE signature = ?').get('buy-sig') as any;
    expect(fill).toBeDefined();
    expect(fill.side).toBe('BUY');
    expect(fill.simulated).toBe(0);
    expect(fill.base_qty).toBeCloseTo(0.65, 9); // swapSolQty
    expect(fill.quote_qty).toBeCloseTo(100, 9); // |usdcDelta|
    expect(fill.price).toBeCloseTo(100 / 0.65, 6); // swapPrice
    expect(fill.fee).toBeCloseTo((205_000 / 1e9) * (100 / 0.65), 8); // feeUsd (fee + tip)
    expect(fill.fee_lamports).toBe(105_000);
    expect(fill.tip_lamports).toBe(100_000);
    expect(fill.slot).toBe(250_000_000);

    // Lot created from the fill
    const lots = db.prepare("SELECT * FROM lots WHERE status IN ('OPEN','PARTIAL')").all() as any[];
    expect(lots).toHaveLength(1);
    expect(lots[0].qty_original).toBeCloseTo(0.65, 9);
  });

  it('ingests a found SELL and reduces existing lots', async () => {
    // Seed an open live BUY lot of 1 SOL @ 140
    const seed = db
      .prepare(
        `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, confirmed_at, simulated)
         VALUES ('seed-buy', ?, 'BUY', 1.0, 140.0, 140.0, 1, 0, ?, 0)`
      )
      .run(Date.now() - 60_000, Date.now() - 60_000);
    new PositionManager(false).createLot(seed.lastInsertRowid as number);

    insertPending('sell-sig', 'SELL', 1000);
    getTransactionMock.mockResolvedValue(buildSellFixture());

    const result = await trader.resolvePendingTransactions();
    expect(result.unresolved).toBe(0);

    expect(getPendingRow('sell-sig').resolution).toBe('confirmed');

    const fill = db.prepare('SELECT * FROM fills WHERE signature = ?').get('sell-sig') as any;
    expect(fill.side).toBe('SELL');
    expect(fill.base_qty).toBeCloseTo(0.5, 9);
    expect(fill.quote_qty).toBeCloseTo(76, 9);
    expect(fill.price).toBeCloseTo(152, 9);

    // Lot reduced and PnL realized against the seeded lot
    const lot = db.prepare('SELECT * FROM lots').get() as any;
    expect(lot.qty_remaining).toBeCloseTo(0.5, 9);
    const realizations = db.prepare('SELECT * FROM realizations').all() as any[];
    expect(realizations).toHaveLength(1);
    expect(realizations[0].qty_sold).toBeCloseTo(0.5, 9);
    expect(realizations[0].proceeds_quote).toBeCloseTo(76, 6);
  });

  it("marks a landed-but-failed transaction 'failed', stores NO fill, and ledgers the fee burn", async () => {
    insertPending('failed-sig', 'BUY', 1000);
    getTransactionMock.mockResolvedValue(buildFailedTxFixture());

    const result = await trader.resolvePendingTransactions();
    expect(result.unresolved).toBe(0);

    const row = getPendingRow('failed-sig');
    expect(row.resolution).toBe('failed');
    expect(row.fee_lamports).toBe(105_000); // burned fee kept countable
    expect(db.prepare('SELECT COUNT(*) AS n FROM fills').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM lots').get()).toEqual({ n: 0 });

    // TX_FAILED_ONCHAIN event recorded with the burned fee
    const events = db
      .prepare("SELECT * FROM events WHERE event_type = 'TX_FAILED_ONCHAIN'")
      .all() as any[];
    expect(events).toHaveLength(1);
    expect(events[0].severity).toBe('ERROR');
    const data = JSON.parse(events[0].data);
    expect(data.signature).toBe('failed-sig');
    expect(data.feeLamports).toBe(105_000);

    // Already-resolved rows are skipped: no duplicate event on the next pass
    await trader.resolvePendingTransactions();
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM events WHERE event_type = 'TX_FAILED_ONCHAIN'").get()
    ).toEqual({ n: 1 });
  });

  it("marks 'expired' only after the history re-check also misses at finalized height", async () => {
    insertPending('gone-sig', 'BUY', 1000);
    getTransactionMock.mockResolvedValue(null);
    getBlockHeightMock.mockResolvedValue(1001);
    getSignatureStatusMock.mockResolvedValue(null);

    const result = await trader.resolvePendingTransactions();
    expect(result.unresolved).toBe(0);

    expect(getPendingRow('gone-sig').resolution).toBe('expired');
    expect(db.prepare('SELECT COUNT(*) AS n FROM fills').get()).toEqual({ n: 0 });

    // Expiry must be measured against FINALIZED height and re-checked
    // against full signature history before being declared.
    expect(getBlockHeightMock).toHaveBeenCalledWith('finalized');
    expect(getSignatureStatusMock).toHaveBeenCalledWith('gone-sig');
  });

  it('keeps the row pending when getTransaction misses but the signature exists in history', async () => {
    insertPending('landed-sig', 'BUY', 1000);
    getTransactionMock.mockResolvedValue(null);
    getBlockHeightMock.mockResolvedValue(1001); // past lastValidBlockHeight
    getSignatureStatusMock.mockResolvedValue({
      slot: 999,
      err: null,
      confirmationStatus: 'finalized',
    });

    const result = await trader.resolvePendingTransactions();
    expect(result.unresolved).toBe(1);

    const row = getPendingRow('landed-sig');
    expect(row.resolution).toBeNull();
    expect(row.resolved_at).toBeNull();
  });

  it('leaves the row unresolved when not found and the blockhash is still valid', async () => {
    insertPending('inflight-sig', 'BUY', 1000);
    getTransactionMock.mockResolvedValue(null);
    getBlockHeightMock.mockResolvedValue(999);

    const result = await trader.resolvePendingTransactions();
    expect(result.unresolved).toBe(1);

    const row = getPendingRow('inflight-sig');
    expect(row.resolution).toBeNull();
    expect(row.resolved_at).toBeNull();
    // No expiry candidacy → no history re-check needed yet
    expect(getSignatureStatusMock).not.toHaveBeenCalled();
  });

  it('leaves the row unresolved when not found and it has no lastValidBlockHeight (never expires blind)', async () => {
    insertPending('no-height-sig', 'BUY', null);
    getTransactionMock.mockResolvedValue(null);
    getBlockHeightMock.mockResolvedValue(999_999_999);

    const result = await trader.resolvePendingTransactions();
    expect(result.unresolved).toBe(1);
    expect(getPendingRow('no-height-sig').resolution).toBeNull();
  });

  it('leaves the row unresolved when parsing throws (fail closed)', async () => {
    insertPending('alien-sig', 'BUY', 1000);
    // Transaction found but our wallet is not among its account keys → parser throws
    const fixture = buildSellFixture();
    fixture.transaction.message.accountKeys = fixture.transaction.message.accountKeys.slice(1);
    getTransactionMock.mockResolvedValue(fixture);

    const result = await trader.resolvePendingTransactions();
    expect(result.unresolved).toBe(1);
    expect(getPendingRow('alien-sig').resolution).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS n FROM fills').get()).toEqual({ n: 0 });
  });

  it('is idempotent: re-resolving a signature never duplicates the fill or lot', async () => {
    insertPending('buy-sig', 'BUY', 1000);
    getTransactionMock.mockResolvedValue(buildBuyFixture());

    await trader.resolvePendingTransactions();

    // Second call with everything already resolved: no chain queries, no changes
    getTransactionMock.mockClear();
    const second = await trader.resolvePendingTransactions();
    expect(second.unresolved).toBe(0);
    expect(getTransactionMock).not.toHaveBeenCalled();

    // Force the row back to unresolved (e.g. crash between fill insert and
    // row resolution) — the fill must NOT be duplicated on re-ingest.
    db.prepare(
      'UPDATE pending_transactions SET resolved_at = NULL, resolution = NULL WHERE signature = ?'
    ).run('buy-sig');

    const third = await trader.resolvePendingTransactions();
    expect(third.unresolved).toBe(0);
    expect(getPendingRow('buy-sig').resolution).toBe('confirmed');
    expect(db.prepare('SELECT COUNT(*) AS n FROM fills').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM lots').get()).toEqual({ n: 1 });
  });

  it("rejects a fill with zero USDC delta: resolution 'failed', NO fill stored", async () => {
    insertPending('zero-usdc-sig', 'SELL', 1000);
    const fixture = buildSellFixture();
    // USDC balance unchanged: post equals pre (150) → usdcDelta === 0
    fixture.meta.postTokenBalances[1].uiTokenAmount.amount = '150000000';
    fixture.meta.postTokenBalances[1].uiTokenAmount.uiAmount = 150.0;
    getTransactionMock.mockResolvedValue(fixture);

    const result = await trader.resolvePendingTransactions();
    expect(result.unresolved).toBe(0);

    const row = getPendingRow('zero-usdc-sig');
    expect(row.resolution).toBe('failed');
    expect(row.fee_lamports).toBe(105_000); // fee was still burned on chain
    expect(db.prepare('SELECT COUNT(*) AS n FROM fills').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM lots').get()).toEqual({ n: 0 });
  });

  it("rejects a fill with zero swap SOL quantity: resolution 'failed', NO fill stored", async () => {
    insertPending('zero-sol-sig', 'SELL', 1000);
    const fixture = buildSellFixture();
    // Only the fee left the wallet → solDelta + fee = 0 → swapSolQty === 0
    fixture.meta.postBalances[0] = 4_999_895_000;
    getTransactionMock.mockResolvedValue(fixture);

    const result = await trader.resolvePendingTransactions();
    expect(result.unresolved).toBe(0);

    expect(getPendingRow('zero-sol-sig').resolution).toBe('failed');
    expect(db.prepare('SELECT COUNT(*) AS n FROM fills').get()).toEqual({ n: 0 });
  });

  it('records an OVERSOLD_POSITION event when a SELL exceeds open lots — no throw', async () => {
    // No open lots at all: the whole 0.5 SOL sell is unmatched (> 0.001 dust).
    insertPending('oversell-sig', 'SELL', 1000);
    getTransactionMock.mockResolvedValue(buildSellFixture());

    const result = await trader.resolvePendingTransactions();
    expect(result.unresolved).toBe(0);

    // The fill already happened on chain, so it is still recorded.
    expect(getPendingRow('oversell-sig').resolution).toBe('confirmed');
    expect(db.prepare('SELECT COUNT(*) AS n FROM fills').get()).toEqual({ n: 1 });

    const events = db
      .prepare("SELECT * FROM events WHERE event_type = 'OVERSOLD_POSITION'")
      .all() as any[];
    expect(events).toHaveLength(1);
    expect(events[0].severity).toBe('ERROR');
    const data = JSON.parse(events[0].data);
    expect(data.unmatchedQty).toBeCloseTo(0.5, 9);
    expect(data.simulated).toBe(false);
  });

  it('getLiveFeeLamportsSince sums live fill fees+tips plus failed-tx burns since ts', async () => {
    const t0 = 1_000_000;
    const insertFill = db.prepare(
      `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, fee_lamports, tip_lamports, confirmed_at, simulated)
       VALUES (?, ?, 'BUY', 1, 150, 150, 1, 0.03, ?, ?, ?, ?)`
    );
    insertFill.run('live-in', t0 + 1, 105_000, 100_000, t0 + 1, 0); // counted: 205_000
    insertFill.run('live-before', t0 - 1, 999_999, 0, t0 - 1, 0); // before ts
    insertFill.run('sim-in', t0 + 1, 105_000, 0, t0 + 1, 1); // simulated
    db.prepare(
      `INSERT INTO fills (signature, timestamp, side, base_qty, quote_qty, price, slot, fee, confirmed_at, simulated)
       VALUES ('legacy-in', ?, 'BUY', 1, 150, 150, 1, 0.03, ?, 0)`
    ).run(t0 + 1, t0 + 1); // NULL lamport columns count as 0

    const insertResolved = db.prepare(
      `INSERT INTO pending_transactions (signature, side, notional_usdc, created_at, resolved_at, resolution, fee_lamports)
       VALUES (?, 'BUY', 100, ?, ?, ?, ?)`
    );
    insertResolved.run('failed-in', t0 + 5, t0 + 60_000, 'failed', 30_000); // counted
    insertResolved.run('failed-before', t0 - 5, t0 + 60_000, 'failed', 40_000); // before ts
    insertResolved.run('confirmed-in', t0 + 5, t0 + 60_000, 'confirmed', null); // fee on its fill

    expect(trader.getLiveFeeLamportsSince(t0)).toBe(205_000 + 30_000);
    expect(trader.getLiveFeeLamportsSince(t0 + 10)).toBe(0);
  });

  it('processes multiple pending rows independently in one pass', async () => {
    insertPending('buy-sig', 'BUY', 1000);
    insertPending('gone-sig', 'SELL', 900);
    insertPending('inflight-sig', 'SELL', 5000);

    getTransactionMock.mockImplementation(async (sig: string) => {
      if (sig === 'buy-sig') return buildBuyFixture();
      return null;
    });
    getBlockHeightMock.mockResolvedValue(1001); // > 900, < 5000

    const result = await trader.resolvePendingTransactions();
    expect(result.unresolved).toBe(1);

    expect(getPendingRow('buy-sig').resolution).toBe('confirmed');
    expect(getPendingRow('gone-sig').resolution).toBe('expired');
    expect(getPendingRow('inflight-sig').resolution).toBeNull();
  });
});
