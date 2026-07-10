/**
 * Trading Runner Service
 * Main trading loop that executes the mathematical algorithm.
 *
 * SINGLE-ENGINE INVARIANT: exactly ONE TradingRunnerService
 * exists at runtime — the instance created inside api-server. This module's
 * standalone main() refuses to run unless FORCE_STANDALONE_RUNNER=1, which
 * prevents the historical dual-engine bug (launcher/PM2 spawning a second
 * engine that traded the same wallet concurrently).
 */

import { loadConfig } from '../lib/config-loader.js';
import { initializeDatabase, getDatabase } from '../lib/database.js';
import { getLogger } from '../lib/logger.js';
import {
  loadState,
  setFlattenMode,
  setHaltReason,
  setWalletBaselineSol,
  updatePosition,
  updateServiceHealth,
  updateState,
  updateSystemStatus,
} from '../lib/state-manager.js';
import { calculateRSI, calculateMomentum } from '../lib/math-utils.js';
import { executeAlgorithm, validateInputs, createAlgorithmInputs } from '../algorithm/index.js';
import {
  BASE_TX_FEE_LAMPORTS,
  estimateFeeAllowancePct,
  estimateRoundTripCostPct,
} from '../algorithm/edge-gate.js';
import { JupiterClient } from '../execution/jupiter-client.js';
import { SolanaClient } from '../execution/solana-client.js';
import { JITOClient } from '../execution/jito-client.js';
import { PositionManager, DUST_LOT_SOL, type LotSelection } from '../execution/position-manager.js';
import { Trader } from '../execution/trader.js';
import { type AlgorithmOutput } from '../types/algorithm.js';
import { resolve } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);

const logger = getLogger('trading-runner');

/** USDC mint on mainnet (used for live min-balance circuit breaker checks) */
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

/** Position at or below this many SOL is considered flat (dust) */
const FLAT_POSITION_SOL = 0.01;

/** Newest market-data row older than this many producer intervals => stale */
const MARKET_STALENESS_MULTIPLIER = 3;

/** After this many consecutive failed trades, failed attempts also start the cooldown clock */
const TRADE_FAILURE_BACKOFF_THRESHOLD = 3;

/** After this many consecutive failed trades, trading halts (latched) */
const TRADE_FAILURE_HALT_THRESHOLD = 10;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/**
 * Forward-compatible view of the Trader contract:
 * resolvePendingTransactions() resolves submitted-but-unconfirmed live
 * transactions. Until it lands, the runner fails closed by counting
 * unresolved pending_transactions rows directly.
 * getLiveFeeLamportsSince() sums live fee burn (fills + failed transactions);
 * until it lands, reconciliation treats fees as zero and divergence surfaces
 * via the tolerance check.
 */
type TraderWithPendingResolution = Trader & {
  resolvePendingTransactions?: () => Promise<{ unresolved: number }>;
  getLiveFeeLamportsSince?: (sinceTs: number) => number | Promise<number>;
};

interface MarketState {
  price: number;
  ema: number;
  volatility: number;
  spreadPct: number;
  rsi: number | null;
  momentum: number | null;
  /** Timestamp (ms) of the newest quote — used for the staleness gate */
  quoteTimestamp: number;
}

class TradingRunnerService {
  private config: ReturnType<typeof loadConfig>;
  private solanaClient: SolanaClient;
  private jitoClient: JITOClient | null = null;
  private positionManager: PositionManager;
  private trader: Trader;
  private intervalId: NodeJS.Timeout | null = null;
  private running: boolean = false;
  private paused: boolean = false;
  private simulationMode: boolean = false;
  /** Counts loop iterations that passed the status gate (drives reconciliation cadence) */
  private loopCounter: number = 0;
  /** True while an executeTradingLoop iteration is running (loops must never overlap) */
  private inFlight: boolean = false;
  /** Consecutive failed trader.executeTrade results (reset on success) */
  private consecutiveTradeFailures: number = 0;
  /** Timestamp (ms) of the most recent failed trade attempt */
  private lastTradeFailureTs: number | null = null;
  /** Rowid of this loop's algorithm_executions insert (for blocked_by updates) */
  private lastAlgoExecutionId: number | null = null;
  /**
   * Whether algorithm_executions has the blocked_by column. Migrations are
   * non-fatal for existing databases, so the engine may run against a schema
   * that predates the column — telemetry then degrades gracefully to the
   * legacy INSERT instead of failing every loop (which would also starve the
   * health monitor's loop-liveness heartbeat).
   */
  private hasBlockedByColumn: boolean | null = null;
  /** Reason recorded by the gate that blocked this loop (observability) */
  private loopBlockReason: string | null = null;
  /** MTM drawdown breaker latch: log the event once per breach, not per loop */
  private mtmBreakerActive: boolean = false;

  constructor() {
    logger.info('Initializing Trading Runner Service');

    // Load configuration
    this.config = loadConfig();

    // Check if simulation mode is enabled
    this.simulationMode = this.config.simulation?.enabled || false;

    if (this.simulationMode) {
      logger.warn('⚠️  SIMULATION MODE ENABLED - No real blockchain transactions will be executed');
    }

    // Initialize database
    initializeDatabase(this.config);

    this.solanaClient = new SolanaClient(this.config.rpc);

    // Load wallet. In simulation mode a broken keypair must not crash the
    // service (no real transactions are signed); live mode fails closed here
    // and assertLiveTradingPreconditions re-verifies before any live start.
    try {
      this.solanaClient.loadWallet(this.config.wallet.keypair_path);
    } catch (error) {
      if (!this.simulationMode) {
        throw error;
      }
      const message =
        'Wallet keypair failed to load; continuing wallet-less (simulation mode only)';
      logger.error({ error }, message);
      this.logEvent('WALLET_LOAD_FAILED', 'ERROR', message, {
        keypair_path: this.config.wallet.keypair_path,
        error: error instanceof Error ? error.message : String(error),
      });
    }

    // Build Jupiter client / position manager / JITO client / trader
    const { positionManager, trader } = this.buildExecutionStack();
    this.positionManager = positionManager;
    this.trader = trader;

    // Self-heal phantom lots stranded by the old exact-zero close check
    // (float residue kept fully-consumed lots PARTIAL forever).
    const healed = this.positionManager.closeResidualLots();
    if (healed > 0) {
      logger.warn({ healed }, 'Closed residual phantom lots at startup');
    }

    logger.info({
      simulationMode: this.simulationMode
    }, 'Trading Runner Service initialized');
  }

  /**
   * (Re)build the components that capture config at construction time
   * (JupiterClient: jupiter config; Trader: execution config; JITO client).
   * Called from the constructor and whenever the config or simulation mode
   * changes, so new config values take effect without a restart.
   */
  private buildExecutionStack(): {
    positionManager: PositionManager;
    trader: Trader;
  } {
    const jupiterClient = new JupiterClient(this.config.jupiter);
    const positionManager = new PositionManager(this.simulationMode);

    if (this.config.jito.enabled && !this.simulationMode) {
      this.jitoClient = new JITOClient(
        this.config.jito,
        this.solanaClient.getConnection(),
        this.solanaClient.getWallet()
      );
      logger.info('JITO MEV protection enabled');
    } else {
      this.jitoClient = null;
      if (this.simulationMode) {
        logger.info('JITO MEV protection disabled (simulation mode)');
      } else {
        logger.info('JITO MEV protection disabled');
      }
    }

    const trader = new Trader(
      jupiterClient,
      this.solanaClient,
      positionManager,
      this.config.execution,
      this.jitoClient ?? undefined,
      this.config.jito ?? undefined,
      this.simulationMode,
      this.config.simulation
    );

    return { positionManager, trader };
  }

  /**
   * Rebuild the execution stack in place (post-constructor config changes)
   */
  private rebuildExecutionStack(): void {
    const { positionManager, trader } = this.buildExecutionStack();
    this.positionManager = positionManager;
    this.trader = trader;
  }

  /**
   * Start the trading loop
   */
  start(): void {
    if (this.running) {
      logger.warn('Service already running');
      return;
    }

    // Live-mode hardening: refuse to start without a loaded wallet / mainnet RPC
    if (!this.simulationMode) {
      this.assertLiveTradingPreconditions();
    }

    this.running = true;
    this.paused = false;
    this.loopCounter = 0;
    const intervalSeconds = this.config.execution.loop_interval_seconds;

    // Update state with simulation mode
    this.syncSimulationState();

    logger.info({
      intervalSeconds,
      simulationMode: this.simulationMode
    }, 'Starting trading loop');

    // Run immediately, then on interval
    this.executeTradingLoop().catch((error) => {
      logger.error({ error }, 'Error in initial trading loop');
    });

    this.armLoopTimer(intervalSeconds);
  }

  /**
   * (Re)arm the loop timer at the given interval.
   */
  private armLoopTimer(intervalSeconds: number): void {
    if (this.intervalId) {
      clearInterval(this.intervalId);
    }
    this.intervalId = setInterval(() => {
      if (this.inFlight) {
        logger.warn('Previous trading loop iteration still in flight — skipping this tick');
        return;
      }
      if (!this.paused) {
        this.executeTradingLoop().catch((error) => {
          logger.error({ error }, 'Error in trading loop');
        });
      }
    }, intervalSeconds * 1000);
  }

  /**
   * Persist the instance's simulation mode into state.json, preserving any
   * recorded balances (defaults come from config on first write).
   */
  private syncSimulationState(): void {
    const state = loadState();
    updateState({
      simulation: {
        mode: this.simulationMode,
        balances: state.simulation?.balances ?? {
          sol: this.config.simulation?.initial_sol_balance || 10.0,
          usdc: this.config.simulation?.initial_usdc_balance || 10000.0,
          last_updated: Date.now(),
        },
      },
    });
  }

