/**
 * Jupiter Aggregator Client
 * Interfaces with the Jupiter Swap API (swap/v1) for quotes and swaps.
 *
 * Hosts:
 * - Free tier:  https://lite-api.jup.ag/swap/v1  (from config.jupiter.api_url)
 * - With key:   https://api.jup.ag/swap/v1       (when JUPITER_API_KEY env is set;
 *                sent via 'x-api-key' header)
 *
 * The legacy https://quote-api.jup.ag/v6 and https://price.jup.ag/v4 hosts are
 * DNS-dead and must not be used.
 */

import axios, { type AxiosInstance } from 'axios';
import * as dns from 'dns';
import * as http from 'http';
import * as https from 'https';
import { type JupiterConfig } from '../types/config.js';
import { type JupiterQuote, type JupiterSwapResponse } from '../types/market.js';
import { getLogger } from '../lib/logger.js';
import { createErrorHandler, ErrorCategory, ErrorSeverity } from '../lib/error-handler.js';
import { createOperationLogger, OperationType } from '../lib/operation-logger.js';

const logger = getLogger('jupiter-client');
const errorHandler = createErrorHandler('jupiter-client');
const opLogger = createOperationLogger('jupiter-client');

// Jupiter API hosts (verified live 2026-07)
const PRO_SWAP_API_URL = 'https://api.jup.ag/swap/v1';
const LITE_PRICE_API_BASE = 'https://lite-api.jup.ag';
const PRO_PRICE_API_BASE = 'https://api.jup.ag';
const PRICE_API_PATH = '/price/v3';

/**
 * Thrown when every price source (Jupiter Quote API, Jupiter Price API,
 * CoinGecko, Binance) has failed. Callers must treat this as "no price
 * available" — a price is NEVER fabricated. The price ingestor writes no
 * quote row and reports degraded health when it catches this.
 */
export class PriceUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'PriceUnavailableError';
  }
}

/**
 * Raw /quote response from the Jupiter Swap API (swap/v1).
 * NOTE: unlike legacy v6, `priceImpactPct` arrives as a decimal STRING, and
 * routePlan swapInfo entries may omit feeAmount/feeMint. Extra fields
 * (contextSlot, swapUsdValue, platformFee, ...) are preserved via the index
 * signature so the quote can be passed back verbatim to POST /swap.
 */
interface JupiterRawRoutePlanStep {
  swapInfo: {
    ammKey: string;
    label?: string;
    inputMint: string;
    outputMint: string;
    inAmount: string;
    outAmount: string;
    feeAmount?: string;
    feeMint?: string;
  };
  percent: number;
  [key: string]: unknown;
}

interface JupiterRawQuoteResponse {
  inputMint: string;
  inAmount: string;
  outputMint: string;
  outAmount: string;
  otherAmountThreshold: string;
  swapMode: string;
  slippageBps: number;
  priceImpactPct: string | number;
  routePlan: JupiterRawRoutePlanStep[];
  [key: string]: unknown;
}

/**
 * Raw POST /swap response from the Jupiter Swap API (swap/v1).
 * Superset of the shared JupiterSwapResponse interface.
 */
interface JupiterRawSwapResponse {
  swapTransaction: string;
  lastValidBlockHeight: number;
  prioritizationFeeLamports?: number;
  computeUnitLimit?: number;
  simulationError?: { errorCode?: string; error?: string } | null;
  [key: string]: unknown;
}

/**
 * Adaptive Rate Limiter
 * Adjusts request intervals based on success/failure rates
 */
class AdaptiveRateLimiter {
  private currentIntervalMs: number;
  private readonly minIntervalMs: number;
  private readonly maxIntervalMs: number;
  private readonly increaseFactorOnError: number = 1.5; // Increase by 50% on error
  private readonly decreaseAmountOnSuccess: number = 1000; // Decrease by 1 second on success
  private consecutiveSuccesses: number = 0;
  private consecutiveErrors: number = 0;
  private readonly successThreshold: number = 5; // Need 5 successes to speed up (more conservative)
  private lastRequestTime: number = 0;
  private rateLimitHit: boolean = false; // Track if we've hit rate limits

