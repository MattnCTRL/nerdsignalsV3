/**
 * fill-parser tests: chain-truth parsing of Jupiter SOL/USDC swaps from
 * realistic getTransaction fixtures (versioned + legacy, fee, Jito tip,
 * wSOL + USDC token balance changes).
 */

import { describe, it, expect, vi } from 'vitest';
import { Connection, PublicKey } from '@solana/web3.js';
import { parseFillFromChain, JITO_TIP_ACCOUNTS } from '../../src/execution/fill-parser.js';
import {
  WALLET,
  TIP_ACCOUNT,
  buildBuyFixture,
  buildSellFixture,
  buildFailedTxFixture,
} from './fixtures.js';

const walletPubkey = new PublicKey(WALLET);

function mockConnection(fixture: any): Connection {
  return {
    getTransaction: vi.fn().mockResolvedValue(fixture),
  } as unknown as Connection;
}

describe('parseFillFromChain', () => {
  it('requests the transaction with version support at confirmed commitment', async () => {
    const connection = mockConnection(buildSellFixture());
    await parseFillFromChain(connection, 'sig', walletPubkey);

    expect(connection.getTransaction).toHaveBeenCalledWith('sig', {
      maxSupportedTransactionVersion: 0,
      commitment: 'confirmed',
    });
  });

  it('parses a USDC->SOL (BUY) versioned swap with fee, Jito tip and wSOL/USDC deltas', async () => {
    const connection = mockConnection(buildBuyFixture());
    const parsed = await parseFillFromChain(connection, 'buy-sig', walletPubkey);

    expect(parsed).not.toBeNull();
    expect(parsed!.txErr).toBe(false);
    expect(parsed!.slot).toBe(250_000_000);
    expect(parsed!.blockTime).toBe(1_735_000_000);

    // Native (+0.6 SOL - fee - tip) + wSOL (+0.05)
    expect(parsed!.solDelta).toBeCloseTo(0.649795, 9);
    expect(parsed!.usdcDelta).toBeCloseTo(-100, 9);
    expect(parsed!.feeLamports).toBe(105_000);
    // Tip account is in loadedAddresses.writable — exercises versioned key resolution
    expect(parsed!.tipLamports).toBe(100_000);

    // Swap leg excludes fee + tip
    expect(parsed!.swapSolQty).toBeCloseTo(0.65, 9);
    expect(parsed!.swapPrice).toBeCloseTo(100 / 0.65, 9);
    expect(parsed!.feeUsd).toBeCloseTo((205_000 / 1e9) * (100 / 0.65), 9);
  });

  it('parses a SOL->USDC (SELL) legacy swap with fee and no tip', async () => {
    const connection = mockConnection(buildSellFixture());
    const parsed = await parseFillFromChain(connection, 'sell-sig', walletPubkey);

    expect(parsed).not.toBeNull();
    expect(parsed!.txErr).toBe(false);
    expect(parsed!.solDelta).toBeCloseTo(-0.500105, 9);
    expect(parsed!.usdcDelta).toBeCloseTo(76, 9);
    expect(parsed!.feeLamports).toBe(105_000);
    expect(parsed!.tipLamports).toBe(0);
    expect(parsed!.swapSolQty).toBeCloseTo(0.5, 9);
    expect(parsed!.swapPrice).toBeCloseTo(152, 9);
    expect(parsed!.feeUsd).toBeCloseTo(0.000105 * 152, 9);
  });

  it('ignores token accounts owned by other wallets', async () => {
    // The BUY fixture contains a pool-owned USDC account whose balance grows
    // by 100 USDC — if it were counted, usdcDelta would be 0, not -100.
    const connection = mockConnection(buildBuyFixture());
    const parsed = await parseFillFromChain(connection, 'buy-sig', walletPubkey);

    expect(parsed!.usdcDelta).toBeCloseTo(-100, 9);
  });

  it('flags txErr and records no swap quantities for a landed-but-failed transaction', async () => {
    const connection = mockConnection(buildFailedTxFixture());
    const parsed = await parseFillFromChain(connection, 'failed-sig', walletPubkey);

    expect(parsed).not.toBeNull();
    expect(parsed!.txErr).toBe(true);
    // Only the fee left the wallet
    expect(parsed!.solDelta).toBeCloseTo(-0.000105, 9);
    expect(parsed!.usdcDelta).toBe(0);
    expect(parsed!.swapSolQty).toBeCloseTo(0, 9);
    expect(parsed!.swapPrice).toBe(0);
    expect(parsed!.feeUsd).toBe(0);
  });

  it('returns null when the transaction is not found on chain', async () => {
    const connection = mockConnection(null);
    const parsed = await parseFillFromChain(connection, 'missing-sig', walletPubkey);

    expect(parsed).toBeNull();
  });

  it('returns null when the transaction has no meta (not yet parseable)', async () => {
    const fixture = buildSellFixture();
    fixture.meta = null;
    const connection = mockConnection(fixture);

    const parsed = await parseFillFromChain(connection, 'no-meta-sig', walletPubkey);
    expect(parsed).toBeNull();
  });

  it('throws (fails closed) when the wallet is not part of the transaction', async () => {
    const otherWallet = new PublicKey('So11111111111111111111111111111111111111112');
    const connection = mockConnection(buildSellFixture());

    await expect(
      parseFillFromChain(connection, 'sell-sig', otherWallet)
    ).rejects.toThrow(/not found in account keys/);
  });

  it('hardcodes the 8 mainnet Jito tip accounts', () => {
    expect(JITO_TIP_ACCOUNTS).toHaveLength(8);
    expect(JITO_TIP_ACCOUNTS).toContain(TIP_ACCOUNT);
    // No duplicates
    expect(new Set(JITO_TIP_ACCOUNTS).size).toBe(8);
  });
});
