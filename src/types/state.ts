/**
 * System State Type Definitions
 */

export type SystemStatus = 'stopped' | 'running' | 'paused' | 'error';
export type ServiceHealth = 'healthy' | 'degraded' | 'unhealthy' | 'unknown';

export interface PositionState {
  x: number;
  x_target: number;
  open_lots: number;
  total_exposure_usdc: number;
}

export interface MarketState {
  last_price: number | null;
  last_ema: number | null;
  last_volatility: number | null;
  last_spread_pct: number | null;
  last_rsi: number | null;
  last_momentum: number | null;
}

export interface LastExecution {
  timestamp: number | null;
  u_adj: number | null;
  intensity: number | null;
  rate: number | null;
  flow: number | null;
  direction: number | null;
  orders_executed: number;
}

export interface BalanceState {
  sol: number | null;
  usdc: number | null;
  last_updated: number | null;
}

export interface SimulationState {
  mode: boolean;
  balances: {
    sol: number;
    usdc: number;
    last_updated: number;
  };
}

export interface HealthState {
  price_ingestor: ServiceHealth;
  ema_calculator: ServiceHealth;
  volatility_tracker: ServiceHealth;
  trading_runner: ServiceHealth;
  api_server: ServiceHealth;
}

export interface SystemState {
  version: string;
  status: SystemStatus;
  is_paused: boolean;
  position: PositionState;
  market: MarketState;
  last_execution: LastExecution;
  balances: BalanceState;
  simulation?: SimulationState;
  health: HealthState;
  updated_at: number | null;
  /**
   * Monotonic counter bumped whenever infrastructure settings (RPC/Helius,
   * Jupiter, wallet, notifications) are changed through the Settings API. Long-
   * running services read this fresh from disk each loop and rebuild their
   * connections when it advances, so credential changes propagate across all
   * processes without a restart.
   */
  settings_version?: number;
}
