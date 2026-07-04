/**
 * Live-path safety sequence tests (mocked jupiter/solana clients):
 * sign → INSERT pending row → send → confirm-timeout → NO resubmission.
 * The pending row must exist BEFORE sendTransaction is called, and a second
 * executeTrade while the first is unresolved must never resubmit the same
 * signature (the loop-level gate lives in the runner; here the
 * pending_transactions UNIQUE(signature) constraint is the backstop).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type Database from 'better-sqlite3';
import {
  Keypair,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';
import bs58 from 'bs58';
import { createTestDb } from './test-db.js';
import { Trader } from '../../src/execution/trader.js';
import { PositionManager } from '../../src/execution/position-manager.js';
import { JupiterClient } from '../../src/execution/jupiter-client.js';
import { SolanaClient } from '../../src/execution/solana-client.js';
import type { ExecutionConfig } from '../../src/types/config.js';

const dbHolder = vi.hoisted(() => ({ db: null as any }));

vi.mock('../../src/lib/database.js', () => ({
  getDatabase: () => {
    if (!dbHolder.db) throw new Error('Test database not initialized');
    return dbHolder.db;
  },
}));

const jupiterMocks = vi.hoisted(() => ({
  getQuoteUSDCtoSOL: vi.fn(),
  getQuoteSOLtoUSDC: vi.fn(),
  getSwapTransaction: vi.fn(),
}));

const solanaMocks = vi.hoisted(() => ({
  getWallet: vi.fn(),
  getWalletPublicKey: vi.fn(),
  simulateTransaction: vi.fn(),
  sendTransaction: vi.fn(),
  confirmTransaction: vi.fn(),
  getRecentBlockhash: vi.fn(),
  getBlockHeight: vi.fn(),
  getSignatureStatusWithHistory: vi.fn(),
  getConnection: vi.fn(),
}));

vi.mock('../../src/execution/jupiter-client.js', () => ({
  JupiterClient: vi.fn(() => jupiterMocks),
}));

vi.mock('../../src/execution/solana-client.js', () => ({
  SolanaClient: vi.fn(() => solanaMocks),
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

const LAST_VALID_BLOCK_HEIGHT = 1000;

/** A real, signable v0 transaction so the trader can derive the signature. */
function buildSwapTransactionBase64(wallet: Keypair): string {
  const message = new TransactionMessage({
    payerKey: wallet.publicKey,
    recentBlockhash: bs58.encode(new Uint8Array(32).fill(7)),
    instructions: [
      SystemProgram.transfer({
        fromPubkey: wallet.publicKey,
        toPubkey: wallet.publicKey,
        lamports: 1,
      }),
    ],
  }).compileToV0Message();

  return Buffer.from(new VersionedTransaction(message).serialize()).toString('base64');
}

