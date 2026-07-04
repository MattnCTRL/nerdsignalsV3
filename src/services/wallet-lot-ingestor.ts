/**
 * Wallet Lot Ingestor
 * Converts a wallet transaction (SOL/USDC swap) into a lot for PnL tracking
 */

import { getDatabase } from '../lib/database.js';
import { getLogger } from '../lib/logger.js';

const logger = getLogger('wallet-lot-ingestor');

export interface WalletTransaction {
  signature: string;
  timestamp: number;
  type: 'buy' | 'sell';
  solAmount: number;
  usdcAmount: number;
  price: number;
  program: string;
}

export class WalletLotIngestor {
  /**
   * Get the most recent buy transaction from wallet history
   */
  static getLatestBuyTransaction(): WalletTransaction | null {
    const db = getDatabase();

    try {
      // Check if historical_transactions table exists
      const tableExists = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='historical_transactions'"
        )
        .get();

      if (!tableExists) {
        logger.warn('historical_transactions table does not exist. Run transaction-history-ingestor first.');
        return null;
      }

      // Get the most recent buy transaction
      const tx = db
        .prepare(`
          SELECT
            signature,
            timestamp,
            type,
            sol_amount as solAmount,
            usdc_amount as usdcAmount,
            price,
            program
          FROM historical_transactions
          WHERE type = 'buy'
          ORDER BY timestamp DESC
          LIMIT 1
        `)
        .get() as WalletTransaction | undefined;

      return tx || null;
    } catch (error) {
      logger.error({ error }, 'Failed to get latest buy transaction');
      throw error;
    }
  }

  /**
   * Convert a wallet transaction to a fill and lot
   */
  static ingestTransactionAsLot(transaction: WalletTransaction): { fillId: number; lotId: number } {
    const db = getDatabase();

    logger.info(
      {
        signature: transaction.signature,
        type: transaction.type,
        solAmount: transaction.solAmount,
        usdcAmount: transaction.usdcAmount,
        price: transaction.price,
      },
      'Ingesting wallet transaction as lot'
    );

    try {
      // Check if fill already exists
      const existingFill = db
        .prepare('SELECT id FROM fills WHERE signature = ?')
        .get(transaction.signature) as { id: number } | undefined;

      if (existingFill) {
        logger.info({ fillId: existingFill.id }, 'Fill already exists for this transaction');

        // Check if lot exists
        const existingLot = db
          .prepare('SELECT id FROM lots WHERE opened_fill_id = ?')
          .get(existingFill.id) as { id: number } | undefined;

        if (existingLot) {
          logger.info({ lotId: existingLot.id }, 'Lot already exists for this fill');
          return { fillId: existingFill.id, lotId: existingLot.id };
        }

        // Create lot from existing fill
        const lot = this.createLotFromFill(existingFill.id);
        return { fillId: existingFill.id, lotId: lot.id };
      }

      // Create fill record
      const fillStmt = db.prepare(`
        INSERT INTO fills (
          signature,
          timestamp,
          side,
          base_qty,
          quote_qty,
          price,
          fee,
          confirmed_at,
          jupiter_route
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const fillResult = fillStmt.run(
        transaction.signature,
        transaction.timestamp,
        transaction.type.toUpperCase(),
        transaction.solAmount,
        transaction.usdcAmount,
        transaction.price,
        0, // Fee (we don't have this from historical data)
        transaction.timestamp, // Assume already confirmed
        JSON.stringify({ program: transaction.program, source: 'wallet_history' })
      );

      const fillId = fillResult.lastInsertRowid as number;
      logger.info({ fillId }, 'Created fill from wallet transaction');

      // Create lot if it's a BUY
      if (transaction.type === 'buy') {
        const lot = this.createLotFromFill(fillId);
        logger.info({ lotId: lot.id, fillId }, 'Created lot from wallet transaction');
        return { fillId, lotId: lot.id };
      }

      // If it's a SELL, we can't create a lot
      logger.warn('Transaction is a SELL, cannot create lot. Need a BUY transaction.');
      throw new Error('Cannot create lot from SELL transaction');
    } catch (error) {
      logger.error({ error, signature: transaction.signature }, 'Failed to ingest transaction as lot');
      throw error;
    }
  }

  /**
   * Create a lot from an existing fill
   */
  private static createLotFromFill(fillId: number): { id: number } {
    const db = getDatabase();

    // Get fill details
    const fill = db
      .prepare('SELECT * FROM fills WHERE id = ?')
      .get(fillId) as any;

    if (!fill) {
      throw new Error(`Fill ${fillId} not found`);
    }

    if (fill.side !== 'BUY') {
      throw new Error(`Fill ${fillId} is not a BUY`);
    }

    // Check if lot already exists
    const existingLot = db
      .prepare('SELECT id FROM lots WHERE opened_fill_id = ?')
      .get(fillId) as { id: number } | undefined;

    if (existingLot) {
      return existingLot;
    }

    // Create lot
    const avgCost = fill.quote_qty / fill.base_qty;
    const lotStmt = db.prepare(`
      INSERT INTO lots (
        opened_fill_id,
        opened_at,
        cost_basis,
        qty_original,
        qty_remaining,
        avg_cost_per_base,
        status
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    const lotResult = lotStmt.run(
      fillId,
      fill.timestamp,
      fill.quote_qty,
      fill.base_qty,
      fill.base_qty, // Initially remaining = original
      avgCost,
      'OPEN'
    );

    return { id: lotResult.lastInsertRowid as number };
  }

  /**
   * Get all historical transactions
   */
  static getAllTransactions(): WalletTransaction[] {
    const db = getDatabase();

    try {
      const txs = db
        .prepare(`
          SELECT
            signature,
            timestamp,
            type,
            sol_amount as solAmount,
            usdc_amount as usdcAmount,
            price,
            program
          FROM historical_transactions
          ORDER BY timestamp DESC
        `)
        .all() as WalletTransaction[];

      return txs;
    } catch (error) {
      logger.error({ error }, 'Failed to get all transactions');
      return [];
    }
  }
}
