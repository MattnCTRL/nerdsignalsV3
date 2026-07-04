/**
 * useInfraSettings — masked infrastructure settings (RPC/Helius, Jupiter,
 * wallet, Discord). Kept lightly fresh; section components refetch after a save.
 */

import { useQuery } from '@tanstack/react-query';
import { infraSettingsAPI } from '@/api/endpoints';
import type { MaskedSettings } from '@/types/settings';

export const infraSettingsKeys = {
  all: ['infra-settings'] as const,
};

export function useInfraSettings() {
  return useQuery<MaskedSettings>({
    queryKey: infraSettingsKeys.all,
    queryFn: infraSettingsAPI.get,
    staleTime: 5000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
}