  /**
   * Live-mode start preconditions. Fails closed: throws with a clear message
   * so callers (control routes / main) surface the refusal instead of trading
   * without a wallet. solana-client's loadWallet historically swallowed load
   * failures, so the wallet must be verified explicitly here.
   */
  private assertLiveTradingPreconditions(config: ReturnType<typeof loadConfig> = this.config): void {
    try {
      this.solanaClient.getWallet();
    } catch (error) {
      const message =
        'Refusing to start live trading: wallet is not loaded ' +
        `(keypair_path=${config.wallet.keypair_path}). ` +
        'Fix the wallet keypair file or enable simulation mode.';
      logger.error({ error }, message);
      this.logEvent('LIVE_START_REFUSED', 'ERROR', message, {
        reason: 'wallet_not_loaded',
      });
      throw new Error(message);
    }

    const endpoint = config.rpc.primary_endpoint;
    if (!endpoint.includes('mainnet')) {
      const message =
        `Refusing to start live trading: RPC endpoint does not look like mainnet (${endpoint}).`;
      logger.error(message);
      this.logEvent('LIVE_START_REFUSED', 'ERROR', message, {
        reason: 'rpc_not_mainnet',
      });
      throw new Error(message);
    }

    if (config.jito.enabled) {
      const message =
        'Refusing to start live trading: jito.enabled=true but JITO execution is not ' +
        'supported on the live path. Set jito.enabled to false in config/config.json.';
      logger.error(message);
      this.logEvent('LIVE_START_REFUSED', 'ERROR', message, {
        reason: 'jito_unsupported',
      });
      throw new Error(message);
    }
  }

  /**
   * Stop the trading loop
   */
  stop(): void {
    if (!this.running) {
      logger.warn('Service not running');
      return;
    }

    logger.info('Stopping trading loop');

    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    this.running = false;
    this.paused = false;

    // state.json must never claim 'running' while no loop exists
    try {
      updateSystemStatus('stopped');
    } catch (error) {
      logger.error({ error }, 'Failed to record stopped status');
    }
  }

  /**
   * Pause trading (stop executing trades but keep loop running)
   */
  pause(): void {
    logger.info('Pausing trading');
    this.paused = true;
  }

  /**
   * Resume trading
   */
  resume(): void {
    logger.info('Resuming trading');
    this.paused = false;
  }

  /**
   * Get service status
   */
  getStatus(): { running: boolean; paused: boolean } {
    return {
      running: this.running,
      paused: this.paused
    };
  }

  /**
   * Get the instance's CURRENT simulation mode (source of truth — state.json
   * may lag behind toggles)
   */
  getSimulationMode(): boolean {
    return this.simulationMode;
  }

  /**
   * Set simulation mode (toggles simulation on/off dynamically)
   */
  setSimulationMode(enabled: boolean): void {
    const previousMode = this.simulationMode;

    // Switching INTO live mode requires the same preconditions as a live start
    if (!enabled) {
      this.assertLiveTradingPreconditions();
    }

    this.simulationMode = enabled;
    if (this.config.simulation) {
      this.config.simulation.enabled = enabled;
    }

    logger.info({ previousMode, newMode: enabled }, 'Simulation mode toggled');

    // Update state
    this.syncSimulationState();

    // Reinitialize the components that captured the previous mode
    this.rebuildExecutionStack();

    if (enabled) {
      logger.warn('⚠️  SIMULATION MODE ENABLED - No real blockchain transactions will be executed');
    } else {
      logger.warn('⚠️  SIMULATION MODE DISABLED - Real blockchain transactions will be executed');
    }
  }

  /**
   * Update simulation configuration
   */
  updateSimulationConfig(config: {
    initial_sol_balance?: number;
    initial_usdc_balance?: number;
    trade_delay_ms?: number;
    simulate_transaction_failures?: boolean;
    failure_rate_pct?: number;
  }): void {
    if (!this.config.simulation) {
      this.config.simulation = {
        enabled: this.simulationMode,
        initial_sol_balance: config.initial_sol_balance ?? 10.0,
        initial_usdc_balance: config.initial_usdc_balance ?? 10000.0,
        use_real_slippage: true,
        slippage_bps_override: null,
        simulate_transaction_failures: config.simulate_transaction_failures ?? false,
        failure_rate_pct: config.failure_rate_pct ?? 0,
        trade_delay_ms: config.trade_delay_ms ?? 0,
      };
    } else {
      if (typeof config.initial_sol_balance === 'number') {
        this.config.simulation.initial_sol_balance = config.initial_sol_balance;
      }
      if (typeof config.initial_usdc_balance === 'number') {
        this.config.simulation.initial_usdc_balance = config.initial_usdc_balance;
      }
      if (typeof config.trade_delay_ms === 'number') {
        this.config.simulation.trade_delay_ms = config.trade_delay_ms;
      }
      if (typeof config.simulate_transaction_failures === 'boolean') {
        this.config.simulation.simulate_transaction_failures = config.simulate_transaction_failures;
      }
      if (typeof config.failure_rate_pct === 'number') {
        this.config.simulation.failure_rate_pct = config.failure_rate_pct;
      }
    }

    logger.info({ config }, 'Simulation configuration updated');
  }

  /**
   * Get current configuration
   */
  getConfig(): ReturnType<typeof loadConfig> {
    return this.config;
  }

  /**
   * Rebuild the live connection layer after an infrastructure settings change
   * (RPC/Helius endpoint, Jupiter key, wallet keypair), called by the Settings
   * API. Unlike applyConfig, this also replaces the SolanaClient — its
   * Connection is created once in the constructor and is NOT touched by
   * rebuildExecutionStack — and reloads the wallet keypair, then rebuilds the
   * Jupiter client + trader (which re-reads JUPITER_API_KEY from the updated
   * env).
   *
   * Safe to call while the loop runs: an in-flight iteration retains its own
   * references and finishes on the old clients; the swap only affects the next
   * loop.
   */
  reloadConnections(): void {
    this.config = loadConfig();
    this.simulationMode = this.config.simulation?.enabled || false;

    this.solanaClient = new SolanaClient(this.config.rpc);
    try {
      this.solanaClient.loadWallet(this.config.wallet.keypair_path);
    } catch (error) {
      if (!this.simulationMode) {
        throw error;
      }
      logger.error(
        { error, keypair_path: this.config.wallet.keypair_path },
        'Wallet reload failed; continuing wallet-less (simulation mode only)'
      );
    }

    this.rebuildExecutionStack();
    logger.info(
      { simulationMode: this.simulationMode },
      'Connections reloaded from settings (RPC + wallet + Jupiter rebuilt)'
    );
  }

  /**
   * Apply a new configuration. Components that capture config at
   * construction (Trader/JupiterClient/JITO) are rebuilt so EVERY new value
   * takes effect without a restart; values read from this.config at loop
   * time (cooldown, edge gate, reconciliation, risk caps) follow the
   * replaced reference automatically.
   */
  applyConfig(config: ReturnType<typeof loadConfig>): void {
    const previousSimulationMode = this.simulationMode;
    const newSimulationMode = config.simulation?.enabled || false;
    const previousIntervalSeconds = this.config.execution.loop_interval_seconds;

    // Switching INTO live mode: verify preconditions against the NEW config
    // BEFORE mutating any state so a refusal leaves the service fully
    // consistent (fail closed).
    if (previousSimulationMode && !newSimulationMode) {
      this.assertLiveTradingPreconditions(config);
    }

    this.config = config;
    this.simulationMode = newSimulationMode;

    this.rebuildExecutionStack();

    // Re-arm the loop timer if the interval changed while running
    const newIntervalSeconds = config.execution.loop_interval_seconds;
    if (this.running && this.intervalId && newIntervalSeconds !== previousIntervalSeconds) {
      this.armLoopTimer(newIntervalSeconds);
      logger.info(
        { previousIntervalSeconds, newIntervalSeconds },
        'Loop interval changed; timer re-armed'
      );
    }

    if (previousSimulationMode !== newSimulationMode) {
      this.syncSimulationState();
      if (newSimulationMode) {
        logger.warn('⚠️  SIMULATION MODE ENABLED - No real blockchain transactions will be executed');
      } else {
        logger.warn('⚠️  SIMULATION MODE DISABLED - Real blockchain transactions will be executed');
      }
    }

    logger.info({ simulationMode: this.simulationMode }, 'Configuration applied');
  }

  /**
   * Execute one iteration of the trading loop.
   *
   * Order of operations:
   *  1. market-state load + staleness gate
   *  2. pending-transaction resolution (live) — skip loop while any unresolved
   *  3. status gate (state.status === 'running' AND instance not paused)
   *  4. lots-vs-wallet reconciliation every N loops (halt on divergence)
   *  5. flatten mode (SELL bypassing the edge gate, subject to cooldown)
   *  6. stop-loss step (cut the deepest-loss lot; the ONLY non-flatten path
   *     allowed to sell at a loss)
   *  7. algorithm with cost context (edge gate)
   *  8. entry gates: BUY spacing/max-open-lots gate, SELL profit gate
   *  9. risk checks (position/exposure limits + circuit breakers)
   * 10. cooldown
   * 11. execute AT MOST ONE order, notional clamped to [min, max]
   * 12. update state with honest x from PositionManager
   */
  async executeTradingLoop(): Promise<void> {
    if (this.inFlight) {
      logger.warn('Trading loop iteration already in flight — skipping overlapping call');
      return;
    }
    this.inFlight = true;
    try {
      await this.executeTradingLoopInner();
    } finally {
      this.inFlight = false;
    }
  }

