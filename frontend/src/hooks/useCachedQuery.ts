/**
 * Cached Query Hook
 * Wraps TanStack Query with localStorage fallback support
 */

import { useEffect, useState } from 'react';
import { UseQueryOptions, UseQueryResult, useQuery } from '@tanstack/react-query';
import { dataCache } from '@/utils/dataCache';

interface CachedQueryOptions<T> extends UseQueryOptions<T> {
  /** Cache TTL in milliseconds (default: 5 minutes) */
  cacheTTL?: number;
  /** Enable localStorage fallback on error (default: true) */
  enableFallback?: boolean;
  /** Threshold for considering data stale (default: 30 seconds) */
  staleThreshold?: number;
}

type CachedQueryResult<T> = Omit<UseQueryResult<T>, 'data'> & {
  /** Data from query or cache */
  data: T | undefined;
  /** Is data from cache (stale fallback) */
  isUsingCache: boolean;
  /** Age of current data in milliseconds */
  dataAge: number | null;
  /** Is data stale (older than staleThreshold) */
  isStale: boolean;
}

/**
 * Hook that adds localStorage caching to TanStack Query
 * Falls back to stale cache data when API fails
 */
export function useCachedQuery<T>(
  options: CachedQueryOptions<T>
): CachedQueryResult<T> {
  const {
    queryKey,
    queryFn,
    cacheTTL = 5 * 60 * 1000,
    enableFallback = true,
    staleThreshold = 30000,
    ...queryOptions
  } = options;

  const [isUsingCache, setIsUsingCache] = useState(false);
  const [cachedData, setCachedData] = useState<T | null>(null);

  const cacheKey = Array.isArray(queryKey) ? queryKey.join(':') : String(queryKey);

  // Standard TanStack Query
  const query = useQuery<T>({
    queryKey,
    queryFn: async (...args) => {
      try {
        // Ensure queryFn exists and is callable
        if (!queryFn || typeof queryFn !== 'function') {
          throw new Error('queryFn is required and must be a function');
        }

        const data = await queryFn(...args);

        // Cache successful response
        if (data !== undefined && data !== null) {
          dataCache.set(cacheKey, data, cacheTTL);
          setIsUsingCache(false);
          setCachedData(null);
        }

        return data as T;
      } catch (error) {
        // On error, try to use cached data
        if (enableFallback) {
          const staleData = dataCache.getStale<T>(cacheKey);
          if (staleData) {
            // Only log cache fallback in development for debugging
            if (import.meta.env.DEV && import.meta.env.VITE_DEBUG_CACHE) {
              console.warn(`Using stale cache for ${cacheKey} (age: ${staleData.age}ms)`);
            }
            setIsUsingCache(true);
            setCachedData(staleData.data);
            return staleData.data;
          }
        }
        throw error;
      }
    },
    ...queryOptions,
  });

  // Calculate data age
  const dataAge = dataCache.getAge(cacheKey);
  const isStale = dataAge !== null && dataAge > staleThreshold;

  // Load initial data from cache if available
  useEffect(() => {
    if (!query.data && !query.isLoading && enableFallback) {
      const staleData = dataCache.getStale<T>(cacheKey);
      if (staleData) {
        setIsUsingCache(true);
        setCachedData(staleData.data);
      }
    }
  }, [cacheKey, query.data, query.isLoading, enableFallback]);

  // Use cached data if query failed and we have cache
  const effectiveData = query.error && cachedData ? cachedData : query.data;

  return {
    ...query,
    data: effectiveData,
    isUsingCache: isUsingCache && !!cachedData,
    dataAge,
    isStale,
  };
}
