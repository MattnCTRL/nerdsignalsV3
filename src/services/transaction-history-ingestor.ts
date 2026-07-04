#!/usr/bin/env node
/**
 * Transaction History Ingestor Service
 *
 * One-time ingestion of the last 30 SOL/USDC transactions from the wallet.
 * Filters out spam and only includes legitimate SOL/USDC swap transactions.
 */

import { Connection, PublicKey, ParsedTransactionWithMeta } from '@solana/web3.js';
import { loadConfig } from '../lib/config-loader.js';
import { initializeDatabase, getDatabase } from '../lib/database.js';
import { initializeLogger, getLogger } from '../lib/logger.js';
import type { Config } from '../types/config.js';

const logger = getLogger('transaction-history-ingestor');

// Token mint addresses
const SOL_MINT = 'So11111111111111111111111111111111111111112';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

// Known DEX program IDs (Jupiter, Raydium, Orca, etc.)
const KNOWN_DEX_PROGRAMS = [
  'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4', // Jupiter V6
  'JUP4Fb2cqiRUcaTHdrPC8h2gNsA2ETXiPDD33WcGuJB', // Jupiter V4
  '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8', // Raydium AMM
  '9W959DqEETiGZocYWCQPaJ6sBmUzgfxXfqGeTEdp3aQP', // Orca Whirlpool
];

interface TransactionRecord {
  signature: string;
  timestamp: number;
  type: 'buy' | 'sell';
  solAmount: number;
  usdcAmount: number;
  price: number;
  program: string;
}

class TransactionHistoryIngestor {
  private config: Config;
  private connection: Connection;
  private walletPublicKey!: PublicKey;

  constructor(config: Config) {
    this.config = config;
    this.connection = new Connection(config.rpc.primary_endpoint, {
      commitment: config.rpc.commitment as any,
      confirmTransactionInitialTimeout: config.rpc.timeout_ms,
    });
  }

  /**
   * Initialize the service
   */
  async initialize(): Promise<void> {
    logger.info('Initializing Transaction History Ingestor Service');

    // Load wallet to get public key
    const fs = await import('fs');
    const walletData = JSON.parse(fs.readFileSync(this.config.wallet.keypair_path, 'utf-8'));
    const walletKeypair = Array.isArray(walletData) ? walletData : walletData.secretKey;

    // We only need the public key
    const { Keypair } = await import('@solana/web3.js');
    const keypair = Keypair.fromSecretKey(new Uint8Array(walletKeypair));
    this.walletPublicKey = keypair.publicKey;

    logger.info({ publicKey: this.walletPublicKey.toBase58() }, 'Wallet public key loaded');
  }

  /**
   * Check if a transaction involves SOL/USDC swap
   */
  private isSOLUSDCSwap(transaction: ParsedTransactionWithMeta): boolean {
    if (!transaction.meta || !transaction.transaction.message) {
      return false;
    }

    // Check if transaction involves known DEX programs
    const programIds = transaction.transaction.message.instructions
      .map((ix: any) => ix.programId?.toBase58())
      .filter(Boolean);

    const hasKnownDex = programIds.some((pid: string) => KNOWN_DEX_PROGRAMS.includes(pid));
    if (!hasKnownDex) {
      return false;
    }

    // Check for SOL and USDC token changes
    const accountKeys = transaction.transaction.message.accountKeys.map(k => k.pubkey.toBase58());
    const hasSOL = accountKeys.includes(SOL_MINT) || transaction.meta.postBalances.length > 0;
    const hasUSDC = (() => {
      // Check if any of the accounts are USDC token accounts
      const tokenBalances = transaction.meta?.postTokenBalances || [];
      return tokenBalances.some(tb => tb.mint === USDC_MINT);
    })();

    return hasSOL && hasUSDC;
  }

  /**
   * Extract transaction details
   */
  private extractTransactionDetails(
    transaction: ParsedTransactionWithMeta,
    signature: string
  ): TransactionRecord | null {
    try {
      if (!transaction.meta || !transaction.blockTime) {
        return null;
      }

      // Get pre and post token balances for USDC
      const preTokenBalances = transaction.meta.preTokenBalances || [];
      const postTokenBalances = transaction.meta.postTokenBalances || [];

      const usdcPreBalance = preTokenBalances.find(tb => tb.mint === USDC_MINT);
      const usdcPostBalance = postTokenBalances.find(tb => tb.mint === USDC_MINT);

      if (!usdcPreBalance || !usdcPostBalance) {
        return null;
      }

      const usdcChange = (usdcPostBalance.uiTokenAmount.uiAmount || 0) -
                         (usdcPreBalance.uiTokenAmount.uiAmount || 0);

      // Get SOL balance change (in lamports)
      const solChange = (transaction.meta.postBalances[0] || 0) -
                       (transaction.meta.preBalances[0] || 0);
      const solChangeAmount = Math.abs(solChange) / 1e9;

      // Determine transaction type
      const type = usdcChange > 0 ? 'sell' : 'buy'; // If USDC increased, we sold SOL
      const usdcAmount = Math.abs(usdcChange);
      const solAmount = solChangeAmount;

      // Calculate price
      const price = usdcAmount / solAmount;

      // Get program ID
      const programId = transaction.transaction.message.instructions[0]?.programId?.toBase58() || 'unknown';

      return {
        signature,
        timestamp: transaction.blockTime * 1000,
        type,
        solAmount,
        usdcAmount,
        price,
        program: programId,
      };
    } catch (error) {
      logger.warn({ error, signature }, 'Failed to extract transaction details');
      return null;
    }
  }

