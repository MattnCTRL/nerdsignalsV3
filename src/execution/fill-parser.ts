/**
 * Fill Parser
 * Chain-truth fill accounting: derives the ACTUAL executed quantities, price
 * and fees for a wallet from a confirmed transaction's balance deltas.
 * Never trusts quotes — only what landed on chain.
 */

import { Connection, PublicKey } from '@solana/web3.js';
import { getLogger } from '../lib/logger.js';

const logger = getLogger('fill-parser');

export const WSOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

/**
 * Well-known Jito mainnet tip accounts.
 * Must stay in sync with JITO_TIP_ACCOUNTS in src/execution/jito-client.ts.
 */
export const JITO_TIP_ACCOUNTS: readonly string[] = [
  '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5',
  'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe',
  'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY',
  'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
  'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh',
  'ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt',
  'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL',
  '3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT',
];

const JITO_TIP_ACCOUNT_SET = new Set(JITO_TIP_ACCOUNTS);

export interface ParsedFill {
  signature: string;
  slot: number;
  blockTime: number | null;
  solDelta: number;        // net wallet SOL change incl. all fees/tips (native + wSOL accounts)
  usdcDelta: number;       // net wallet USDC change
  feeLamports: number;     // meta.fee (base + priority)
  tipLamports: number;     // transfers to known Jito tip accounts within the tx, else 0
  swapSolQty: number;      // |solDelta + (feeLamports + tipLamports)/1e9| — the swap-leg SOL qty
  swapPrice: number;       // |usdcDelta| / swapSolQty — pure swap execution price
  feeUsd: number;          // (feeLamports + tipLamports)/1e9 * swapPrice
  txErr: boolean;          // meta.err != null → landed but FAILED (no fill!)
}

interface TokenBalanceRow {
  accountIndex: number;
  mint: string;
  owner?: string;
  uiTokenAmount: {
    amount: string;
    decimals: number;
    uiAmount: number | null;
    uiAmountString?: string;
  };
}

/**
 * Normalize an account key (PublicKey object or base58 string) to base58.
 */
function keyToBase58(key: unknown): string {
  if (typeof key === 'string') {
    return key;
  }
  if (key && typeof (key as PublicKey).toBase58 === 'function') {
    return (key as PublicKey).toBase58();
  }
  return String(key);
}

/**
 * Token amount from raw amount + decimals (uiAmount can be null).
 */
function tokenAmount(row: TokenBalanceRow): number {
  return Number(row.uiTokenAmount.amount) / 10 ** row.uiTokenAmount.decimals;
}

/**
 * Net delta across all of the wallet's token accounts for a given mint.
 */
function walletTokenDelta(
  preTokenBalances: TokenBalanceRow[],
  postTokenBalances: TokenBalanceRow[],
  walletB58: string,
  mint: string
): number {
  const matches = (row: TokenBalanceRow): boolean =>
    row.owner === walletB58 && row.mint === mint;

  const accountIndices = new Set<number>();
  for (const row of preTokenBalances) {
    if (matches(row)) accountIndices.add(row.accountIndex);
  }
  for (const row of postTokenBalances) {
    if (matches(row)) accountIndices.add(row.accountIndex);
  }

  let delta = 0;
  for (const accountIndex of accountIndices) {
    const pre = preTokenBalances.find((r) => r.accountIndex === accountIndex && matches(r));
    const post = postTokenBalances.find((r) => r.accountIndex === accountIndex && matches(r));
    delta += (post ? tokenAmount(post) : 0) - (pre ? tokenAmount(pre) : 0);
  }

  return delta;
}

/**
 * Parse a fill from the chain for the given signature and wallet.
 * Returns null if the transaction is not found on chain (or not yet
 * parseable — e.g. meta missing). Throws if the transaction is found but
 * does not involve the wallet (fail closed: never fabricate a fill).
 */
