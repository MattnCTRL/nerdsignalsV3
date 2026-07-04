/**
 * JITO MEV Protection Client
 * Handles JITO bundle submission for MEV-protected trade execution
 *
 * Based on V2 implementation with TypeScript adaptation
 * Implements proper blockhash synchronization and rate limiting
 */

import axios, { type AxiosInstance } from 'axios';
import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  VersionedTransaction,
  TransactionInstruction,
  TransactionMessage,
  MessageV0,
} from '@solana/web3.js';
import { type JITOConfig } from '../types/config.js';
import { getLogger } from '../lib/logger.js';

const logger = getLogger('jito-client');

// JITO tip accounts (mainnet validators) - rotate for load distribution
const JITO_TIP_ACCOUNTS = [
  '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5',
  'HFqU5x63VTqvQss8hp11i4wVV8bD44PvwucfZ2bU7gRe',
  'Cw8CFyM9FkoMi7K7Crf6HNQqf4uEMzpKw6QNghXLvLkY',
  'ADaUMid9yfUytqMBgopwjb2DTLSokTSzL1zt6iGPaS49',
  'DfXygSm4jCyNCybVYYK6DwvWqjKee8pbDmJGcLWNDXjh',
  'ADuUkR4vqLUMWXxW9gh6D6L8pMSawimctcNZ5pGwDcEt',
  'DttWaMuVvTiduZRnguLF7jNxTgiMBZ1hyAumKUiL2KRL',
  '3AVi9Tg9Uo68tJfuvoKvqKNWKkC5wPdSSdeBnizKZ6jT',
];

// JITO regional block engine endpoints
const JITO_ENDPOINTS: Record<string, string> = {
  ny: 'https://ny.mainnet.block-engine.jito.wtf',
  amsterdam: 'https://amsterdam.mainnet.block-engine.jito.wtf',
  frankfurt: 'https://frankfurt.mainnet.block-engine.jito.wtf',
  tokyo: 'https://tokyo.mainnet.block-engine.jito.wtf',
};

export interface JITOBundleResult {
  signature: string;
  bundleId: string;
  slot: number;
  confirmed: boolean;
}

export class JITOError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
    public readonly details?: any
  ) {
    super(message);
    this.name = 'JITOError';
  }
}

export class JITORateLimitError extends JITOError {
  constructor(message: string, details?: any) {
    super(message, 'RATE_LIMIT', details);
    this.name = 'JITORateLimitError';
  }
}

export class JITOBundleRejectedError extends JITOError {
  constructor(message: string, details?: any) {
    super(message, 'BUNDLE_REJECTED', details);
    this.name = 'JITOBundleRejectedError';
  }
}

export class JITOTimeoutError extends JITOError {
  constructor(message: string, details?: any) {
    super(message, 'TIMEOUT', details);
    this.name = 'JITOTimeoutError';
  }
}

interface RateLimitState {
  requests: number[];
  lastCleanup: number;
}

export class JITOClient {
  private config: JITOConfig;
  private connection: Connection;
  private wallet: Keypair;
  private client: AxiosInstance;
  private currentEndpoint: string;
  private endpointFailures: Map<string, number> = new Map();
  private rateLimitState: Map<string, RateLimitState> = new Map();

  constructor(config: JITOConfig, connection: Connection, wallet: Keypair) {
    this.config = config;
    this.connection = connection;
    this.wallet = wallet;
    this.currentEndpoint = this.selectEndpoint(config.endpoint);

    this.client = axios.create({
      timeout: config.timeout_ms,
      headers: {
        'Content-Type': 'application/json',
      },
    });

    logger.info(
      {
        enabled: config.enabled,
        endpoint: this.currentEndpoint,
        tipRange: `${config.tip_lamports_min}-${config.tip_lamports_max}`,
      },
      'JITO client initialized'
    );
  }

  /**
   * Select JITO endpoint based on configuration
   */
  private selectEndpoint(preference: string): string {
    if (preference === 'auto') {
      // TODO: Implement latency-based selection
      logger.debug('Auto-selecting NY endpoint (latency-based selection not yet implemented)');
      return JITO_ENDPOINTS.ny!;
    }

    const endpoint = JITO_ENDPOINTS[preference];
    if (!endpoint) {
      logger.warn({ preference }, 'Unknown JITO endpoint, defaulting to NY');
      return JITO_ENDPOINTS.ny!;
    }

    return endpoint;
  }