  constructor(
    initialIntervalMs: number = 10000, // Start at 10 seconds for aggressive testing
    minIntervalMs: number = 1000,      // Minimum 1 second (will test limits)
    maxIntervalMs: number = 300000     // Maximum 5 minutes
  ) {
    this.currentIntervalMs = initialIntervalMs;
    this.minIntervalMs = minIntervalMs;
    this.maxIntervalMs = maxIntervalMs;

    logger.info({
      initialIntervalMs,
      minIntervalMs,
      maxIntervalMs
    }, 'Adaptive rate limiter initialized for limit testing');
  }

  /**
   * Record a successful request and adjust interval
   * Progressively test limits by reducing interval by 1 second after successful requests
   */
  recordSuccess(): void {
    this.consecutiveSuccesses++;
    this.consecutiveErrors = 0;

    // If we've never hit a rate limit, aggressively test by decreasing 1s per success threshold
    // If we have hit a rate limit, stay at current safe interval
    if (!this.rateLimitHit && this.consecutiveSuccesses >= this.successThreshold) {
      const oldInterval = this.currentIntervalMs;
      // Decrease by 1 second (1000ms) each time, down to minimum
      this.currentIntervalMs = Math.max(
        this.minIntervalMs,
        this.currentIntervalMs - this.decreaseAmountOnSuccess
      );

      if (oldInterval !== this.currentIntervalMs) {
        logger.info({
          consecutiveSuccesses: this.consecutiveSuccesses,
          oldIntervalMs: oldInterval,
          newIntervalMs: this.currentIntervalMs,
          change: 'decreased',
          testingLimits: true,
          decreaseAmountMs: this.decreaseAmountOnSuccess
        }, 'Rate limit interval decreased to test limits');
      }

      this.consecutiveSuccesses = 0; // Reset counter
    } else if (this.rateLimitHit && this.consecutiveSuccesses >= this.successThreshold) {
      // Once we've hit rate limits, stay at a safe interval
      logger.debug({
        currentIntervalMs: this.currentIntervalMs,
        consecutiveSuccesses: this.consecutiveSuccesses
      }, 'Rate limit previously hit, maintaining safe interval');
      this.consecutiveSuccesses = 0;
    }
  }

  /**
   * Record a failed request and adjust interval
   * When rate limit is hit, back off by 1 second (1000ms) from current interval
   */
  recordError(errorType: 'rate_limit' | 'network' | 'other'): void {
    this.consecutiveErrors++;
    this.consecutiveSuccesses = 0;

    const oldInterval = this.currentIntervalMs;

    // If rate limit error, mark that we've hit limits and back off by 1 second
    if (errorType === 'rate_limit') {
      this.rateLimitHit = true;
      // Back off by adding 1 second (1000ms)
      this.currentIntervalMs = Math.min(
        this.maxIntervalMs,
        this.currentIntervalMs + 1000
      );

      logger.warn({
        errorType,
        consecutiveErrors: this.consecutiveErrors,
        oldIntervalMs: oldInterval,
        newIntervalMs: this.currentIntervalMs,
        change: 'increased',
        backoffAmountMs: 1000,
        rateLimitHit: this.rateLimitHit
      }, 'RATE LIMIT HIT: Backing off by 1 second');
    } else {
      // For network or other errors, use exponential backoff
      const increaseFactor = this.increaseFactorOnError;
      this.currentIntervalMs = Math.min(
        this.maxIntervalMs,
        Math.floor(this.currentIntervalMs * increaseFactor)
      );

      logger.warn({
        errorType,
        consecutiveErrors: this.consecutiveErrors,
        oldIntervalMs: oldInterval,
        newIntervalMs: this.currentIntervalMs,
        change: 'increased',
        increaseFactor
      }, 'Rate limit interval increased after error');
    }
  }

  /**
   * Wait if necessary to respect the current rate limit
   */
  async wait(): Promise<void> {
    const now = Date.now();
    const timeSinceLastRequest = now - this.lastRequestTime;

    if (timeSinceLastRequest < this.currentIntervalMs) {
      const waitTime = this.currentIntervalMs - timeSinceLastRequest;
      logger.debug({
        waitMs: waitTime,
        currentIntervalMs: this.currentIntervalMs,
        timeSinceLastRequest
      }, 'Adaptive rate limiting: waiting before next request');

      await new Promise(resolve => setTimeout(resolve, waitTime));
    }

    this.lastRequestTime = Date.now();
  }

