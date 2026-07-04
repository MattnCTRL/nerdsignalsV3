/**
 * API Type Definitions for Frontend
 * Mirrors backend API types with frontend-specific extensions
 */

// ============================================================================
// Response Wrappers
// ============================================================================

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string;
  timestamp: number;
}

export interface PaginatedResponse<T> {
  success: boolean;
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  timestamp: number;
}

// ============================================================================
// Market Data Types
// ============================================================================

export interface Quote {
  id: number;
  timestamp: number;
  priceBid: number;
  priceAsk: number;
  priceMid: number;
  spreadBps: number;
}

export interface EMARecord {
  id: number;
  timestamp: number;
  emaValue: number;
}

export interface VolatilityRecord {
  id: number;
  timestamp: number;
  volatility: number;
}

export interface RSIRecord {
  id: number;
  timestamp: number;
  rsi: number;
}

export interface LatestMarketData {
  quote: Quote | null;
  ema: EMARecord | null;
  volatility: VolatilityRecord | null;
  rsi: RSIRecord | null;
  momentum: number | null;
  delta: number | null;
  timestamp: number;
}

export interface MarketHistoryParams {
  from?: number;
  to?: number;
  limit?: number;
}

export interface MarketHistory {
  quotes: Quote[];
  ema: EMARecord[];
  volatility: VolatilityRecord[];
  rsi: RSIRecord[];
}

// ============================================================================
// Position Types
// ============================================================================

export interface Lot {
  id: number;
  openedFillId: number;
  openedAt: number;
  costBasis: number;
  qtyOriginal: number;
  qtyRemaining: number;
  avgCostPerBase: number;
  status: string;
  closedAt?: number;
  createdAt: number;
}

export interface PositionSummary {
  openLots: number;
  totalQty: number;
  totalCost: number;
  avgCost: number;
  bestCost: number;
  worstCost: number;
  currentPrice: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
}

export interface TradePerformance {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  totalPnl: number;
  avgWin: number;
  avgLoss: number;
  profitFactor: number;
  largestWin: number;
  largestLoss: number;
}

export interface PositionResponse {
  summary: PositionSummary;
  openLots: Lot[];
  performance: TradePerformance;
  timestamp: number;
}

export interface LotDetails extends Lot {
  currentPrice: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
}

// ============================================================================
// Trade Types
// ============================================================================

export interface Fill {
  id: number;
  timestamp: number;
  signature: string;
  side: 'BUY' | 'SELL';
  /** SOL amount */
  baseQty: number;
  /** USDC amount (notional) */
  quoteQty: number;
  /** Execution price (USDC per SOL) */
  price: number;
  slot?: number | null;
  /** Transaction fee in USD */
  fee: number;
  jupiterRoute?: string | null;
  confirmedAt?: number | null;
  /** 1 when the fill was produced in simulation mode, 0 for live */
  simulated?: number;
  createdAt?: number;
  /** Realized P&L for SELL fills, gross of fees (absent on BUYs / older backends) */
  realizedPnl?: number | null;
  /** Realized P&L for SELL fills, net of allocated fees (absent on BUYs / older backends) */
  realizedPnlNet?: number | null;
  /** Realization rows attached to SELL fills */
  realizations?: Realization[];
}

export interface TradesQueryParams {
  page?: number;
  limit?: number;
  side?: 'BUY' | 'SELL' | 'ALL';
  from?: number;
  to?: number;
}

export interface Realization {
  id: number;
  lotId: number;
  qtySold: number;
  /** Realized P&L, gross of fees */
  realizedPnl: number;
  realizedPnlPct: number;
  /** Realized P&L net of allocated fees (newer backends only) */
  realizedPnlNet?: number | null;
}

export interface FillWithDetails extends Fill {
  realizations?: Realization[];
}