  private async executeTradingLoopInner(): Promise<void> {
    const loopStart = Date.now();

    try {
      logger.debug('Starting trading loop iteration');

      // Check if trading is enabled
      if (!this.config.services.trading_runner.enabled) {
        logger.debug('Trading runner disabled in config');
        return;
      }

      // ── 1. Load market state + staleness gate ─────────────────────────────
      const marketState = this.loadMarketState();

      if (!marketState) {
        logger.warn('Insufficient market data, skipping iteration');
        return;
      }

      const maxQuoteAgeMs =
        MARKET_STALENESS_MULTIPLIER * this.config.services.price_ingestor.interval_seconds * 1000;
      const quoteAgeMs = Date.now() - marketState.quoteTimestamp;

      if (quoteAgeMs > maxQuoteAgeMs) {
        logger.warn(
          { quoteAgeMs, maxQuoteAgeMs },
          'Market data is stale, skipping iteration (degraded)'
        );
        updateServiceHealth('trading_runner', 'degraded');
        return;
      }

      // ── 2. Resolve pending transactions (live mode) ───────────────────────
      // Never trade while any submitted transaction is unresolved.
      if (!this.simulationMode) {
        const unresolved = await this.resolvePendingTransactions();
        if (unresolved > 0) {
          logger.warn(
            { unresolved },
            'Unresolved pending transactions remain — skipping loop (no new trades)'
          );
          return;
        }
      }

      // ── 3. Status gate ────────────────────────────────────────────────────
      const state = loadState();
      if (state.status !== 'running' || this.paused) {
        logger.debug(
          { status: state.status, instancePaused: this.paused },
          'Trading not active, skipping iteration'
        );
        return;
      }

      this.loopCounter++;

      // Live mode: establish the wallet SOL baseline on first live start
      if (!this.simulationMode) {
        await this.ensureWalletBaseline(marketState.price);
      }

      // ── 4. Reconciliation (every interval_loops loops) ────────────────────
      const reconciliation = this.config.risk.reconciliation;
      if (reconciliation.enabled && this.loopCounter % reconciliation.interval_loops === 0) {
        const halted = await this.reconcilePosition(marketState.price);
        if (halted) {
          return;
        }
      }

      // ── 4.5 Book-level crash backstop ─────────────────────────────────────
      // When total MTM (era-scoped realized net of fees + unrealized) breaches
      // -max_mtm_flatten_usdc, force-flatten the ENTIRE book. This is the only
      // automatic whole-book seller: the -$15 MTM breaker only blocks BUYs and
      // the per-lot stop (now crash-only at 4%) drains one lot per cooldown.
      // Placement matters and is deliberate: BEFORE the flatten check (so the
      // flatten it sets runs this same loop) and BEFORE the stop-loss step
      // (which dedicates the loop whenever any lot breaches — a check placed
      // after it would be unreachable during the exact cascade it exists for).
      // Latch story: flatten_mode self-clears once flat; re-entry then stays
      // blocked by the max_mtm_drawdown_usdc BUY-block until the operator
      // resets the sim era (sim) or intervenes (live).
      const mtmFlattenLimit = this.config.risk.circuit_breakers.max_mtm_flatten_usdc;
      if (
        mtmFlattenLimit != null &&
        mtmFlattenLimit > 0 &&
        state.flatten_mode !== true
      ) {
        const summaryForBackstop = this.positionManager.getPositionSummary(marketState.price);
        if (summaryForBackstop.totalQty > FLAT_POSITION_SOL) {
          const eraStartMs = this.simulationMode ? this.getSimEraStartMs() : 0;
          const mtmTotal =
            this.getRealizedPnlNetOfFees(eraStartMs) + summaryForBackstop.unrealizedPnL;
          if (mtmTotal <= -mtmFlattenLimit) {
            const message =
              `Crash backstop: book MTM ${mtmTotal.toFixed(2)} USDC breached -${mtmFlattenLimit} — ` +
              'forcing full flatten';
            logger.error(
              { mtmTotal, unrealized: summaryForBackstop.unrealizedPnL, limit: mtmFlattenLimit },
              message
            );
            this.logEvent('CIRCUIT_BREAKER_MTM_FLATTEN', 'ERROR', message, {
              mtm_total: mtmTotal,
              unrealized: summaryForBackstop.unrealizedPnL,
              limit: mtmFlattenLimit,
            });
            setFlattenMode(true);
            state.flatten_mode = true; // act on it this same loop
          }
        }
      }

      // ── 5. Flatten mode ───────────────────────────────────────────────────
      if (state.flatten_mode === true) {
        await this.runFlattenStep(marketState);
        this.syncHonestPosition(marketState.price);
        updateServiceHealth('trading_runner', 'healthy');
        return;
      }

      // ── 6. Stop-loss step ─────────────────────────────────────────────────
      // Cut the deepest-loss lot when any lot has fallen stop_loss_pct below
      // its cost. Bypasses the edge gate and the profit gate (this and
      // flatten are the ONLY paths allowed to sell at a loss) but respects
      // the cooldown and the in-flight/pending gates above.
      if (await this.runStopLossStep(marketState)) {
        this.syncHonestPosition(marketState.price);
        updateServiceHealth('trading_runner', 'healthy');
        return;
      }

      // ── 7. Algorithm with cost context ────────────────────────────────────
      // Honest position from the PositionManager (lots), not stale state.json
      const positionSummary = this.positionManager.getPositionSummary(marketState.price);
      const position = positionSummary.totalQty;
      const targetPosition = state.position?.x_target || 0;

      const algorithmInputs = createAlgorithmInputs({
        price: marketState.price,
        ema: marketState.ema,
        volatility: marketState.volatility,
        spreadPct: marketState.spreadPct,
        position,
        targetPosition,
        loopIntervalSeconds: this.config.execution.loop_interval_seconds,
        rsi: marketState.rsi || undefined,
        momentum: marketState.momentum || undefined,
      });

      if (!validateInputs(algorithmInputs)) {
        logger.error({ algorithmInputs }, 'Invalid algorithm inputs');
        return;
      }

      const costContext = {
        estRoundTripCostPct: this.estimateLoopCostPct(marketState),
      };

      const algorithmOutput = executeAlgorithm(algorithmInputs, this.config.algorithm, costContext);

      // Store algorithm execution in database (records blocked_by for
      // algorithm-side blocks; runner gates below update it via markLoopBlocked)
      this.storeAlgorithmExecution(algorithmOutput);

      const order = algorithmOutput.execution.orders[0];

      if (!algorithmOutput.execution.should_execute || !order) {
        logger.debug('No trades to execute this iteration');
        this.syncHonestPosition(marketState.price);
        updateServiceHealth('trading_runner', 'healthy');
        return;
      }

      if (algorithmOutput.execution.orders.length > 1) {
        // Contract violation (algorithm must emit <= 1 order) — execute only the first
        logger.warn(
          { orders: algorithmOutput.execution.orders.length },
          'Algorithm emitted more than one order; executing only the first'
        );
      }

      // ── 8. Entry gates ────────────────────────────────────────────────────
      // BUY: entry spacing + max open lots (averaging down must be bounded
      // and spaced). SELL: profit gate, applied during sizing below.
      if (
        order.side === 'BUY' &&
        !this.checkEntryGates(marketState.price, this.positionManager.getTradableLotCount())
      ) {
        this.markLoopBlocked(this.loopBlockReason ?? 'entry_gate');
        this.syncHonestPosition(marketState.price);
        updateServiceHealth('trading_runner', 'healthy');
        return;
      }

      // ── 9. Risk checks (limits + circuit breakers) ────────────────────────
      if (!(await this.checkRiskLimits(algorithmOutput, marketState.price, order.side))) {
        logger.warn('Risk limits exceeded, skipping execution');
        this.markLoopBlocked(this.loopBlockReason ?? 'risk_limit');
        this.syncHonestPosition(marketState.price);
        updateServiceHealth('trading_runner', 'healthy');
        return;
      }

      // ── 10. Cooldown ──────────────────────────────────────────────────────
      if (!this.checkCooldown()) {
        this.markLoopBlocked('cooldown');
        this.syncHonestPosition(marketState.price);
        updateServiceHealth('trading_runner', 'healthy');
        return;
      }

      // ── 11. Execute AT MOST ONE order (notional clamped to [min, max]) ────
      let notionalUsdc = Math.min(order.notional_usdc, this.config.execution.max_trade_usdc);
      let lotSelection: LotSelection | undefined;
      let dustOvershootUsdc: number | undefined;

      if (order.side === 'SELL') {
        // A SELL can never exceed the held position (going short is not
        // supported); dust positions are not sellable.
        if (position < FLAT_POSITION_SOL) {
          logger.warn(
            { position, side: order.side },
            'SELL requested with no meaningful position, skipping'
          );
          this.markLoopBlocked('sell_no_position');
          this.syncHonestPosition(marketState.price);
          updateServiceHealth('trading_runner', 'healthy');
          return;
        }

        // Profit gate: an algorithm SELL may only consume lots that clear
        // their cost basis plus fees by min_exit_profit_pct, most expensive
        // first. Size the order to the sellable inventory; skip entirely
        // when nothing is sellable at a profit (a falling EMA must never
        // trigger loss-locking sells — only the stop-loss step and flatten
        // mode may sell at a loss).
        const minExitProfitPct = this.config.risk.min_exit_profit_pct;
        const feeAllowancePct = this.estimateFeeAllowancePct(marketState.price);
        const sellableLots = this.positionManager.getSellableLots(
          marketState.price,
          minExitProfitPct,
          feeAllowancePct
        );

        if (sellableLots.length === 0) {
          logger.debug(
            { price: marketState.price, minExitProfitPct, feeAllowancePct },
            'Profit gate: no open lot is sellable at a profit, skipping SELL'
          );
          this.markLoopBlocked('profit_gate');
          this.syncHonestPosition(marketState.price);
          updateServiceHealth('trading_runner', 'healthy');
          return;
        }

        const sellableQty = sellableLots.reduce((sum, lot) => sum + lot.qty_remaining, 0);
        const sellableValue = sellableQty * marketState.price;
        notionalUsdc = Math.min(notionalUsdc, sellableValue);

        // A lot bought at max_trade_usdc is worth slightly MORE than
        // max_trade_usdc when it becomes sellable, so a capped sell would
        // strand a dust remainder that lingers in the book. Extend the
        // order to consume the inventory fully when the leftover would be
        // dust; the trader bounds this overshoot.
        const remainderValue = sellableValue - notionalUsdc;
        if (remainderValue > 0 && remainderValue <= DUST_LOT_SOL * marketState.price) {
          dustOvershootUsdc = remainderValue;
          notionalUsdc = sellableValue;
        }
        // Pass the EXACT lots this sizing decision is based on. Re-running
        // the profit-gate filter at consumption time races the executed
        // price: a lot that barely cleared the gate at the sizing mid can
        // fail it at the executed bid, leaving the sell settled against the
        // wallet with zero lots consumed (ghost lot -> reconciliation halt).
        lotSelection = { mode: 'explicit-ids', lotIds: sellableLots.map((l) => l.id) };
      }

      if (notionalUsdc < this.config.execution.min_trade_usdc) {
        logger.debug(
          { notionalUsdc, minTradeUsdc: this.config.execution.min_trade_usdc },
          'Order notional below minimum trade size, skipping'
        );
        this.markLoopBlocked('below_min_trade_size');
        this.syncHonestPosition(marketState.price);
        updateServiceHealth('trading_runner', 'healthy');
        return;
      }

      logger.info(
        { side: order.side, notionalUsdc: notionalUsdc.toFixed(2) },
        'Executing trade'
      );

      const tradeResult = await this.trader.executeTrade({
        side: order.side,
        notionalUsdc,
        lotSelection,
        dustOvershootUsdc,
      });

      this.recordTradeOutcome(tradeResult.success);

      const pending = (tradeResult as { pending?: boolean }).pending === true;

      // Observability: a loop that reached execution but did not fill must
      // not read as "traded" (blocked_by NULL). Record the honest outcome.
      if (!tradeResult.success) {
        this.markLoopBlocked(pending ? 'trade_pending' : 'trade_failed');
      }

      logger.info(
        {
          success: tradeResult.success,
          pending,
          signature: tradeResult.signature,
          qty: tradeResult.executedQty.toFixed(4),
          price: tradeResult.executedPrice.toFixed(2),
          error: tradeResult.error,
        },
        'Trading iteration complete'
      );

      // ── 12. Update state with honest x from PositionManager ──────────────
      this.syncHonestPosition(marketState.price, {
        output: algorithmOutput,
        ordersExecuted: tradeResult.success ? 1 : 0,
      });

      const loopDuration = Date.now() - loopStart;
      logger.debug({ duration: loopDuration }, 'Trading loop iteration complete');

      // Update health status to healthy
      updateServiceHealth('trading_runner', 'healthy');
    } catch (error) {
      logger.error({ error }, 'Error in trading loop');

      // Log error to events table
      this.logEvent('TRADING_LOOP_ERROR', 'ERROR', 'Trading loop error', {
        error: error instanceof Error ? error.message : String(error),
      });

      // Update health status to unhealthy
      updateServiceHealth('trading_runner', 'unhealthy');
    }
  }

