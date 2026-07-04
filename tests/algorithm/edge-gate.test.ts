/**
 * Edge Gate Unit Tests
 * Pure-function tests for evaluateEdgeGate and estimateRoundTripCostPct.
 */

import { describe, it, expect } from 'vitest';
import {
  evaluateEdgeGate,
  estimateRoundTripCostPct,
  type EdgeGateInput,
} from '../../src/algorithm/edge-gate.js';

function gateInput(overrides: Partial<EdgeGateInput> = {}): EdgeGateInput {
  return {
    P: 95,
    EMA: 100,
    dir: 1,
    spreadPct: 0.05,
    estRoundTripCostPct: 0.5,
    minEdgeMultiple: 1.5,
    ...overrides,
  };
}

describe('evaluateEdgeGate', () => {
  describe('directionality', () => {
    it('allows BUY when price is below EMA with sufficient edge', () => {
      const result = evaluateEdgeGate(gateInput({ P: 95, EMA: 100, dir: 1 }));

      expect(result.allowed).toBe(true);
      expect(result.deviationPct).toBeCloseTo(5, 10);
      expect(result.requiredPct).toBeCloseTo(0.75, 10);
    });

    it('blocks BUY when price is above EMA regardless of deviation size', () => {
      const result = evaluateEdgeGate(gateInput({ P: 110, EMA: 100, dir: 1 }));

      expect(result.allowed).toBe(false);
      expect(result.reason).toContain('BUY');
      expect(result.reason).toContain('below EMA');
    });

    it('blocks BUY when price equals EMA', () => {
      const result = evaluateEdgeGate(gateInput({ P: 100, EMA: 100, dir: 1 }));

      expect(result.allowed).toBe(false);
    });

    it('allows SELL when price is above EMA with sufficient edge', () => {
      const result = evaluateEdgeGate(gateInput({ P: 105, EMA: 100, dir: -1 }));

      expect(result.allowed).toBe(true);
      expect(result.deviationPct).toBeCloseTo(5, 10);
    });

    it('blocks SELL when price is below EMA', () => {
      const result = evaluateEdgeGate(gateInput({ P: 95, EMA: 100, dir: -1 }));

      expect(result.allowed).toBe(false);
      expect(result.reason).toContain('SELL');
      expect(result.reason).toContain('above EMA');
    });
  });

  describe('threshold math', () => {
    it('blocks when deviation is below minEdgeMultiple * cost', () => {
      // deviation = |100 - 99| / 100 * 100 = 1%
      // required = 1.5 * 0.8 = 1.2% > 1% -> blocked
      const result = evaluateEdgeGate(
        gateInput({ P: 99, EMA: 100, dir: 1, estRoundTripCostPct: 0.8, minEdgeMultiple: 1.5 })
      );

      expect(result.allowed).toBe(false);
      expect(result.deviationPct).toBeCloseTo(1, 10);
      expect(result.requiredPct).toBeCloseTo(1.2, 10);
      expect(result.reason).toContain('blocked');
    });

    it('allows when deviation exceeds minEdgeMultiple * cost', () => {
      // deviation = 1%, required = 1.5 * 0.4 = 0.6% -> allowed
      const result = evaluateEdgeGate(
        gateInput({ P: 99, EMA: 100, dir: 1, estRoundTripCostPct: 0.4, minEdgeMultiple: 1.5 })
      );

      expect(result.allowed).toBe(true);
      expect(result.requiredPct).toBeCloseTo(0.6, 10);
    });

    it('allows at the exact boundary (deviation === required)', () => {
      // Exact binary-representable values:
      // deviation = |128 - 96| / 128 * 100 = 25% ; required = 2.5 * 10 = 25%
      const result = evaluateEdgeGate(
        gateInput({ P: 96, EMA: 128, dir: 1, estRoundTripCostPct: 10, minEdgeMultiple: 2.5 })
      );

      expect(result.deviationPct).toBe(25);
      expect(result.requiredPct).toBe(25);
      expect(result.allowed).toBe(true);
    });

    it('scales required edge with minEdgeMultiple', () => {
      const loose = evaluateEdgeGate(
        gateInput({ P: 99, EMA: 100, dir: 1, estRoundTripCostPct: 0.5, minEdgeMultiple: 1.0 })
      );
      const strict = evaluateEdgeGate(
        gateInput({ P: 99, EMA: 100, dir: 1, estRoundTripCostPct: 0.5, minEdgeMultiple: 3.0 })
      );

      expect(loose.allowed).toBe(true); // 1% >= 0.5%
      expect(strict.allowed).toBe(false); // 1% < 1.5%
    });
  });

  describe('fail-closed behavior', () => {
    it('blocks on infinite cost (e.g. from zero notional)', () => {
      const result = evaluateEdgeGate(gateInput({ estRoundTripCostPct: Infinity }));

      expect(result.allowed).toBe(false);
    });

    it('blocks on NaN cost', () => {
      const result = evaluateEdgeGate(gateInput({ estRoundTripCostPct: NaN }));

      expect(result.allowed).toBe(false);
    });

    it('blocks on negative cost', () => {
      const result = evaluateEdgeGate(gateInput({ estRoundTripCostPct: -1 }));

      expect(result.allowed).toBe(false);
    });

    it('blocks on non-positive or non-finite price/EMA', () => {
      expect(evaluateEdgeGate(gateInput({ P: 0 })).allowed).toBe(false);
      expect(evaluateEdgeGate(gateInput({ P: -5 })).allowed).toBe(false);
      expect(evaluateEdgeGate(gateInput({ P: NaN })).allowed).toBe(false);
      expect(evaluateEdgeGate(gateInput({ EMA: 0 })).allowed).toBe(false);
      expect(evaluateEdgeGate(gateInput({ EMA: Infinity })).allowed).toBe(false);
    });

    it('blocks on non-positive minEdgeMultiple', () => {
      expect(evaluateEdgeGate(gateInput({ minEdgeMultiple: 0 })).allowed).toBe(false);
      expect(evaluateEdgeGate(gateInput({ minEdgeMultiple: -1 })).allowed).toBe(false);
    });

    it('always provides a non-empty reason', () => {
      expect(evaluateEdgeGate(gateInput()).reason.length).toBeGreaterThan(0);
      expect(evaluateEdgeGate(gateInput({ P: 110 })).reason.length).toBeGreaterThan(0);
      expect(evaluateEdgeGate(gateInput({ P: NaN })).reason.length).toBeGreaterThan(0);
    });
  });
});

