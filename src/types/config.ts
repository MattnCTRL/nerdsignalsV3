/**
 * Configuration Type Definitions
 * These types define the structure of the configuration system
 */

import { z } from 'zod';

// =============================================================================
// Algorithm Configuration
// =============================================================================

export const AlgorithmConfigSchema = z.object({
  signal_weights: z.object({
    w_mr: z.number().describe('Mean-reversion weight'),
    w_rsi: z.number().describe('RSI weight'),
    w_mom: z.number().describe('Momentum weight'),
    w_q: z.number().describe('Quality weight'),
  }),
  transformation: z.object({
    k: z.number().positive().describe('Volatility normalization factor'),
    epsilon: z.number().positive().describe('Stability epsilon'),
    a_rsi: z.number().positive().describe('RSI sensitivity'),
    a_s: z.number().positive().describe('Spread penalty factor'),
    inventory_scale: z
      .number()
      .positive()
      .default(10)
      .describe('SOL scale over which inventory pressure saturates'),
  }),
  intensity: z.object({
    beta: z.number().positive().describe('Intensity slope parameter'),
    theta: z.number().nonnegative().describe('Do-nothing zone width'),
  }),
  cascading: z.object({
    lambda_min: z.number().nonnegative().describe('Minimum order rate'),
    lambda_max: z.number().positive().describe('Maximum order rate'),
    p: z.number().positive().describe('Rate cascade exponent'),
    F_max: z.number().positive().describe('Maximum notional flow (USDC/sec)'),
    gamma: z.number().positive().describe('Size cascade exponent'),
    e0: z.number().positive().describe('Taper scale parameter'),
  }),
  edge_gate: z
    .object({
      enabled: z.boolean().default(true).describe('Require expected edge to exceed round-trip cost'),
      min_edge_multiple: z.number().positive().default(1.5).describe('Deviation must exceed cost x this multiple'),
      base_cost_bps: z.number().nonnegative().default(10).describe('Fallback round-trip cost estimate (bps)'),
    })
    .default({}),
});

export type AlgorithmConfig = z.infer<typeof AlgorithmConfigSchema>;

// =============================================================================
// Strategy Configuration
// =============================================================================

export const StrategyConfigSchema = z.object({
  ema: z.object({
    window_seconds: z.number().int().positive(),
    alpha_override: z.number().min(0).max(1).nullable(),
  }),
  volatility: z.object({
    window_seconds: z.number().int().positive(),
    min_samples: z.number().int().positive(),
  }),
  rsi: z.object({
    period: z.number().int().positive(),
    enabled: z.boolean(),
  }),
  momentum: z.object({
    window_seconds: z.number().int().positive(),
    enabled: z.boolean(),
  }),
});

export type StrategyConfig = z.infer<typeof StrategyConfigSchema>;

// =============================================================================
// Execution Configuration
// =============================================================================

export const ExecutionConfigSchema = z.object({
  loop_interval_seconds: z.number().int().positive(),
  min_trade_usdc: z.number().positive(),
  max_trade_usdc: z.number().positive(),
  max_slippage_bps: z.number().int().nonnegative(),
  priority_fee_lamports: z.number().int().nonnegative(),
  confirmation: z.object({
    commitment: z.enum(['processed', 'confirmed', 'finalized']),
    timeout_seconds: z.number().int().positive(),
    max_retries: z.number().int().nonnegative(),
  }),
  cooldown_seconds: z.number().int().nonnegative().default(60),
  max_orders_per_loop: z.number().int().positive().default(1),
  max_trades_per_hour: z.number().int().positive().default(12),
});

export type ExecutionConfig = z.infer<typeof ExecutionConfigSchema>;

// =============================================================================
// Risk Configuration
// =============================================================================