  /**
   * Resolve pending (submitted but unconfirmed) transactions via the trader.
   * Returns the number still unresolved. Fails closed: if the trader does not
   * expose resolvePendingTransactions yet, unresolved rows are counted
   * directly from the database and block trading until resolved.
   */
  private async resolvePendingTransactions(): Promise<number> {
    const trader = this.trader as TraderWithPendingResolution;

    if (typeof trader.resolvePendingTransactions === 'function') {
      const result = await trader.resolvePendingTransactions();
      return result.unresolved;
    }

    const unresolved = this.countUnresolvedPendingRows();
    if (unresolved > 0) {
      logger.error(
        { unresolved },
        'Trader does not support resolvePendingTransactions; unresolved rows block trading'
      );
    }
    return unresolved;
  }

  /**
   * Count unresolved pending_transactions rows. Fails closed (returns 1) if
   * the count itself cannot be determined.
   */
  private countUnresolvedPendingRows(): number {
    try {
      const row = getDatabase()
        .prepare('SELECT COUNT(*) AS n FROM pending_transactions WHERE resolved_at IS NULL')
        .get() as { n: number };
      return row.n;
    } catch (error) {
      logger.error({ error }, 'Failed to count pending transactions — failing closed');
      return 1;
    }
  }

  /**
   * Ensure position.wallet_baseline_sol is recorded (live mode only).
   * Set on first live start as walletSol - lotsTotal: the wallet SOL not
   * attributable to lots (gas reserve, prior holdings). The timestamp marks
   * where live fee accounting starts for reconciliation.
   */
  private async ensureWalletBaseline(
    price: number
  ): Promise<{ baselineSol: number; baselineTs: number }> {
    const state = loadState();
    const existing = state.position?.wallet_baseline_sol;
    const existingTs = state.position?.wallet_baseline_ts;

    if (typeof existing === 'number' && Number.isFinite(existing)) {
      if (typeof existingTs === 'number' && Number.isFinite(existingTs)) {
        return { baselineSol: existing, baselineTs: existingTs };
      }
      // Baseline recorded before fee accounting existed: fees start counting now
      const backfilledTs = Date.now();
      setWalletBaselineSol(existing, backfilledTs);
      return { baselineSol: existing, baselineTs: backfilledTs };
    }

    const walletSol = await this.solanaClient.getSOLBalance();
    const lotsTotal = this.positionManager.getPositionSummary(price).totalQty;
    const baseline = walletSol - lotsTotal;
    const baselineTs = Date.now();

    setWalletBaselineSol(baseline, baselineTs);

    logger.info({ walletSol, lotsTotal, baseline }, 'Recorded wallet SOL baseline (first live start)');
    this.logEvent('WALLET_BASELINE_SET', 'INFO', 'Wallet SOL baseline recorded', {
      wallet_sol: walletSol,
      lots_total: lotsTotal,
      baseline_sol: baseline,
      baseline_ts: baselineTs,
    });

    return { baselineSol: baseline, baselineTs };
  }

  /**
   * Live fee burn (lamports) since a timestamp, via the trader (fills plus
   * failed-transaction fees). Returns 0 when the trader does not expose fee
   * tracking yet — unaccounted fees then surface through the reconciliation
   * tolerance instead of being silently absorbed.
   */
  private async getLiveFeeLamportsSince(sinceTs: number): Promise<number> {
    const trader = this.trader as TraderWithPendingResolution;
    if (typeof trader.getLiveFeeLamportsSince === 'function') {
      return await trader.getLiveFeeLamportsSince(sinceTs);
    }
    return 0;
  }

  /**
   * Reconcile recorded lots against reality.
   * Live: wallet SOL must equal wallet_baseline_sol + lots total within
   * tolerance. Sim: open lots must not claim more SOL than the simulated
   * wallet holds (the sim baseline is operator-resettable, so only the
   * one-sided invariant is verifiable).
   * Returns true when trading was halted.
   */
  private async reconcilePosition(price: number): Promise<boolean> {
    const reconciliation = this.config.risk.reconciliation;
    const lotsTotal = this.positionManager.getPositionSummary(price).totalQty;

    let divergence: number;
    let details: Record<string, unknown>;

    if (this.simulationMode) {
      const row = getDatabase()
        .prepare('SELECT sol_balance FROM simulated_wallet WHERE id = 1')
        .get() as { sol_balance: number } | undefined;

      if (!row) {
        // Fail closed: cannot verify => treat as divergence
        divergence = Number.POSITIVE_INFINITY;
        details = { mode: 'simulation', error: 'simulated_wallet row missing', lots_total: lotsTotal };
      } else {
        divergence = lotsTotal - row.sol_balance;
        details = { mode: 'simulation', simulated_sol: row.sol_balance, lots_total: lotsTotal, divergence };
      }
    } else {
      const { baselineSol, baselineTs } = await this.ensureWalletBaseline(price);
      const walletSol = await this.solanaClient.getSOLBalance();
      const feeLamports = await this.getLiveFeeLamportsSince(baselineTs);
      const expectedSol = baselineSol + lotsTotal - feeLamports / 1e9;
      divergence = Math.abs(walletSol - expectedSol);
      details = {
        mode: 'live',
        wallet_sol: walletSol,
        expected_sol: expectedSol,
        baseline_sol: baselineSol,
        baseline_ts: baselineTs,
        fee_lamports: feeLamports,
        lots_total: lotsTotal,
        divergence,
      };
    }

    if (divergence <= reconciliation.tolerance_sol) {
      logger.debug(details, 'Reconciliation OK');
      return false;
    }

    const message = `Reconciliation divergence ${divergence} SOL exceeds tolerance ${reconciliation.tolerance_sol} SOL`;
    logger.error(details, message);
    this.logEvent('RECONCILIATION_DIVERGENCE', 'ERROR', message, details);

    if (reconciliation.halt_on_divergence) {
      setHaltReason(message);
      this.pause();
      updateSystemStatus('paused');
      logger.error('Trading halted due to reconciliation divergence');
      return true;
    }

    return false;
  }

