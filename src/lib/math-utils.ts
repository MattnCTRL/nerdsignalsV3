/**
 * Mathematical Utility Functions
 */

/**
 * Hyperbolic tangent (tanh)
 */
export function tanh(x: number): number {
  if (x === Infinity || x > 20) return 1;  // tanh(20) ≈ 1.0
  if (x === -Infinity || x < -20) return -1;  // tanh(-20) ≈ -1.0

  const e2x = Math.exp(2 * x);
  return (e2x - 1) / (e2x + 1);
}

/**
 * Sigmoid function: 1 / (1 + exp(-x))
 */
export function sigmoid(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  } else {
    const z = Math.exp(x);
    return z / (1 + z);
  }
}

/**
 * Sign function
 */
export function sign(x: number): number {
  if (x > 0) return 1;
  if (x < 0) return -1;
  return 0;
}

/**
 * Clamp value between min and max
 */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Calculate mean of array
 */
export function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((sum, val) => sum + val, 0) / values.length;
}

/**
 * Calculate standard deviation
 */
export function standardDeviation(values: number[], sample: boolean = true): number {
  if (values.length === 0) return 0;

  const avg = mean(values);
  const squareDiffs = values.map((value) => Math.pow(value - avg, 2));
  const avgSquareDiff = mean(squareDiffs);

  const divisor = sample ? values.length - 1 : values.length;
  return Math.sqrt((avgSquareDiff * values.length) / divisor);
}

/**
 * Calculate variance
 */
export function variance(values: number[], sample: boolean = true): number {
  const std = standardDeviation(values, sample);
  return std * std;
}

/**
 * Calculate percentile
 */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;

  const sorted = [...values].sort((a, b) => a - b);
  const index = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;

  if (lower === upper) {
    return sorted[lower] ?? 0;
  }

  return (sorted[lower] ?? 0) * (1 - weight) + (sorted[upper] ?? 0) * weight;
}

/**
 * Calculate median
 */
export function median(values: number[]): number {
  return percentile(values, 50);
}

/**
 * Calculate median absolute deviation (MAD)
 */
export function medianAbsoluteDeviation(values: number[]): number {
  if (values.length === 0) return 0;

  const med = median(values);
  const deviations = values.map((val) => Math.abs(val - med));
  return median(deviations);
}

/**
 * Calculate exponential moving average
 */
export function calculateEMA(
  currentValue: number,
  previousEMA: number,
  alpha: number
): number {
  return alpha * currentValue + (1 - alpha) * previousEMA;
}

/**
 * Calculate alpha from window size
 */
export function alphaFromWindow(window: number): number {
  return 2 / (window + 1);
}

/**
 * Calculate RSI (Relative Strength Index)
 */
export function calculateRSI(prices: number[], period: number = 14): number | null {
  if (prices.length < period + 1) return null;

  const changes: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    const price = prices[i];
    const prevPrice = prices[i - 1];
    if (price !== undefined && prevPrice !== undefined) {
      changes.push(price - prevPrice);
    }
  }

  if (changes.length < period) return null;

  const recentChanges = changes.slice(-period);
  const gains = recentChanges.filter((c) => c > 0);
  const losses = recentChanges.filter((c) => c < 0).map((c) => Math.abs(c));

  const avgGain = gains.length > 0 ? mean(gains) : 0;
  const avgLoss = losses.length > 0 ? mean(losses) : 0;

  if (avgLoss === 0) return 100;

  const rs = avgGain / avgLoss;
  const rsi = 100 - 100 / (1 + rs);

  return rsi;
}

/**
 * Calculate momentum (slope) from price series
 */
export function calculateMomentum(prices: number[]): number {
  if (prices.length < 2) return 0;

  // Simple linear regression slope
  const n = prices.length;
  const x = Array.from({ length: n }, (_, i) => i);
  const y = prices;

  const sumX = x.reduce((sum, val) => sum + val, 0);
  const sumY = y.reduce((sum, val) => sum + val, 0);
  const sumXY = x.reduce((sum, val, i) => sum + val * (y[i] ?? 0), 0);
  const sumX2 = x.reduce((sum, val) => sum + val * val, 0);

  const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);

  // Normalize to [-1, +1]
  return clamp(slope * 100, -1, 1);
}

/**
 * Calculate returns from prices
 */
export function calculateReturns(prices: number[]): number[] {
  const returns: number[] = [];

  for (let i = 1; i < prices.length; i++) {
    const price = prices[i];
    const prevPrice = prices[i - 1];

    if (price !== undefined && prevPrice !== undefined && prevPrice !== 0) {
      returns.push(Math.log(price / prevPrice));
    }
  }

  return returns;
}

/**
 * Calculate realized volatility from prices
 */
export function calculateVolatility(prices: number[]): number {
  const returns = calculateReturns(prices);
  return standardDeviation(returns);
}

/**
 * Safe division (returns 0 if divisor is 0)
 */
export function safeDivide(numerator: number, denominator: number): number {
  if (denominator === 0) return 0;
  return numerator / denominator;
}

/**
 * Exponential decay
 */
export function exponentialDecay(value: number, decayFactor: number): number {
  return value * Math.exp(-decayFactor);
}

/**
 * Linear interpolation
 */
export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/**
 * Round to decimal places
 */
export function roundTo(value: number, decimals: number): number {
  const factor = Math.pow(10, decimals);
  return Math.round(value * factor) / factor;
}
