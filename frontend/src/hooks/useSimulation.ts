/**
 * useSimulation Hook
 *
 * Custom React Query hooks for managing simulated trading state and operations
 */

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { simulationAPI } from '@/api/endpoints';
import type { SimulationStatus, ResetBalancesRequest, ResetBalancesResponse } from '@/types/api';

// Query keys
export const simulationKeys = {
  status: ['simulation', 'status'] as const,
};

/**
 * Hook to fetch simulation status
 * Refetches every 3 seconds to stay in sync with backend
 */
export function useSimulationStatus() {
  return useQuery<SimulationStatus>({
    queryKey: simulationKeys.status,
    queryFn: simulationAPI.getStatus,
    staleTime: Infinity, // Never refetch - use WebSocket updates
    retry: 2,
    refetchOnWindowFocus: false,
    refetchOnMount: true, // Fetch once on mount
  });
}

/**
 * Hook to reset simulated balances
 * Invalidates status query on success
 */
export function useResetSimulatedBalances() {
  const queryClient = useQueryClient();

  return useMutation<ResetBalancesResponse, Error, ResetBalancesRequest>({
    mutationFn: simulationAPI.resetBalances,
    onSuccess: () => {
      // Invalidate simulation status to refresh UI
      queryClient.invalidateQueries({ queryKey: simulationKeys.status });

      // Also invalidate wallet and position queries since balances changed
      queryClient.invalidateQueries({ queryKey: ['wallet'] });
      queryClient.invalidateQueries({ queryKey: ['positions'] });
    },
  });
}

/**
 * Hook to toggle simulation mode
 * Invalidates all relevant queries on success
 */
export function useToggleSimulationMode() {
  const queryClient = useQueryClient();

  return useMutation<{ success: boolean; enabled: boolean; message: string; timestamp: number }, Error, boolean>({
    mutationFn: simulationAPI.toggleMode,
    onSuccess: (data) => {
      // Optimistically update the simulation status in the cache
      queryClient.setQueryData<SimulationStatus>(simulationKeys.status, (old) => {
        if (!old) return old;
        return {
          ...old,
          enabled: data.enabled,
          active: data.enabled,
        };
      });

      // Invalidate all queries since mode change affects everything
      queryClient.invalidateQueries({ queryKey: simulationKeys.status });
      queryClient.invalidateQueries({ queryKey: ['wallet'] });
      queryClient.invalidateQueries({ queryKey: ['positions'] });
      queryClient.invalidateQueries({ queryKey: ['control'] });
    },
  });
}

/**
 * Hook to configure simulation settings
 * Invalidates simulation status on success
 */
export function useConfigureSimulation() {
  const queryClient = useQueryClient();

  return useMutation<
    { success: boolean; config: { initial_sol_balance: number; initial_usdc_balance: number }; timestamp: number },
    Error,
    { initial_sol_balance: number; initial_usdc_balance: number }
  >({
    mutationFn: simulationAPI.configure,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: simulationKeys.status });
    },
  });
}
