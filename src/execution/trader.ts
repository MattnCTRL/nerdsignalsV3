/**
 * Trader
 * Executes trades via Jupiter and Solana with chain-truth fill accounting.
 *
 * Live-path invariants:
 * - A fill is recorded ONLY from the confirmed transaction's actual balance
 *   deltas (fill-parser), never from the quote.
 * - Every submission is recorded in pending_transactions BEFORE it is sent
 *   (sign first, derive signature, insert, then send).
 * - On confirmation timeout the pending row stays unresolved and the trade
 *   returns { success: false, pending: true }. NEVER resubmit on ambiguity.
 */

import { PublicKey, VersionedTransaction } from '@solana/web3.js';
import bs58 from 'bs58';
import { getDatabase } from '../lib/database.js';
import { getLogger } from '../lib/logger.js';
import { JupiterClient } from './jupiter-client.js';
import { SolanaClient } from './solana-client.js';
import { JITOClient } from './jito-client.js';
import { PositionManager, type LotSelection } from './position-manager.js';
import { parseFillFromChain, type ParsedFill } from './fill-parser.js';
import { type ExecutionConfig, type JITOConfig, type SimulationConfig } from '../types/config.js';

const logger = getLogger('trader');

export interface TradeRequest {
  side: 'BUY' | 'SELL';
  notionalUsdc: number;
  slippageBps?: number;
  /** Skip the min-trade-size check. Used for flatten-mode residual sells,
   *  which must close out positions smaller than min_trade_usdc. */
  bypassMinSize?: boolean;
  /** SELL only: which lots the fill consumes (default cheapest-first). */
  lotSelection?: LotSelection;
  /** Bounded allowance above max_trade_usdc so a sell can consume a lot
   *  fully instead of stranding a dust remainder. Clamped by the trader. */
  dustOvershootUsdc?: number;
}

export interface TradeResult {
  success: boolean;
  signature: string | null;
  fillId: number | null;
  executedQty: number;
  executedPrice: number;
  feeUsd: number;
  pending?: boolean;
  error: string | null;
}

interface PendingTransactionRow {
  id: number;
  signature: string;
  side: 'BUY' | 'SELL';
  notional_usdc: number;
  quote_json: string | null;
  last_valid_block_height: number | null;
  created_at: number;
  resolved_at: number | null;
  resolution: 'confirmed' | 'failed' | 'expired' | null;
}

export class Trader {
  private jupiterClient: JupiterClient;
  private solanaClient: SolanaClient;
  private jitoClient: JITOClient | null = null;
  private positionManager: PositionManager;
  private config: ExecutionConfig;
  private jitoConfig: JITOConfig | null = null;
  private simulationMode: boolean = false;
  private simulationConfig: SimulationConfig | null = null;

  constructor(
    jupiterClient: JupiterClient,
    solanaClient: SolanaClient,
    positionManager: PositionManager,
    config: ExecutionConfig,
    jitoClient?: JITOClient,
    jitoConfig?: JITOConfig,
    simulationMode?: boolean,
    simulationConfig?: SimulationConfig
  ) {
    this.jupiterClient = jupiterClient;
    this.solanaClient = solanaClient;
    this.positionManager = positionManager;
    this.config = config;
    this.jitoClient = jitoClient || null;
    this.jitoConfig = jitoConfig || null;
    this.simulationMode = simulationMode || false;
    this.simulationConfig = simulationConfig || null;

    logger.info(
      {
        jitoEnabled: this.jitoClient?.isEnabled() || false,
        simulationMode: this.simulationMode,
      },
      'Trader initialized'
    );
  }

