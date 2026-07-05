/**
 * API Type Definitions
 * Types for REST API requests and responses
 */

import type { Quote, EMARecord, VolatilityRecord, RSIRecord } from './market.js';
import type { Fill, Lot, PositionSummary, TradePerformance } from './trade.js';
import type { SystemState, SystemStatus } from './state.js';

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
// Market Data Endpoints
// ============================================================================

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
  from?: number; // Unix timestamp
  to?: number; // Unix timestamp
  limit?: number;
}

export interface MarketHistory {
  quotes: Quote[];
  ema: EMARecord[];
  volatility: VolatilityRecord[];
  rsi: RSIRecord[];
}

// ============================================================================
// Position Endpoints
// ============================================================================

export interface PositionResponse {
  summary: PositionSummary;
  openLots: Lot[];
  performance: TradePerformance;
  timestamp: number;
}

export interface LotDetails extends Lot {
  currentPrice?: number;
  unrealizedPnl?: number;
  unrealizedPnlPct?: number;
  /**
   * Profit-gate target price: the engine may only sell this lot at or above
   * this price (cost + min_exit_profit_pct + fee allowance). Null when not
   * computable (no quote yet, or config unavailable).
   */
  sell_target_price?: number | null;
  /** Stop-loss floor: the stop-loss step may cut the lot at or below this price */
  stop_loss_price?: number | null;
  /** currentPrice >= sell_target_price — the exact comparison the engine gates with */
  sellable_now?: boolean | null;
  /** Signed percent from currentPrice to sell_target_price (positive = below target) */
  pct_to_target?: number | null;
}

// ============================================================================
// Trade Endpoints
// ============================================================================

export interface TradesQueryParams {
  page?: number;
  limit?: number;
  side?: 'BUY' | 'SELL' | 'ALL';
  from?: number; // Unix timestamp
  to?: number; // Unix timestamp
}

export interface FillWithDetails extends Fill {
  realizations?: Array<{
    id: number;
    lotId: number;
    qtySold: number;
    realizedPnl: number;
    realizedPnlPct: number;
  }>;
  /** Gross realized P&L (USDC) for SELL fills (sum of linked realizations); null for BUY fills */
  realizedPnl?: number | null;
  /**
   * Net realized P&L (USDC) for SELL fills: gross minus this fill's fee minus
   * the proportional buy-side fees of the lots consumed; null for BUY fills
   */
  realizedPnlNet?: number | null;
}

export interface UnrealizedPosition {
  /** Open position quantity (SOL) across OPEN/PARTIAL lots */
  qty: number;
  /** Average cost per SOL of the open position (0 when flat) */
  avgCost: number;
  /** Latest quotes.mid_price (0 when no quotes exist) */
  currentPrice: number;
  /** qty x currentPrice - remaining cost basis (0 when flat or no price) */
  unrealizedPnl: number;
}

export interface TradesSummary {
  totalTrades: number;
  totalBuys: number;
  totalSells: number;
  totalVolume: number;
  /** Legacy alias of realizedPnlGross (kept for backward compatibility) */
  totalPnl: number;
  avgTradeSize: number;
  /** Realized P&L before transaction fees (sum of realizations.realized_pnl) */
  realizedPnlGross: number;
  /**
   * Total transaction fees (USD) across ALL fills in scope, buys and sells.
   * NOTE: not the same as realizedPnlGross - realizedPnlNet, because this
   * also includes fees on buys whose lots are still (partially) open.
   */
  feesTotal: number;
  /**
   * Realized P&L net of allocated fees. Per realization:
   * net = realized_pnl
   *     - (qty_sold / sell_fill.base_qty)  x sell_fill.fee
   *     - (qty_sold / lot.qty_original)    x opening_fill.fee
   * This is the honest number: gross-positive trades can be net-negative.
   */
  realizedPnlNet: number;
  /** Net realized P&L for realizations created since local midnight */
  realizedPnlNetToday: number;
  /** Fills executed in the last 24 hours */
  tradeCount24h: number;
  /** Share (0..1) of realizations with net P&L > 0 (0 when none exist) */
  winRate: number;
  /** Open-position mark-to-market against the latest quote mid price */
  unrealized: UnrealizedPosition;
}

// ============================================================================
// Configuration Endpoints
// ============================================================================