  /**
   * Get current interval for monitoring
   */
  getCurrentInterval(): number {
    return this.currentIntervalMs;
  }

  /**
   * Get rate limiter stats
   */
  getStats() {
    return {
      currentIntervalMs: this.currentIntervalMs,
      currentIntervalSeconds: Math.round(this.currentIntervalMs / 1000),
      minIntervalMs: this.minIntervalMs,
      maxIntervalMs: this.maxIntervalMs,
      consecutiveSuccesses: this.consecutiveSuccesses,
      consecutiveErrors: this.consecutiveErrors,
      lastRequestTime: this.lastRequestTime,
      rateLimitHit: this.rateLimitHit,
      testingLimits: !this.rateLimitHit
    };
  }
}

export class JupiterClient {
  private client: AxiosInstance;
  private config: JupiterConfig;

  // Solana token mints
  private readonly SOL_MINT = 'So11111111111111111111111111111111111111112';
  private readonly USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

  // API key (from env only — never logged) and host selection
  private readonly apiKey: string | undefined;
  private readonly priceApiBaseUrl: string;

  // Adaptive rate limiting
  private rateLimiter: AdaptiveRateLimiter;

  constructor(config: JupiterConfig) {
    this.config = config;

    // Host selection: free tier URL comes from config; a JUPITER_API_KEY env
    // switches to the pro host and authenticates via the x-api-key header.
    this.apiKey = process.env.JUPITER_API_KEY?.trim() || undefined;
    const baseURL = this.apiKey ? PRO_SWAP_API_URL : config.api_url;
    this.priceApiBaseUrl = this.apiKey ? PRO_PRICE_API_BASE : LITE_PRICE_API_BASE;

    // Initialize adaptive rate limiter for aggressive limit testing
    this.rateLimiter = new AdaptiveRateLimiter(
      10000,  // Initial interval: 10 seconds (aggressive testing)
      1000,   // Min interval: 1 second (will test limits down to this)
      300000  // Max interval: 5 minutes
    );

    this.client = axios.create({
      baseURL,
      timeout: config.timeout_ms,
      headers: {
        'Content-Type': 'application/json',
        ...(this.apiKey && { 'x-api-key': this.apiKey }),
      },
      httpAgent: new http.Agent({ family: 4 }),
      httpsAgent: new https.Agent({
        family: 4, // Force IPv4
        lookup: (hostname, options, callback) => {
          this.customDNSLookup(hostname, options, callback);
        },
      }),
    });

    logger.info({
      baseURL,
      priceApiBaseUrl: this.priceApiBaseUrl,
      usingApiKey: Boolean(this.apiKey),
      rateLimiter: this.rateLimiter.getStats()
    }, 'Jupiter client initialized with adaptive rate limiting');
  }

  /**
   * Custom DNS lookup with multiple DNS server fallbacks
   * Tries multiple DNS providers in sequence
   *
   * NOTE: If DNS continues to fail completely, this suggests the Jupiter API
   * domains (lite-api.jup.ag / api.jup.ag) may be inaccessible from your
   * network. The system will fall back to CoinGecko and Binance APIs for
   * pricing data.
   */
  private customDNSLookup(hostname: string, options: any, callback: any): void {
    // Try Node.js dns.lookup first (uses system resolver)
    dns.lookup(hostname, { ...options, family: 4 }, (err, address, family) => {
      if (!err) {
        logger.debug({ hostname, address }, 'DNS lookup succeeded with system resolver');
        callback(null, address, family);
        return;
      }

      logger.debug({ hostname, error: err.message }, 'System DNS lookup failed, trying dns.resolve4');

      // Try dns.resolve4 as alternative (queries DNS directly)
      dns.resolve4(hostname, (resolveErr, addresses) => {
        if (!resolveErr && addresses && addresses.length > 0) {
          logger.info({ hostname, address: addresses[0] }, 'DNS resolve4 succeeded');
          callback(null, addresses[0], 4);
          return;
        }

        // Try using Google DNS (8.8.8.8) via dns.setServers
        try {
          const resolver = new dns.Resolver();
          resolver.setServers(['8.8.8.8', '8.8.4.4', '1.1.1.1', '1.0.0.1']); // Google & Cloudflare DNS

          resolver.resolve4(hostname, (googleErr, googleAddresses) => {
            if (!googleErr && googleAddresses && googleAddresses.length > 0) {
              logger.info({ hostname, address: googleAddresses[0] }, 'DNS resolved via public DNS servers');
              callback(null, googleAddresses[0], 4);
              return;
            }

            // All DNS methods failed
            logger.debug(
              { hostname, lookupError: err.message, resolveError: resolveErr?.message, publicDnsError: googleErr?.message },
              'All DNS resolution methods failed - Jupiter API may be unreachable'
            );

            // Only log error once per hostname to reduce noise
            if (!this.dnsFailureCache.has(hostname)) {
              this.dnsFailureCache.add(hostname);
              errorHandler.handle(
                googleErr || resolveErr || err,
                ErrorCategory.NETWORK,
                ErrorSeverity.WARNING,
                { operation: 'dnsResolve', data: { hostname, note: 'Falling back to alternative price sources' } }
              );
            }

            // Return the original error - this will trigger fallback to Price API
            callback(err);
          });
        } catch (resolverError) {
          logger.debug({ hostname, error: resolverError }, 'Failed to create DNS resolver');
          callback(err);
        }
      });
    });
  }

