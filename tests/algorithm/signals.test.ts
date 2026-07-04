/**
 * Signal Computation Unit Tests
 * Inventory pressure scaling (transformation.inventory_scale) and
 * validation of signal components.
 */

import { describe, it, expect } from 'vitest';
import { computeSignals, validateSignals } from '../../src/algorithm/signals.js';
import { AlgorithmConfigSchema, type AlgorithmConfig } from '../../src/types/config.js';
import { type AlgorithmInputs } from '../../src/types/algorithm.js';
import { tanh } from '../../src/lib/math-utils.js';

function makeConfig(
  transformation: Partial<AlgorithmConfig['transformation']> = {}
): AlgorithmConfig {
  return AlgorithmConfigSchema.parse({
    signal_weights: { w_mr: 2, w_rsi: 0.5, w_mom: 0.3, w_q: 1 },
    transformation: { k: 1, epsilon: 1e-6, a_rsi: 3, a_s: 50, ...transformation },
    intensity: { beta: 8, theta: 0.1 },
    cascading: { lambda_min: 0, lambda_max: 1, p: 2, F_max: 200, gamma: 2, e0: 5 },
    edge_gate: { enabled: true, min_edge_multiple: 1.5, base_cost_bps: 10 },
  });
}

function makeInputs(overrides: Partial<AlgorithmInputs> = {}): AlgorithmInputs {
  return {
    P: 100,
    EMA: 100,
    σ: 0.002,
    S: 0,
    x: 0,
    x_target: 0,
    T_loop: 30,
    ...overrides,
  };
}

describe('computeSignals inventory pressure', () => {
  it('defaults inventory_scale to 10 when omitted from config', () => {
    const config = makeConfig();

    expect(config.transformation.inventory_scale).toBe(10);
  });

  it('computes qual_term = tanh((x_target - x) / inventory_scale)', () => {
    const config = makeConfig({ inventory_scale: 10 });
    const signals = computeSignals(makeInputs({ x: 2, x_target: 7 }), config);

    expect(signals.qual_term).toBeCloseTo(tanh(5 / 10), 12);
  });

  it('is meaningful at book scale: 10-SOL deficit on the default scale gives a real pull', () => {
    const config = makeConfig();
    const signals = computeSignals(makeInputs({ x: 0, x_target: 10 }), config);

    // tanh(10 / 10) ~ 0.762: a soft pull toward target, not saturated,
    // and not dominating the w_mr = 2 mean-reversion term at w_q = 1.
    expect(signals.qual_term).toBeCloseTo(tanh(1), 12);
    expect(signals.qual_term).toBeGreaterThan(0.5);
    expect(signals.qual_term).toBeLessThan(1);
  });

  it('pulls in the SELL direction when position exceeds target', () => {
    const config = makeConfig();
    const signals = computeSignals(makeInputs({ x: 15, x_target: 5 }), config);

    expect(signals.qual_term).toBeCloseTo(-tanh(1), 12);
  });

  it('saturates for errors well beyond inventory_scale', () => {
    const config = makeConfig();
    const signals = computeSignals(makeInputs({ x: -20, x_target: 20 }), config);

    expect(signals.qual_term).toBeGreaterThan(0.999);
    expect(signals.qual_term).toBeLessThanOrEqual(1);
  });

  it('respects a custom inventory_scale', () => {
    const wide = computeSignals(
      makeInputs({ x: 0, x_target: 10 }),
      makeConfig({ inventory_scale: 100 })
    );
    const narrow = computeSignals(
      makeInputs({ x: 0, x_target: 10 }),
      makeConfig({ inventory_scale: 2 })
    );

    expect(wide.qual_term).toBeCloseTo(tanh(0.1), 12);
    expect(narrow.qual_term).toBeCloseTo(tanh(5), 12);
    expect(narrow.qual_term).toBeGreaterThan(wide.qual_term);
  });

  it('is zero at target regardless of scale', () => {
    const signals = computeSignals(
      makeInputs({ x: 5, x_target: 5 }),
      makeConfig({ inventory_scale: 3 })
    );

    expect(signals.qual_term).toBe(0);
    expect(validateSignals(signals)).toBe(true);
  });

  it('rejects a non-positive inventory_scale at config parse time', () => {
    expect(() => makeConfig({ inventory_scale: 0 })).toThrow();
    expect(() => makeConfig({ inventory_scale: -5 })).toThrow();
  });
});