describe('Trader live path — never resubmit on ambiguity', () => {
  let db: Database.Database;
  let wallet: Keypair;
  let trader: Trader;
  let getTransactionMock: ReturnType<typeof vi.fn>;
  /** pending_transactions rows snapshotted at the moment sendTransaction runs. */
  let pendingRowsAtSendTime: any[];

  beforeEach(() => {
    db = createTestDb();
    dbHolder.db = db;
    wallet = Keypair.generate();
    pendingRowsAtSendTime = [];
    vi.clearAllMocks();

    jupiterMocks.getQuoteUSDCtoSOL.mockResolvedValue({
      inAmount: '100000000',
      outAmount: '650000000',
      swapMode: 'ExactIn',
      priceImpactPct: 0,
    });
    jupiterMocks.getSwapTransaction.mockResolvedValue({
      swapTransaction: buildSwapTransactionBase64(wallet),
      lastValidBlockHeight: LAST_VALID_BLOCK_HEIGHT,
    });

    getTransactionMock = vi.fn().mockResolvedValue(null);
    solanaMocks.getWallet.mockReturnValue(wallet);
    solanaMocks.getWalletPublicKey.mockReturnValue(wallet.publicKey);
    solanaMocks.getConnection.mockReturnValue({ getTransaction: getTransactionMock });
    solanaMocks.simulateTransaction.mockResolvedValue({ success: true, logs: [], error: null });
    solanaMocks.sendTransaction.mockImplementation(async (tx: VersionedTransaction) => {
      pendingRowsAtSendTime = db
        .prepare('SELECT signature, resolution, resolved_at FROM pending_transactions')
        .all();
      return bs58.encode(tx.signatures[0]!);
    });
    // Status unknown after polling: the ambiguous case.
    solanaMocks.confirmTransaction.mockImplementation(async (signature: string) => ({
      signature,
      slot: 0,
      confirmed: false,
      error: 'Confirmation timeout',
      timedOut: true,
    }));
    solanaMocks.getBlockHeight.mockResolvedValue(LAST_VALID_BLOCK_HEIGHT - 1);
    solanaMocks.getSignatureStatusWithHistory.mockResolvedValue(null);

    trader = new Trader(
      new JupiterClient({} as any),
      new SolanaClient({} as any),
      new PositionManager(false),
      executionConfig
    );
  });

  afterEach(() => {
    dbHolder.db = null;
    db.close();
  });

  it('records the pending row BEFORE sending, and confirm-timeout leaves it pending with no resubmit', async () => {
    const result = await trader.executeTrade({ side: 'BUY', notionalUsdc: 100 });

    expect(result.success).toBe(false);
    expect(result.pending).toBe(true);
    expect(result.signature).not.toBeNull();
    expect(result.fillId).toBeNull();

    // Exactly one send, and the pending row already existed (unresolved)
    // when sendTransaction ran — sign → insert → send order.
    expect(solanaMocks.sendTransaction).toHaveBeenCalledTimes(1);
    expect(pendingRowsAtSendTime).toHaveLength(1);
    expect(pendingRowsAtSendTime[0].signature).toBe(result.signature);
    expect(pendingRowsAtSendTime[0].resolution).toBeNull();
    expect(pendingRowsAtSendTime[0].resolved_at).toBeNull();

    // After the timeout the row is still unresolved and no fill exists.
    const row = db
      .prepare('SELECT * FROM pending_transactions WHERE signature = ?')
      .get(result.signature) as any;
    expect(row.resolution).toBeNull();
    expect(row.last_valid_block_height).toBe(LAST_VALID_BLOCK_HEIGHT);
    expect(db.prepare('SELECT COUNT(*) AS n FROM fills').get()).toEqual({ n: 0 });
  });

  it('a second executeTrade while unresolved never resubmits the same signature', async () => {
    const first = await trader.executeTrade({ side: 'BUY', notionalUsdc: 100 });
    expect(first.pending).toBe(true);
    expect(solanaMocks.sendTransaction).toHaveBeenCalledTimes(1);

    // Same swap tx (same blockhash/quote) → same derived signature. The
    // UNIQUE(signature) pending row blocks the insert BEFORE anything is
    // sent, so the ambiguous transaction is never resubmitted.
    const second = await trader.executeTrade({ side: 'BUY', notionalUsdc: 100 });

    expect(second.success).toBe(false);
    expect(second.error).toMatch(/UNIQUE constraint failed/i);
    expect(solanaMocks.sendTransaction).toHaveBeenCalledTimes(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pending_transactions').get()).toEqual({ n: 1 });
  });

  it('resolvePendingTransactions leaves an in-flight row pending and never sends anything', async () => {
    const result = await trader.executeTrade({ side: 'BUY', notionalUsdc: 100 });
    expect(result.pending).toBe(true);
    solanaMocks.sendTransaction.mockClear();

    // Not on chain yet, blockhash still valid → stays pending, nothing sent.
    const resolution = await trader.resolvePendingTransactions();

    expect(resolution.unresolved).toBe(1);
    expect(solanaMocks.sendTransaction).not.toHaveBeenCalled();
    const row = db
      .prepare('SELECT * FROM pending_transactions WHERE signature = ?')
      .get(result.signature) as any;
    expect(row.resolution).toBeNull();
  });

  it('send failure after the pending row is recorded stays pending — no retry', async () => {
    solanaMocks.sendTransaction.mockRejectedValue(new Error('blockhash not found'));

    const result = await trader.executeTrade({ side: 'BUY', notionalUsdc: 100 });

    expect(result.success).toBe(false);
    expect(result.pending).toBe(true);
    expect(result.signature).not.toBeNull();
    expect(solanaMocks.sendTransaction).toHaveBeenCalledTimes(1);

    // The ambiguous submission is preserved for resolution, not retried.
    const row = db
      .prepare('SELECT * FROM pending_transactions WHERE signature = ?')
      .get(result.signature) as any;
    expect(row).toBeDefined();
    expect(row.resolution).toBeNull();
  });
});
