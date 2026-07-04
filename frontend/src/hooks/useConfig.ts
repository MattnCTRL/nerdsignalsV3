/**
 * Configuration Hooks
 * TanStack Query hooks for configuration data
 */

import { useQuery } from '@tanstack/react-query';
import { configAPI } from '@/api/endpoints';

/**
 * Get full system configuration
 */
export function useConfig() {
  return useQuery({
    queryKey: ['config'],
    queryFn: () => configAPI.getConfig(),
    refetchInterval: 30000, // 30 seconds
    staleTime: 15000,
  });
}

/**
 * Get specific configuration section
 */
export function useConfigSection<K extends keyof import('@/types/api').SystemConfig>(section: K) {
  return useQuery({
    queryKey: ['config', section],
    queryFn: () => configAPI.getSection(section),
    refetchInterval: 30000,
    staleTime: 15000,
  });
}
