/**
 * Mathematical Cascading Algorithm
 * Main entry point for the algorithm
 */

import { type AlgorithmConfig } from '../types/config.js';
import {
  type AlgorithmInputs,
  type AlgorithmOutput,
  type EdgeGateResult,
  type OrderExecution,
} from '../types/algorithm.js';
import { computeSignals, validateSignals } from './signals.js';
import { computePressure, computeIntensity, validateIntensity } from './intensity.js';
import {
  computeCascadingRate,
  computeCascadingSize,
  validateCascading,
} from './cascading.js';
import { evaluateEdgeGate } from './edge-gate.js';
import { getLogger } from '../lib/logger.js';

export { evaluateEdgeGate, estimateRoundTripCostPct } from './edge-gate.js';

const logger = getLogger('algorithm');

/**
 * Minimum notional flow (USDC) below which no order is emitted.
 */
const MIN_NOTIONAL_FLOW_USDC = 1e-6;

/**
 * Cost context supplied by the caller (runner) for the edge gate.
 */
export interface AlgorithmCostContext {
  estRoundTripCostPct: number; // percent, e.g. 0.15
}

/**
 * Execute the mathematical cascading algorithm
 *
 * Emits AT MOST ONE order per invocation: the single order's notional is F
 * (the total flow for this loop). rate.n_orders and size.slice_notional are
 * still computed for observability but no longer drive order count.
 *
 * @param inputs - Market and position inputs
 * @param config - Algorithm configuration
 * @param costContext - Optional estimated round-trip cost; when provided and
 *   config.edge_gate.enabled, trades must clear the cost-aware edge gate
 * @returns Algorithm output with execution plan
 */
export function executeAlgorithm(
  inputs: AlgorithmInputs,
  config: AlgorithmConfig,
  costContext?: AlgorithmCostContext
): AlgorithmOutput {
  logger.debug({ inputs }, 'Executing algorithm');

  // Step 1: Compute signal components
  const signals = computeSignals(inputs, config);

  if (!validateSignals(signals)) {
    logger.error({ signals }, 'Invalid signal components');
    throw new Error('Invalid signal components computed');
  }

  // Step 2: Compute pressure
  const pressure = computePressure(signals, inputs.S * 100, config);

  // Step 3: Compute intensity
  const intensity = computeIntensity(pressure, config);

  if (!validateIntensity(intensity)) {
    logger.error({ intensity }, 'Invalid intensity result');
    throw new Error('Invalid intensity computed');
  }

  // Step 4: Compute cascading rate
  const rate = computeCascadingRate(intensity, inputs.T_loop, config);

  // Step 5: Compute cascading size
  const size = computeCascadingSize(inputs, intensity, rate, config);

  if (!validateCascading(rate, size)) {
    logger.error({ rate, size }, 'Invalid cascading results');
    throw new Error('Invalid cascading parameters computed');
  }

  // Step 6: Cost-aware edge gate (only when enabled, cost known, and a
  // direction exists — the gate is directional by definition)
  let edgeGate: EdgeGateResult | undefined;

  if (config.edge_gate.enabled && costContext !== undefined && intensity.dir !== 0) {
    edgeGate = evaluateEdgeGate({
      P: inputs.P,
      EMA: inputs.EMA,
      dir: intensity.dir > 0 ? 1 : -1,
      spreadPct: inputs.S * 100,
      estRoundTripCostPct: costContext.estRoundTripCostPct,
      minEdgeMultiple: config.edge_gate.min_edge_multiple,
    });

    if (!edgeGate.allowed) {
      logger.debug({ edgeGate }, 'Edge gate blocked trade');
    }
  }

  // Step 7: Generate execution plan — AT MOST ONE order per loop iteration.
  // The single order's notional is F (total flow this loop, NOT F/n_orders).
  const gatePassed = edgeGate === undefined || edgeGate.allowed;
  const should_execute =
    intensity.dir !== 0 && size.F >= MIN_NOTIONAL_FLOW_USDC && gatePassed;

  const orders: OrderExecution[] = [];

  if (should_execute) {
    const side = intensity.dir > 0 ? 'BUY' : 'SELL';

    orders.push({
      side,
      notional_usdc: size.F,
      expected_qty_sol: side === 'BUY' ? size.F / inputs.P : undefined,
    });
  }

  const output: AlgorithmOutput = {
    inputs,
    signals,
    pressure,
    intensity,
    rate,
    size,
    ...(edgeGate !== undefined ? { edge_gate: edgeGate } : {}),
    execution: {
      should_execute,
      orders,
    },
  };

  logger.debug({ output }, 'Algorithm execution complete');

  return output;
}

/**
 * Validate algorithm inputs
 */
export function validateInputs(inputs: AlgorithmInputs): boolean {
  // Check all inputs are finite numbers
  const { P, EMA, σ, S, x, x_target, T_loop } = inputs;

  if (!Number.isFinite(P) || P <= 0) {
    logger.error({ P }, 'Invalid price');
    return false;
  }

  if (!Number.isFinite(EMA) || EMA <= 0) {
    logger.error({ EMA }, 'Invalid EMA');
    return false;
  }

  if (!Number.isFinite(σ) || σ < 0) {
    logger.error({ σ }, 'Invalid volatility');
    return false;
  }

  if (!Number.isFinite(S) || S < 0) {
    logger.error({ S }, 'Invalid spread');
    return false;
  }

  if (!Number.isFinite(x)) {
    logger.error({ x }, 'Invalid position');
    return false;
  }

  if (!Number.isFinite(x_target)) {
    logger.error({ x_target }, 'Invalid target position');
    return false;
  }

  if (!Number.isFinite(T_loop) || T_loop <= 0) {
    logger.error({ T_loop }, 'Invalid loop interval');
    return false;
  }

  // Optional inputs
  if (inputs.RSI !== undefined && (!Number.isFinite(inputs.RSI) || inputs.RSI < 0 || inputs.RSI > 100)) {
    logger.error({ RSI: inputs.RSI }, 'Invalid RSI');
    return false;
  }

  if (inputs.m !== undefined && (!Number.isFinite(inputs.m) || inputs.m < -1 || inputs.m > 1)) {
    logger.error({ m: inputs.m }, 'Invalid momentum');
    return false;
  }

  return true;
}

/**
 * Create algorithm inputs from market state
 */
export function createAlgorithmInputs(params: {
  price: number;
  ema: number;
  volatility: number;
  spreadPct: number;
  position: number;
  targetPosition: number;
  loopIntervalSeconds: number;
  rsi?: number;
  momentum?: number;
}): AlgorithmInputs {
  return {
    P: params.price,
    EMA: params.ema,
    σ: params.volatility,
    // Convert to fraction; clamp at 0 so a crossed quote (negative spread)
    // cannot fail input validation and reject the trading loop
    S: Math.max(0, params.spreadPct) / 100,
    RSI: params.rsi,
    m: params.momentum,
    x: params.position,
    x_target: params.targetPosition,
    T_loop: params.loopIntervalSeconds,
  };
}
