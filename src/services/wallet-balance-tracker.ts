#!/usr/bin/env node
/**
 * Wallet Balance Tracker Service
 *
 * Periodically fetches wallet balances from the blockchain and updates state.
 * This ensures the frontend always has current balance information.
 */

import { loadConfig } from '../lib/config-loader.js';
import { initializeDatabase } from '../lib/database.js';
import { initializeLogger, getLogger } from '../lib/logger.js';
import { updateBalances } from '../lib/state-manager.js';
import { SettingsReloadWatcher } from '../lib/settings-reload.js';
import { SolanaClient } from '../execution/solana-client.js';
import type { Config } from '../types/config.js';

const logger = getLogger('wallet-balance-tracker');

// USDC token mint address
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

class WalletBalanceTracker {
  private config: Config;
  private solanaClient: SolanaClient;
  private intervalHandle?: NodeJS.Timeout;
  private isRunning: boolean = false;
  private readonly reloadWatcher: SettingsReloadWatcher;

  constructor(config: Config) {
    this.config = config;
    this.solanaClient = new SolanaClient(config.rpc);

    // Rebuild the RPC client + wallet when infrastructure settings change
    // (a rotated Helius key or wallet) without restarting this process.
    this.reloadWatcher = new SettingsReloadWatcher('wallet-balance-tracker', () => {
      this.config = loadConfig();
      this.solanaClient = new SolanaClient(this.config.rpc);
      this.solanaClient.loadWallet(this.config.wallet.keypair_path);
    });
  }

  /**
   * Initialize the service
   */
  async initialize(): Promise<void> {
    logger.info('Initializing Wallet Balance Tracker Service');

    // Load wallet
    logger.info({ path: this.config.wallet.keypair_path }, 'Loading wallet keypair');
    this.solanaClient.loadWallet(this.config.wallet.keypair_path);

    const publicKey = this.solanaClient.getWalletPublicKey();
    logger.info({ publicKey: publicKey.toBase58() }, 'Wallet loaded successfully');

    logger.info('Wallet Balance Tracker Service initialized successfully');
  }

  /**
   * Fetch current balances from blockchain
   */
  private async fetchBalances(): Promise<{ sol: number; usdc: number }> {
    try {
      logger.debug('Fetching wallet balances from blockchain');

      // Fetch SOL balance
      const solBalance = await this.solanaClient.getSOLBalance();
      logger.debug({ sol: solBalance }, 'SOL balance fetched');

      // Fetch USDC balance
      const usdcBalance = await this.solanaClient.getTokenBalance(USDC_MINT);
      logger.debug({ usdc: usdcBalance }, 'USDC balance fetched');

      return {
        sol: solBalance,
        usdc: usdcBalance,
      };
    } catch (error) {
      logger.error({ error }, 'Failed to fetch wallet balances');
      throw error;
    }
  }

  /**
   * Update balances in state
   */
  private async updateBalancesInState(): Promise<void> {
    try {
      // Pick up rotated credentials before this cycle's blockchain calls.
      await this.reloadWatcher.check();

      const balances = await this.fetchBalances();

      // Update state
      updateBalances(balances.sol, balances.usdc);

      logger.info(
        { sol: balances.sol.toFixed(4), usdc: balances.usdc.toFixed(2) },
        'Wallet balances updated'
      );
    } catch (error) {
      logger.error({ error }, 'Error in balance update loop');
      // Don't throw - let the service continue running
    }
  }

  /**
   * Start the balance tracking service
   */
  async start(): Promise<void> {
    if (this.isRunning) {
      logger.warn('Service already running');
      return;
    }

    this.isRunning = true;

    // Fetch immediately on start
    await this.updateBalancesInState();

    // Then fetch every 30 seconds
    const intervalSeconds = 30;
    logger.info(`Starting balance tracking loop (interval: ${intervalSeconds}s)`);

    this.intervalHandle = setInterval(async () => {
      await this.updateBalancesInState();
    }, intervalSeconds * 1000);
  }

  /**
   * Stop the balance tracking service
   */
  stop(): void {
    if (!this.isRunning) {
      return;
    }

    logger.info('Stopping Wallet Balance Tracker Service');

    if (this.intervalHandle) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = undefined;
    }

    this.isRunning = false;
    logger.info('Wallet Balance Tracker Service stopped');
  }
}

/**
 * Main entry point
 */
async function main(): Promise<void> {
  try {
    logger.info('Wallet Balance Tracker Service Starting...');

    // Load configuration
    const config = loadConfig();
    logger.info('Configuration loaded');

    // Initialize logger
    initializeLogger(config);

    // Initialize database (required by state manager)
    initializeDatabase(config);
    logger.info('Database initialized');

    // Create and initialize service
    const service = new WalletBalanceTracker(config);
    await service.initialize();

    // Start service
    await service.start();

    logger.info('Wallet Balance Tracker Service started successfully');

    // Handle shutdown signals
    const shutdown = async () => {
      logger.info('Received shutdown signal');
      service.stop();
      process.exit(0);
    };

    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);

    // Keep process alive
    await new Promise(() => {});
  } catch (error) {
    logger.fatal({ error }, 'Fatal error in Wallet Balance Tracker Service');
    process.exit(1);
  }
}

// Run if executed directly
if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}

export { WalletBalanceTracker };