export interface TradesSummary {
  totalTrades: number;
  totalBuys: number;
  totalSells: number;
  totalVolume: number;
  /** Realized P&L gross of fees (legacy name) */
  totalPnl: number;
  avgTradeSize?: number;
  /** Realized P&L gross of fees */
  realizedPnlGross?: number | null;
  /** Total fees paid in USD */
  feesTotal?: number | null;
  /** Realized P&L net of fees */
  realizedPnlNet?: number | null;
  /** Realized P&L net of fees, current day only */
  realizedPnlNetToday?: number | null;
  /** Fills executed in the last 24 hours */
  tradeCount24h?: number;
  /** Win rate across closed trades (fraction 0-1 or percent 0-100 depending on backend) */
  winRate?: number | null;
  /** Open-position mark-to-market against the latest quote mid price */
  unrealized?: UnrealizedPosition | null;
}

export interface UnrealizedPosition {
  /** Open position quantity (SOL) across OPEN/PARTIAL lots */
  qty: number;
  /** Average cost per SOL of the open position (0 when flat) */
  avgCost: number;
  /** Latest mid price (0 when no quotes exist) */
  currentPrice: number;
  /** qty x currentPrice - remaining cost basis (0 when flat or no price) */
  unrealizedPnl: number;
}

// ============================================================================
// Configuration Types
// ============================================================================

export interface AlgorithmConfig {
  signal_weights: {
    w_mr: number;
    w_rsi: number;
    w_mom: number;
    w_q: number;
  };
  transformation: {
    k: number;
    a_rsi: number;
    a_s: number;
  };
  intensity: {
    beta: number;
    theta: number;
  };
  cascading: {
    lambda_min: number;
    lambda_max: number;
    p: number;
    F_max: number;
    gamma: number;
    e0: number;
  };
}

export interface StrategyConfig {
  ema: {
    window_seconds: number;
  };
  volatility: {
    window_seconds: number;
  };
  rsi: {
    period: number;
    enabled: boolean;
  };
}

export interface ExecutionConfig {
  slippage_tolerance_bps: number;
  max_retries: number;
  confirmation_timeout_ms: number;
}

export interface RiskConfig {
  max_position_sol: number;
  max_exposure_usdc: number;
  min_trade_size_usdc: number;
  max_trade_size_usdc: number;
}

export interface SystemConfig {
  algorithm: AlgorithmConfig;
  strategy: StrategyConfig;
  execution: ExecutionConfig;
  risk: RiskConfig;
}

export interface ConfigUpdateRequest {
  section: 'algorithm' | 'strategy' | 'execution' | 'risk' | 'services';
  updates: Record<string, any>;
  reason?: string;
}

// ============================================================================
// Control Types
// ============================================================================

export interface PauseRequest {
  reason?: string;
}

export interface ResumeRequest {
  reason?: string;
}

export interface StopRequest {
  reason?: string;
}

export interface SetTargetRequest {
  x_target: number;
  reason?: string;
}

export interface ControlStatus {
  isPaused: boolean;
  lastPausedAt?: number;
  lastResumedAt?: number;
  currentTarget: number;
  /** Present when the engine has safety-halted itself */
  halt_reason?: string | null;
  /** Present while the engine is unwinding all positions to flat */
  flatten_mode?: boolean;
  /** Fields returned by GET /api/control/status */
  status?: 'stopped' | 'running' | 'paused' | 'error';
  position?: {
    x: number;
    x_target: number;
    open_lots?: number;
    total_exposure_usdc?: number;
  };
  last_execution?: LastExecutionState | null;
  service_running?: boolean;
  service_paused?: boolean;
}

/** Shape of state.last_execution as maintained by the backend state manager */
export interface LastExecutionState {
  timestamp: number | null;
  u_adj?: number | null;
  intensity?: number | null;
  rate?: number | null;
  flow?: number | null;
  direction?: number | null;
  orders_executed?: number;
}

// ============================================================================
// State Types
// ============================================================================

export interface SystemState {
  status?: 'stopped' | 'running' | 'paused' | 'error';
  position: {
    x: number;
    x_target: number;
  };
  last_execution?: LastExecutionState;
  market?: {
    last_price: number | null;
    last_ema: number | null;
    last_volatility: number | null;
    last_spread_pct: number | null;
    last_rsi: number | null;
    last_momentum: number | null;
  };
  balances?: {
    sol: number | null;
    usdc: number | null;
    last_updated: number | null;
  };
  /**
   * Balances for the CURRENT mode, honestly labeled: simulated (paper)
   * balances when simulation mode is on, live wallet balances otherwise.
   */
  effective_balances?: {
    sol: number;
    usdc: number;
    last_updated: number | null;
    source: 'live' | 'simulated';
  };
  simulation?: {
    mode: boolean;
    balances: {
      sol: number;
      usdc: number;
      last_updated: number;
    };
  };
  health?: {
    [key: string]: 'healthy' | 'degraded' | 'unhealthy' | 'unknown';
  };
  is_paused: boolean;
  paused_at?: number;
  paused_reason?: string;
  /** Present when the engine has safety-halted itself */
  halt_reason?: string | null;
  /** Present while the engine is unwinding all positions to flat */
  flatten_mode?: boolean;
  updated_at?: number;
}

