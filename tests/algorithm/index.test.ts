/**
 * Algorithm Integration Tests
 * Single-order emission, edge gate integration, and backward compatibility
 * of executeAlgorithm.
 */

import { describe, it, expect } from 'vitest';
import {
  executeAlgorithm,
  createAlgorithmInputs,
  validateInputs,
} from '../../src/algorithm/index.js';
import { AlgorithmConfigSchema, type AlgorithmConfig } from '../../src/types/config.js';
import { type AlgorithmInputs } from '../../src/types/algorithm.js';

function makeConfig(overrides: Partial<AlgorithmConfig['edge_gate']> = {}): AlgorithmConfig {
  return AlgorithmConfigSchema.parse({
    signal_weights: { w_mr: 1.0, w_rsi: 0.5, w_mom: 0.5, w_q: 1 },
    transformation: { k: 1, epsilon: 1e-6, a_rsi: 3, a_s: 50 },
    intensity: { beta: 8, theta: 0.1 },
    cascading: { lambda_min: 0, lambda_max: 1, p: 2, F_max: 200, gamma: 2, e0: 5 },
    edge_gate: { enabled: true, min_edge_multiple: 1.5, base_cost_bps: 10, ...overrides },
  });
}

/**
 * Strong BUY setup: price 5% below EMA, tiny volatility -> mr saturates at +1,
 * intensity ~1, dir = +1 -> F ~ F_max.
 */
function strongBuyInputs(): AlgorithmInputs {
  return createAlgorithmInputs({
    price: 95,
    ema: 100,
    volatility: 0.001,
    spreadPct: 0,
    position: 0,
    targetPosition: 10,
    loopIntervalSeconds: 30,
  });
}

