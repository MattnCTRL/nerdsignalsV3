/**
 * Intensity Calculation
 * Computes execution intensity from signal pressure
 */

import { type AlgorithmConfig } from '../types/config.js';
import { type SignalComponents, type PressureResult, type IntensityResult } from '../types/algorithm.js';
import { sigmoid, sign } from '../lib/math-utils.js';

/**
 * Compute pressure from signal components
 */
export function computePressure(
  signals: SignalComponents,
  spreadPct: number,
  config: AlgorithmConfig
): PressureResult {
  const { w_mr, w_rsi, w_mom, w_q } = config.signal_weights;
  const { a_s } = config.transformation;

  // Raw pressure: weighted sum of signal components
  const u =
    w_mr * signals.mr +
    w_rsi * signals.rsi_term +
    w_mom * signals.mom_term +
    w_q * signals.qual_term;

  // Spread penalty: discourage action when spread widens
  // S = spreadPct / 100 (convert to fraction)
  const S = spreadPct / 100;
  const spreadPenalty = Math.exp(-a_s * S);

  // Adjusted pressure
  const u_adj = u * spreadPenalty;

  return { u, u_adj };
}

/**
 * Compute execution intensity from pressure
 */
export function computeIntensity(
  pressure: PressureResult,
  config: AlgorithmConfig
): IntensityResult {
  const { beta, theta } = config.intensity;

  // Intensity: sigmoid(β * (|u_adj| - θ))
  // - β controls slope (higher = sharper transition)
  // - θ is do-nothing zone width (higher = wider dead zone)
  const I = sigmoid(beta * (Math.abs(pressure.u_adj) - theta));

  // Direction: sign(u_adj)
  // +1 = buy, -1 = sell, 0 = no action
  const dir = sign(pressure.u_adj);

  return { I, dir };
}

/**
 * Validate intensity result
 */
export function validateIntensity(intensity: IntensityResult): boolean {
  // I must be between 0 and 1
  if (intensity.I < 0 || intensity.I > 1) return false;

  // dir must be -1, 0, or 1
  if (![- 1, 0, 1].includes(intensity.dir)) return false;

  return true;
}