export interface ConfigUpdateRequest {
  section: 'algorithm' | 'execution' | 'risk' | 'services';
  updates: Record<string, any>;
}

export interface ConfigValidationError {
  field: string;
  message: string;
  value?: any;
}

export interface ConfigUpdateResponse {
  success: boolean;
  updated: Record<string, any>;
  errors?: ConfigValidationError[];
  timestamp: number;
}

// ============================================================================
// Control Endpoints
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

export interface ControlResponse {
  success: boolean;
  action: 'pause' | 'resume' | 'set_target' | 'stop';
  previous_status?: SystemStatus;
  new_status: SystemStatus;
  details?: Record<string, any>;
  timestamp: number;
}

// ============================================================================
// State Endpoints
// ============================================================================

export interface SystemStateResponse extends SystemState {
  uptime?: number;
  memory?: {
    heapUsed: number;
    heapTotal: number;
    external: number;
    rss: number;
  };
  /**
   * Balances for the CURRENT mode, honestly labeled: the simulated_wallet
   * (paper) balances when simulation mode is on, the live wallet balances
   * otherwise. `balances` keeps its original meaning (live wallet only).
   */
  effective_balances?: {
    sol: number;
    usdc: number;
    last_updated: number | null;
    source: 'live' | 'simulated';
  };
  /**
   * Latest engine gate verdict from algorithm_executions. blocked_by names
   * the gate that stopped the most recent loop from trading (edge gate
   * reason, entry_spacing, cooldown, risk cap, mtm breaker, profit gate);
   * null when the loop traded. Absent on pre-migration databases.
   */
  engine_gate?: {
    blocked_by: string | null;
    direction: number;
    timestamp: number;
  } | null;
}

export interface HealthCheckResponse {
  status: 'healthy' | 'degraded' | 'unhealthy';
  services: Record<string, {
    status: 'healthy' | 'degraded' | 'unhealthy' | 'unknown';
    lastUpdate?: number;
    message?: string;
  }>;
  timestamp: number;
  performance?: {
    uptime: number;
    memory: {
      heapUsed: number;
      heapTotal: number;
      heapUsedPercent: number;
      rss: number;
    };
    cpu?: NodeJS.CpuUsage;
  };
}

// ============================================================================
// Algorithm Execution Endpoints
// ============================================================================

export interface AlgorithmExecution {
  id?: number;
  timestamp: number;
  price: number;
  ema: number;
  delta: number;
  volatility: number;
  spreadPct: number;
  rsi: number | null;
  momentum: number | null;
  u_adj: number;
  intensity: number;
  rate: number;
  flow: number;
  direction: number;
  n_orders: number;
  orders_executed: number;
  createdAt?: number;
}

export interface AlgorithmHistoryParams {
  from?: number;
  to?: number;
  limit?: number;
}

// ============================================================================
// WebSocket Events
// ============================================================================

export type WebSocketEventType =
  | 'quote_update'
  | 'trade_executed'
  | 'position_update'
  | 'algorithm_execution'
  | 'state_change'
  | 'health_update'
  | 'database_operation'
  | 'connection'
  | 'error';

export interface WebSocketEvent<T = any> {
  type: WebSocketEventType;
  data: T;
  timestamp: number;
}

export interface QuoteUpdateEvent {
  quote: Quote;
  ema?: number;
  volatility?: number;
}

export interface TradeExecutedEvent {
  fill: Fill;
  position: PositionSummary;
  pnl?: number;
}

export interface PositionUpdateEvent {
  position: PositionSummary;
  openLots: number;
  exposure: number;
}

export interface AlgorithmExecutionEvent {
  execution: AlgorithmExecution;
  ordersGenerated: number;
  ordersExecuted: number;
}

export interface StateChangeEvent {
  previous: SystemStatus;
  current: SystemStatus;
  reason?: string;
}

export interface HealthUpdateEvent {
  service: string;
  status: 'healthy' | 'degraded' | 'unhealthy' | 'unknown';
  message?: string;
}

// ============================================================================
// Error Responses
// ============================================================================

export interface ApiError {
  error: string;
  code?: string;
  details?: any;
  timestamp: number;
}

export interface ValidationError {
  field: string;
  message: string;
  value?: any;
}

export interface ErrorResponse {
  success: false;
  error: string;
  code?: string;
  details?: any;
  validationErrors?: ValidationError[];
  timestamp: number;
}