  /**
   * Rotate to next available endpoint (on rate limits or failures)
   */
  private rotateEndpoint(): string | null {
    if (!this.config.enable_endpoint_rotation) {
      return null;
    }

    const allEndpoints = Object.values(JITO_ENDPOINTS);
    const available = allEndpoints.filter((ep) => ep !== this.currentEndpoint);

    if (available.length === 0) {
      logger.warn('No alternative JITO endpoints available for rotation');
      return null;
    }

    // Sort by failure count (prefer endpoints with fewer failures)
    available.sort((a, b) => {
      const aFailures = this.endpointFailures.get(a) || 0;
      const bFailures = this.endpointFailures.get(b) || 0;
      return aFailures - bFailures;
    });

    this.currentEndpoint = available[0]!;
    logger.info({ newEndpoint: this.currentEndpoint }, 'Rotated JITO endpoint');

    return this.currentEndpoint;
  }

  /**
   * Check rate limit for current endpoint
   */
  private checkRateLimit(): boolean {
    const now = Date.now();
    const state = this.rateLimitState.get(this.currentEndpoint) || {
      requests: [],
      lastCleanup: now,
    };

    // Clean up old requests (older than 1 minute)
    const oneMinuteAgo = now - 60000;
    state.requests = state.requests.filter((ts) => ts > oneMinuteAgo);

    // Check if we're within limits
    const { bundles_per_minute } = this.config.rate_limits;

    if (state.requests.length >= bundles_per_minute) {
      logger.warn(
        { endpoint: this.currentEndpoint, count: state.requests.length, limit: bundles_per_minute },
        'JITO rate limit reached'
      );
      return false;
    }

    // Add current request
    state.requests.push(now);
    this.rateLimitState.set(this.currentEndpoint, state);

    return true;
  }

  /**
   * Create tip instruction
   */
  private createTipInstruction(tipLamports: number): TransactionInstruction {
    const tipAccountIndex = Math.floor(Date.now()) % JITO_TIP_ACCOUNTS.length;
    const tipPubkey = new PublicKey(JITO_TIP_ACCOUNTS[tipAccountIndex]!);

    return SystemProgram.transfer({
      fromPubkey: this.wallet.publicKey,
      toPubkey: tipPubkey,
      lamports: tipLamports,
    });
  }

  /**
   * Calculate dynamic tip based on trade value and network conditions
   */
  private calculateDynamicTip(tradeValueUsd: number, congestion: number = 0.5): number {
    if (!this.config.dynamic_tip.enabled) {
      return this.config.tip_lamports_min;
    }

    const { base_pct, congestion_multiplier } = this.config.dynamic_tip;
    const { tip_lamports_min, tip_lamports_max } = this.config;

    // Base tip: percentage of trade value
    // Assume SOL = $200 for conversion (can be made dynamic)
    const baseTip = Math.floor((tradeValueUsd * base_pct * 1e9) / 200);

    // Adjust for network congestion (1.0x to congestion_multiplier)
    const congestionFactor = 1.0 + congestion * (congestion_multiplier - 1.0);
    const adjustedTip = Math.floor(baseTip * congestionFactor);

    // Clamp to configured min/max
    const finalTip = Math.max(tip_lamports_min, Math.min(adjustedTip, tip_lamports_max));

    logger.debug(
      {
        tradeValueUsd,
        congestion,
        baseTip,
        congestionFactor,
        finalTip,
      },
      'Calculated dynamic JITO tip'
    );

    return finalTip;
  }