export const RiskConfigSchema = z.object({
  max_position_sol: z.number().positive(),
  max_exposure_usdc: z.number().positive(),
  emergency_stop_loss_pct: z.number().positive(),
  max_open_lots: z.number().int().positive(),
  min_exit_profit_pct: z
    .number()
    .nonnegative()
    .default(0.15)
    .describe('Algorithm sells must clear cost basis + fees by at least this percent'),
  stop_loss_pct: z
    .number()
    .positive()
    .default(2.0)
    .describe('Percent below lot cost that forces a stop-loss cut'),
  entry_spacing_pct: z
    .number()
    .nonnegative()
    .default(0.25)
    .describe('Percent below the cheapest open lot cost required before adding another lot'),
  entry_regime_gate: z
    .boolean()
    .default(true)
    .describe(
      'Block new BUYs while the long (4800s) shadow EMA is falling (lower than 30 minutes ago). Prevents the entry ladder from forming inside a down-drift — the failure mode where spaced dip-buys stack correlated lots that later stop out together. Buys-only; never blocks exits.'
    ),
  circuit_breakers: z.object({
    max_loss_per_hour_usdc: z.number().positive(),
    max_loss_per_day_usdc: z.number().positive(),
    min_balance_usdc: z.number().positive(),
    min_balance_sol: z.number().positive(),
    max_mtm_drawdown_usdc: z
      .number()
      .positive()
      .optional()
      .describe(
        'Block new BUYs when total mark-to-market P&L (realized net of fees + unrealized on open lots) falls below -N USDC. The realized-loss breakers cannot see losses warehoused as underwater inventory; this one can. Omit to disable.'
      ),
    max_mtm_flatten_usdc: z
      .number()
      .positive()
      .optional()
      .describe(
        'Book-level crash backstop: when total mark-to-market P&L falls below -N USDC, set flatten mode and unwind the ENTIRE book (the only automatic seller besides the per-lot stop). Must be set beyond max_mtm_drawdown_usdc so buys stop before flattening starts. Omit to disable.'
      ),
  }),
  reconciliation: z
    .object({
      enabled: z.boolean().default(true).describe('Periodically verify lots vs wallet balances'),
      interval_loops: z.number().int().positive().default(5).describe('Run reconciliation every N loops'),
      tolerance_sol: z.number().nonnegative().default(0.02).describe('Max allowed SOL divergence before halt'),
      halt_on_divergence: z.boolean().default(true).describe('Pause trading on divergence beyond tolerance'),
    })
    .default({}),
});

export type RiskConfig = z.infer<typeof RiskConfigSchema>;

// =============================================================================
// RPC Configuration
// =============================================================================

export const RPCConfigSchema = z.object({
  primary_endpoint: z.string().url(),
  fallback_endpoints: z.array(z.string().url()),
  commitment: z.enum(['processed', 'confirmed', 'finalized']),
  timeout_ms: z.number().int().positive(),
  max_retries: z.number().int().nonnegative(),
  rate_limits: z.object({
    requests_per_second: z.number().positive(),
    burst_size: z.number().int().positive(),
    tx_requests_per_second: z.number().positive().optional(),
  }),
});

export type RPCConfig = z.infer<typeof RPCConfigSchema>;

// =============================================================================
// Jupiter Configuration
// =============================================================================

export const JupiterConfigSchema = z.object({
  api_url: z.string().url(),
  timeout_ms: z.number().int().positive(),
  max_retries: z.number().int().nonnegative(),
  quote: z.object({
    slippage_bps: z.number().int().nonnegative(),
    only_direct_routes: z.boolean(),
    max_accounts: z.number().int().positive().nullable(),
  }),
});

export type JupiterConfig = z.infer<typeof JupiterConfigSchema>;

// =============================================================================
// JITO Configuration
// =============================================================================

export const JITOConfigSchema = z.object({
  enabled: z.boolean().describe('Enable JITO MEV protection'),
  endpoint: z.enum(['auto', 'ny', 'amsterdam', 'frankfurt', 'tokyo']).describe('JITO block engine endpoint'),
  tip_lamports_min: z.number().int().positive().describe('Minimum tip in lamports'),
  tip_lamports_max: z.number().int().positive().describe('Maximum tip in lamports'),
  dynamic_tip: z.object({
    enabled: z.boolean().describe('Enable dynamic tip calculation'),
    base_pct: z.number().positive().describe('Base tip as % of trade value'),
    congestion_multiplier: z.number().positive().describe('Max multiplier for congestion'),
  }),
  timeout_ms: z.number().int().positive().describe('Bundle confirmation timeout'),
  max_retries: z.number().int().nonnegative().describe('Max bundle submission retries'),
  enable_endpoint_rotation: z.boolean().describe('Rotate endpoints on rate limits'),
  rate_limits: z.object({
    bundles_per_minute: z.number().positive().describe('Max bundles per minute per endpoint'),
    burst_size: z.number().int().positive().describe('Burst allowance'),
  }),
  fallback_to_rpc: z.boolean().describe('Fall back to standard RPC if JITO fails'),
});

export type JITOConfig = z.infer<typeof JITOConfigSchema>;

// =============================================================================
// Database Configuration
// =============================================================================

