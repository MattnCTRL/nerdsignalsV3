/**
 * Cascading Rate and Size Calculation
 * Determines order rate and size based on intensity
 */

import { type AlgorithmConfig } from '../types/config.js';
import {
  type AlgorithmInputs,
  type IntensityResult,
  type CascadingRateResult,
  type CascadingSizeResult,
} from '../types/algorithm.js';
import { tanh } from '../lib/math-utils.js';

/**
 * Compute cascading order rate
 */
export function computeCascadingRate(
  intensity: IntensityResult,
  T_loop: number,
  config: AlgorithmConfig
): CascadingRateResult {
  const { lambda_min, lambda_max, p } = config.cascading;

  // Order rate: λ = λ_min + (λ_max - λ_min) * I^p
  // - p > 1 creates cascading effect (slow at first, accelerates)
  const λ = lambda_min + (lambda_max - lambda_min) * Math.pow(intensity.I, p);

  // Number of orders in this loop: n = λ * T_loop
  const n_orders = Math.max(0, Math.round(λ * T_loop));

  return { λ, n_orders };
}

/**
 * Compute cascading order size
 */
export function computeCascadingSize(
  inputs: AlgorithmInputs,
  intensity: IntensityResult,
  rate: CascadingRateResult,
  config: AlgorithmConfig
): CascadingSizeResult {
  const { x, x_target } = inputs;
  const { F_max, gamma, e0 } = config.cascading;

  // Inventory error: e = x_target - x
  // Positive = need to buy, Negative = need to sell
  const e = x_target - x;

  // Taper: tanh(|e| / e0) — observability only. It no longer multiplies F:
  // sizing is signal-driven, and multiplying by the taper made F identically
  // zero at x = x_target, which would prevent ever opening a position.
  // Position bounds come from runner risk caps (BUY) and the inventory
  // clamp (SELL), not from tapering flow toward the target.
  const taper = tanh(Math.abs(e) / e0);

  // Notional flow: F = F_max * I^γ
  // - γ > 1 increases cascading convexity on size
  // - F is in USDC per loop interval (not per second!)
  const F = F_max * Math.pow(intensity.I, gamma);

  // Per-slice notional: F / n_orders (observability only — execution emits a
  // single order sized at F; see src/algorithm/index.ts)
  const slice_notional = rate.n_orders > 0 ? F / rate.n_orders : 0;

  return { e, taper, F, slice_notional };
}

/**
 * Validate cascading results
 */
export function validateCascading(
  rate: CascadingRateResult,
  size: CascadingSizeResult
): boolean {
  // λ must be non-negative
  if (rate.λ < 0) return false;

  // n_orders must be non-negative integer
  if (rate.n_orders < 0 || !Number.isInteger(rate.n_orders)) return false;

  // F must be non-negative
  if (size.F < 0) return false;

  // slice_notional must be non-negative
  if (size.slice_notional < 0) return false;

  // taper must be between 0 and 1
  if (size.taper < 0 || size.taper > 1) return false;

  return true;
}