  /**
   * Submit bundle to JITO block engine
   */
  private async submitBundle(
    bundleTransactions: string[],
    maxRetries: number = 5
  ): Promise<string> {
    const payload = {
      jsonrpc: '2.0',
      id: 1,
      method: 'sendBundle',
      params: [bundleTransactions, { encoding: 'base64' }],
    };

    let rateLimitAttempts = 0;
    const maxRateLimitAttempts = 3;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        logger.debug(
          { attempt: attempt + 1, maxRetries, endpoint: this.currentEndpoint },
          'Submitting JITO bundle'
        );

        // Check rate limit before submission
        if (!this.checkRateLimit()) {
          throw new JITORateLimitError('Local rate limit exceeded');
        }

        const response = await this.client.post(`${this.currentEndpoint}/api/v1/bundles`, payload);

        // Handle rate limiting (HTTP 429)
        if (response.status === 429) {
          rateLimitAttempts++;
          this.endpointFailures.set(
            this.currentEndpoint,
            (this.endpointFailures.get(this.currentEndpoint) || 0) + 1
          );

          logger.warn(
            { attempt: rateLimitAttempts, maxAttempts: maxRateLimitAttempts, endpoint: this.currentEndpoint },
            'JITO endpoint rate limited (HTTP 429)'
          );

          if (rateLimitAttempts <= maxRateLimitAttempts) {
            const rotated = this.rotateEndpoint();
            if (rotated) {
              const backoff = Math.min(2 ** (rateLimitAttempts - 1), 4) * 1000;
              await new Promise((resolve) => setTimeout(resolve, backoff));
              continue;
            }
          }

          throw new JITORateLimitError(`Rate limited after ${rateLimitAttempts} attempts`);
        }

        // Handle JSON-RPC errors
        const result = response.data;
        if (result.error) {
          const errorMsg = result.error.message || JSON.stringify(result.error);
          const errorCode = result.error.code;

          // Check for rate limit at JSON-RPC level
          if (errorMsg.toLowerCase().includes('rate limit') || errorCode === -32097) {
            rateLimitAttempts++;
            this.endpointFailures.set(
              this.currentEndpoint,
              (this.endpointFailures.get(this.currentEndpoint) || 0) + 1
            );

            if (rateLimitAttempts <= maxRateLimitAttempts) {
              const rotated = this.rotateEndpoint();
              if (rotated) {
                const backoff = Math.min(2 ** (rateLimitAttempts - 1), 4) * 1000;
                await new Promise((resolve) => setTimeout(resolve, backoff));
                continue;
              }
            }

            throw new JITORateLimitError(errorMsg);
          }

          throw new JITOBundleRejectedError(errorMsg, result.error);
        }

        // Success
        const bundleId = result.result;
        if (!bundleId) {
          throw new JITOBundleRejectedError('No bundle ID in response', result);
        }

        logger.info({ bundleId, endpoint: this.currentEndpoint }, 'JITO bundle accepted');

        // Reset failure count on success
        if (this.endpointFailures.has(this.currentEndpoint)) {
          this.endpointFailures.set(
            this.currentEndpoint,
            Math.max(0, (this.endpointFailures.get(this.currentEndpoint) || 0) - 1)
          );
        }

        return bundleId;
      } catch (error) {
        if (error instanceof JITOError) {
          if (attempt === maxRetries - 1) {
            throw error;
          }
          continue;
        }

        if (axios.isAxiosError(error)) {
          if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
            logger.warn({ attempt: attempt + 1 }, 'JITO bundle submission timeout, retrying');
            if (attempt < maxRetries - 1) {
              await new Promise((resolve) => setTimeout(resolve, 500));
              continue;
            }
            throw new JITOTimeoutError('Bundle submission timeout after retries');
          }

          logger.error({ error: error.message }, 'JITO bundle submission network error');
          if (attempt === maxRetries - 1) {
            throw new JITOError('Network error', 'NETWORK_ERROR', error);
          }
        } else {
          logger.error({ error }, 'JITO bundle submission unexpected error');
          throw error;
        }
      }
    }

    throw new JITOTimeoutError('Max retries exceeded');
  }

  /**
   * Wait for bundle confirmation
   */
  private async waitForBundleConfirmation(
    bundleId: string,
    timeoutMs: number = 10000
  ): Promise<string> {
    const startTime = Date.now();
    const pollInterval = 500; // 500ms polling interval

    while (Date.now() - startTime < timeoutMs) {
      try {
        const payload = {
          jsonrpc: '2.0',
          id: 1,
          method: 'getBundleStatuses',
          params: [[bundleId]],
        };

        const response = await this.client.post(`${this.currentEndpoint}/api/v1/bundles`, payload);
        const result = response.data;

        if (result.error) {
          logger.warn({ error: result.error }, 'Error checking bundle status');
          await new Promise((resolve) => setTimeout(resolve, pollInterval));
          continue;
        }

        const statuses = result.result?.value || [];
        if (statuses.length === 0) {
          await new Promise((resolve) => setTimeout(resolve, pollInterval));
          continue;
        }

        const status = statuses[0];
        const confirmationStatus = status.confirmation_status;

        if (confirmationStatus === 'confirmed' || confirmationStatus === 'finalized') {
          const transactions = status.transactions || [];
          if (transactions.length === 0) {
            throw new JITOError('Bundle confirmed but no transactions in response');
          }

          const signature = transactions[0]; // First transaction is the swap
          logger.info({ signature, bundleId, confirmationStatus }, 'JITO bundle confirmed');
          return signature;
        }

        if (confirmationStatus === 'rejected') {
          const rejectReason = status.error || 'Unknown reason';
          throw new JITOBundleRejectedError(`Bundle rejected: ${rejectReason}`);
        }

        // Still pending, continue polling
        logger.debug({ bundleId, confirmationStatus }, 'Waiting for bundle confirmation');
        await new Promise((resolve) => setTimeout(resolve, pollInterval));
      } catch (error) {
        if (error instanceof JITOError) {
          throw error;
        }

        logger.warn({ error }, 'Error polling bundle status, retrying');
        await new Promise((resolve) => setTimeout(resolve, pollInterval));
      }
    }

    throw new JITOTimeoutError(`Bundle confirmation timeout after ${timeoutMs}ms`);
  }

  /**
   * Send swap transaction via JITO bundle
   *
   * Key fix from V2: Uses MessageV0 constructor to rebuild transaction with fresh blockhash
   * instead of try_compile() which causes type conversion errors
   */
  async sendSwapBundle(
    swapTransaction: VersionedTransaction,
    tradeValueUsd: number = 100
  ): Promise<JITOBundleResult> {
    if (!this.config.enabled) {
      throw new JITOError('JITO is disabled in configuration');
    }

    try {
      // Step 1: Get fresh blockhash from RPC
      const { blockhash, lastValidBlockHeight } = await this.connection.getLatestBlockhash(
        'confirmed'
      );

      logger.debug({ blockhash, lastValidBlockHeight }, 'Fetched fresh blockhash for JITO bundle');

      // Step 2: Extract message from Jupiter's transaction
      const jupiterMessage = swapTransaction.message;
      if (!(jupiterMessage instanceof MessageV0)) {
        throw new JITOError('Expected MessageV0 from Jupiter transaction');
      }

      // Step 3: Rebuild swap transaction with fresh blockhash
      // CRITICAL: Use MessageV0 constructor (not try_compile) to accept compiled instructions
      const rebuiltMessage = new MessageV0({
        header: jupiterMessage.header,
        staticAccountKeys: jupiterMessage.staticAccountKeys,
        recentBlockhash: blockhash,
        compiledInstructions: jupiterMessage.compiledInstructions,
        addressTableLookups: jupiterMessage.addressTableLookups,
      });

      // Sign the rebuilt transaction
      const rebuiltTransaction = new VersionedTransaction(rebuiltMessage);
      rebuiltTransaction.sign([this.wallet]);

      // Step 4: Calculate tip
      const tipLamports = this.calculateDynamicTip(tradeValueUsd);

      // Step 5: Build tip transaction with SAME blockhash
      const tipInstruction = this.createTipInstruction(tipLamports);
      const tipMessage = new TransactionMessage({
        payerKey: this.wallet.publicKey,
        recentBlockhash: blockhash,
        instructions: [tipInstruction],
      }).compileToV0Message();

      const tipTransaction = new VersionedTransaction(tipMessage);
      tipTransaction.sign([this.wallet]);

      // Step 6: Serialize both transactions to base64
      const swapTxB64 = Buffer.from(rebuiltTransaction.serialize()).toString('base64');
      const tipTxB64 = Buffer.from(tipTransaction.serialize()).toString('base64');

      logger.info(
        {
          tipLamports,
          blockhash,
          bundleSize: 2,
        },
        'Constructed JITO bundle with synchronized blockhash'
      );

      // Step 7: Submit bundle (swap first, tip second)
      const bundle = [swapTxB64, tipTxB64];
      const bundleId = await this.submitBundle(bundle, this.config.max_retries);

      // Step 8: Wait for confirmation
      const signature = await this.waitForBundleConfirmation(bundleId, this.config.timeout_ms);

      // Step 9: Get slot number
      const txInfo = await this.connection.getTransaction(signature, {
        maxSupportedTransactionVersion: 0,
      });

      const slot = txInfo?.slot || 0;

      logger.info(
        {
          signature,
          bundleId,
          slot,
          tipLamports,
        },
        'JITO bundle execution complete'
      );

      return {
        signature,
        bundleId,
        slot,
        confirmed: true,
      };
    } catch (error) {
      if (error instanceof JITOError) {
        logger.error(
          {
            error: error.message,
            code: error.code,
            details: error.details,
          },
          'JITO bundle execution failed'
        );
        throw error;
      }

      logger.error({ error }, 'Unexpected error during JITO bundle execution');
      throw new JITOError('Unexpected error', 'UNKNOWN', error);
    }
  }

  /**
   * Check if JITO is enabled
   */
  isEnabled(): boolean {
    return this.config.enabled;
  }

  /**
   * Get current endpoint
   */
  getCurrentEndpoint(): string {
    return this.currentEndpoint;
  }

  /**
   * Get endpoint failure stats
   */
  getEndpointStats(): Record<string, number> {
    const stats: Record<string, number> = {};
    for (const [endpoint, failures] of this.endpointFailures.entries()) {
      stats[endpoint] = failures;
    }
    return stats;
  }
}
