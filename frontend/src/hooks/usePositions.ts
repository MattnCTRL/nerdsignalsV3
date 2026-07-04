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
    refetchInterval: 3000, // 3 seconds for live updates
    staleTime: 1000,
    cacheTTL: 60 * 1000, // 1 minute cache for fallback
    staleThreshold: 5000, // 5 second stale threshold
  });
}

/**
 * Get all open lots
 */
export function useOpenLots() {
  return useQuery({
    queryKey: ['positions', 'lots'],
    queryFn: () => positionsAPI.getLots(),
    refetchInterval: 3000, // 3 seconds
    staleTime: 1000,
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
    refetchInterval: 3000, // 3 seconds
    staleTime: 1000,
  });
}

/**
 * Alias for usePositionSummary (commonly used as usePositions)
 */
export function usePositions() {
  return usePositionSummary();
}
