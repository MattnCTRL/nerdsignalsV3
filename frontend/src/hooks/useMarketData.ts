/**
 * Market Data Hooks
 * TanStack Query hooks for market data
 */

import { useQuery } from '@tanstack/react-query';
import { marketAPI } from '@/api/endpoints';
import { useCachedQuery } from './useCachedQuery';

/**
 * Get latest market data
 */
export function useLatestMarketData() {
  return useCachedQuery({
    queryKey: ['market', 'latest'],
    queryFn: () => marketAPI.getLatest(),
    refetchInterval: 2000, // Refetch every 2 seconds
    staleTime: 500, // Consider stale after 500ms
    cacheTTL: 60 * 1000, // 1 minute cache for fallback
    staleThreshold: 5000, // 5 second stale threshold
  });
}

/**
 * Get market history
 */
export function useMarketHistory(from?: number, to?: number, limit = 100) {
  return useQuery({
    queryKey: ['market', 'history', from, to, limit],
    queryFn: () => marketAPI.getHistory({ from, to, limit }),
    staleTime: 60000, // 1 minute
  });
}

/**
 * Get recent quotes
 */
export function useRecentQuotes(limit = 100) {
  return useQuery({
    queryKey: ['market', 'quotes', limit],
    queryFn: () => marketAPI.getQuotes(limit),
    refetchInterval: 3000, // Refetch every 3 seconds
    staleTime: 1000,
  });
}

/**
 * Get EMA history
 */
export function useEMAHistory(limit = 100) {
  return useQuery({
    queryKey: ['market', 'ema', limit],
    queryFn: () => marketAPI.getEMAHistory(limit),
    refetchInterval: 5000, // 5 seconds
    staleTime: 2000,
  });
}

/**
 * Get volatility history
 */
export function useVolatilityHistory(limit = 100) {
  return useQuery({
    queryKey: ['market', 'volatility', limit],
    queryFn: () => marketAPI.getVolatilityHistory(limit),
    refetchInterval: 5000, // 5 seconds
    staleTime: 2000,
  });
}

/**
 * Get RSI history
 */
export function useRSIHistory(limit = 100) {
  return useQuery({
    queryKey: ['market', 'rsi', limit],
    queryFn: () => marketAPI.getRSIHistory(limit),
    refetchInterval: 5000, // 5 seconds
    staleTime: 2000,
  });
}