describe('estimateRoundTripCostPct', () => {
  it('computes spread + 2*impact + 2*fee-percent', () => {
    // fee USD per tx = (100000 + 100000) / 1e9 * 150 = 0.03
    // fee pct per tx = 0.03 / 50 * 100 = 0.06
    // cost = 0.1 + 2*0.05 + 2*0.06 = 0.32
    const cost = estimateRoundTripCostPct({
      spreadPct: 0.1,
      avgPriceImpactPct: 0.05,
      feeLamportsPerTx: 100_000,
      tipLamports: 100_000,
      price: 150,
      notionalUsdc: 50,
      baseCostBps: 10,
    });

    expect(cost).toBeCloseTo(0.32, 10);
  });

  it('defaults avgPriceImpactPct and tipLamports to 0', () => {
    // fee USD per tx = 100000 / 1e9 * 100 = 0.01
    // fee pct per tx = 0.01 / 100 * 100 = 0.01
    // cost = 0.1 + 0 + 2*0.01 = 0.12
    const cost = estimateRoundTripCostPct({
      spreadPct: 0.1,
      feeLamportsPerTx: 100_000,
      price: 100,
      notionalUsdc: 100,
      baseCostBps: 10,
    });

    expect(cost).toBeCloseTo(0.12, 10);
  });

  it('floors the estimate at baseCostBps / 100', () => {
    const cost = estimateRoundTripCostPct({
      spreadPct: 0.01,
      feeLamportsPerTx: 0,
      price: 100,
      notionalUsdc: 100,
      baseCostBps: 10, // floor = 0.1%
    });

    expect(cost).toBe(0.1);
  });

  it('respects a higher baseCostBps floor', () => {
    const cost = estimateRoundTripCostPct({
      spreadPct: 0.05,
      avgPriceImpactPct: 0.02,
      feeLamportsPerTx: 0,
      price: 100,
      notionalUsdc: 100,
      baseCostBps: 25, // floor = 0.25% > 0.05 + 0.04 = 0.09%
    });

    expect(cost).toBe(0.25);
  });

  it('does not floor when the estimate exceeds the floor', () => {
    const cost = estimateRoundTripCostPct({
      spreadPct: 0.5,
      feeLamportsPerTx: 0,
      price: 100,
      notionalUsdc: 100,
      baseCostBps: 10,
    });

    expect(cost).toBe(0.5);
  });

  it('clamps a negative (crossed) spread to 0 instead of discounting cost', () => {
    // Spread clamped: cost = 0 + 2*0.05 + 2*0.06 = 0.22, NOT 0.22 - 5
    const cost = estimateRoundTripCostPct({
      spreadPct: -5,
      avgPriceImpactPct: 0.05,
      feeLamportsPerTx: 100_000,
      tipLamports: 100_000,
      price: 150,
      notionalUsdc: 50,
      baseCostBps: 10,
    });

    expect(cost).toBeCloseTo(0.22, 10);
  });

  it('negative spread yields the same estimate as zero spread', () => {
    const args = {
      feeLamportsPerTx: 100_000,
      price: 100,
      notionalUsdc: 100,
      baseCostBps: 10,
    };

    const negative = estimateRoundTripCostPct({ ...args, spreadPct: -0.5 });
    const zero = estimateRoundTripCostPct({ ...args, spreadPct: 0 });

    expect(negative).toBe(zero);
  });

  it('holds the baseCostBps floor under a crossed quote with no other costs', () => {
    const cost = estimateRoundTripCostPct({
      spreadPct: -1,
      feeLamportsPerTx: 0,
      price: 100,
      notionalUsdc: 100,
      baseCostBps: 10, // floor = 0.1%
    });

    expect(cost).toBe(0.1);
  });

  it('fails closed (Infinity) on non-positive notional', () => {
    const cost = estimateRoundTripCostPct({
      spreadPct: 0.1,
      feeLamportsPerTx: 100_000,
      price: 100,
      notionalUsdc: 0,
      baseCostBps: 10,
    });

    expect(cost).toBe(Infinity);
    // ... and the gate blocks it
    expect(evaluateEdgeGate(gateInput({ estRoundTripCostPct: cost })).allowed).toBe(false);
  });

  it('fails closed (Infinity) on non-positive price', () => {
    const cost = estimateRoundTripCostPct({
      spreadPct: 0.1,
      feeLamportsPerTx: 100_000,
      price: 0,
      notionalUsdc: 100,
      baseCostBps: 10,
    });

    expect(cost).toBe(Infinity);
  });
});
