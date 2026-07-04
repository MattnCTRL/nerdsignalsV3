/**
 * Trades Hooks
 * TanStack Query hooks for trade data
 */

import { useQuery } from '@tanstack/react-query';
import { tradesAPI } from '@/api/endpoints';
import type { TradesQueryParams } from '@/types/api';

/**
 * Get paginated trade history
 */
export function useTrades(params?: TradesQueryParams) {
  return useQuery({
    queryKey: ['trades', params],
    queryFn: () => tradesAPI.getTrades(params),
    staleTime: 30000,
  });
}

/**
 * Get trade summary statistics
 */
export function useTradesSummary() {
  return useQuery({
    queryKey: ['trades', 'summary'],
    queryFn: () => tradesAPI.getSummary(),
    refetchInterval: 30000,
    staleTime: 10000,
  });
}

/**
 * Get specific trade by ID
 */
export function useTradeById(id: number) {
  return useQuery({
    queryKey: ['trades', id],
    queryFn: () => tradesAPI.getTradeById(id),
    enabled: id > 0,
  });
}

/**
 * Get all realizations
 */
export function useRealizations() {
  return useQuery({
    queryKey: ['trades', 'realizations'],
    queryFn: () => tradesAPI.getRealizations(),
    staleTime: 60000,
  });
}

/**
 * Get recent trades
 */
export function useRecentTrades(limit = 10) {
  return useQuery({
    queryKey: ['trades', 'recent', limit],
    queryFn: () => tradesAPI.getRecent(limit),
    refetchInterval: 30000,
    staleTime: 10000,
  });
}