export interface ServiceHealthDetail {
  status: 'healthy' | 'degraded' | 'unhealthy' | 'unknown';
  lastUpdate?: number;
  timeSinceUpdate?: number;
  errors?: number;
  warnings?: number;
  message?: string;
}

export interface HealthStatus {
  status: 'healthy' | 'degraded' | 'unhealthy';
  services: {
    price_ingestor: ServiceHealthDetail;
    ema_calculator: ServiceHealthDetail;
    volatility_tracker: ServiceHealthDetail;
    trading_runner: ServiceHealthDetail;
    api_server: ServiceHealthDetail;
  };
  timestamp: number;
  performance?: {
    uptime: number;
    memory: {
      heapUsed: number;
      heapTotal: number;
      heapUsedPercent: number;
      rss: number;
    };
    cpu?: {
      user: number;
      system: number;
    };
  };
}

export interface AlgorithmExecution {
  id: number;
  timestamp: number;
  intensity: number;
  direction: number;
  cascadingRate: number;
  cascadingSize: number;
  nOrders: number;
  sliceNotional: number;
  executedOrders: number;
  totalNotional: number;
}

export interface SystemEvent {
  id: number;
  timestamp: number;
  level: 'INFO' | 'WARN' | 'ERROR';
  service: string;
  event: string;
  message: string;
}

// ============================================================================
// WebSocket Event Types
// ============================================================================

export interface WebSocketMessage {
  type: 'quote_update' | 'trade_executed' | 'position_update' | 'algorithm_execution' | 'state_change' | 'health_update' | 'database_operation' | 'connection' | 'error' | 'ping' | 'pong';
  data?: any;
  timestamp: number;
}

export interface QuoteUpdateEvent {
  quote: Quote;
  ema?: EMARecord;
  delta?: number;
}

export interface TradeExecutedEvent {
  fill: Fill;
  position: PositionSummary;
}

export interface PositionUpdateEvent {
  summary: PositionSummary;
  openLots: Lot[];
}

export interface AlgorithmExecutionEvent {
  execution: AlgorithmExecution;
}

export interface StateChangeEvent {
  state: SystemState;
  reason?: string;
}

export interface HealthUpdateEvent {
  health: HealthStatus;
}

export interface ErrorEvent {
  error: string;
  service?: string;
  details?: any;
}

// ============================================================================
// Wallet Types
// ============================================================================

export interface WalletBalance {
  sol: number;
  usdc: number;
  totalValueUSD: number;
  lastUpdate: number;
}

export interface WalletInfo {
  publicKey: string;
  balances: {
    sol: number;
    usdc: number;
  };
  totalValueUSD: number;
  lastUpdate: number;
}

// ============================================================================
// Simulation Types
// ============================================================================

export interface SimulationConfig {
  enabled: boolean;
  initial_sol_balance: number;
  initial_usdc_balance: number;
  use_real_slippage: boolean;
  slippage_bps_override: number | null;
  simulate_transaction_failures: boolean;
  failure_rate_pct: number;
}

export interface SimulatedBalances {
  sol: number;
  usdc: number;
  last_updated: number;
}

export interface SimulationStatus {
  success: boolean;
  enabled: boolean;
  active: boolean;
  balances: {
    sol: number;
    usdc: number;
    last_updated: number;
  } | null;
  timestamp: number;
}

export interface ResetBalancesRequest {
  sol?: number;
  usdc?: number;
}

export interface ResetBalancesResponse {
  success: boolean;
  balances: {
    sol: number;
    usdc: number;
  };
  timestamp: number;
}