  /**
   * Execute a trade
   */
  async executeTrade(request: TradeRequest): Promise<TradeResult> {
    try {
      logger.info(
        {
          side: request.side,
          notionalUsdc: request.notionalUsdc,
          simulated: this.simulationMode,
        },
        'Executing trade'
      );

      // Validate request
      if (!request.bypassMinSize && request.notionalUsdc < this.config.min_trade_usdc) {
        throw new Error(
          `Trade size ${request.notionalUsdc} is below minimum ${this.config.min_trade_usdc}`
        );
      }

      // Dust overshoot lets a SELL fully consume a lot worth marginally more
      // than max_trade_usdc; hard-capped so it can never widen a real trade.
      const MAX_DUST_OVERSHOOT_USDC = 2;
      const maxAllowedNotional =
        this.config.max_trade_usdc +
        Math.min(Math.max(request.dustOvershootUsdc ?? 0, 0), MAX_DUST_OVERSHOOT_USDC);
      if (request.notionalUsdc > maxAllowedNotional) {
        throw new Error(
          `Trade size ${request.notionalUsdc} exceeds maximum ${maxAllowedNotional}`
        );
      }

      // Get quote
      const quote = await this.getQuote(request);

      if (this.simulationMode) {
        return await this.executeSimulatedTrade(request, quote);
      }

      return await this.executeLiveTrade(request, quote);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      logger.error(
        {
          error,
          side: request.side,
          notionalUsdc: request.notionalUsdc,
        },
        'Trade execution failed'
      );

      return {
        success: false,
        signature: null,
        fillId: null,
        executedQty: 0,
        executedPrice: 0,
        feeUsd: 0,
        error: errorMessage,
      };
    }
  }

  // ===========================================================================
  // LIVE PATH
  // ===========================================================================

  /**
   * Live execution sequence:
   * quote → swap tx → simulateTransaction gate (abort, nothing submitted, on
   * sim error) → sign → derive signature → INSERT pending_transactions row →
   * send → poll confirmation → parseFillFromChain → store REAL fill →
   * resolve pending row → lots.
   */
  private async executeLiveTrade(request: TradeRequest, quote: any): Promise<TradeResult> {
    const startTime = Date.now();

    // Fail early if the wallet is unavailable.
    const wallet = this.solanaClient.getWallet();
    const walletPubkey = wallet.publicKey;

    if (this.jitoClient && this.jitoConfig?.enabled) {
      // jito-client signs with a fresh blockhash AND submits inside a single
      // sendSwapBundle() call, so the actually-submitted signature cannot be
      // recorded in pending_transactions before send. That violates the
      // never-resubmit-on-ambiguity invariant, so JITO is gated OFF until
      // jito-client exposes a sign/submit split.
      throw new Error(
        'JITO temporarily unsupported: jito-client signs and submits atomically, ' +
          'so the submitted signature cannot be recorded before send. ' +
          'Set jito.enabled=false to trade live via standard RPC.'
      );
    }

    // Build the swap transaction.
    const swapResponse = await this.jupiterClient.getSwapTransaction(
      quote,
      walletPubkey.toBase58(),
      this.config.priority_fee_lamports
    );

    const swapTransactionBuf = Buffer.from(swapResponse.swapTransaction, 'base64');
    const transaction = VersionedTransaction.deserialize(swapTransactionBuf);

    // Pre-submit simulation gate: abort (nothing submitted) on any sim error.
    const simResult = await this.solanaClient.simulateTransaction(transaction);
    if (!simResult.success) {
      logger.warn(
        {
          side: request.side,
          notionalUsdc: request.notionalUsdc,
          error: simResult.error,
          logs: simResult.logs?.slice(-5),
        },
        'Pre-submit simulation failed — aborting trade (nothing was submitted)'
      );
      throw new Error(`Pre-submit simulation failed: ${simResult.error ?? 'unknown error'}`);
    }

    // Sign FIRST so the signature is known before anything touches the network.
    transaction.sign([wallet]);
    const sigBytes = transaction.signatures[0];
    if (!sigBytes || sigBytes.every((b) => b === 0)) {
      throw new Error('Failed to derive transaction signature after signing');
    }
    const signature = bs58.encode(sigBytes);

    // lastValidBlockHeight of the blockhash baked into the swap tx. If Jupiter
    // did not return one, fall back to a fresh one (a newer blockhash has a
    // HIGHER height, so expiry is only ever declared conservatively late).
    let lastValidBlockHeight: number | undefined = swapResponse.lastValidBlockHeight;
    if (typeof lastValidBlockHeight !== 'number' || !isFinite(lastValidBlockHeight)) {
      lastValidBlockHeight = (await this.solanaClient.getRecentBlockhash()).lastValidBlockHeight;
    }

    // Record the pending transaction BEFORE sending.
    this.insertPendingTransaction({
      signature,
      side: request.side,
      notionalUsdc: request.notionalUsdc,
      quote,
      lastValidBlockHeight,
    });

    // Send. From this point on, NEVER retry/resubmit — the pending row is the
    // single source of truth and resolvePendingTransactions() settles it.
    try {
      await this.solanaClient.sendTransaction(transaction);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Ambiguous: the transaction may or may not have reached the network.
      // Leave the pending row unresolved; it will be confirmed or expired by
      // resolvePendingTransactions() via lastValidBlockHeight.
      logger.error(
        { signature, error: message },
        'Send failed after pending row was recorded — leaving pending, will NOT resubmit'
      );
      return this.pendingResult(signature, `Send failed (left pending for resolution): ${message}`);
    }

    // Poll for confirmation.
    const confirmation = await this.solanaClient.confirmTransaction(
      signature,
      this.config.confirmation.timeout_seconds
    );

    if (!confirmation.confirmed && confirmation.timedOut) {
      logger.warn(
        { signature, timeoutSeconds: this.config.confirmation.timeout_seconds },
        'Confirmation timeout — leaving pending row unresolved, will NOT resubmit'
      );
      return this.pendingResult(signature, 'Confirmation timeout');
    }

    // Landed (confirmed, or definitively errored on chain). Parse chain truth.
    const parsed = await this.parseFillWithRetry(signature, walletPubkey);
    if (!parsed) {
      // Status says it landed but getTransaction has not caught up yet.
      // Keep it pending; resolvePendingTransactions() will ingest it.
      logger.warn(
        { signature },
        'Transaction confirmed but not yet parseable — leaving pending for resolution'
      );
      return this.pendingResult(signature, 'Confirmed but not yet parseable; left pending');
    }

    const ingested = this.ingestParsedFill(parsed, request.side, request.lotSelection);

    if (ingested.fillId === null) {
      // Landed-but-failed or degenerate — recorded (event / 'failed' row) by
      // ingestParsedFill; no fill exists, so the trade did not succeed.
      return {
        success: false,
        signature,
        fillId: null,
        executedQty: 0,
        executedPrice: 0,
        feeUsd: 0,
        error: parsed.txErr
          ? 'Transaction landed but failed on chain (no fill)'
          : 'Degenerate fill rejected — no fill recorded (pending row resolved failed)',
      };
    }

    logger.info(
      {
        signature,
        side: request.side,
        qty: parsed.swapSolQty.toFixed(6),
        price: parsed.swapPrice.toFixed(2),
        feeUsd: parsed.feeUsd.toFixed(4),
        duration: Date.now() - startTime,
      },
      'Trade executed and confirmed with chain-truth fill'
    );

    return {
      success: true,
      signature,
      fillId: ingested.fillId,
      executedQty: parsed.swapSolQty,
      executedPrice: parsed.swapPrice,
      feeUsd: parsed.feeUsd,
      error: null,
    };
  }

