/**
 * Edge Gate Unit Tests
 * Pure-function tests for evaluateEdgeGate and estimateRoundTripCostPct.
 */

import { describe, it, expect } from 'vitest';
import {
  computeLotThresholds,
  estimateFeeAllowancePct,
  estimateRoundTripCostPct,
  evaluateEdgeGate,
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

describe('estimateFeeAllowancePct', () => {
  it('charges two fills of per-tx fees against the minimum trade notional', () => {
    // (15_000 lamports / 1e9) * $150 = $0.00225 per tx; two fills = $0.0045;
    // over $10 min trade = 0.045% of notional
    const pct = estimateFeeAllowancePct({
      price: 150,
      feeLamportsPerTx: 15_000,
      tipLamports: 0,
      minTradeUsdc: 10,
    });

    expect(pct).toBeCloseTo(0.045, 12);
  });

  it('adds tip lamports to every fill when provided', () => {
    // ((15_000 + 100_000) / 1e9) * $150 = $0.01725 per tx; two fills over $10 = 0.345%
    const pct = estimateFeeAllowancePct({
      price: 150,
      feeLamportsPerTx: 15_000,
      tipLamports: 100_000,
      minTradeUsdc: 10,
    });

    expect(pct).toBeCloseTo(0.345, 12);
  });

  it('fails closed (Infinity) on a non-positive or non-finite price', () => {
    const base = { feeLamportsPerTx: 15_000, minTradeUsdc: 10 };

    expect(estimateFeeAllowancePct({ ...base, price: 0 })).toBe(Infinity);
    expect(estimateFeeAllowancePct({ ...base, price: -1 })).toBe(Infinity);
    expect(estimateFeeAllowancePct({ ...base, price: NaN })).toBe(Infinity);
    expect(estimateFeeAllowancePct({ ...base, price: Infinity })).toBe(Infinity);
  });
});

describe('computeLotThresholds', () => {
  it('computes the sell target as cost + min profit + fee allowance', () => {
    const { sellTargetPrice } = computeLotThresholds({
      avgCostPerBase: 100,
      minExitProfitPct: 0.15,
      feeAllowancePct: 0.05,
      stopLossPct: 2.0,
    });

    // 100 * (1 + (0.15 + 0.05) / 100) = 100.2
    expect(sellTargetPrice).toBeCloseTo(100.2, 10);
  });

  it('computes the stop-loss floor as cost minus stopLossPct', () => {
    const { stopLossPrice } = computeLotThresholds({
      avgCostPerBase: 100,
      minExitProfitPct: 0.15,
      feeAllowancePct: 0.05,
      stopLossPct: 2.0,
    });

    // 100 * (1 - 2 / 100) = 98
    expect(stopLossPrice).toBeCloseTo(98, 10);
  });

  it('collapses to the cost basis when every margin is zero', () => {
    const thresholds = computeLotThresholds({
      avgCostPerBase: 153.25,
      minExitProfitPct: 0,
      feeAllowancePct: 0,
      stopLossPct: 0,
    });

    expect(thresholds.sellTargetPrice).toBe(153.25);
    expect(thresholds.stopLossPrice).toBe(153.25);
  });

  it('a failed-closed (Infinity) fee allowance makes the target unreachable', () => {
    const { sellTargetPrice } = computeLotThresholds({
      avgCostPerBase: 100,
      minExitProfitPct: 0.15,
      feeAllowancePct: Infinity,
      stopLossPct: 2.0,
    });

    expect(sellTargetPrice).toBe(Infinity);
    expect(150 >= sellTargetPrice).toBe(false);
  });

  it('matches a hand-computed real-world case (SOL at $83.42 cost)', () => {
    // cost 83.42, 0.15% margin + 0.036% fees => 83.42 * 1.00186 = 83.5751612
    const { sellTargetPrice, stopLossPrice } = computeLotThresholds({
      avgCostPerBase: 83.42,
      minExitProfitPct: 0.15,
      feeAllowancePct: 0.036,
      stopLossPct: 2.0,
    });

    expect(sellTargetPrice).toBeCloseTo(83.5751612, 6);
    // 83.42 * 0.98 = 81.7516
    expect(stopLossPrice).toBeCloseTo(81.7516, 10);
  });
});
