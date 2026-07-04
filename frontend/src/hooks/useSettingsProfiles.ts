/**
 * useSettingsProfiles Hook
 *
 * Custom React Query hooks for managing settings profiles
 */

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { settingsProfilesAPI, type SettingsProfile } from '@/api/endpoints';

// Query keys
export const settingsProfilesKeys = {
  all: ['settings-profiles'] as const,
  detail: (id: number) => ['settings-profiles', id] as const,
};

/**
 * Hook to fetch all settings profiles
 */
export function useSettingsProfiles() {
  return useQuery<{ success: boolean; profiles: SettingsProfile[]; timestamp: number }>({
    queryKey: settingsProfilesKeys.all,
    queryFn: settingsProfilesAPI.getAll,
    staleTime: 30000,
    retry: 2,
  });
}

/**
 * Hook to fetch a specific settings profile
 */
export function useSettingsProfile(id: number) {
  return useQuery<{ success: boolean; profile: SettingsProfile; timestamp: number }>({
    queryKey: settingsProfilesKeys.detail(id),
    queryFn: () => settingsProfilesAPI.getById(id),
    enabled: id > 0,
    staleTime: 30000,
    retry: 2,
  });
}

/**
 * Hook to create a new settings profile
 */
export function useCreateSettingsProfile() {
  const queryClient = useQueryClient();

  return useMutation<
    { success: boolean; profile_id: number; profile_name: string; timestamp: number },
    Error,
    { profile_name: string; description?: string }
  >({
    mutationFn: settingsProfilesAPI.create,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: settingsProfilesKeys.all });
    },
  });
}

/**
 * Hook to load a settings profile
 */
export function useLoadSettingsProfile() {
  const queryClient = useQueryClient();

  return useMutation<
    { success: boolean; profile_id: number; profile_name: string; message: string; timestamp: number },
    Error,
    number
  >({
    mutationFn: settingsProfilesAPI.load,
    onSuccess: () => {
      // Invalidate all queries since the entire config changed
      queryClient.invalidateQueries({ queryKey: settingsProfilesKeys.all });
      queryClient.invalidateQueries({ queryKey: ['control'] });
      queryClient.invalidateQueries({ queryKey: ['simulation'] });
    },
  });
}

/**
 * Hook to delete a settings profile
 */
export function useDeleteSettingsProfile() {
  const queryClient = useQueryClient();

  return useMutation<{ success: boolean; message: string; timestamp: number }, Error, number>({
    mutationFn: settingsProfilesAPI.delete,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: settingsProfilesKeys.all });
    },
  });
}