  /**
   * Flatten mode: unwind the position with SELL orders of
   * min(max_trade_usdc, position * price), bypassing the edge gate but still
   * subject to cooldown. Flatten sells are EXEMPT from min_trade_usdc (the
   * final residual is sold in one below-min order so flatten always
   * completes) and from the trades-per-hour cap (an emergency unwind must
   * not be throttled). Clears flatten_mode and snapshots x_target = 0 once
   * flat.
   */
  private async runFlattenStep(marketState: MarketState): Promise<void> {
    const summary = this.positionManager.getPositionSummary(marketState.price);
    const position = summary.totalQty;

    if (position <= FLAT_POSITION_SOL) {
      this.clearFlattenMode(position);
      return;
    }

    const notionalUsdc = Math.min(
      this.config.execution.max_trade_usdc,
      position * marketState.price
    );

    if (notionalUsdc < this.config.execution.min_trade_usdc) {
      logger.info(
        {
          position,
          notionalUsdc,
          minTradeUsdc: this.config.execution.min_trade_usdc,
        },
        'Flatten mode: selling entire residual in one below-min order'
      );
    }

    if (!this.checkCooldown()) {
      return;
    }

    logger.info({ position, notionalUsdc: notionalUsdc.toFixed(2) }, 'Flatten mode: selling position');

    // Consume the worst cost basis first: if the unwind is interrupted, the
    // inventory left behind is the cheapest (least under water), not the
    // deepest-loss lots.
    const result = await this.trader.executeTrade({
      side: 'SELL',
      notionalUsdc,
      bypassMinSize: notionalUsdc < this.config.execution.min_trade_usdc,
      lotSelection: { mode: 'highest-cost-first' },
    });

    this.recordTradeOutcome(result.success);

    if (!result.success) {
      logger.warn(
        { error: result.error, pending: (result as { pending?: boolean }).pending === true },
        'Flatten mode: sell did not complete'
      );
      return;
    }

    const remaining = this.positionManager.getPositionSummary(marketState.price).totalQty;
    if (remaining <= FLAT_POSITION_SOL) {
      this.clearFlattenMode(remaining);
    }
  }

  /**
   * Clear flatten mode and snapshot x_target = 0 (position is flat)
   */
  private clearFlattenMode(finalPosition: number): void {
    setFlattenMode(false);
    updatePosition({ x_target: 0 });
    logger.info({ finalPosition }, 'Flatten complete — flatten_mode cleared');
    this.logEvent('FLATTEN_COMPLETE', 'INFO', 'Position flattened; flatten_mode cleared', {
      final_position_sol: finalPosition,
    });
  }

  /**
   * Stop-loss step: when any open lot has fallen risk.stop_loss_pct below its
   * cost basis, SELL the deepest-loss lot with notional
   * min(lot remaining value, max_trade_usdc), bypassing the edge gate and the
   * profit gate but respecting the cooldown. Residuals below min_trade_usdc
   * are sold with bypassMinSize so a small underwater lot can still be cut.
   *
   * Returns true when the iteration was dedicated to stop-loss handling
   * (lots exist below the stop), whether or not a sell executed — the
   * algorithm must not add exposure while lots are being cut.
   */
  private async runStopLossStep(marketState: MarketState): Promise<boolean> {
    const stopLossPct = this.config.risk.stop_loss_pct;
    const stopLossLots = this.positionManager.getStopLossLots(marketState.price, stopLossPct);

    if (stopLossLots.length === 0) {
      return false;
    }

    const lot = stopLossLots[0]!; // deepest loss first

    if (!this.checkCooldown()) {
      return true;
    }

    const lotValueUsdc = lot.qty_remaining * marketState.price;
    const notionalUsdc = Math.min(lotValueUsdc, this.config.execution.max_trade_usdc);

    logger.warn(
      {
        lotId: lot.id,
        lotCostPerBase: lot.avg_cost_per_base,
        price: marketState.price,
        stopLossPct,
        lotsBelowStop: stopLossLots.length,
        notionalUsdc: notionalUsdc.toFixed(2),
      },
      'Stop-loss: cutting deepest-loss lot'
    );

    // lotSelection is REQUIRED here: without it the trader consumes lots
    // cheapest-cost-first, selling the shallowest-loss lots while the
    // breaching lot stays open — the stop then re-fires every loop and
    // cascades through the entire book (the 2026-07-04 incident).
    // highest-cost-first consumes the deepest-loss (breaching) lot itself.
    const result = await this.trader.executeTrade({
      side: 'SELL',
      notionalUsdc,
      bypassMinSize: notionalUsdc < this.config.execution.min_trade_usdc,
      lotSelection: { mode: 'highest-cost-first' },
    });

    this.recordTradeOutcome(result.success);

    if (!result.success) {
      logger.warn(
        { error: result.error, pending: (result as { pending?: boolean }).pending === true },
        'Stop-loss: sell did not complete'
      );
      return true;
    }

    const pnl = (result.executedPrice - lot.avg_cost_per_base) * result.executedQty;
    const message =
      `Stop-loss exit: lot ${lot.id} (cost ${lot.avg_cost_per_base.toFixed(4)}) ` +
      `cut at ${marketState.price.toFixed(4)} (pnl ${pnl.toFixed(2)} USDC)`;
    this.logEvent('STOP_LOSS_EXIT', 'WARN', message, {
      lot_id: lot.id,
      lot_cost_per_base: lot.avg_cost_per_base,
      price: marketState.price,
      qty_sold: result.executedQty,
      notional_usdc: notionalUsdc,
      pnl,
      stop_loss_pct: stopLossPct,
    });

    return true;
  }

  /**
   * Entry gates for algorithm BUYs. An additional lot may only be opened when
   * the open-lot count is below risk.max_open_lots AND the price sits at
   * least risk.entry_spacing_pct below the CHEAPEST open lot's cost basis
   * (unbounded averaging down is what stacks up underwater lots). The first
   * lot (flat book) is always allowed. Returns false — with a debug log
   * naming the binding constraint — when the BUY must be skipped.
   */
  /**
   * Regime slope gate: is the long-horizon trend falling? Compares the 4800s
   * shadow EMA now vs 30 minutes ago (threshold zero — nothing tuned). While
   * falling, new BUYs are blocked so the entry ladder cannot form inside a
   * down-drift: with 0.25% spacing, any drift leg deeper than ~1.25% would
   * otherwise stack ~5 correlated lots that later breach the stop together
   * (the Jul 5-6 ratchet: five stops in 36h erased ~39 average wins).
   *
   * Data comes from ema_shadow, written by the ema-calculator process every
   * ~30s. Failure direction is chosen by inventory: with OPEN lots, missing/
   * stale data blocks new buys (the safe direction — never add to a book we
   * cannot see the trend for); with a flat book it fails open, since a
   * single first lot is the strategy's smallest unit of risk.
   *
   * Returns null when buying is allowed, else the blocked_by reason.
   */
  private checkRegimeGate(openLotCount: number): string | null {
    if (this.config.risk.entry_regime_gate === false) return null;

    const WINDOW_SECONDS = 4800;
    const LOOKBACK_MS = 1_800_000; // 30 minutes
    const STALE_MS = 600_000; // newest row older than this = data unavailable
    const TOLERANCE_MS = 300_000; // how far the lookback row may sit from target

    try {
      const db = getDatabase();
      const now = Date.now();

      const newest = db
        .prepare(
          'SELECT timestamp, ema_value FROM ema_shadow WHERE window_seconds = ? ORDER BY timestamp DESC LIMIT 1'
        )
        .get(WINDOW_SECONDS) as { timestamp: number; ema_value: number } | undefined;

      const target = now - LOOKBACK_MS;
      const past = db
        .prepare(
          `SELECT timestamp, ema_value FROM ema_shadow
           WHERE window_seconds = ? AND timestamp BETWEEN ? AND ?
           ORDER BY ABS(timestamp - ?) LIMIT 1`
        )
        .get(WINDOW_SECONDS, target - TOLERANCE_MS, target + TOLERANCE_MS, target) as
        | { timestamp: number; ema_value: number }
        | undefined;

      if (!newest || now - newest.timestamp > STALE_MS || !past) {
        if (openLotCount > 0) {
          logger.warn(
            { newestTs: newest?.timestamp ?? null, havePast: Boolean(past) },
            'Regime gate: shadow EMA data missing/stale with open inventory — blocking new BUYs (fail closed)'
          );
          return 'regime_gate: shadow data stale';
        }
        return null; // flat book: fail open
      }

      if (newest.ema_value < past.ema_value) {
        logger.debug(
          { emaNow: newest.ema_value, ema30mAgo: past.ema_value },
          'Regime gate: long EMA falling, blocking BUY'
        );
        return `regime_gate: EMA4800 falling (${newest.ema_value.toFixed(2)} < ${past.ema_value.toFixed(2)})`;
      }

      return null;
    } catch (error) {
      logger.warn({ error }, 'Regime gate check failed; failing open');
      return null;
    }
  }

