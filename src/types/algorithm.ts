/**
 * Algorithm Type Definitions
 * Types for the mathematical cascading algorithm
 */

export interface AlgorithmInputs {
  // Market data
  P: number;              // Current mid price
  EMA: number;            // Exponential moving average
  σ: number;              // Realized volatility
  S: number;              // Spread fraction (spread_pct / 100)
  RSI?: number;           // RSI(14) scaled to [0,1]
  m?: number;             // Momentum slope proxy [-1, +1]

  // Position state
  x: number;              // Current position in SOL
  x_target: number;       // Target inventory level

  // Loop timing
  T_loop: number;         // Loop interval in seconds
}

export interface SignalComponents {
  Δ: number;              // Normalized deviation (EMA - P) / EMA
  z: number;              // Volatility-normalized deviation
  mr: number;             // Mean-reversion term (tanh(z))
  rsi_term: number;       // RSI term
  mom_term: number;       // Momentum term
  qual_term: number;      // Quality term
}

export interface PressureResult {
  u: number;              // Raw pressure signal
  u_adj: number;          // Spread-adjusted pressure
}

export interface IntensityResult {
  I: number;              // Execution intensity [0,1]
  dir: number;            // Direction (+1 buy, -1 sell, 0 none)
}

export interface CascadingRateResult {
  λ: number;              // Order rate (orders per second)
  n_orders: number;       // Number of orders to execute
}

export interface CascadingSizeResult {
  e: number;              // Inventory error (x_target - x)
  taper: number;          // Taper factor
  F: number;              // Notional flow (USDC per second)
  slice_notional: number; // Per-slice notional amount
}

export interface EdgeGateInput {
  P: number;                    // Current mid price
  EMA: number;                  // Exponential moving average
  dir: 1 | -1;                  // Trade direction (+1 buy, -1 sell)
  spreadPct: number;            // Spread in percent, e.g. 0.05
  estRoundTripCostPct: number;  // Estimated round-trip cost in percent
  minEdgeMultiple: number;      // Deviation must exceed cost x this multiple
}

export interface EdgeGateResult {
  allowed: boolean;             // Whether the trade passes the gate
  deviationPct: number;         // |EMA - P| / EMA * 100
  requiredPct: number;          // minEdgeMultiple * estRoundTripCostPct
  reason: string;               // Human-readable gate decision
}

export interface AlgorithmOutput {
  // Input echo
  inputs: AlgorithmInputs;

  // Computed signals
  signals: SignalComponents;

  // Pressure
  pressure: PressureResult;

  // Intensity
  intensity: IntensityResult;

  // Cascading rate
  rate: CascadingRateResult;

  // Cascading size
  size: CascadingSizeResult;

  // Cost-aware edge gate (present only when the gate was evaluated)
  edge_gate?: EdgeGateResult;

  // Execution plan
  execution: {
    should_execute: boolean;
    orders: OrderExecution[];
  };
}

export interface OrderExecution {
  side: 'BUY' | 'SELL';
  notional_usdc: number;
  expected_qty_sol?: number;
}

export interface AlgorithmExecutionRecord {
  id?: number;
  timestamp: number;
  loop_interval_ms: number;

  // Inputs
  price: number;
  ema: number;
  delta: number;
  volatility: number;
  spread_pct: number;
  rsi: number | null;
  momentum: number | null;
  position: number;
  target_position: number;

  // Computed values
  signal_mr: number;
  signal_rsi: number | null;
  signal_mom: number | null;
  pressure_u: number;
  pressure_u_adj: number;
  intensity: number;
  direction: number;

  // Execution parameters
  rate_lambda: number;
  n_orders: number;
  flow_f: number;
  slice_notional: number;

  // Results
  orders_executed: number;
  total_volume: number;
  error_message: string | null;

  created_at?: number;
}