  /**
   * Fetch transaction history
   */
  private async fetchTransactionHistory(limit: number = 50): Promise<TransactionRecord[]> {
    logger.info({ limit }, 'Fetching transaction signatures');

    const signatures = await this.connection.getSignaturesForAddress(
      this.walletPublicKey,
      { limit },
      'confirmed'
    );

    logger.info({ count: signatures.length }, 'Found signatures, fetching transaction details');

    const transactions: TransactionRecord[] = [];

    // Fetch transactions in batches
    for (let i = 0; i < signatures.length; i++) {
      const sig = signatures[i];
      if (!sig) continue;

      try {
        logger.debug({ signature: sig.signature, index: i + 1, total: signatures.length },
          'Fetching transaction details');

        const tx = await this.connection.getParsedTransaction(sig.signature, {
          maxSupportedTransactionVersion: 0,
        });

        if (!tx) {
          logger.debug({ signature: sig.signature }, 'Transaction not found');
          continue;
        }

        // Check if this is a SOL/USDC swap
        if (this.isSOLUSDCSwap(tx)) {
          const details = this.extractTransactionDetails(tx, sig.signature);
          if (details) {
            transactions.push(details);
            logger.info({
              signature: details.signature,
              type: details.type,
              solAmount: details.solAmount.toFixed(4),
              usdcAmount: details.usdcAmount.toFixed(2),
              price: details.price.toFixed(2),
            }, 'Found SOL/USDC swap transaction');
          }
        }

        // Stop if we have 30 valid transactions
        if (transactions.length >= 30) {
          break;
        }
      } catch (error) {
        logger.warn({ error, signature: sig.signature }, 'Error fetching transaction');
        continue;
      } finally {
        // Throttle EVERY iteration (success AND error path). The previous
        // 100ms sleep sat on the success path only, so an error-heavy run
        // `continue`d past it and could burst getParsedTransaction past the
        // Helius rate cap. 250ms => <=4 req/s regardless of outcome.
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }

    return transactions;
  }

  /**
   * Store transactions in database
   */
  private storeTransactions(transactions: TransactionRecord[]): void {
    const db = getDatabase();

    logger.info({ count: transactions.length }, 'Storing transactions in database');

    // Check if historical_transactions table exists, create if not
    db.exec(`
      CREATE TABLE IF NOT EXISTS historical_transactions (
        signature TEXT PRIMARY KEY,
        timestamp INTEGER NOT NULL,
        type TEXT NOT NULL,
        sol_amount REAL NOT NULL,
        usdc_amount REAL NOT NULL,
        price REAL NOT NULL,
        program TEXT,
        ingested_at INTEGER NOT NULL
      )
    `);

    const stmt = db.prepare(`
      INSERT OR REPLACE INTO historical_transactions
      (signature, timestamp, type, sol_amount, usdc_amount, price, program, ingested_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const ingestedAt = Date.now();
    let insertedCount = 0;

    for (const tx of transactions) {
      try {
        stmt.run(
          tx.signature,
          tx.timestamp,
          tx.type,
          tx.solAmount,
          tx.usdcAmount,
          tx.price,
          tx.program,
          ingestedAt
        );
        insertedCount++;
      } catch (error) {
        logger.warn({ error, signature: tx.signature }, 'Failed to insert transaction');
      }
    }

    logger.info({ inserted: insertedCount, total: transactions.length },
      'Transactions stored in database');
  }

  /**
   * Run the ingestion process
   */
  async ingest(): Promise<void> {
    logger.info('Starting transaction history ingestion');

    // Fetch up to 50 transactions (to ensure we get at least 30 valid SOL/USDC swaps)
    const transactions = await this.fetchTransactionHistory(50);

    if (transactions.length === 0) {
      logger.warn('No SOL/USDC transactions found');
      return;
    }

    logger.info({ count: transactions.length }, 'Found SOL/USDC swap transactions');

    // Store in database
    this.storeTransactions(transactions);

    logger.info('Transaction history ingestion completed');

    // Print summary
    const buys = transactions.filter(tx => tx.type === 'buy').length;
    const sells = transactions.filter(tx => tx.type === 'sell').length;
    const totalSol = transactions.reduce((sum, tx) => sum + tx.solAmount, 0);
    const totalUsdc = transactions.reduce((sum, tx) => sum + tx.usdcAmount, 0);

    logger.info({
      total: transactions.length,
      buys,
      sells,
      totalSol: totalSol.toFixed(4),
      totalUsdc: totalUsdc.toFixed(2),
    }, 'Ingestion summary');
  }
}

/**
 * Main entry point
 */
async function main(): Promise<void> {
  try {
    logger.info('Transaction History Ingestor Service Starting...');

    // Load configuration
    const config = loadConfig();
    logger.info('Configuration loaded');

    // Initialize logger
    initializeLogger(config);

    // Initialize database
    initializeDatabase(config);
    logger.info('Database initialized');

    // Create and initialize service
    const service = new TransactionHistoryIngestor(config);
    await service.initialize();

    // Run ingestion
    await service.ingest();

    logger.info('Transaction History Ingestor Service completed successfully');
    process.exit(0);
  } catch (error) {
    logger.fatal({ error }, 'Fatal error in Transaction History Ingestor Service');
    process.exit(1);
  }
}

// Run if executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}

export { TransactionHistoryIngestor };