  private checkEntryGates(price: number, openLotCount: number): boolean {
    const regimeBlock = this.checkRegimeGate(openLotCount);
    if (regimeBlock !== null) {
      this.loopBlockReason = regimeBlock;
      return false;
    }

    const maxOpenLots = this.config.risk.max_open_lots;
    if (openLotCount >= maxOpenLots) {
      logger.debug(
        { openLotCount, maxOpenLots },
        'Entry gate: max_open_lots reached, skipping BUY'
      );
      this.loopBlockReason = 'max_open_lots';
      return false;
    }

    const cheapestCost = this.positionManager.getCheapestOpenLotCost();
    if (cheapestCost === null) {
      return true; // flat — the first lot needs no spacing
    }

    const entrySpacingPct = this.config.risk.entry_spacing_pct;
    const maxEntryPrice = cheapestCost * (1 - entrySpacingPct / 100);
    if (price > maxEntryPrice) {
      logger.debug(
        { price, cheapestOpenLotCost: cheapestCost, maxEntryPrice, entrySpacingPct },
        'Entry gate: entry_spacing_pct below cheapest open lot not met, skipping BUY'
      );
      this.loopBlockReason = `entry_spacing: need <= ${maxEntryPrice.toFixed(2)}`;
      return false;
    }

    return true;
  }

  /**
   * Fee allowance (percent of notional) for the SELL profit gate: two fills'
   * worth of per-transaction fees, using the same fee math as the edge gate.
   * Delegates to the shared estimateFeeAllowancePct helper (also used by the
   * open-lots endpoint) so the dashboard shows exactly this gate's numbers.
   */
  private estimateFeeAllowancePct(price: number): number {
    const tipLamports =
      !this.simulationMode && this.config.jito.enabled ? this.config.jito.tip_lamports_min : 0;

    return estimateFeeAllowancePct({
      price,
      feeLamportsPerTx: this.config.execution.priority_fee_lamports + BASE_TX_FEE_LAMPORTS,
      tipLamports,
      minTradeUsdc: this.config.execution.min_trade_usdc,
    });
  }

  /**
   * Estimate the round-trip cost (percent of notional) for the edge gate.
   * Spread comes from market state and fee lamports from config. The exact
   * order notional is not known until after sizing, so the estimate uses
   * min_trade_usdc: the smallest notional that can actually execute carries
   * the highest per-unit fixed fees, so the gate can only be stricter than
   * the trade it ends up approving, never weaker.
   */
  private estimateLoopCostPct(marketState: MarketState): number {
    const feeLamportsPerTx = this.config.execution.priority_fee_lamports + BASE_TX_FEE_LAMPORTS;
    const tipLamports =
      !this.simulationMode && this.config.jito.enabled ? this.config.jito.tip_lamports_min : 0;

    return estimateRoundTripCostPct({
      spreadPct: marketState.spreadPct,
      feeLamportsPerTx,
      tipLamports,
      price: marketState.price,
      notionalUsdc: this.config.execution.min_trade_usdc,
      baseCostBps: this.config.algorithm.edge_gate.base_cost_bps,
    });
  }

  /**
   * Load current market state from database
   */
  private loadMarketState(): MarketState | null {
    const db = getDatabase();

    try {
      // Get latest quote
      const quote = db
        .prepare('SELECT timestamp, mid_price, spread_pct FROM quotes ORDER BY timestamp DESC LIMIT 1')
        .get() as { timestamp: number; mid_price: number; spread_pct: number } | undefined;

      if (!quote) {
        logger.warn('No quotes available');
        return null;
      }

      // Get latest EMA
      const ema = db
        .prepare('SELECT timestamp, ema_value FROM ema_history ORDER BY timestamp DESC LIMIT 1')
        .get() as { timestamp: number; ema_value: number } | undefined;

      if (!ema) {
        logger.warn('No EMA available');
        return null;
      }

      // Staleness gate: an EMA older than 3x the calculator interval means
      // the pipeline is broken — never trade on it (mirrors the quote gate)
      const maxEmaAgeMs =
        MARKET_STALENESS_MULTIPLIER * this.config.services.ema_calculator.interval_seconds * 1000;
      const emaAgeMs = Date.now() - ema.timestamp;
      if (emaAgeMs > maxEmaAgeMs) {
        logger.warn({ emaAgeMs, maxEmaAgeMs }, 'EMA data is stale, skipping iteration (degraded)');
        updateServiceHealth('trading_runner', 'degraded');
        return null;
      }

      // Get latest volatility
      const volatility = db
        .prepare('SELECT timestamp, volatility FROM volatility_history ORDER BY timestamp DESC LIMIT 1')
        .get() as { timestamp: number; volatility: number } | undefined;

      if (!volatility) {
        logger.warn('No volatility available');
        return null;
      }

      const maxVolatilityAgeMs =
        MARKET_STALENESS_MULTIPLIER *
        this.config.services.volatility_tracker.interval_seconds *
        1000;
      const volatilityAgeMs = Date.now() - volatility.timestamp;
      if (volatilityAgeMs > maxVolatilityAgeMs) {
        logger.warn(
          { volatilityAgeMs, maxVolatilityAgeMs },
          'Volatility data is stale, skipping iteration (degraded)'
        );
        updateServiceHealth('trading_runner', 'degraded');
        return null;
      }

      // Calculate RSI if enabled
      let rsi: number | null = null;
      if (this.config.strategy.rsi.enabled) {
        const period = this.config.strategy.rsi.period;
        const recentPrices = db
          .prepare(`SELECT mid_price FROM quotes ORDER BY timestamp DESC LIMIT ?`)
          .all(period + 10) as { mid_price: number }[];

        if (recentPrices.length >= period + 1) {
          const prices = recentPrices.reverse().map((r) => r.mid_price);
          rsi = calculateRSI(prices, period);
        }
      }

      // Calculate momentum if enabled
      let momentum: number | null = null;
      if (this.config.strategy.momentum.enabled) {
        const windowSeconds = this.config.strategy.momentum.window_seconds;
        const windowStart = Date.now() - windowSeconds * 1000;

        const recentPrices = db
          .prepare(`SELECT mid_price FROM quotes WHERE timestamp >= ? ORDER BY timestamp ASC`)
          .all(windowStart) as { mid_price: number }[];

        if (recentPrices.length >= 2) {
          const prices = recentPrices.map((r) => r.mid_price);
          momentum = calculateMomentum(prices);
        }
      }

      return {
        price: quote.mid_price,
        ema: ema.ema_value,
        volatility: volatility.volatility,
        spreadPct: quote.spread_pct,
        rsi,
        momentum,
        quoteTimestamp: quote.timestamp,
      };
    } catch (error) {
      logger.error({ error }, 'Failed to load market state');
      return null;
    }
  }

  /**
   * Safely convert value to number, handling NaN/Infinity/null
   */
  private safeNumber(value: any, defaultValue: number = 0): number {
    if (value === null || value === undefined || !isFinite(value)) {
      return defaultValue;
    }
    return Number(value);
  }

