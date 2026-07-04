/**
 * Wallet Hooks
 * TanStack Query hooks for wallet balance and information
 */

import { useQuery } from '@tanstack/react-query';
import { walletAPI } from '@/api/endpoints';

/**
 * Get wallet balance
 */
export function useWalletBalance() {
  return useQuery({
    queryKey: ['wallet', 'balance'],
    queryFn: () => walletAPI.getBalance(),
    refetchInterval: 10000, // Refresh every 10 seconds
    staleTime: 5000, // Consider stale after 5 seconds
  });
}

/**
 * Get full wallet info
 */
export function useWalletInfo() {
  return useQuery({
    queryKey: ['wallet', 'info'],
    queryFn: () => walletAPI.getInfo(),
    refetchInterval: 15000, // Refresh every 15 seconds
    staleTime: 7500, // Consider stale after 7.5 seconds
  });
}
