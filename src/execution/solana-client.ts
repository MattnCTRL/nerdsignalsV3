/**
 * Solana Client
 * Handles Solana blockchain RPC interactions
 */

import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  VersionedTransaction,
  SendOptions,
  Commitment,
  TransactionSignature,
} from '@solana/web3.js';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { type RPCConfig } from '../types/config.js';
import { getLogger } from '../lib/logger.js';

const logger = getLogger('solana-client');

export interface TransactionResult {
  signature: string;
  slot: number;
  confirmed: boolean;
  error: string | null;
  /** True when confirmation polling timed out (status unknown — NOT a definitive failure). */
  timedOut?: boolean;
}

interface RateLimitState {
  requests: number[];
  lastCleanup: number;
}

interface TransactionRateLimitState {
  lastTxTime: number;
}

export class SolanaClient {
  private connection: Connection;
  private config: RPCConfig;
  private wallet: Keypair | null = null;
  private currentEndpoint: string;
  private allEndpoints: string[];
  private endpointIndex: number = 0;
  private rateLimitState: Map<string, RateLimitState> = new Map();
  private txRateLimitState: Map<string, TransactionRateLimitState> = new Map();
  private endpointFailures: Map<string, number> = new Map();

  constructor(config: RPCConfig) {
    this.config = config;
    this.allEndpoints = [config.primary_endpoint, ...config.fallback_endpoints];
    this.currentEndpoint = config.primary_endpoint;

    // Initialize connection
    this.connection = new Connection(config.primary_endpoint, {
      commitment: config.commitment as Commitment,
      confirmTransactionInitialTimeout: config.timeout_ms,
    });

    logger.info(
      {
        endpoint: config.primary_endpoint,
        fallbackCount: config.fallback_endpoints.length,
        rateLimit: `${config.rate_limits.requests_per_second} req/s`,
      },
      'Solana client initialized with fallback support'
    );
  }

  /**
   * Check rate limit for current endpoint
   */
  private checkRateLimit(endpoint: string, isTransaction: boolean = false): boolean {
    const now = Date.now();

    // Check transaction-specific rate limit if applicable
    if (isTransaction && this.config.rate_limits.tx_requests_per_second) {
      const txState = this.txRateLimitState.get(endpoint) || { lastTxTime: 0 };
      const minIntervalMs = 1000 / this.config.rate_limits.tx_requests_per_second;
      const timeSinceLastTx = now - txState.lastTxTime;

      if (timeSinceLastTx < minIntervalMs) {
        const waitMs = minIntervalMs - timeSinceLastTx;
        logger.warn(
          { endpoint, waitMs, txRateLimit: this.config.rate_limits.tx_requests_per_second },
          'Transaction rate limit reached'
        );
        return false;
      }

      // Update last transaction time
      txState.lastTxTime = now;
      this.txRateLimitState.set(endpoint, txState);
    }

    // Check general rate limit
    const state = this.rateLimitState.get(endpoint) || {
      requests: [],
      lastCleanup: now,
    };

    // Clean up old requests (older than 1 second)
    const oneSecondAgo = now - 1000;
    state.requests = state.requests.filter((ts) => ts > oneSecondAgo);

    // Check if we're within limits
    const { requests_per_second, burst_size } = this.config.rate_limits;

    if (state.requests.length >= requests_per_second && state.requests.length >= burst_size) {
      logger.warn(
        { endpoint, count: state.requests.length, limit: requests_per_second },
        'RPC rate limit reached'
      );
      return false;
    }

    // Add current request
    state.requests.push(now);
    this.rateLimitState.set(endpoint, state);

    return true;
  }

  /**
   * Switch to next available endpoint
   */
  private switchToNextEndpoint(): boolean {
    if (this.allEndpoints.length === 1) {
      logger.warn('No fallback endpoints available');
      return false;
    }

    // Move to next endpoint
    this.endpointIndex = (this.endpointIndex + 1) % this.allEndpoints.length;
    this.currentEndpoint = this.allEndpoints[this.endpointIndex]!;

    // Create new connection with fallback endpoint
    this.connection = new Connection(this.currentEndpoint, {
      commitment: this.config.commitment as Commitment,
      confirmTransactionInitialTimeout: this.config.timeout_ms,
    });

    logger.info({ newEndpoint: this.currentEndpoint }, 'Switched to fallback RPC endpoint');
    return true;
  }