  /**
   * Store algorithm execution in database
   */
  private storeAlgorithmExecution(output: AlgorithmOutput): void {
    const db = getDatabase();

    try {
      // Detect the observability column once. Migrations are deliberately
      // non-fatal on existing databases, so this engine may be running
      // against a schema without blocked_by — telemetry must degrade to the
      // legacy INSERT rather than fail every loop (losing ALL algorithm rows
      // and the health monitor's loop-liveness heartbeat with them).
      if (this.hasBlockedByColumn === null) {
        try {
          const info = db.pragma('table_info(algorithm_executions)') as Array<{ name: string }>;
          this.hasBlockedByColumn = info.some((col) => col.name === 'blocked_by');
          if (!this.hasBlockedByColumn) {
            logger.warn(
              'algorithm_executions.blocked_by column missing (migration not applied) — gate observability disabled until the next successful migration'
            );
          }
        } catch {
          this.hasBlockedByColumn = false;
        }
      }

      const stmt = this.hasBlockedByColumn
        ? db.prepare(`
            INSERT INTO algorithm_executions (
              timestamp, loop_interval_ms,
              price, ema, delta, volatility, spread_pct, rsi, momentum,
              position, target_position,
              signal_mr, signal_rsi, signal_mom,
              pressure_u, pressure_u_adj, intensity, direction,
              rate_lambda, n_orders, flow_f, slice_notional,
              orders_executed, total_volume, blocked_by
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
        : db.prepare(`
            INSERT INTO algorithm_executions (
              timestamp, loop_interval_ms,
              price, ema, delta, volatility, spread_pct, rsi, momentum,
              position, target_position,
              signal_mr, signal_rsi, signal_mom,
              pressure_u, pressure_u_adj, intensity, direction,
              rate_lambda, n_orders, flow_f, slice_notional,
              orders_executed, total_volume
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);

      const delta = (output.inputs.EMA - output.inputs.P) / output.inputs.EMA;

      // Algorithm-side block reason, known at insert time. Runner-side gates
      // (entry spacing, risk caps, cooldown, profit gate) fire AFTER this
      // insert and update the row via markLoopBlocked. NULL = order emitted
      // and (unless later updated) executed.
      const emittedNoOrder = output.execution.orders.length === 0;
      const blockedBy = !emittedNoOrder
        ? null
        : output.edge_gate && !output.edge_gate.allowed
          ? `edge_gate: ${output.edge_gate.reason}`
          : output.intensity.dir === 0
            ? 'no_signal'
            : 'no_order_emitted';

      // Reset per-loop observability state now that this loop's row exists
      this.loopBlockReason = null;

      const params: Array<number | string | null> = [
        Date.now(),
        this.safeNumber(output.inputs.T_loop * 1000, 20000),
        this.safeNumber(output.inputs.P),
        this.safeNumber(output.inputs.EMA),
        this.safeNumber(delta),
        this.safeNumber(output.inputs.σ),
        this.safeNumber(output.inputs.S * 100),
        output.inputs.RSI || null,
        output.inputs.m || null,
        this.safeNumber(output.inputs.x),
        this.safeNumber(output.inputs.x_target),
        this.safeNumber(output.signals.mr),
        output.signals.rsi_term || null,
        output.signals.mom_term || null,
        this.safeNumber(output.pressure.u),
        this.safeNumber(output.pressure.u_adj),
        this.safeNumber(output.intensity.I),
        this.safeNumber(output.intensity.dir),
        this.safeNumber(output.rate.λ),
        this.safeNumber(output.rate.n_orders),
        this.safeNumber(output.size.F),
        this.safeNumber(output.size.slice_notional),
        output.execution.orders.length,
        output.execution.orders.reduce((sum, o) => sum + o.notional_usdc, 0),
      ];
      if (this.hasBlockedByColumn) {
        params.push(blockedBy);
      }

      const result = stmt.run(...params);

      this.lastAlgoExecutionId = this.hasBlockedByColumn ? Number(result.lastInsertRowid) : null;
    } catch (error) {
      logger.error({ error }, 'Failed to store algorithm execution');
      this.lastAlgoExecutionId = null;
    }
  }

  /**
   * Record which runner-side gate stopped this loop from trading, on the
   * algorithm_executions row written earlier in the same loop. Best-effort:
   * observability must never break the loop.
   */
  private markLoopBlocked(reason: string): void {
    if (this.lastAlgoExecutionId === null) return;
    try {
      getDatabase()
        .prepare('UPDATE algorithm_executions SET blocked_by = ? WHERE id = ?')
        .run(reason, this.lastAlgoExecutionId);
    } catch (error) {
      logger.debug({ error, reason }, 'Failed to record loop block reason');
    }
  }

  /**
   * Check risk limits: existing max position/exposure limits PLUS circuit
   * breakers (hourly/daily realized loss net of fees, min balances,
   * trades-per-hour cap). Returns false when trading must be blocked.
   * The position/exposure caps only block trades that would INCREASE the
   * breach (BUYs) — position-reducing SELLs must always be able to bring an
   * over-cap position back under the limit.
   */
  private async checkRiskLimits(
    output: AlgorithmOutput,
    price: number,
    side: 'BUY' | 'SELL'
  ): Promise<boolean> {
    const increasesExposure = side === 'BUY';

    // Check max position (BUYs only: SELLs reduce the position)
    if (increasesExposure && Math.abs(output.inputs.x) >= this.config.risk.max_position_sol) {
      logger.warn({ position: output.inputs.x }, 'Max position limit reached');
      this.loopBlockReason = 'max_position_sol';
      return false;
    }

    // Check max exposure (BUYs only: SELLs reduce exposure)
    const positionSummary = this.positionManager.getPositionSummary(price);
    if (increasesExposure && positionSummary.totalCost >= this.config.risk.max_exposure_usdc) {
      logger.warn({ exposure: positionSummary.totalCost }, 'Max exposure limit reached');
      this.loopBlockReason = 'max_exposure_usdc';
      return false;
    }

    const breakers = this.config.risk.circuit_breakers;
    const now = Date.now();

    // Circuit breaker: hourly realized loss (net of fees). BUYs only: a
    // tripped loss breaker must never block exposure-REDUCING sells — a
    // distressed book has to be able to drain (profit-taking included).
    const hourlyPnl = this.getRealizedPnlNetOfFees(now - HOUR_MS);
    if (increasesExposure && hourlyPnl <= -breakers.max_loss_per_hour_usdc) {
      const message = `Circuit breaker: hourly realized loss ${hourlyPnl.toFixed(2)} USDC exceeds limit ${breakers.max_loss_per_hour_usdc}`;
      logger.warn({ hourlyPnl }, message);
      this.logEvent('CIRCUIT_BREAKER_HOURLY_LOSS', 'ERROR', message, { hourly_pnl: hourlyPnl });
      this.loopBlockReason = 'breaker_hourly_loss';
      return false;
    }

    // Circuit breaker: daily realized loss (net of fees). BUYs only (above).
    const dailyPnl = this.getRealizedPnlNetOfFees(now - DAY_MS);
    if (increasesExposure && dailyPnl <= -breakers.max_loss_per_day_usdc) {
      const message = `Circuit breaker: daily realized loss ${dailyPnl.toFixed(2)} USDC exceeds limit ${breakers.max_loss_per_day_usdc}`;
      logger.warn({ dailyPnl }, message);
      this.logEvent('CIRCUIT_BREAKER_DAILY_LOSS', 'ERROR', message, { daily_pnl: dailyPnl });
      this.loopBlockReason = 'breaker_daily_loss';
      return false;
    }

    // Circuit breaker: mark-to-market drawdown (BUYs only). The realized-loss
    // breakers above cannot see losses warehoused as underwater open lots —
    // the strategy books small wins and holds losses as inventory, so a bad
    // stretch shows up in MTM long before a realized loss trips anything.
    // Blocks new exposure only: SELLs, the stop-loss step, and flatten mode
    // still run so the book can always be reduced.
    const mtmLimit = breakers.max_mtm_drawdown_usdc;
    if (increasesExposure && mtmLimit != null && mtmLimit > 0) {
      // Anchor "all-time" to the current sim era: a non-purge simulation
      // reset (SIM_RESET event) keeps old fills/realizations in the DB, and
      // counting a previous era's realized loss would jam this breaker
      // permanently in the fresh era (no lots -> unrealized 0, realized
      // frozen at the old loss, every BUY blocked forever).
      const eraStartMs = this.simulationMode ? this.getSimEraStartMs() : 0;
      const realizedNet = this.getRealizedPnlNetOfFees(eraStartMs);
      const mtmTotal = realizedNet + positionSummary.unrealizedPnL;
      if (mtmTotal <= -mtmLimit) {
        const message = `Circuit breaker: MTM drawdown ${mtmTotal.toFixed(2)} USDC (realized ${realizedNet.toFixed(2)} + unrealized ${positionSummary.unrealizedPnL.toFixed(2)}) exceeds limit ${mtmLimit} — blocking new BUYs`;
        logger.warn({ mtmTotal, realizedNet, unrealized: positionSummary.unrealizedPnL }, message);
        if (!this.mtmBreakerActive) {
          // Latch: one event per breach episode, not one per loop
          this.mtmBreakerActive = true;
          this.logEvent('CIRCUIT_BREAKER_MTM_DRAWDOWN', 'ERROR', message, {
            mtm_total: mtmTotal,
            realized_net: realizedNet,
            unrealized: positionSummary.unrealizedPnL,
          });
        }
        this.loopBlockReason = 'mtm_drawdown_breaker';
        return false;
      }
      if (this.mtmBreakerActive) {
        this.mtmBreakerActive = false;
        this.logEvent('CIRCUIT_BREAKER_MTM_RECOVERED', 'INFO',
          `MTM drawdown recovered to ${mtmTotal.toFixed(2)} USDC — new BUYs allowed again`,
          { mtm_total: mtmTotal });
      }
    }

    // Circuit breaker: minimum balances (live wallet or simulated wallet)
    const balances = await this.getEffectiveBalances();
    if (balances.sol < breakers.min_balance_sol || balances.usdc < breakers.min_balance_usdc) {
      const message = 'Circuit breaker: balance below configured minimum';
      logger.warn(
        {
          sol: balances.sol,
          usdc: balances.usdc,
          minSol: breakers.min_balance_sol,
          minUsdc: breakers.min_balance_usdc,
        },
        message
      );
      this.logEvent('CIRCUIT_BREAKER_MIN_BALANCE', 'ERROR', message, {
        sol: balances.sol,
        usdc: balances.usdc,
      });
      this.loopBlockReason = 'breaker_min_balance';
      return false;
    }

    // Trades-per-hour cap
    const fillsLastHour = this.getFillCountSince(now - HOUR_MS);
    if (fillsLastHour >= this.config.execution.max_trades_per_hour) {
      logger.warn(
        { fillsLastHour, maxTradesPerHour: this.config.execution.max_trades_per_hour },
        'Trades-per-hour cap reached'
      );
      this.loopBlockReason = 'max_trades_per_hour';
      return false;
    }

    return true;
  }

  /**
   * Realized PnL net of fees since a timestamp, for fills matching the
   * current simulated flag. Fees are summed over ALL fills in the window
   * (buys and sells) — every transaction costs money.
   */
  /**
   * Start of the current simulation era: the most recent SIM_RESET event
   * (written by /api/control/simulation/reset-balances), or 0 when the sim
   * has never been reset. Used to scope the MTM breaker's realized P&L to
   * the era actually being traded.
   */
  private getSimEraStartMs(): number {
    try {
      const row = getDatabase()
        .prepare(`SELECT MAX(timestamp) AS ts FROM events WHERE event_type = 'SIM_RESET'`)
        .get() as { ts: number | null };
      return row?.ts ?? 0;
    } catch {
      return 0;
    }
  }

  private getRealizedPnlNetOfFees(sinceMs: number): number {
    const db = getDatabase();
    const simulated = this.simulationMode ? 1 : 0;

    const pnlRow = db
      .prepare(
        `SELECT COALESCE(SUM(r.realized_pnl), 0) AS pnl
         FROM realizations r
         INNER JOIN fills f ON r.sell_fill_id = f.id
         WHERE f.simulated = ? AND f.timestamp >= ?`
      )
      .get(simulated, sinceMs) as { pnl: number };

    // fills.fee is recorded in USD by the trader (feeUsd on every fill)
    const feeRow = db
      .prepare(
        `SELECT COALESCE(SUM(fee), 0) AS fees
         FROM fills
         WHERE simulated = ? AND timestamp >= ?`
      )
      .get(simulated, sinceMs) as { fees: number };

    return pnlRow.pnl - feeRow.fees;
  }

  /**
   * Count fills since a timestamp for the current simulated flag
   */
  private getFillCountSince(sinceMs: number): number {
    const db = getDatabase();
    const row = db
      .prepare('SELECT COUNT(*) AS n FROM fills WHERE simulated = ? AND timestamp >= ?')
      .get(this.simulationMode ? 1 : 0, sinceMs) as { n: number };
    return row.n;
  }

  /**
   * Timestamp of the most recent fill for the current simulated flag
   */
  private getLastFillTimestamp(): number | null {
    const db = getDatabase();
    const row = db
      .prepare('SELECT MAX(timestamp) AS ts FROM fills WHERE simulated = ?')
      .get(this.simulationMode ? 1 : 0) as { ts: number | null };
    return row.ts ?? null;
  }

  /**
   * Track consecutive trader.executeTrade failures.
   * - success resets the streak
   * - at TRADE_FAILURE_BACKOFF_THRESHOLD, failed attempts also start the
   *   cooldown clock (see checkCooldown) so a broken execution path cannot
   *   retry at full loop speed
   * - at TRADE_FAILURE_HALT_THRESHOLD, trading halts and the halt is latched
   *   until an operator acknowledges it
   */
  private recordTradeOutcome(success: boolean): void {
    if (success) {
      this.consecutiveTradeFailures = 0;
      this.lastTradeFailureTs = null;
      return;
    }

    this.consecutiveTradeFailures++;
    this.lastTradeFailureTs = Date.now();

    if (this.consecutiveTradeFailures >= TRADE_FAILURE_HALT_THRESHOLD) {
      const message =
        `Trade failure circuit breaker: ${this.consecutiveTradeFailures} consecutive ` +
        'failed trades — trading halted until the halt is acknowledged';
      logger.error({ consecutiveFailures: this.consecutiveTradeFailures }, message);
      this.logEvent('TRADE_FAILURE_CIRCUIT_BREAKER', 'ERROR', message, {
        consecutive_failures: this.consecutiveTradeFailures,
      });
      setHaltReason(message);
      this.pause();
      updateSystemStatus('paused');
    } else if (this.consecutiveTradeFailures >= TRADE_FAILURE_BACKOFF_THRESHOLD) {
      logger.warn(
        { consecutiveFailures: this.consecutiveTradeFailures },
        'Consecutive trade failures — failed attempts now start the cooldown clock'
      );
    }
  }

  /**
   * Cooldown between executed trades (execution.cooldown_seconds).
   * Returns false while the cooldown window since the last fill is active.
   * After TRADE_FAILURE_BACKOFF_THRESHOLD consecutive failures, failed
   * attempts also start the cooldown clock (retry backoff).
   */
  private checkCooldown(): boolean {
    const cooldownMs = this.config.execution.cooldown_seconds * 1000;
    if (cooldownMs <= 0) {
      return true;
    }

    let lastTs = this.getLastFillTimestamp();

    if (
      this.consecutiveTradeFailures >= TRADE_FAILURE_BACKOFF_THRESHOLD &&
      this.lastTradeFailureTs !== null
    ) {
      lastTs = Math.max(lastTs ?? 0, this.lastTradeFailureTs);
    }

    if (lastTs === null) {
      return true;
    }

    const elapsed = Date.now() - lastTs;
    if (elapsed < cooldownMs) {
      logger.debug({ elapsed, cooldownMs }, 'Cooldown active, skipping trade');
      return false;
    }

    return true;
  }

  /**
   * Effective balances for circuit breaker checks: the live wallet in live
   * mode, the simulated_wallet table in simulation mode. Fails closed
   * (returns zeros) when the simulated wallet row is missing.
   */
  private async getEffectiveBalances(): Promise<{ sol: number; usdc: number }> {
    if (this.simulationMode) {
      const row = getDatabase()
        .prepare('SELECT sol_balance, usdc_balance FROM simulated_wallet WHERE id = 1')
        .get() as { sol_balance: number; usdc_balance: number } | undefined;

      if (!row) {
        logger.error('simulated_wallet row missing — failing closed (zero balances)');
        return { sol: 0, usdc: 0 };
      }

      return { sol: row.sol_balance, usdc: row.usdc_balance };
    }

    const sol = await this.solanaClient.getSOLBalance();
    const usdc = await this.solanaClient.getTokenBalance(USDC_MINT);
    return { sol, usdc };
  }

  /**
   * Update state with the honest position from the PositionManager (lots),
   * optionally recording the last execution details.
   */
  private syncHonestPosition(
    price: number,
    execution?: { output: AlgorithmOutput; ordersExecuted: number }
  ): void {
    try {
      const summary = this.positionManager.getPositionSummary(price);

      updateState({
        position: {
          x: summary.totalQty,
          open_lots: summary.openLots,
          total_exposure_usdc: summary.totalCost,
        },
        ...(execution
          ? {
              last_execution: {
                timestamp: Date.now(),
                u_adj: execution.output.pressure.u_adj,
                intensity: execution.output.intensity.I,
                rate: execution.output.rate.λ,
                flow: execution.output.size.F,
                direction: execution.output.intensity.dir,
                orders_executed: execution.ordersExecuted,
              },
            }
          : {}),
      });
    } catch (error) {
      logger.error({ error }, 'Failed to update state');
    }
  }

  /**
   * Log event to database
   */
  private logEvent(
    eventType: string,
    severity: string,
    message: string,
    data?: Record<string, unknown>
  ): void {
    try {
      const db = getDatabase();

      const stmt = db.prepare(`
        INSERT INTO events (timestamp, event_type, severity, message, service, data)
        VALUES (?, ?, ?, ?, ?, ?)
      `);

      stmt.run(
        Date.now(),
        eventType,
        severity,
        message,
        'trading-runner',
        data ? JSON.stringify(data) : null
      );
    } catch (error) {
      logger.error({ error }, 'Failed to log event to database');
    }
  }
}

// ============================================================================
// Main execution when run directly
// ============================================================================

function main() {
  // SINGLE-ENGINE GUARD: the one true TradingRunnerService lives inside
  // api-server. Running this module standalone alongside api-server creates a
  // second engine trading the same wallet — the historical dual-engine bug.
  if (process.env.FORCE_STANDALONE_RUNNER !== '1') {
    logger.error(
      'Refusing to start standalone trading-runner: the trading engine runs inside ' +
        'api-server (single-engine invariant). A second engine would ' +
        'double-trade the same wallet. If you are certain no api-server engine is ' +
        'running, set FORCE_STANDALONE_RUNNER=1 to override.'
    );
    process.exit(1);
  }

  logger.warn('FORCE_STANDALONE_RUNNER=1 set — starting standalone Trading Runner Service');

  const service = new TradingRunnerService();

  // Handle graceful shutdown
  const shutdown = () => {
    logger.info('Received shutdown signal');
    service.stop();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Check auto-start config
  const config = loadConfig();

  // Set global service instance for API access
  serviceInstance = service;

  // Keep process alive by setting up an interval (even if trading doesn't auto-start)
  // This prevents the process from exiting while waiting for manual start
  const keepAliveInterval = setInterval(() => {
    // This is just a heartbeat to keep the process alive
    // The trading loop will run separately if started
  }, 30000); // 30 seconds

  // Make sure we clean up the keepAlive interval on shutdown
  const originalShutdown = process.listeners('SIGINT')[0] as () => void;
  process.removeAllListeners('SIGINT');
  process.removeAllListeners('SIGTERM');
  process.on('SIGINT', () => {
    clearInterval(keepAliveInterval);
    originalShutdown();
  });
  process.on('SIGTERM', () => {
    clearInterval(keepAliveInterval);
    originalShutdown();
  });

  if (config.services.trading_runner.auto_start) {
    // Start service
    service.start();

    // Log event
    const db = getDatabase();
    const stmt = db.prepare(`
      INSERT INTO events (timestamp, event_type, severity, message, service)
      VALUES (?, ?, ?, ?, ?)
    `);
    stmt.run(Date.now(), 'SERVICE_START', 'INFO', 'Trading Runner Service started', 'trading-runner');
  } else {
    logger.warn('Auto-start disabled, service will not start automatically');
    logger.info('Call service.start() to begin trading');
    logger.info('Service initialized and waiting for start command');
  }
}

// Global service instance (for API access)
let serviceInstance: TradingRunnerService | null = null;

export function getServiceInstance(): TradingRunnerService | null {
  return serviceInstance;
}

// Run ONLY when executed directly (e.g. `tsx src/services/trading-runner.ts`).
// NOTE: the old check compared import.meta.url against itself and was therefore
// always true, so merely IMPORTING this module (e.g. from api-server) spawned a
// second engine. process.argv[1] identifies the actual entrypoint script.
const isRunDirectly =
  typeof process.argv[1] === 'string' && resolve(process.argv[1]) === __filename;

if (isRunDirectly) {
  main();
}

export { TradingRunnerService };