export async function parseFillFromChain(
  connection: Connection,
  signature: string,
  walletPubkey: PublicKey
): Promise<ParsedFill | null> {
  const tx = await connection.getTransaction(signature, {
    maxSupportedTransactionVersion: 0,
    commitment: 'confirmed',
  });

  if (!tx) {
    return null;
  }

  const meta = tx.meta;
  if (!meta) {
    // Found but not parseable yet — treat as not found so the caller keeps
    // the transaction pending instead of recording a fabricated fill.
    logger.warn({ signature }, 'Transaction found but meta is missing; treating as unresolved');
    return null;
  }

  // Account keys: handle both versioned (staticAccountKeys + loadedAddresses)
  // and legacy (accountKeys) messages. pre/postBalances are ordered as
  // [static..., loaded writable..., loaded readonly...].
  const message = tx.transaction.message as {
    staticAccountKeys?: unknown[];
    accountKeys?: unknown[];
  };
  const staticKeys: unknown[] = message.staticAccountKeys ?? message.accountKeys ?? [];
  const loaded = meta.loadedAddresses;
  const accountKeys: string[] = [
    ...staticKeys,
    ...(loaded?.writable ?? []),
    ...(loaded?.readonly ?? []),
  ].map(keyToBase58);

  const walletB58 = walletPubkey.toBase58();
  const walletIndex = accountKeys.indexOf(walletB58);
  if (walletIndex === -1) {
    throw new Error(
      `Wallet ${walletB58} not found in account keys of transaction ${signature} — refusing to parse fill`
    );
  }

  const preLamports = meta.preBalances?.[walletIndex];
  const postLamports = meta.postBalances?.[walletIndex];
  if (typeof preLamports !== 'number' || typeof postLamports !== 'number') {
    throw new Error(
      `Missing pre/post balance for wallet index ${walletIndex} in transaction ${signature}`
    );
  }

  const nativeSolDelta = (postLamports - preLamports) / 1e9;

  const preTokenBalances = (meta.preTokenBalances ?? []) as TokenBalanceRow[];
  const postTokenBalances = (meta.postTokenBalances ?? []) as TokenBalanceRow[];

  const wsolDelta = walletTokenDelta(preTokenBalances, postTokenBalances, walletB58, WSOL_MINT);
  const usdcDelta = walletTokenDelta(preTokenBalances, postTokenBalances, walletB58, USDC_MINT);

  const solDelta = nativeSolDelta + wsolDelta;
  const feeLamports = meta.fee ?? 0;

  // Jito tips: lamports gained by any well-known tip account within this tx.
  let tipLamports = 0;
  for (let i = 0; i < accountKeys.length; i++) {
    if (i === walletIndex) continue;
    const key = accountKeys[i];
    if (key === undefined || !JITO_TIP_ACCOUNT_SET.has(key)) continue;
    const pre = meta.preBalances?.[i] ?? 0;
    const post = meta.postBalances?.[i] ?? 0;
    const gain = post - pre;
    if (gain > 0) {
      tipLamports += gain;
    }
  }

  const txErr = meta.err != null;
  const totalFeeSol = (feeLamports + tipLamports) / 1e9;
  const swapSolQty = Math.abs(solDelta + totalFeeSol);
  const swapPrice = swapSolQty > 0 ? Math.abs(usdcDelta) / swapSolQty : 0;
  const feeUsd = totalFeeSol * swapPrice;

  const parsed: ParsedFill = {
    signature,
    slot: tx.slot,
    blockTime: tx.blockTime ?? null,
    solDelta,
    usdcDelta,
    feeLamports,
    tipLamports,
    swapSolQty,
    swapPrice,
    feeUsd,
    txErr,
  };

  logger.debug(
    {
      signature,
      slot: parsed.slot,
      solDelta,
      usdcDelta,
      feeLamports,
      tipLamports,
      swapSolQty,
      swapPrice,
      txErr,
    },
    'Parsed fill from chain'
  );

  return parsed;
}
