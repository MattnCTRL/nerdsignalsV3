/**
 * Hand-crafted getTransaction fixtures for Jupiter SOL/USDC swaps.
 * Shapes mirror @solana/web3.js VersionedTransactionResponse (json parsed).
 */

import { WSOL_MINT, USDC_MINT } from '../../src/execution/fill-parser.js';

/** The trading wallet (valid base58 pubkey). */
export const WALLET = 'Fg6PaFpoGXkYsidMpWTK6W2BeZ7FEfcYkg476zPFsLnS';

export const WALLET_WSOL_ATA = '7UX2i7SucgLMQcfZ75s3VXmZZY4YRUyJN9X1RgfMoDUi';
export const WALLET_USDC_ATA = '9vNYXEehFV8V1jxzjH7Sv3BBh9CWDe3ybYaB6ZBF6Mdn';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const JUPITER_PROGRAM = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4';
export const POOL_AUTHORITY = '5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1';
export const POOL_USDC_ACCOUNT = 'HXk3B7dXZKzR5DrKN4sc9CVCVGzvfkzD7FSkH8xifTBE';
export const ORACLE_ACCOUNT = 'H6ARHf6YXhGYeQfUzQNGk6rDNnLBQKrenN712K4AQJEG';

/** One of the well-known Jito mainnet tip accounts. */
export const TIP_ACCOUNT = '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5';

export interface FixtureOverrides {
  meta?: Record<string, unknown>;
  slot?: number;
  blockTime?: number | null;
}

/**
 * BUY: 100 USDC -> 0.65 SOL (0.6 SOL received natively via unwrap +
 * 0.05 SOL kept as wSOL). Versioned (v0) transaction with loadedAddresses,
 * fee 105_000 lamports and a 100_000 lamport Jito tip.
 *
 * Expected parse:
 *   solDelta   = 0.599795 + 0.05     = 0.649795
 *   usdcDelta  = 150 - 250           = -100
 *   feeLamports= 105_000, tipLamports = 100_000
 *   swapSolQty = |0.649795 + 0.000205| = 0.65
 *   swapPrice  = 100 / 0.65          = 153.846153...
 *   feeUsd     = 0.000205 * swapPrice = 0.031538...
 */
export function buildBuyFixture(overrides: FixtureOverrides = {}): any {
  // Combined key order: static..., loaded writable..., loaded readonly...
  // static:  0 wallet, 1 wsol ata, 2 usdc ata, 3 token program, 4 jupiter
  // writable: 5 tip account, 6 pool usdc account
  // readonly: 7 oracle
  return {
    slot: overrides.slot ?? 250_000_000,
    blockTime: overrides.blockTime !== undefined ? overrides.blockTime : 1_735_000_000,
    transaction: {
      message: {
        // Versioned message: staticAccountKeys (no legacy accountKeys field)
        staticAccountKeys: [
          WALLET,
          WALLET_WSOL_ATA,
          WALLET_USDC_ATA,
          TOKEN_PROGRAM,
          JUPITER_PROGRAM,
        ],
        addressTableLookups: [{ accountKey: 'someLookupTable', writableIndexes: [0, 1], readonlyIndexes: [2] }],
      },
      signatures: ['BUYSIGNATURE1111111111111111111111111111111111111111111111111111'],
    },
    version: 0,
    meta: {
      err: null,
      fee: 105_000,
      loadedAddresses: {
        writable: [TIP_ACCOUNT, POOL_USDC_ACCOUNT],
        readonly: [ORACLE_ACCOUNT],
      },
      preBalances: [
        5_000_000_000, // wallet
        2_039_280 + 1_000_000_000, // wsol ata (rent + 1 wSOL)
        2_039_280, // usdc ata
        1, // token program
        1, // jupiter program
        10_000_000_000, // tip account
        3_039_280, // pool usdc account
        1_500_000, // oracle
      ],
      postBalances: [
        5_599_795_000, // wallet: +0.6 SOL native - fee(105k) - tip(100k)
        2_039_280 + 1_050_000_000, // wsol ata (+0.05 wSOL)
        2_039_280,
        1,
        1,
        10_000_100_000, // tip account +100_000
        3_039_280,
        1_500_000,
      ],
      preTokenBalances: [
        {
          accountIndex: 1,
          mint: WSOL_MINT,
          owner: WALLET,
          uiTokenAmount: { amount: '1000000000', decimals: 9, uiAmount: 1.0, uiAmountString: '1' },
        },
        {
          accountIndex: 2,
          mint: USDC_MINT,
          owner: WALLET,
          uiTokenAmount: { amount: '250000000', decimals: 6, uiAmount: 250.0, uiAmountString: '250' },
        },
        // Pool-owned USDC account: must be ignored (owner !== wallet)
        {
          accountIndex: 6,
          mint: USDC_MINT,
          owner: POOL_AUTHORITY,
          uiTokenAmount: { amount: '5000000000000', decimals: 6, uiAmount: 5_000_000, uiAmountString: '5000000' },
        },
      ],
      postTokenBalances: [
        {
          accountIndex: 1,
          mint: WSOL_MINT,
          owner: WALLET,
          uiTokenAmount: { amount: '1050000000', decimals: 9, uiAmount: 1.05, uiAmountString: '1.05' },
        },
        {
          accountIndex: 2,
          mint: USDC_MINT,
          owner: WALLET,
          uiTokenAmount: { amount: '150000000', decimals: 6, uiAmount: 150.0, uiAmountString: '150' },
        },
        {
          accountIndex: 6,
          mint: USDC_MINT,
          owner: POOL_AUTHORITY,
          uiTokenAmount: { amount: '5000100000000', decimals: 6, uiAmount: 5_000_100, uiAmountString: '5000100' },
        },
      ],
      ...(overrides.meta ?? {}),
    },
  };
}

