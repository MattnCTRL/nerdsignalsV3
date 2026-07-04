/**
 * Positions Hooks
 * TanStack Query hooks for positions data
 */

import { useQuery } from '@tanstack/react-query';
import { positionsAPI } from '@/api/endpoints';
import { useCachedQuery } from './useCachedQuery';

/**
 * Get position summary with performance
 */
export function usePositionSummary() {
  return useCachedQuery({
    queryKey: ['positions', 'summary'],
    queryFn: () => positionsAPI.getSummary(),
    // Modest cadence: the API budget is 100 req/min for the whole dashboard,
    // and WebSocket events refresh trade data between polls.
    refetchInterval: 30000,
    staleTime: 10000,
    cacheTTL: 60 * 1000, // 1 minute cache for fallback
    staleThreshold: 45000, // beyond one refetch interval
  });
}

/**
 * Get all open lots
 */
export function useOpenLots() {
  return useQuery({
    queryKey: ['positions', 'lots'],
    queryFn: () => positionsAPI.getLots(),
    refetchInterval: 15000,
    staleTime: 5000,
  });
}

/**
 * Get specific lot by ID
 */
export function useLotById(id: number) {
  return useQuery({
    queryKey: ['positions', 'lots', id],
    queryFn: () => positionsAPI.getLotById(id),
    enabled: id > 0,
  });
}

/**
 * Get performance metrics
 */
export function usePerformance() {
  return useQuery({
    queryKey: ['positions', 'performance'],
    queryFn: () => positionsAPI.getPerformance(),
    refetchInterval: 15000,
    staleTime: 5000,
  });
}

/**
 * Alias for usePositionSummary (commonly used as usePositions)
 */
export function usePositions() {
  return usePositionSummary();
}