  /**
   * Execute RPC call with rate limiting and fallback
   */
  private async executeWithFallback<T>(
    operation: () => Promise<T>,
    operationName: string,
    isTransaction: boolean = false
  ): Promise<T> {
    let lastError: Error | null = null;
    const maxAttempts = this.allEndpoints.length;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        // Check rate limit
        if (!this.checkRateLimit(this.currentEndpoint, isTransaction)) {
          logger.debug(
            { endpoint: this.currentEndpoint, operation: operationName, isTransaction },
            'Rate limit hit, switching endpoint'
          );
          if (!this.switchToNextEndpoint()) {
            // No fallback available, wait briefly and retry
            const waitMs = isTransaction && this.config.rate_limits.tx_requests_per_second
              ? 1000 / this.config.rate_limits.tx_requests_per_second
              : 100;
            await new Promise((resolve) => setTimeout(resolve, waitMs));
          }
          continue;
        }

        // Execute operation
        const result = await operation();

        // Success - reset failure count
        if (this.endpointFailures.has(this.currentEndpoint)) {
          this.endpointFailures.set(
            this.currentEndpoint,
            Math.max(0, (this.endpointFailures.get(this.currentEndpoint) || 0) - 1)
          );
        }

        return result;
      } catch (error) {
        lastError = error as Error;

        // Track failure
        this.endpointFailures.set(
          this.currentEndpoint,
          (this.endpointFailures.get(this.currentEndpoint) || 0) + 1
        );

        logger.warn(
          {
            error: lastError.message,
            endpoint: this.currentEndpoint,
            operation: operationName,
            attempt: attempt + 1,
          },
          'RPC operation failed'
        );

        // Try next endpoint if available
        if (attempt < maxAttempts - 1) {
          if (!this.switchToNextEndpoint()) {
            // No more endpoints, wait briefly and retry current
            await new Promise((resolve) => setTimeout(resolve, 500));
          }
        }
      }
    }

    logger.error(
      { operation: operationName, attempts: maxAttempts },
      'All RPC endpoints failed'
    );
    throw lastError || new Error('All RPC endpoints failed');
  }

  /**
   * Load wallet from keypair file.
   * THROWS on failure — a half-initialized client must never be allowed to
   * silently continue wallet-less into live trading.
   */
  loadWallet(keypairPath: string): void {
    const fullPath = resolve(process.cwd(), keypairPath);

    try {
      logger.info({ path: fullPath }, 'Loading wallet keypair');

      const keypairData = readFileSync(fullPath, 'utf-8');
      const keypairArray = JSON.parse(keypairData) as number[];

      this.wallet = Keypair.fromSecretKey(Uint8Array.from(keypairArray));

      logger.info({ publicKey: this.wallet.publicKey.toBase58() }, 'Wallet loaded successfully');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error({ path: fullPath, error: message }, 'Failed to load wallet keypair');
      throw new Error(`Failed to load wallet keypair from ${fullPath}: ${message}`);
    }
  }

  /**
   * Get wallet public key
   */
  getWalletPublicKey(): PublicKey {
    if (!this.wallet) {
      throw new Error('Wallet not loaded. Call loadWallet() first.');
    }
    return this.wallet.publicKey;
  }

  /**
   * Get SOL balance
   */
  async getSOLBalance(publicKey?: PublicKey): Promise<number> {
    const key = publicKey || this.getWalletPublicKey();

    return this.executeWithFallback(async () => {
      const balance = await this.connection.getBalance(key);
      return balance / 1e9; // Convert lamports to SOL
    }, 'getSOLBalance');
  }

  /**
   * Get SPL token balance
   */
  async getTokenBalance(tokenMintAddress: string, publicKey?: PublicKey): Promise<number> {
    const key = publicKey || this.getWalletPublicKey();

    return this.executeWithFallback(async () => {
      const mintPubkey = new PublicKey(tokenMintAddress);
      const tokenAccounts = await this.connection.getParsedTokenAccountsByOwner(key, {
        mint: mintPubkey,
      });

      if (tokenAccounts.value.length === 0) {
        return 0;
      }

      const balance = tokenAccounts.value[0]?.account.data.parsed.info.tokenAmount.uiAmount ?? 0;
      return balance;
    }, 'getTokenBalance');
  }

  /**
   * Send transaction.
   * Helius rebates are deliberately NOT used: rebate inflows arrive outside
   * any fill and would poison wallet reconciliation.
   */
  async sendTransaction(
    transaction: Transaction | VersionedTransaction,
    options?: SendOptions
  ): Promise<TransactionSignature> {
    if (!this.wallet) {
      throw new Error('Wallet not loaded. Call loadWallet() first.');
    }

    return this.executeWithFallback(async () => {
      // Sign transaction if needed
      if (transaction instanceof Transaction) {
        transaction.feePayer = this.wallet!.publicKey;
        transaction.recentBlockhash = (await this.connection.getLatestBlockhash()).blockhash;
        transaction.sign(this.wallet!);
      } else {
        // VersionedTransaction - assume already signed
        logger.debug('Sending versioned transaction (pre-signed)');
      }

      // Preflight is ALWAYS on — a caller-supplied skipPreflight must never
      // silently disable it (we also explicitly simulate before submitting).
      const signature = await this.connection.sendRawTransaction(transaction.serialize(), {
        ...options,
        skipPreflight: false,
        maxRetries: options?.maxRetries ?? this.config.max_retries,
      });

      logger.debug({ signature, endpoint: this.currentEndpoint }, 'Transaction sent');

      return signature;
    }, 'sendTransaction', true); // Mark as transaction for rate limiting
  }

  /**
   * Confirm transaction
   */
  async confirmTransaction(
    signature: string,
    timeoutSeconds: number = 60
  ): Promise<TransactionResult> {
    try {
      logger.debug({ signature }, 'Confirming transaction');

      const startTime = Date.now();
      const timeoutMs = timeoutSeconds * 1000;

      // Poll for confirmation.
      // This poll deliberately uses the raw connection rather than
      // executeWithFallback: the 1s sleep below self-throttles it to <=1 req/s
      // (never a rate-limit threat), and routing it through the limiter would
      // let a transient rate-limit exhaustion THROW and abort a confirmation
      // mid-flight — unacceptable on the money-critical confirmation path.
      while (Date.now() - startTime < timeoutMs) {
        const status = await this.connection.getSignatureStatus(signature);

        if (status.value) {
          const confirmationStatus = status.value.confirmationStatus;
          const slot = status.value.slot;
          const err = status.value.err;

          if (confirmationStatus === 'confirmed' || confirmationStatus === 'finalized') {
            logger.info(
              { signature, slot, confirmationStatus },
              'Transaction confirmed'
            );

            return {
              signature,
              slot,
              confirmed: true,
              error: err ? JSON.stringify(err) : null,
            };
          }

          if (err) {
            logger.error({ signature, error: err }, 'Transaction failed');
            return {
              signature,
              slot,
              confirmed: false,
              error: JSON.stringify(err),
            };
          }
        }

        // Wait before next poll
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }

      // Timeout — status UNKNOWN. The transaction may still land; the caller
      // must treat this as pending and NEVER resubmit.
      logger.warn({ signature, timeoutSeconds }, 'Transaction confirmation timeout');
      return {
        signature,
        slot: 0,
        confirmed: false,
        error: 'Confirmation timeout',
        timedOut: true,
      };
    } catch (error) {
      logger.error({ error, signature }, 'Failed to confirm transaction');
      throw error;
    }
  }

  /**
   * Send and confirm transaction in one call
   */
  async sendAndConfirmTransaction(
    transaction: Transaction | VersionedTransaction,
    timeoutSeconds: number = 60
  ): Promise<TransactionResult> {
    const signature = await this.sendTransaction(transaction);
    return await this.confirmTransaction(signature, timeoutSeconds);
  }

  /**
   * Get transaction details. Routed through the rate limiter + endpoint
   * fallback so fill-parse / pending-resolution reads count against the RPS
   * budget instead of hitting the raw connection ungoverned.
   */
  async getTransaction(signature: string): Promise<any> {
    return this.executeWithFallback(
      () =>
        this.connection.getTransaction(signature, {
          maxSupportedTransactionVersion: 0,
        }),
      'getTransaction'
    );
  }

  /**
   * Get recent blockhash
   */
  async getRecentBlockhash(): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
    return this.executeWithFallback(async () => {
      const { blockhash, lastValidBlockHeight } = await this.connection.getLatestBlockhash();
      return { blockhash, lastValidBlockHeight };
    }, 'getRecentBlockhash');
  }

  /**
   * Get current block height (used to expire pending transactions
   * whose lastValidBlockHeight has passed — pass 'finalized' there so
   * expiry is only ever declared conservatively late).
   */
  async getBlockHeight(commitment: Commitment = 'confirmed'): Promise<number> {
    return this.executeWithFallback(
      () => this.connection.getBlockHeight(commitment),
      'getBlockHeight'
    );
  }

  /**
   * Signature status lookup including ledger history (not just the recent
   * status cache). Returns null only when the signature is truly unknown to
   * the RPC node — the last check before a pending transaction may be
   * declared expired.
   */
  async getSignatureStatusWithHistory(signature: string): Promise<{
    slot: number;
    err: unknown;
    confirmationStatus: string | null;
  } | null> {
    return this.executeWithFallback(async () => {
      const result = await this.connection.getSignatureStatuses([signature], {
        searchTransactionHistory: true,
      });
      const status = result.value[0];
      if (!status) {
        return null;
      }
      return {
        slot: status.slot,
        err: status.err,
        confirmationStatus: status.confirmationStatus ?? null,
      };
    }, 'getSignatureStatusWithHistory');
  }

  /**
   * Get connection
   */
  getConnection(): Connection {
    return this.connection;
  }

  /**
   * Get wallet keypair (use with caution!)
   */
  getWallet(): Keypair {
    if (!this.wallet) {
      throw new Error('Wallet not loaded. Call loadWallet() first.');
    }
    return this.wallet;
  }

  /**
   * Check if wallet is loaded
   */
  isWalletLoaded(): boolean {
    return this.wallet !== null;
  }

  /**
   * Simulate transaction
   */
  async simulateTransaction(
    transaction: Transaction | VersionedTransaction
  ): Promise<{ success: boolean; logs: string[] | null; error: string | null }> {
    return this.executeWithFallback(async () => {
      const result =
        transaction instanceof VersionedTransaction
          ? await this.connection.simulateTransaction(transaction)
          : await this.connection.simulateTransaction(transaction);

      return {
        success: result.value.err === null,
        logs: result.value.logs,
        error: result.value.err ? JSON.stringify(result.value.err) : null,
      };
    }, 'simulateTransaction');
  }
}
