/**
 * Edge Gate
 * Cost-aware trade gating: an algorithm-originated trade is only allowed when
 * the expected edge (price deviation from EMA) exceeds the estimated
 * round-trip cost by a configurable multiple, and the trade direction is
 * consistent with mean reversion (BUY below EMA, SELL above EMA).
 *
 * Pure functions — no I/O, no config loading, no logging.
 */

import { type EdgeGateInput, type EdgeGateResult } from '../types/algorithm.js';

export type { EdgeGateInput, EdgeGateResult } from '../types/algorithm.js';

const LAMPORTS_PER_SOL = 1e9;

/**
 * Evaluate the edge gate for a proposed trade.
 *
 * deviationPct = |EMA - P| / EMA * 100
 * requiredPct  = minEdgeMultiple * estRoundTripCostPct
 *
 * BUY (dir = +1) requires P < EMA; SELL (dir = -1) requires P > EMA.
 * Direction mismatch => blocked. Otherwise allowed iff
 * deviationPct >= requiredPct. Fails closed on invalid inputs.
 */
export function evaluateEdgeGate(i: EdgeGateInput): EdgeGateResult {
  const { P, EMA, dir, estRoundTripCostPct, minEdgeMultiple } = i;

  // Fail closed: nonsensical inputs block the trade.
  if (
    !Number.isFinite(P) ||
    !Number.isFinite(EMA) ||
    P <= 0 ||
    EMA <= 0 ||
    Number.isNaN(estRoundTripCostPct) ||
    estRoundTripCostPct < 0 ||
    !Number.isFinite(minEdgeMultiple) ||
    minEdgeMultiple <= 0
  ) {
    return {
      allowed: false,
      deviationPct: 0,
      requiredPct: Infinity,
      reason: 'blocked: invalid edge gate inputs',
    };
  }

  const deviationPct = (Math.abs(EMA - P) / EMA) * 100;
  const requiredPct = minEdgeMultiple * estRoundTripCostPct;

  // Direction must be consistent with mean reversion toward the EMA.
  if (dir === 1 && P >= EMA) {
    return {
      allowed: false,
      deviationPct,
      requiredPct,
      reason: `blocked: BUY requires price (${P}) below EMA (${EMA})`,
    };
  }

  if (dir === -1 && P <= EMA) {
    return {
      allowed: false,
      deviationPct,
      requiredPct,
      reason: `blocked: SELL requires price (${P}) above EMA (${EMA})`,
    };
  }

  if (deviationPct < requiredPct) {
    return {
      allowed: false,
      deviationPct,
      requiredPct,
      reason: `blocked: deviation ${deviationPct.toFixed(4)}% < required ${requiredPct.toFixed(4)}% (${minEdgeMultiple}x cost ${estRoundTripCostPct.toFixed(4)}%)`,
    };
  }

  return {
    allowed: true,
    deviationPct,
    requiredPct,
    reason: `allowed: deviation ${deviationPct.toFixed(4)}% >= required ${requiredPct.toFixed(4)}%`,
  };
}

/**
 * Estimate the round-trip cost of a trade as a percent of notional.
 *
 * cost = max(0, spreadPct)
 *      + 2 * avgPriceImpactPct                              (in + out)
 *      + 2 * ((feeLamportsPerTx + tipLamports) / 1e9 * price / notionalUsdc * 100)
 *
 * floored at baseCostBps / 100. spreadPct is clamped at 0 so a crossed quote
 * cannot pull the estimate below the fee + floor components.
 *
 * Callers should pass the notional they actually intend to trade: fixed
 * per-tx fees are diluted by larger notionals, so overstating the notional
 * understates the per-unit cost and weakens the edge gate.
 *
 * Fails closed: a non-positive price or notional makes the per-trade fee
 * percentage undefined, so the cost is treated as unbounded (Infinity),
 * which blocks the gate.
 */
export function estimateRoundTripCostPct(args: {
  spreadPct: number;
  avgPriceImpactPct?: number;
  feeLamportsPerTx: number;
  tipLamports?: number;
  price: number;
  notionalUsdc: number;
  baseCostBps: number;
}): number {
  const {
    spreadPct,
    avgPriceImpactPct = 0,
    feeLamportsPerTx,
    tipLamports = 0,
    price,
    notionalUsdc,
    baseCostBps,
  } = args;

  if (
    !Number.isFinite(price) ||
    price <= 0 ||
    !Number.isFinite(notionalUsdc) ||
    notionalUsdc <= 0
  ) {
    return Infinity;
  }

  const feeUsdPerTx = ((feeLamportsPerTx + tipLamports) / LAMPORTS_PER_SOL) * price;
  const feePctPerTx = (feeUsdPerTx / notionalUsdc) * 100;

  const cost = Math.max(0, spreadPct) + 2 * avgPriceImpactPct + 2 * feePctPerTx;

  return Math.max(cost, baseCostBps / 100);
}