/**
 * SELL: 0.5 SOL -> 76 USDC. Legacy message (accountKeys), no lookup tables,
 * no Jito tip. Fee 105_000 lamports.
 *
 * Expected parse:
 *   solDelta   = -0.500105 (native) + 0 (wSOL unchanged) = -0.500105
 *   usdcDelta  = 226 - 150 = +76
 *   feeLamports= 105_000, tipLamports = 0
 *   swapSolQty = |-0.500105 + 0.000105| = 0.5
 *   swapPrice  = 76 / 0.5 = 152
 *   feeUsd     = 0.000105 * 152 = 0.01596
 */
export function buildSellFixture(overrides: FixtureOverrides = {}): any {
  // keys: 0 wallet, 1 wsol ata, 2 usdc ata, 3 token program, 4 jupiter
  return {
    slot: overrides.slot ?? 250_000_100,
    blockTime: overrides.blockTime !== undefined ? overrides.blockTime : 1_735_000_100,
    transaction: {
      message: {
        // Legacy message shape
        accountKeys: [WALLET, WALLET_WSOL_ATA, WALLET_USDC_ATA, TOKEN_PROGRAM, JUPITER_PROGRAM],
      },
      signatures: ['SELLSIGNATURE111111111111111111111111111111111111111111111111111'],
    },
    meta: {
      err: null,
      fee: 105_000,
      preBalances: [5_000_000_000, 2_039_280 + 500_000_000, 2_039_280, 1, 1],
      postBalances: [4_499_895_000, 2_039_280 + 500_000_000, 2_039_280, 1, 1],
      preTokenBalances: [
        {
          accountIndex: 1,
          mint: WSOL_MINT,
          owner: WALLET,
          uiTokenAmount: { amount: '500000000', decimals: 9, uiAmount: 0.5, uiAmountString: '0.5' },
        },
        {
          accountIndex: 2,
          mint: USDC_MINT,
          owner: WALLET,
          uiTokenAmount: { amount: '150000000', decimals: 6, uiAmount: 150.0, uiAmountString: '150' },
        },
      ],
      postTokenBalances: [
        {
          accountIndex: 1,
          mint: WSOL_MINT,
          owner: WALLET,
          uiTokenAmount: { amount: '500000000', decimals: 9, uiAmount: 0.5, uiAmountString: '0.5' },
        },
        {
          accountIndex: 2,
          mint: USDC_MINT,
          owner: WALLET,
          uiTokenAmount: { amount: '226000000', decimals: 6, uiAmount: 226.0, uiAmountString: '226' },
        },
      ],
      ...(overrides.meta ?? {}),
    },
  };
}

/**
 * A transaction that LANDED but FAILED on chain: only the fee was consumed.
 * meta.err is set — must never produce a fill.
 */
export function buildFailedTxFixture(): any {
  return {
    slot: 250_000_200,
    blockTime: 1_735_000_200,
    transaction: {
      message: {
        accountKeys: [WALLET, WALLET_USDC_ATA, TOKEN_PROGRAM, JUPITER_PROGRAM],
      },
      signatures: ['FAILEDSIGNATURE1111111111111111111111111111111111111111111111111'],
    },
    meta: {
      err: { InstructionError: [2, { Custom: 6001 }] },
      fee: 105_000,
      preBalances: [5_000_000_000, 2_039_280, 1, 1],
      postBalances: [4_999_895_000, 2_039_280, 1, 1],
      preTokenBalances: [],
      postTokenBalances: [],
    },
  };
}