describe('executeAlgorithm', () => {
  describe('single-order emission', () => {
    it('emits exactly ONE order under extreme intensity, sized at F (not F/n)', () => {
      const config = makeConfig();
      const output = executeAlgorithm(strongBuyInputs(), config, {
        estRoundTripCostPct: 0.5,
      });

      expect(output.execution.should_execute).toBe(true);
      expect(output.execution.orders).toHaveLength(1);

      const order = output.execution.orders[0]!;
      expect(order.side).toBe('BUY');
      expect(order.notional_usdc).toBe(output.size.F);
      expect(order.notional_usdc).toBeGreaterThan(0);
      expect(order.expected_qty_sol).toBeCloseTo(output.size.F / 95, 10);

      // rate/size math is still computed for observability, and would have
      // produced many orders under the old per-slice scheme.
      expect(output.rate.n_orders).toBeGreaterThan(1);
      expect(output.size.slice_notional).toBeCloseTo(
        output.size.F / output.rate.n_orders,
        10
      );
    });

    it('never emits more than one order across a sweep of extreme inputs', () => {
      const config = makeConfig();
      const scenarios = [
        { price: 50, ema: 100, position: -20, targetPosition: 20 }, // extreme buy
        { price: 200, ema: 100, position: 20, targetPosition: -20 }, // extreme sell
        { price: 99.999, ema: 100, position: 0, targetPosition: 0.001 }, // marginal
      ];

      for (const s of scenarios) {
        const inputs = createAlgorithmInputs({
          ...s,
          volatility: 0.001,
          spreadPct: 0,
          loopIntervalSeconds: 300, // long loop -> huge n_orders under old scheme
        });
        const output = executeAlgorithm(inputs, config, { estRoundTripCostPct: 0.1 });

        expect(output.execution.orders.length).toBeLessThanOrEqual(1);
      }
    });

    it('emits a SELL order when price is above EMA', () => {
      const config = makeConfig();
      const inputs = createAlgorithmInputs({
        price: 105,
        ema: 100,
        volatility: 0.001,
        spreadPct: 0,
        position: 10,
        targetPosition: 0,
        loopIntervalSeconds: 30,
      });

      const output = executeAlgorithm(inputs, config, { estRoundTripCostPct: 0.5 });

      expect(output.execution.should_execute).toBe(true);
      expect(output.execution.orders).toHaveLength(1);
      expect(output.execution.orders[0]!.side).toBe('SELL');
      expect(output.execution.orders[0]!.notional_usdc).toBe(output.size.F);
    });

    it('does not execute when direction is neutral', () => {
      const config = makeConfig();
      const inputs = createAlgorithmInputs({
        price: 100,
        ema: 100,
        volatility: 0.01,
        spreadPct: 0,
        position: 5,
        targetPosition: 5,
        loopIntervalSeconds: 30,
      });

      const output = executeAlgorithm(inputs, config);

      expect(output.intensity.dir).toBe(0);
      expect(output.execution.should_execute).toBe(false);
      expect(output.execution.orders).toHaveLength(0);
    });

    it('executes at x = x_target when intensity fires (taper does not gate flow)', () => {
      const config = makeConfig();
      // Price well below EMA (dir = +1) with position already at target:
      // sizing is signal-driven, so F = F_max * I^gamma > 0 even at e = 0.
      const inputs = createAlgorithmInputs({
        price: 95,
        ema: 100,
        volatility: 0.001,
        spreadPct: 0,
        position: 5,
        targetPosition: 5,
        loopIntervalSeconds: 30,
      });

      const output = executeAlgorithm(inputs, config, { estRoundTripCostPct: 0.1 });

      expect(output.intensity.dir).toBe(1);
      // e and taper are still reported for observability...
      expect(output.size.e).toBe(0);
      expect(output.size.taper).toBe(0);
      // ...but no longer strangle sizing.
      expect(output.size.F).toBeCloseTo(
        config.cascading.F_max * Math.pow(output.intensity.I, config.cascading.gamma),
        10
      );
      expect(output.size.F).toBeGreaterThan(0);
      expect(output.execution.should_execute).toBe(true);
      expect(output.execution.orders).toHaveLength(1);
      expect(output.execution.orders[0]!.side).toBe('BUY');
    });

    it('opens a position from flat: 0.5% below EMA at sigma 0.002 -> BUY sized F_max * I^gamma', () => {
      const config = makeConfig();
      const inputs = createAlgorithmInputs({
        price: 99.5,
        ema: 100,
        volatility: 0.002,
        spreadPct: 0.05,
        position: 0,
        targetPosition: 0,
        loopIntervalSeconds: 30,
      });

      const output = executeAlgorithm(inputs, config, { estRoundTripCostPct: 0.1 });

      expect(output.intensity.dir).toBe(1);
      expect(output.intensity.I).toBeGreaterThan(0.9);
      expect(output.size.F).toBeCloseTo(
        config.cascading.F_max * Math.pow(output.intensity.I, config.cascading.gamma),
        10
      );
      expect(output.execution.should_execute).toBe(true);
      expect(output.execution.orders).toHaveLength(1);
      expect(output.execution.orders[0]!.side).toBe('BUY');
      expect(output.execution.orders[0]!.notional_usdc).toBe(output.size.F);
    });
  });

  describe('input creation and spread clamping', () => {
    it('clamps a negative (crossed) spread to 0 in createAlgorithmInputs', () => {
      const inputs = createAlgorithmInputs({
        price: 100,
        ema: 100,
        volatility: 0.002,
        spreadPct: -0.05,
        position: 0,
        targetPosition: 0,
        loopIntervalSeconds: 30,
      });

      expect(inputs.S).toBe(0);
    });

    it('validateInputs accepts S = 0, so a crossed quote never rejects the loop', () => {
      const inputs = createAlgorithmInputs({
        price: 95,
        ema: 100,
        volatility: 0.001,
        spreadPct: -0.02,
        position: 0,
        targetPosition: 10,
        loopIntervalSeconds: 30,
      });

      expect(inputs.S).toBe(0);
      expect(validateInputs(inputs)).toBe(true);

      const output = executeAlgorithm(inputs, makeConfig(), { estRoundTripCostPct: 0.5 });
      expect(output.execution.should_execute).toBe(true);
      expect(output.execution.orders).toHaveLength(1);
    });

    it('leaves positive spreads untouched', () => {
      const inputs = createAlgorithmInputs({
        price: 100,
        ema: 100,
        volatility: 0.002,
        spreadPct: 0.08,
        position: 0,
        targetPosition: 0,
        loopIntervalSeconds: 30,
      });

      expect(inputs.S).toBeCloseTo(0.0008, 12);
    });
  });

  describe('edge gate integration', () => {
    it('blocks execution when deviation does not cover the required edge', () => {
      const config = makeConfig();
      // deviation = 5%; required = 1.5 * 4% = 6% -> blocked
      const output = executeAlgorithm(strongBuyInputs(), config, {
        estRoundTripCostPct: 4,
      });

      expect(output.edge_gate).toBeDefined();
      expect(output.edge_gate!.allowed).toBe(false);
      expect(output.edge_gate!.deviationPct).toBeCloseTo(5, 10);
      expect(output.edge_gate!.requiredPct).toBeCloseTo(6, 10);
      expect(output.execution.should_execute).toBe(false);
      expect(output.execution.orders).toHaveLength(0);
    });

    it('attaches the gate result when the trade is allowed', () => {
      const config = makeConfig();
      const output = executeAlgorithm(strongBuyInputs(), config, {
        estRoundTripCostPct: 0.5,
      });

      expect(output.edge_gate).toBeDefined();
      expect(output.edge_gate!.allowed).toBe(true);
      expect(output.execution.should_execute).toBe(true);
    });

    it('blocks a BUY whose price is above EMA (direction mismatch)', () => {
      const config = makeConfig();
      // Price slightly ABOVE EMA, but oversold RSI + large inventory deficit
      // push net pressure positive -> algorithm wants to BUY above EMA.
      const inputs = createAlgorithmInputs({
        price: 100.5,
        ema: 100,
        volatility: 0.1,
        spreadPct: 0,
        position: -2000,
        targetPosition: 0,
        loopIntervalSeconds: 30,
        rsi: 5,
      });

      const output = executeAlgorithm(inputs, config, { estRoundTripCostPct: 0.1 });

      // Sanity: the algorithm did in fact want to buy.
      expect(output.intensity.dir).toBe(1);

      expect(output.edge_gate).toBeDefined();
      expect(output.edge_gate!.allowed).toBe(false);
      expect(output.edge_gate!.reason).toContain('BUY');
      expect(output.execution.should_execute).toBe(false);
      expect(output.execution.orders).toHaveLength(0);
    });

    it('skips the gate when config.edge_gate.enabled is false', () => {
      const config = makeConfig({ enabled: false });
      // Cost that would block if the gate ran.
      const output = executeAlgorithm(strongBuyInputs(), config, {
        estRoundTripCostPct: 4,
      });

      expect(output.edge_gate).toBeUndefined();
      expect(output.execution.should_execute).toBe(true);
      expect(output.execution.orders).toHaveLength(1);
    });

    it('respects min_edge_multiple from config', () => {
      // deviation = 5%; cost = 2%; multiple 2 -> required 4% -> allowed
      const loose = executeAlgorithm(strongBuyInputs(), makeConfig({ min_edge_multiple: 2 }), {
        estRoundTripCostPct: 2,
      });
      // multiple 3 -> required 6% -> blocked
      const strict = executeAlgorithm(strongBuyInputs(), makeConfig({ min_edge_multiple: 3 }), {
        estRoundTripCostPct: 2,
      });

      expect(loose.edge_gate!.allowed).toBe(true);
      expect(loose.execution.should_execute).toBe(true);
      expect(strict.edge_gate!.allowed).toBe(false);
      expect(strict.execution.should_execute).toBe(false);
    });
  });

  describe('backward compatibility', () => {
    it('skips the gate when no costContext is provided and still emits <= 1 order', () => {
      const config = makeConfig();
      const output = executeAlgorithm(strongBuyInputs(), config);

      expect(output.edge_gate).toBeUndefined();
      expect(output.execution.should_execute).toBe(true);
      expect(output.execution.orders).toHaveLength(1);
      expect(output.execution.orders[0]!.notional_usdc).toBe(output.size.F);
    });

    it('preserves the existing output shape consumed by trading-runner', () => {
      const config = makeConfig();
      const inputs = strongBuyInputs();
      const output = executeAlgorithm(inputs, config, { estRoundTripCostPct: 0.5 });

      // Fields read by trading-runner's DB insert must keep their shapes.
      expect(output.inputs).toEqual(inputs);
      expect(output.signals).toHaveProperty('mr');
      expect(output.signals).toHaveProperty('rsi_term');
      expect(output.signals).toHaveProperty('mom_term');
      expect(output.pressure).toHaveProperty('u');
      expect(output.pressure).toHaveProperty('u_adj');
      expect(output.intensity).toHaveProperty('I');
      expect(output.intensity).toHaveProperty('dir');
      expect(output.rate).toHaveProperty('λ');
      expect(output.rate).toHaveProperty('n_orders');
      expect(output.size).toHaveProperty('F');
      expect(output.size).toHaveProperty('slice_notional');
      expect(output.execution).toHaveProperty('should_execute');
      expect(Array.isArray(output.execution.orders)).toBe(true);
    });
  });
});