export const DatabaseConfigSchema = z.object({
  path: z.string(),
  wal_mode: z.boolean(),
  busy_timeout_ms: z.number().int().positive(),
  connection_pool: z.object({
    min: z.number().int().positive(),
    max: z.number().int().positive(),
  }),
  retention: z.object({
    quotes_days: z.number().int().positive(),
    events_days: z.number().int().positive(),
    metrics_days: z.number().int().positive(),
  }),
});

export type DatabaseConfig = z.infer<typeof DatabaseConfigSchema>;

// =============================================================================
// Logging Configuration
// =============================================================================

export const LoggingConfigSchema = z.object({
  level: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']),
  pretty_print: z.boolean(),
  log_file: z.object({
    enabled: z.boolean(),
    path: z.string(),
    max_size_mb: z.number().int().positive(),
    max_files: z.number().int().positive(),
  }),
  services: z.record(z.string(), z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal'])),
});

export type LoggingConfig = z.infer<typeof LoggingConfigSchema>;

// =============================================================================
// API Configuration
// =============================================================================

export const APIConfigSchema = z.object({
  host: z.string(),
  port: z.number().int().positive(),
  cors_enabled: z.boolean(),
  cors_origins: z.array(z.string()),
  rate_limiting: z.object({
    enabled: z.boolean(),
    window_ms: z.number().int().positive(),
    max_requests: z.number().int().positive(),
  }),
  websocket: z.object({
    enabled: z.boolean(),
    ping_interval_ms: z.number().int().positive(),
  }),
});

export type APIConfig = z.infer<typeof APIConfigSchema>;

// =============================================================================
// Services Configuration
// =============================================================================

export const ServicesConfigSchema = z.object({
  price_ingestor: z.object({
    enabled: z.boolean(),
    interval_seconds: z.number().int().positive(),
    quote_amount_sol: z.number().positive(),
  }),
  ema_calculator: z.object({
    enabled: z.boolean(),
    interval_seconds: z.number().int().positive(),
  }),
  volatility_tracker: z.object({
    enabled: z.boolean(),
    interval_seconds: z.number().int().positive(),
  }),
  trading_runner: z.object({
    enabled: z.boolean(),
    auto_start: z.boolean(),
  }),
});

export type ServicesConfig = z.infer<typeof ServicesConfigSchema>;

// =============================================================================
// Simulation Configuration
// =============================================================================

export const SimulationConfigSchema = z.object({
  enabled: z.boolean().describe('Enable simulation mode (paper trading)'),
  initial_sol_balance: z.number().positive().describe('Starting SOL balance for simulation'),
  initial_usdc_balance: z.number().positive().describe('Starting USDC balance for simulation'),
  use_real_slippage: z.boolean().describe('Use actual market spreads vs. override'),
  slippage_bps_override: z.number().int().nonnegative().nullable().describe('Manual slippage for testing'),
  simulate_transaction_failures: z.boolean().describe('Test error handling with random failures'),
  failure_rate_pct: z.number().min(0).max(100).describe('Percentage of trades that should fail'),
  trade_delay_ms: z.number().int().nonnegative().optional().describe('Artificial delay for trade execution (ms)'),
});

export type SimulationConfig = z.infer<typeof SimulationConfigSchema>;

// =============================================================================
// Main Configuration
// =============================================================================

export const ConfigSchema = z.object({
  version: z.string(),
  environment: z.enum(['development', 'production', 'test']),
  algorithm: AlgorithmConfigSchema,
  strategy: StrategyConfigSchema,
  execution: ExecutionConfigSchema,
  risk: RiskConfigSchema,
  rpc: RPCConfigSchema,
  jupiter: JupiterConfigSchema,
  jito: JITOConfigSchema,
  wallet: z.object({
    keypair_path: z.string(),
    public_key: z.string().nullable(),
  }),
  database: DatabaseConfigSchema,
  logging: LoggingConfigSchema,
  monitoring: z.object({
    metrics_enabled: z.boolean(),
    metrics_interval_seconds: z.number().int().positive(),
    health_check: z.object({
      enabled: z.boolean(),
      interval_seconds: z.number().int().positive(),
    }),
  }),
  api: APIConfigSchema,
  services: ServicesConfigSchema,
  simulation: SimulationConfigSchema,
  notifications: z.object({
    discord: z.object({
      enabled: z.boolean(),
      webhook_url: z.string().url().nullable(),
      notify_trades: z.boolean(),
      notify_errors: z.boolean(),
      notify_daily_summary: z.boolean(),
    }),
  }),
});

export type Config = z.infer<typeof ConfigSchema>;