  // Cache for DNS failures to reduce error logging noise
  private dnsFailureCache = new Set<string>();

  /**
   * Apply rate limiting before making a request
   */
  private async applyRateLimit(): Promise<void> {
    await this.rateLimiter.wait();
  }

  /**
   * Retry a request with exponential backoff
   */
  private async retryWithBackoff<T>(
    fn: () => Promise<T>,
    maxRetries: number = 4,
    baseDelayMs: number = 2000 // Increased from 1000
  ): Promise<T> {
    let lastError: Error | undefined;
    const opId = opLogger.start(OperationType.API_REQUEST, { maxRetries, baseDelayMs });

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        // Apply rate limiting before each attempt
        await this.applyRateLimit();

        opLogger.progress(opId, { attempt: attempt + 1 });
        const result = await fn();

        // Record success with adaptive rate limiter
        this.rateLimiter.recordSuccess();

        opLogger.success(opId, {
          attempts: attempt + 1,
          rateLimiterStats: this.rateLimiter.getStats()
        });
        return result;
      } catch (error) {
        lastError = error as Error;

        // Extract status code from axios error
        const axiosError = error as any;
        const statusCode = axiosError?.response?.status;
        const responseData = axiosError?.response?.data;

        // Check if it's a DNS or network error that's worth retrying
        const isDNSError = lastError.message?.includes('ENOTFOUND') ||
                          lastError.message?.includes('ENODATA') ||
                          lastError.message?.includes('ECONNREFUSED') ||
                          lastError.message?.includes('ETIMEDOUT') ||
                          lastError.message?.includes('EAI_AGAIN');

        const isRateLimitError = statusCode === 429 ||
                                 lastError.message?.includes('429') ||
                                 lastError.message?.includes('rate limit') ||
                                 lastError.message?.includes('too many requests') ||
                                 responseData?.error?.includes('rate');

        // Determine error type for adaptive rate limiter
        const errorType: 'rate_limit' | 'network' | 'other' = isRateLimitError
          ? 'rate_limit'
          : isDNSError
          ? 'network'
          : 'other';

        // Record error with adaptive rate limiter
        this.rateLimiter.recordError(errorType);

        // Log rate limit errors with high visibility
        if (isRateLimitError) {
          logger.error(
            {
              statusCode,
              responseData,
              attempt: attempt + 1,
              maxRetries: maxRetries + 1,
              rateLimiterStats: this.rateLimiter.getStats()
            },
            'RATE LIMIT ERROR: Too many requests to Jupiter API'
          );
        }

        // Don't retry if it's not a retryable error
        if ((!isDNSError && !isRateLimitError) || attempt === maxRetries) {
          opLogger.failure(opId, error);
          errorHandler.handle(
            lastError,
            isDNSError ? ErrorCategory.NETWORK : isRateLimitError ? ErrorCategory.JUPITER : ErrorCategory.JUPITER,
            attempt === maxRetries ? ErrorSeverity.ERROR : ErrorSeverity.WARNING,
            {
              operation: 'retryWithBackoff',
              data: {
                attempt: attempt + 1,
                maxRetries: maxRetries + 1,
                isDNSError,
                isRateLimitError,
                statusCode,
                responseData,
                rateLimiterStats: this.rateLimiter.getStats()
              }
            }
          );
          throw error;
        }

        // Use longer delays for rate limit errors
        const delayMs = isRateLimitError
          ? baseDelayMs * Math.pow(3, attempt) // More aggressive backoff for rate limits
          : baseDelayMs * Math.pow(2, attempt);

        logger.warn(
          {
            attempt: attempt + 1,
            maxRetries: maxRetries + 1,
            delayMs,
            error: lastError.message,
            statusCode,
            errorType,
            rateLimiterStats: this.rateLimiter.getStats()
          },
          'Request failed, retrying with backoff'
        );

        errorHandler.handle(
          lastError,
          isDNSError ? ErrorCategory.NETWORK : isRateLimitError ? ErrorCategory.JUPITER : ErrorCategory.JUPITER,
          ErrorSeverity.WARNING,
          {
            operation: 'retryAttempt',
            retryable: true,
            data: {
              attempt: attempt + 1,
              delayMs,
              statusCode,
              errorType,
              rateLimiterStats: this.rateLimiter.getStats()
            }
          }
        );

        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
    }