  private pendingResult(signature: string, error: string): TradeResult {
    return {
      success: false,
      signature,
      fillId: null,
      executedQty: 0,
      executedPrice: 0,
      feeUsd: 0,
      pending: true,
      error,
    };
  }

  /**
   * Parse a fill from chain, retrying briefly to allow getTransaction to
   * catch up with getSignatureStatus after confirmation.
   */
  private async parseFillWithRetry(
    signature: string,
    walletPubkey: PublicKey,
    attempts: number = 5,
    delayMs: number = 1000
  ): Promise<ParsedFill | null> {
    const connection = this.solanaClient.getConnection();

    for (let attempt = 0; attempt < attempts; attempt++) {
      const parsed = await parseFillFromChain(connection, signature, walletPubkey);
      if (parsed) {
        return parsed;
      }
      if (attempt < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    return null;
  }

  /**
   * Ingest a parsed chain-truth fill: store the fill (unless the transaction
   * failed on chain), update lots, and resolve the pending row. Idempotent —
   * a fill already recorded for the signature is never duplicated.
   */
  private ingestParsedFill(
    parsed: ParsedFill,
    expectedSide?: 'BUY' | 'SELL',
    lotSelection?: LotSelection
  ): { fillId: number | null } {
    const db = getDatabase();

    if (parsed.txErr) {
      this.recordFailedOnChain(parsed);
      return { fillId: null };
    }

    // Degenerate fills poison lot cost basis: a successful swap always moves
    // BOTH legs. Record NO fill and resolve the row 'failed' — the fee was
    // still burned on chain, so keep it countable for reconciliation.
    if (parsed.usdcDelta === 0 || !(parsed.swapSolQty > 0)) {
      logger.error(
        {
          signature: parsed.signature,
          usdcDelta: parsed.usdcDelta,
          swapSolQty: parsed.swapSolQty,
          feeLamports: parsed.feeLamports,
          tipLamports: parsed.tipLamports,
        },
        'Degenerate fill (zero USDC delta or zero swap SOL qty) — storing NO fill'
      );
      this.resolvePendingRow(
        parsed.signature,
        'failed',
        parsed.feeLamports + parsed.tipLamports
      );
      return { fillId: null };
    }

    // Chain truth: derive the side from the USDC delta (BUY spends USDC).
    const side: 'BUY' | 'SELL' = parsed.usdcDelta < 0 ? 'BUY' : 'SELL';

    if (expectedSide && side !== expectedSide) {
      logger.warn(
        { signature: parsed.signature, expectedSide, derivedSide: side },
        'Chain-derived side differs from expected side — using chain truth'
      );
    }

    // Idempotency: if a fill already exists for this signature, only resolve.
    const existing = db
      .prepare('SELECT id FROM fills WHERE signature = ?')
      .get(parsed.signature) as { id: number } | undefined;

    if (existing) {
      this.resolvePendingRow(parsed.signature, 'confirmed');
      return { fillId: existing.id };
    }

    const ingest = db.transaction(() => {
      const fillId = this.storeFill({
        signature: parsed.signature,
        timestamp: parsed.blockTime ? parsed.blockTime * 1000 : Date.now(),
        side,
        baseQty: parsed.swapSolQty,
        quoteQty: Math.abs(parsed.usdcDelta),
        price: parsed.swapPrice,
        slot: parsed.slot,
        fee: parsed.feeUsd,
        feeLamports: parsed.feeLamports,
        tipLamports: parsed.tipLamports,
        simulated: false,
      });

      if (side === 'BUY') {
        this.positionManager.createLot(fillId);
      } else {
        this.positionManager.reduceLots(fillId, parsed.swapPrice, lotSelection);
      }

      this.resolvePendingRow(parsed.signature, 'confirmed');

      return fillId;
    });

    const fillId = ingest();

    logger.info(
      {
        signature: parsed.signature,
        fillId,
        side,
        qty: parsed.swapSolQty.toFixed(6),
        price: parsed.swapPrice.toFixed(2),
        feeUsd: parsed.feeUsd.toFixed(4),
      },
      'Chain-truth fill ingested'
    );

    return { fillId };
  }

  /**
   * Resolve every unresolved pending transaction that can be settled from
   * chain truth. Idempotent and safe to call every loop iteration.
   *
   * - Found on chain → ingest (fill + lots, or 'failed' if the tx errored).
   * - Not found and current block height > last_valid_block_height → 'expired'.
   * - Otherwise → left unresolved (counted in the return value).
   */
  async resolvePendingTransactions(): Promise<{ unresolved: number }> {
    const db = getDatabase();

    const rows = db
      .prepare(
        'SELECT * FROM pending_transactions WHERE resolved_at IS NULL ORDER BY created_at ASC'
      )
      .all() as PendingTransactionRow[];

    if (rows.length === 0) {
      return { unresolved: 0 };
    }

    const connection = this.solanaClient.getConnection();
    const walletPubkey = this.solanaClient.getWalletPublicKey();
    let unresolved = 0;

    for (const row of rows) {
      try {
        const parsed = await parseFillFromChain(connection, row.signature, walletPubkey);

        if (parsed) {
          this.ingestParsedFill(parsed, row.side);
          logger.info(
            { signature: row.signature, txErr: parsed.txErr },
            'Pending transaction resolved from chain'
          );
          continue;
        }

        // Not found on chain — expired only once its blockhash can no longer
        // land at FINALIZED commitment (conservatively late), and only after
        // a full-history signature status re-check also misses. A signature
        // that shows up in history landed; getTransaction just hasn't caught
        // up, so it must stay pending — expiring it would drop a real fill.
        const currentHeight = await this.solanaClient.getBlockHeight('finalized');
        if (
          row.last_valid_block_height != null &&
          currentHeight > row.last_valid_block_height
        ) {
          const status = await this.solanaClient.getSignatureStatusWithHistory(row.signature);
          if (status) {
            logger.warn(
              { signature: row.signature, status },
              'Signature found in history but transaction not yet parseable — keeping pending'
            );
            unresolved += 1;
            continue;
          }

          this.resolvePendingRow(row.signature, 'expired');
          logger.warn(
            {
              signature: row.signature,
              lastValidBlockHeight: row.last_valid_block_height,
              currentHeight,
            },
            'Pending transaction expired (never landed)'
          );
        } else {
          unresolved += 1;
        }
      } catch (error) {
        logger.error(
          { error, signature: row.signature },
          'Failed to resolve pending transaction — leaving unresolved'
        );
        unresolved += 1;
      }
    }

    return { unresolved };
  }

  private insertPendingTransaction(args: {
    signature: string;
    side: 'BUY' | 'SELL';
    notionalUsdc: number;
    quote: any;
    lastValidBlockHeight: number | null;
  }): void {
    const db = getDatabase();

    db.prepare(
      `
      INSERT INTO pending_transactions (
        signature, side, notional_usdc, quote_json, last_valid_block_height, created_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `
    ).run(
      args.signature,
      args.side,
      args.notionalUsdc,
      args.quote != null ? JSON.stringify(args.quote) : null,
      args.lastValidBlockHeight ?? null,
      Date.now()
    );

    logger.info(
      {
        signature: args.signature,
        side: args.side,
        notionalUsdc: args.notionalUsdc,
        lastValidBlockHeight: args.lastValidBlockHeight,
      },
      'Pending transaction recorded (pre-send)'
    );
  }

  /**
   * Resolve a pending row (only if still unresolved). feeLamports records the
   * on-chain fee burn for transactions that never get a fills row (landed but
   * failed, or degenerate) so getLiveFeeLamportsSince can count it.
   * Returns the number of rows updated (0 when already resolved).
   */
  private resolvePendingRow(
    signature: string,
    resolution: 'confirmed' | 'failed' | 'expired',
    feeLamports?: number
  ): number {
    const db = getDatabase();

    const result = db
      .prepare(
        'UPDATE pending_transactions SET resolved_at = ?, resolution = ?, fee_lamports = ? WHERE signature = ? AND resolved_at IS NULL'
      )
      .run(Date.now(), resolution, feeLamports ?? null, signature);

    return result.changes;
  }

  /**
   * A transaction that LANDED but FAILED on chain: no fill, but the fee was
   * burned. Resolve the pending row 'failed' with the burned lamports and
   * record a TX_FAILED_ONCHAIN event (once — re-ingestion is a no-op).
   */
  private recordFailedOnChain(parsed: ParsedFill): void {
    const db = getDatabase();
    const burnedLamports = parsed.feeLamports + parsed.tipLamports;

    const resolved = this.resolvePendingRow(parsed.signature, 'failed', burnedLamports);
    if (resolved === 0) {
      return; // Already recorded for this signature.
    }

    logger.error(
      {
        signature: parsed.signature,
        slot: parsed.slot,
        feeLamports: parsed.feeLamports,
        tipLamports: parsed.tipLamports,
      },
      'Transaction landed but FAILED on chain — fee burned, no fill recorded'
    );

    db.prepare(
      `INSERT INTO events (timestamp, event_type, severity, message, data, service)
       VALUES (?, 'TX_FAILED_ONCHAIN', 'ERROR', ?, ?, 'trader')`
    ).run(
      Date.now(),
      `Transaction ${parsed.signature} landed but failed on chain; ${burnedLamports} lamports burned`,
      JSON.stringify({
        signature: parsed.signature,
        slot: parsed.slot,
        feeLamports: parsed.feeLamports,
        tipLamports: parsed.tipLamports,
      })
    );
  }

  /**
   * Total lamports burned by live trading at or after `ts` (ms):
   * SUM(fee_lamports + tip_lamports) over live fills PLUS fee_lamports of
   * landed-but-failed pending_transactions (they never get a fills row).
   * Failed rows are bounded by created_at — the burn happens when the tx
   * lands, which is within a blockhash lifetime of submission, whereas
   * resolved_at can lag arbitrarily. Used for fee-aware reconciliation.
   */
  getLiveFeeLamportsSince(ts: number): number {
    const db = getDatabase();

    const fills = db
      .prepare(
        `SELECT COALESCE(SUM(COALESCE(fee_lamports, 0) + COALESCE(tip_lamports, 0)), 0) AS total
         FROM fills WHERE simulated = 0 AND timestamp >= ?`
      )
      .get(ts) as { total: number };

    const failed = db
      .prepare(
        `SELECT COALESCE(SUM(COALESCE(fee_lamports, 0)), 0) AS total
         FROM pending_transactions WHERE resolution = 'failed' AND created_at >= ?`
      )
      .get(ts) as { total: number };

    return fills.total + failed.total;
  }

  // ===========================================================================
  // SIMULATION PATH
  // ===========================================================================

  /**
   * Simulated execution with honest costs: spread + slippage baked into the
   * quote, plus a per-transaction fee (priority + base signature fee) deducted
   * from the simulated SOL balance and recorded on the fill as feeUsd.
   */
  private async executeSimulatedTrade(request: TradeRequest, quote: any): Promise<TradeResult> {
    const startTime = Date.now();

    logger.debug('Simulating trade execution (no blockchain transaction)');
    const txResult = await this.simulateLocalExecution();

    const executedQty =
      request.side === 'BUY'
        ? parseInt(quote.outAmount) / 1e9 // SOL received
        : parseInt(quote.inAmount) / 1e9; // SOL spent

    const executedPrice =
      request.side === 'BUY'
        ? request.notionalUsdc / executedQty
        : parseInt(quote.outAmount) / 1e6 / executedQty;

    // Per-transaction fee: priority fee + base signature fee (5000 lamports).
    const feeLamports = this.config.priority_fee_lamports + 5000;
    const feeSol = feeLamports / 1e9;
    const feeUsd = feeSol * executedPrice;

    // Reject BEFORE any mutation: a trade must never drive the simulated
    // wallet negative (that would mint balance out of thin air).
    const quoteQty =
      request.side === 'BUY' ? request.notionalUsdc : parseInt(quote.outAmount) / 1e6;
    const balanceError = this.checkSimulatedBalances(request.side, executedQty, quoteQty, feeSol);
    if (balanceError) {
      logger.error(
        { side: request.side, notionalUsdc: request.notionalUsdc, error: balanceError },
        'Simulated trade rejected: insufficient simulated balance'
      );
      return {
        success: false,
        signature: null,
        fillId: null,
        executedQty: 0,
        executedPrice: 0,
        feeUsd: 0,
        error: balanceError,
      };
    }

    // Update simulated wallet balances (fee deducted from SOL balance).
    this.updateSimulatedBalances(request, executedQty, executedPrice, feeSol);

    const fillId = this.storeFill({
      signature: txResult.signature,
      timestamp: Date.now(),
      side: request.side,
      baseQty: executedQty,
      quoteQty,
      price: executedPrice,
      slot: txResult.slot,
      fee: feeUsd,
      feeLamports,
      tipLamports: 0,
      simulated: true,
    });

    if (request.side === 'BUY') {
      this.positionManager.createLot(fillId);
    } else {
      this.positionManager.reduceLots(fillId, executedPrice, request.lotSelection);
    }

    logger.info(
      {
        signature: txResult.signature,
        side: request.side,
        qty: executedQty.toFixed(6),
        price: executedPrice.toFixed(2),
        feeUsd: feeUsd.toFixed(4),
        duration: Date.now() - startTime,
        simulated: true,
      },
      'Trade executed successfully'
    );

    return {
      success: true,
      signature: txResult.signature,
      fillId,
      executedQty,
      executedPrice,
      feeUsd,
      error: null,
    };
  }

  /**
   * Get quote from Jupiter (or simulated quote)
   */
  private async getQuote(request: TradeRequest): Promise<any> {
    if (this.simulationMode) {
      // In simulation mode, create a mock quote based on latest market price
      const db = getDatabase();
      const latestQuote = db.prepare('SELECT * FROM quotes ORDER BY timestamp DESC LIMIT 1').get() as any;

      if (!latestQuote) {
        throw new Error('No market data available for simulation');
      }

      const midPrice = latestQuote.mid_price;
      const spreadFrac = (latestQuote.spread_pct || 0.05) / 100; // percent → fraction

      // Mid sits in the middle of the bid/ask gap, so crossing the book
      // costs HALF the quoted spread per side.
      const halfSpreadFrac = spreadFrac / 2;

      // Slippage: manual override (bps) if configured, else no modeled impact
      // beyond the spread (we have no depth data in simulation).
      const overrideBps = this.simulationConfig?.slippage_bps_override;
      const slipFrac = overrideBps != null ? overrideBps / 1e4 : 0;

      if (request.side === 'BUY') {
        // BUY: USDC → SOL, pay half-spread + slippage
        const executionPrice = midPrice * (1 + halfSpreadFrac) * (1 + slipFrac);
        const solAmount = request.notionalUsdc / executionPrice;
        return {
          inAmount: String(Math.round(request.notionalUsdc * 1e6)), // USDC (6 decimals)
          outAmount: String(Math.round(solAmount * 1e9)), // SOL (9 decimals)
          otherAmountThreshold: String(Math.round(solAmount * 0.99 * 1e9)),
          swapMode: 'ExactIn',
          priceImpactPct: slipFrac * 100,
        };
      } else {
        // SELL: SOL → USDC, receive less by half-spread + slippage
        const executionPrice = midPrice * (1 - halfSpreadFrac) * (1 - slipFrac);
        const solAmount = request.notionalUsdc / midPrice; // Use mid price to determine SOL amount
        const usdcAmount = solAmount * executionPrice;
        return {
          inAmount: String(Math.round(solAmount * 1e9)), // SOL (9 decimals)
          outAmount: String(Math.round(usdcAmount * 1e6)), // USDC (6 decimals)
          otherAmountThreshold: String(Math.round(usdcAmount * 0.99 * 1e6)),
          swapMode: 'ExactIn',
          priceImpactPct: slipFrac * 100,
        };
      }
    }

    // Real mode: call Jupiter
    if (request.side === 'BUY') {
      // BUY: USDC → SOL
      return await this.jupiterClient.getQuoteUSDCtoSOL(request.notionalUsdc);
    } else {
      // SELL: SOL → USDC
      // Need to get current price to convert notional to SOL amount
      const currentPrice = await this.getCurrentPrice();
      const solAmount = request.notionalUsdc / currentPrice;
      return await this.jupiterClient.getQuoteSOLtoUSDC(solAmount);
    }
  }

  /**
   * Get current mid price
   */
  private async getCurrentPrice(): Promise<number> {
    const priceData = await this.jupiterClient.getCurrentPrice();
    return priceData.midPrice;
  }

  /**
   * Store fill in database
   */
  private storeFill(fill: {
    signature: string;
    timestamp: number;
    side: 'BUY' | 'SELL';
    baseQty: number;
    quoteQty: number;
    price: number;
    slot: number;
    fee: number;
    feeLamports: number;
    tipLamports: number;
    simulated: boolean;
  }): number {
    const db = getDatabase();

    // Ensure all numeric values are finite
    const safeNumber = (val: number, defaultVal: number = 0) => {
      return isFinite(val) ? val : defaultVal;
    };

    const stmt = db.prepare(`
      INSERT INTO fills (
        signature,
        timestamp,
        side,
        base_qty,
        quote_qty,
        price,
        slot,
        fee,
        fee_lamports,
        tip_lamports,
        confirmed_at,
        simulated
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    logger.debug(
      {
        signature: fill.signature,
        side: fill.side,
        baseQty: fill.baseQty,
        quoteQty: fill.quoteQty,
        price: fill.price,
        slot: fill.slot,
        fee: fill.fee,
        simulated: fill.simulated,
      },
      'Storing fill'
    );

    try {
      const result = stmt.run(
        fill.signature,
        safeNumber(fill.timestamp, Date.now()),
        fill.side,
        safeNumber(fill.baseQty),
        safeNumber(fill.quoteQty),
        safeNumber(fill.price),
        safeNumber(fill.slot),
        safeNumber(fill.fee),
        Math.round(safeNumber(fill.feeLamports)),
        Math.round(safeNumber(fill.tipLamports)),
        Date.now(),
        fill.simulated ? 1 : 0
      );

      return result.lastInsertRowid as number;
    } catch (error: any) {
      logger.error({ error: error.message, code: error.code, signature: fill.signature }, 'Failed to store fill');
      throw error;
    }
  }

  /**
   * Execute multiple trades (batch)
   */
  async executeTrades(requests: TradeRequest[]): Promise<TradeResult[]> {
    const results: TradeResult[] = [];

    for (const request of requests) {
      const result = await this.executeTrade(request);
      results.push(result);

      // If a trade fails or is left pending, stop executing further trades
      if (!result.success) {
        logger.warn({ pending: result.pending ?? false }, 'Trade failed, stopping batch execution');
        break;
      }

      // Small delay between trades to avoid rate limits
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    return results;
  }

  /**
   * Get execution summary
   */
  getExecutionSummary(results: TradeResult[]): {
    total: number;
    successful: number;
    failed: number;
    totalQty: number;
    avgPrice: number;
  } {
    const successful = results.filter((r) => r.success).length;
    const failed = results.filter((r) => !r.success).length;
    const totalQty = results.reduce((sum, r) => sum + r.executedQty, 0);
    const totalNotional = results.reduce((sum, r) => sum + r.executedQty * r.executedPrice, 0);
    const avgPrice = totalQty > 0 ? totalNotional / totalQty : 0;

    return {
      total: results.length,
      successful,
      failed,
      totalQty,
      avgPrice,
    };
  }

  /**
   * Simulate a local (paper) execution — fake signature, optional delay and
   * random failure injection. No blockchain interaction.
   */
  private async simulateLocalExecution(): Promise<{ signature: string; slot: number }> {
    // Generate a fake signature
    const signature = `SIM_${Date.now()}_${Math.random().toString(36).substring(7)}`;

    // Apply configured trade delay or default delay (50-200ms)
    const delay = this.simulationConfig?.trade_delay_ms ?? (50 + Math.random() * 150);
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }

    // Simulate transaction failure based on configured failure rate
    if (this.simulationConfig?.simulate_transaction_failures) {
      const failureRate = this.simulationConfig.failure_rate_pct || 0;
      if (Math.random() * 100 < failureRate) {
        logger.warn({ failureRate }, 'Simulated transaction failure triggered');
        throw new Error('Simulated transaction failure');
      }
    }

    return {
      signature,
      slot: Math.floor(Date.now() / 400), // Approximate slot number
    };
  }

  /**
   * Simulation balance guard: returns an error message when the trade would
   * drive either simulated balance negative, else null. Must be called
   * BEFORE any wallet/fill/lot mutation.
   */
  private checkSimulatedBalances(
    side: 'BUY' | 'SELL',
    executedQty: number,
    quoteQty: number,
    feeSol: number
  ): string | null {
    const db = getDatabase();

    const wallet = db
      .prepare('SELECT sol_balance, usdc_balance FROM simulated_wallet WHERE id = 1')
      .get() as { sol_balance: number; usdc_balance: number } | undefined;

    if (!wallet) {
      return 'Simulated wallet not initialized';
    }

    const solAfter =
      side === 'BUY'
        ? wallet.sol_balance + executedQty - feeSol
        : wallet.sol_balance - executedQty - feeSol;
    const usdcAfter =
      side === 'BUY' ? wallet.usdc_balance - quoteQty : wallet.usdc_balance + quoteQty;

    if (solAfter < 0) {
      return `Insufficient simulated SOL balance for ${side}: ${wallet.sol_balance.toFixed(9)} SOL would become ${solAfter.toFixed(9)}`;
    }
    if (usdcAfter < 0) {
      return `Insufficient simulated USDC balance for ${side}: ${wallet.usdc_balance.toFixed(6)} USDC would become ${usdcAfter.toFixed(6)}`;
    }

    return null;
  }

  /**
   * Update simulated wallet balances.
   * The per-transaction fee (in SOL) is deducted from the SOL balance on
   * BOTH sides — fees are paid in SOL regardless of trade direction.
   */
  private updateSimulatedBalances(
    request: TradeRequest,
    executedQty: number,
    executedPrice: number,
    feeSol: number
  ): void {
    const db = getDatabase();

    if (request.side === 'BUY') {
      // BUY: Decrease USDC, increase SOL (minus tx fee)
      const usdcSpent = executedQty * executedPrice;
      db.prepare(`
        UPDATE simulated_wallet
        SET
          sol_balance = sol_balance + ? - ?,
          usdc_balance = usdc_balance - ?,
          last_updated = ?
        WHERE id = 1
      `).run(executedQty, feeSol, usdcSpent, Date.now());

      logger.debug({
        side: request.side,
        qty: executedQty,
        price: executedPrice,
        usdcSpent,
        feeSol,
      }, 'Updated simulated balances (BUY)');
    } else {
      // SELL: Decrease SOL (plus tx fee), increase USDC
      const usdcReceived = executedQty * executedPrice;
      db.prepare(`
        UPDATE simulated_wallet
        SET
          sol_balance = sol_balance - ? - ?,
          usdc_balance = usdc_balance + ?,
          last_updated = ?
        WHERE id = 1
      `).run(executedQty, feeSol, usdcReceived, Date.now());

      logger.debug({
        side: request.side,
        qty: executedQty,
        price: executedPrice,
        usdcReceived,
        feeSol,
      }, 'Updated simulated balances (SELL)');
    }
  }
}
