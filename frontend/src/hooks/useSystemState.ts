/**
 * System State Hooks
 * TanStack Query hooks for system state
 */

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { stateAPI, controlAPI, configAPI } from '@/api/endpoints';
import type { SetTargetRequest, PauseRequest, ResumeRequest, StopRequest, ConfigUpdateRequest } from '@/types/api';

/**
 * Get full system state
 */
export function useSystemState() {
  return useQuery({
    queryKey: ['state'],
    queryFn: () => stateAPI.getState(),
    staleTime: Infinity, // Never refetch - use WebSocket updates
    refetchOnWindowFocus: false,
    refetchOnMount: true, // Fetch once on mount
  });
}

/**
 * Get health status
 */
export function useHealthStatus() {
  return useQuery({
    queryKey: ['state', 'health'],
    queryFn: () => stateAPI.getHealth(),
    refetchInterval: 5000, // 5 seconds
    staleTime: 2000,
  });
}

/**
 * Get health status (alias)
 */
export function useHealth() {
  return useHealthStatus();
}

/**
 * Get algorithm execution history
 */
export function useAlgorithmHistory(limit = 100) {
  return useQuery({
    queryKey: ['state', 'algorithm', limit],
    queryFn: () => stateAPI.getAlgorithmHistory(limit),
    refetchInterval: 5000, // 5 seconds
    staleTime: 2000,
  });
}

/**
 * Get latest algorithm execution
 */
export function useLatestAlgorithmExecution() {
  return useQuery({
    queryKey: ['state', 'algorithm', 'latest'],
    queryFn: () => stateAPI.getLatestAlgorithmExecution(),
    refetchInterval: 5000, // 5 seconds
    staleTime: 2000,
  });
}

/**
 * Get system events
 */
export function useSystemEvents(limit = 100) {
  return useQuery({
    queryKey: ['state', 'events', limit],
    queryFn: () => stateAPI.getEvents(limit),
    refetchInterval: 5000, // 5 seconds
    staleTime: 2000,
  });
}

/**
 * Get control status
 */
export function useControlStatus() {
  return useQuery({
    queryKey: ['control', 'status'],
    queryFn: () => controlAPI.getStatus(),
    refetchInterval: 3000, // 3 seconds
    staleTime: 1000,
  });
}

/**
 * Pause trading mutation
 */
export function usePauseTrading() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (request: PauseRequest) => controlAPI.pause(request),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['control', 'status'] });
      queryClient.invalidateQueries({ queryKey: ['state'] });
    },
  });
}

/**
 * Resume trading mutation
 */
export function useResumeTrading() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (request: ResumeRequest) => controlAPI.resume(request),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['control', 'status'] });
      queryClient.invalidateQueries({ queryKey: ['state'] });
    },
  });
}

/**
 * Stop trading mutation
 */
export function useStopTrading() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (request: StopRequest) => controlAPI.stop(request),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['control', 'status'] });
      queryClient.invalidateQueries({ queryKey: ['state'] });
    },
  });
}

/**
 * Set target mutation
 */
export function useSetTarget() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (request: SetTargetRequest) => controlAPI.setTarget(request),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['control', 'status'] });
      queryClient.invalidateQueries({ queryKey: ['state'] });
    },
  });
}

/**
 * Update configuration mutation
 */
export function useUpdateConfig() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (request: ConfigUpdateRequest) => configAPI.updateConfig(request),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['config'] });
    },
  });
}