    opLogger.failure(opId, lastError);
    throw lastError;
  }

  /**
   * Validate a raw /quote response and normalize it to the shared
   * JupiterQuote shape. swap/v1 returns priceImpactPct as a decimal string —
   * it is coerced to a number here for consumers (sim slippage modeling);
   * all raw fields are preserved at runtime so the quote can be passed back
   * verbatim to POST /swap.
   */
  private normalizeQuote(raw: JupiterRawQuoteResponse, context: Record<string, unknown>): JupiterQuote {
    const inAmount = Number(raw?.inAmount);
    const outAmount = Number(raw?.outAmount);
    const priceImpactPct = Number(raw?.priceImpactPct);

    if (
      !raw ||
      typeof raw.inputMint !== 'string' ||
      typeof raw.outputMint !== 'string' ||
      typeof raw.otherAmountThreshold !== 'string' ||
      !Array.isArray(raw.routePlan) ||
      !Number.isFinite(inAmount) || inAmount <= 0 ||
      !Number.isFinite(outAmount) || outAmount <= 0 ||
      !Number.isFinite(priceImpactPct)
    ) {
      // Fail closed: never trade off a quote we cannot fully parse
      throw new Error(`Malformed Jupiter quote response: ${JSON.stringify({ context, raw })}`);
    }

    // Runtime object keeps every raw field (index signature) so the quote can
    // be passed back verbatim to POST /swap; the cast narrows to the shared
    // JupiterQuote shape, which now mirrors the swap/v1 wire format.
    return {
      ...raw,
      priceImpactPct,
    } as JupiterQuote;
  }

  /**
   * Get quote for SOL → USDC swap
   */
  async getQuoteSOLtoUSDC(amountSol: number): Promise<JupiterQuote> {
    const opId = opLogger.start(OperationType.SWAP_QUOTE, { direction: 'SOL→USDC', amountSol });
    const lamports = Math.floor(amountSol * 1e9);

    const params = {
      inputMint: this.SOL_MINT,
      outputMint: this.USDC_MINT,
      amount: lamports.toString(),
      slippageBps: this.config.quote.slippage_bps,
      onlyDirectRoutes: this.config.quote.only_direct_routes,
      ...(this.config.quote.max_accounts && { maxAccounts: this.config.quote.max_accounts }),
    };

    try {
      const response = await this.retryWithBackoff(
        () => this.client.get<JupiterRawQuoteResponse>('/quote', { params }),
        this.config.max_retries
      );
      const quote = this.normalizeQuote(response.data, { direction: 'SOL→USDC', amountSol });
      logger.debug({ amountSol, quote }, 'Received SOL→USDC quote');
      opLogger.success(opId, { outAmount: quote.outAmount, price: parseInt(quote.outAmount) / 1e6 / amountSol });
      return quote;
    } catch (error) {
      logger.error({ error, amountSol }, 'Failed to get SOL→USDC quote');
      opLogger.failure(opId, error);
      errorHandler.handle(
        error as Error,
        ErrorCategory.JUPITER,
        ErrorSeverity.ERROR,
        { operation: 'getQuoteSOLtoUSDC', data: { amountSol, params } }
      );
      throw error;
    }
  }

  /**
   * Get quote for USDC → SOL swap
   */
  async getQuoteUSDCtoSOL(amountUsdc: number): Promise<JupiterQuote> {
    const opId = opLogger.start(OperationType.SWAP_QUOTE, { direction: 'USDC→SOL', amountUsdc });
    const usdcAtomics = Math.floor(amountUsdc * 1e6); // USDC has 6 decimals

    const params = {
      inputMint: this.USDC_MINT,
      outputMint: this.SOL_MINT,
      amount: usdcAtomics.toString(),
      slippageBps: this.config.quote.slippage_bps,
      onlyDirectRoutes: this.config.quote.only_direct_routes,
      ...(this.config.quote.max_accounts && { maxAccounts: this.config.quote.max_accounts }),
    };

    try {
      const response = await this.retryWithBackoff(
        () => this.client.get<JupiterRawQuoteResponse>('/quote', { params }),
        this.config.max_retries
      );
      const quote = this.normalizeQuote(response.data, { direction: 'USDC→SOL', amountUsdc });
      logger.debug({ amountUsdc, quote }, 'Received USDC→SOL quote');
      opLogger.success(opId, { outAmount: quote.outAmount, solReceived: parseInt(quote.outAmount) / 1e9 });
      return quote;
    } catch (error) {
      logger.error({ error, amountUsdc }, 'Failed to get USDC→SOL quote');
      opLogger.failure(opId, error);
      errorHandler.handle(
        error as Error,
        ErrorCategory.JUPITER,
        ErrorSeverity.ERROR,
        { operation: 'getQuoteUSDCtoSOL', data: { amountUsdc, params } }
      );
      throw error;
    }
  }

  /**
   * Get swap transaction from quote (POST /swap).
   * The quote is passed back to Jupiter essentially verbatim (priceImpactPct
   * restored to the string form the API emits).
   */
  async getSwapTransaction(
    quote: JupiterQuote,
    userPublicKey: string,
    priorityFeeLamports?: number
  ): Promise<JupiterSwapResponse> {
    const opId = opLogger.start(OperationType.SWAP_EXECUTION, { userPublicKey, priorityFeeLamports });
    const payload = {
      quoteResponse: { ...quote, priceImpactPct: String(quote.priceImpactPct) },
      userPublicKey,
      wrapAndUnwrapSol: true,
      dynamicComputeUnitLimit: true,
      ...(typeof priorityFeeLamports === 'number' &&
        Number.isFinite(priorityFeeLamports) &&
        priorityFeeLamports > 0 && {
          prioritizationFeeLamports: Math.floor(priorityFeeLamports),
        }),
    };

    try {
      const response = await this.retryWithBackoff(
        () => this.client.post<JupiterRawSwapResponse>('/swap', payload),
        this.config.max_retries
      );
      const swap = response.data;

      // Fail closed: an unusable /swap response must never reach signing.
      if (!swap || typeof swap.swapTransaction !== 'string' || swap.swapTransaction.length === 0) {
        throw new Error('Jupiter /swap response missing swapTransaction');
      }
      if (typeof swap.lastValidBlockHeight !== 'number' || !Number.isFinite(swap.lastValidBlockHeight)) {
        throw new Error('Jupiter /swap response missing lastValidBlockHeight');
      }

      // Jupiter simulates the transaction server-side; surface any error it
      // reports. The trader's own simulateTransaction gate makes the final
      // abort decision before signing.
      if (swap.simulationError) {
        logger.warn(
          { simulationError: swap.simulationError, userPublicKey },
          'Jupiter /swap reported a simulation error for the built transaction'
        );
      }

      logger.debug({ userPublicKey, lastValidBlockHeight: swap.lastValidBlockHeight }, 'Received swap transaction');
      opLogger.success(opId, {
        swapTransaction: 'received',
        lastValidBlockHeight: swap.lastValidBlockHeight,
        prioritizationFeeLamports: swap.prioritizationFeeLamports,
        simulationError: swap.simulationError ?? null,
      });
      return swap;
    } catch (error) {
      logger.error({ error, userPublicKey }, 'Failed to get swap transaction');
      opLogger.failure(opId, error);
      errorHandler.handle(
        error as Error,
        ErrorCategory.JUPITER,
        ErrorSeverity.ERROR,
        { operation: 'getSwapTransaction', data: { userPublicKey, priorityFeeLamports } }
      );
      throw error;
    }
  }

  /**
   * Get price from CoinGecko
   */
  private async getPriceFromCoinGecko(): Promise<number> {
    try {
      logger.info('Attempting to fetch price from CoinGecko');
      const response = await axios.get('https://api.coingecko.com/api/v3/simple/price', {
        params: { ids: 'solana', vs_currencies: 'usd' },
        timeout: 10000,
      });

      const price = response.data?.solana?.usd;
      if (!price || price <= 0) {
        throw new Error('Invalid price from CoinGecko');
      }

      logger.info({ price }, 'Successfully fetched price from CoinGecko');
      return price;
    } catch (error) {
      logger.warn({ error }, 'Failed to get price from CoinGecko');
      throw error;
    }
  }

  /**
   * Get price from Binance
   */
  private async getPriceFromBinance(): Promise<number> {
    try {
      logger.info('Attempting to fetch price from Binance');
      const response = await axios.get('https://api.binance.com/api/v3/ticker/price', {
        params: { symbol: 'SOLUSDT' },
        timeout: 10000,
      });

      const price = parseFloat(response.data?.price);
      if (!price || price <= 0) {
        throw new Error('Invalid price from Binance');
      }

      logger.info({ price }, 'Successfully fetched price from Binance');
      return price;
    } catch (error) {
      logger.warn({ error }, 'Failed to get price from Binance');
      throw error;
    }
  }

  /**
   * Get SOL mid price from the Jupiter Price API v3 (fallback method).
   * Response shape: { "<mint>": { usdPrice, blockId, decimals, priceChange24h } }
   */
  private async getPriceFromJupiterPriceAPI(): Promise<number> {
    const opId = opLogger.start(OperationType.DATA_FETCH, { source: 'Jupiter Price API v3', operation: 'fallbackPricing' });
    try {
      const priceApiClient = axios.create({
        baseURL: this.priceApiBaseUrl,
        timeout: 10000,
        headers: {
          'accept': 'application/json',
          ...(this.apiKey && { 'x-api-key': this.apiKey }),
        },
        httpAgent: new http.Agent({ family: 4 }),
        httpsAgent: new https.Agent({
          family: 4,
          lookup: (hostname, options, callback) => {
            this.customDNSLookup(hostname, options, callback);
          },
        }),
      });

      const response = await priceApiClient.get(PRICE_API_PATH, {
        params: { ids: this.SOL_MINT }
      });

      const priceData = response.data?.[this.SOL_MINT];
      const midPrice = Number(priceData?.usdPrice);
      if (!Number.isFinite(midPrice) || midPrice <= 0) {
        const err = new Error('Invalid price data from Jupiter Price API v3');
        errorHandler.handle(
          err,
          ErrorCategory.JUPITER,
          ErrorSeverity.ERROR,
          { operation: 'getPriceFromJupiterPriceAPI', data: { priceData } }
        );
        throw err;
      }

      logger.info({ midPrice }, 'Using Jupiter Price API v3 fallback');
      opLogger.success(opId, { midPrice });
      return midPrice;
    } catch (error) {
      logger.error({ error }, 'Failed to get price from Jupiter Price API v3');
      opLogger.failure(opId, error);
      errorHandler.handle(
        error as Error,
        ErrorCategory.JUPITER,
        ErrorSeverity.ERROR,
        { operation: 'getPriceFromJupiterPriceAPI' }
      );
      throw error;
    }
  }

  /**
   * Build a two-sided price from a mid price by synthesizing a small
   * spread (0.1%) — used for single-price fallback sources.
   */
  private synthesizeSpread(midPrice: number): { buyPrice: number; sellPrice: number; midPrice: number; spreadPct: number } {
    const spread = midPrice * 0.001;
    return {
      buyPrice: midPrice + spread / 2,
      sellPrice: midPrice - spread / 2,
      midPrice,
      spreadPct: (spread / midPrice) * 100,
    };
  }

  /**
   * Get current price for SOL/USDC.
   *
   * Source chain: Jupiter Quote API (real two-sided prices) → Jupiter Price
   * API v3 → CoinGecko → Binance. If EVERY source fails this throws
   * PriceUnavailableError — a price is never fabricated.
   */
  async getCurrentPrice(): Promise<{ buyPrice: number; sellPrice: number; midPrice: number; spreadPct: number }> {
    const opId = opLogger.start(OperationType.DATA_FETCH, { source: 'Jupiter', operation: 'getCurrentPrice' });
    const failures: Array<{ source: string; error: string }> = [];

    // Primary: Quote API gives real executable two-sided prices
    try {
      // Quote for buying SOL with USDC ($100 for reasonable liquidity)
      const buyQuote = await this.getQuoteUSDCtoSOL(100);
      const solFromBuy = parseInt(buyQuote.outAmount) / 1e9;
      const buyPricePerSol = (parseInt(buyQuote.inAmount) / 1e6) / solFromBuy;

      // Quote for selling the same SOL amount back, so both legs carry the
      // same ~$100 notional and the spread is not distorted by size
      const sellQuote = await this.getQuoteSOLtoUSDC(solFromBuy);
      const sellPricePerSol = (parseInt(sellQuote.outAmount) / 1e6) / (parseInt(sellQuote.inAmount) / 1e9);

      const midPrice = (buyPricePerSol + sellPricePerSol) / 2;
      // Ask minus bid; clamped at zero because route rounding can make the
      // legs cross by a hair — a negative spread must never reach consumers
      const spreadPct = Math.max(0, ((buyPricePerSol - sellPricePerSol) / midPrice) * 100);

      opLogger.success(opId, { buyPrice: buyPricePerSol, sellPrice: sellPricePerSol, midPrice, spreadPct });

      return {
        buyPrice: buyPricePerSol,
        sellPrice: sellPricePerSol,
        midPrice,
        spreadPct,
      };
    } catch (error) {
      failures.push({ source: 'Jupiter Quote API', error: error instanceof Error ? error.message : String(error) });
      logger.warn({ error }, 'Quote API failed, trying fallback price sources');
      errorHandler.handle(
        error as Error,
        ErrorCategory.JUPITER,
        ErrorSeverity.WARNING,
        { operation: 'getCurrentPrice', data: { fallback: 'Jupiter Price API v3' } }
      );
    }

    // Fallbacks: single mid-price sources with a synthesized spread.
    // These feed the price ingestor only — never trade execution pricing.
    const fallbackSources: Array<{ name: string; fetch: () => Promise<number> }> = [
      { name: 'Jupiter Price API v3', fetch: () => this.getPriceFromJupiterPriceAPI() },
      { name: 'CoinGecko', fetch: () => this.getPriceFromCoinGecko() },
      { name: 'Binance', fetch: () => this.getPriceFromBinance() },
    ];

    for (const source of fallbackSources) {
      opLogger.progress(opId, { fallback: source.name });
      try {
        const midPrice = await source.fetch();
        const result = this.synthesizeSpread(midPrice);
        opLogger.success(opId, { ...result, usedFallback: source.name });
        return result;
      } catch (error) {
        failures.push({ source: source.name, error: error instanceof Error ? error.message : String(error) });
        logger.warn({ error, source: source.name }, 'Fallback price source failed');
        errorHandler.handle(
          error as Error,
          ErrorCategory.JUPITER,
          ErrorSeverity.WARNING,
          { operation: 'getCurrentPrice', data: { failedFallback: source.name } }
        );
      }
    }

    // Every source failed. NEVER fabricate a price — fail closed so no quote
    // row is written and health degrades.
    const priceError = new PriceUnavailableError(
      `All price sources failed (${failures.map(f => f.source).join(', ')}) — refusing to fabricate a price`
    );
    logger.error({ failures }, 'All price sources failed — no price available');
    opLogger.failure(opId, priceError);
    errorHandler.handle(
      priceError,
      ErrorCategory.JUPITER,
      ErrorSeverity.CRITICAL,
      { operation: 'getCurrentPrice', data: { allFallbacksFailed: true, failures } }
    );
    throw priceError;
  }

  /**
   * Get adaptive rate limiter statistics for monitoring
   */
  getRateLimiterStats() {
    return this.rateLimiter.getStats();
  }
}
