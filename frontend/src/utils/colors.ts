/**
 * Color Utilities
 * Color palette and utility functions
 */

/**
 * Get color for positive/negative values
 */
export function getPnLColor(value: number): string {
  if (value > 0) return 'text-green-600';
  if (value < 0) return 'text-red-600';
  return 'text-gray-600';
}

/**
 * Get background color for positive/negative values
 */
export function getPnLBgColor(value: number): string {
  if (value > 0) return 'bg-green-100';
  if (value < 0) return 'bg-red-100';
  return 'bg-gray-100';
}

/**
 * Get color for buy/sell sides
 */
export function getSideColor(side: 'BUY' | 'SELL'): string {
  return side === 'BUY' ? 'text-green-600' : 'text-red-600';
}

/**
 * Get background color for buy/sell sides
 */
export function getSideBgColor(side: 'BUY' | 'SELL'): string {
  return side === 'BUY' ? 'bg-green-100' : 'bg-red-100';
}

/**
 * Get color for health status
 */
export function getHealthColor(status: 'healthy' | 'degraded' | 'down'): string {
  switch (status) {
    case 'healthy':
      return 'text-green-600';
    case 'degraded':
      return 'text-yellow-600';
    case 'down':
      return 'text-red-600';
  }
}

/**
 * Get color for intensity (0-1)
 */
export function getIntensityColor(intensity: number): string {
  if (intensity >= 0.75) return 'text-red-600';
  if (intensity >= 0.5) return 'text-orange-600';
  if (intensity >= 0.25) return 'text-yellow-600';
  return 'text-green-600';
}

/**
 * Get color for volatility
 */
export function getVolatilityColor(volatility: number): string {
  if (volatility >= 0.05) return 'text-red-600';
  if (volatility >= 0.03) return 'text-orange-600';
  if (volatility >= 0.02) return 'text-yellow-600';
  return 'text-green-600';
}
