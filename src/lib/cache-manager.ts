/**
 * Cache Manager
 * In-memory caching layer for frequently accessed data
 * Reduces database load and improves API response times
 */

import { getLogger } from './logger.js';

const logger = getLogger('cache-manager');

interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttl: number; // Time to live in milliseconds
}

interface CacheStats {
  hits: number;
  misses: number;
  sets: number;
  deletes: number;
  evictions: number;
}

/**
 * Simple in-memory cache with TTL support
 */
export class CacheManager {
  private cache: Map<string, CacheEntry<any>>;
  private stats: CacheStats;
  private maxSize: number;

  constructor(maxSize: number = 1000) {
    this.cache = new Map();
    this.stats = {
      hits: 0,
      misses: 0,
      sets: 0,
      deletes: 0,
      evictions: 0,
    };
    this.maxSize = maxSize;

    // Start cleanup interval (every 60 seconds)
    this.startCleanupInterval();

    logger.info({ maxSize }, 'Cache manager initialized');
  }

  /**
   * Get value from cache
   */
  get<T>(key: string): T | null {
    const entry = this.cache.get(key);

    if (!entry) {
      this.stats.misses++;
      return null;
    }

    // Check if entry has expired
    const now = Date.now();
    if (now - entry.timestamp > entry.ttl) {
      this.cache.delete(key);
      this.stats.misses++;
      this.stats.evictions++;
      return null;
    }

    this.stats.hits++;
    return entry.data as T;
  }

  /**
   * Set value in cache with TTL
   */
  set<T>(key: string, data: T, ttl: number = 60000): void {
    // If cache is full, remove oldest entry
    if (this.cache.size >= this.maxSize && !this.cache.has(key)) {
      this.evictOldest();
    }

    const entry: CacheEntry<T> = {
      data,
      timestamp: Date.now(),
      ttl,
    };

    this.cache.set(key, entry);
    this.stats.sets++;
  }

  /**
   * Delete specific key from cache
   */
  delete(key: string): boolean {
    const deleted = this.cache.delete(key);
    if (deleted) {
      this.stats.deletes++;
    }
    return deleted;
  }

  /**
   * Delete all keys matching a pattern
   */
  deletePattern(pattern: string): number {
    const regex = new RegExp(pattern);
    let count = 0;

    for (const key of this.cache.keys()) {
      if (regex.test(key)) {
        this.cache.delete(key);
        count++;
      }
    }

    this.stats.deletes += count;
    return count;
  }

  /**
   * Clear entire cache
   */
  clear(): void {
    const size = this.cache.size;
    this.cache.clear();
    this.stats.deletes += size;
    logger.info('Cache cleared');
  }

  /**
   * Get cache statistics
   */
  getStats(): CacheStats & { size: number; hitRate: number } {
    const totalAccess = this.stats.hits + this.stats.misses;
    const hitRate = totalAccess > 0 ? (this.stats.hits / totalAccess) * 100 : 0;

    return {
      ...this.stats,
      size: this.cache.size,
      hitRate: parseFloat(hitRate.toFixed(2)),
    };
  }

  /**
   * Reset statistics
   */
  resetStats(): void {
    this.stats = {
      hits: 0,
      misses: 0,
      sets: 0,
      deletes: 0,
      evictions: 0,
    };
    logger.info('Cache stats reset');
  }

  /**
   * Evict oldest entry
   */
  private evictOldest(): void {
    let oldestKey: string | null = null;
    let oldestTimestamp = Date.now();

    for (const [key, entry] of this.cache.entries()) {
      if (entry.timestamp < oldestTimestamp) {
        oldestTimestamp = entry.timestamp;
        oldestKey = key;
      }
    }

    if (oldestKey) {
      this.cache.delete(oldestKey);
      this.stats.evictions++;
    }
  }

  /**
   * Cleanup expired entries
   */
  private cleanup(): void {
    const now = Date.now();
    let evicted = 0;

    for (const [key, entry] of this.cache.entries()) {
      if (now - entry.timestamp > entry.ttl) {
        this.cache.delete(key);
        evicted++;
      }
    }

    if (evicted > 0) {
      this.stats.evictions += evicted;
      logger.debug({ evicted }, 'Cache cleanup completed');
    }
  }

  /**
   * Start periodic cleanup
   */
  private startCleanupInterval(): void {
    setInterval(() => {
      this.cleanup();
    }, 60000); // Every 60 seconds
  }
}

// Global cache instance
let globalCache: CacheManager | null = null;

/**
 * Get or create global cache instance
 */
export function getCache(maxSize?: number): CacheManager {
  if (!globalCache) {
    globalCache = new CacheManager(maxSize);
  }
  return globalCache;
}

/**
 * Predefined TTL constants (in milliseconds)
 */
export const CacheTTL = {
  SHORT: 5000, // 5 seconds - for rapidly changing data
  MEDIUM: 30000, // 30 seconds - for moderately changing data
  LONG: 300000, // 5 minutes - for slowly changing data
  VERY_LONG: 3600000, // 1 hour - for rarely changing data
};

/**
 * Cache key generators for consistent naming
 */
export const CacheKeys = {
  latestQuote: () => 'market:quote:latest',
  latestEMA: () => 'market:ema:latest',
  latestVolatility: () => 'market:volatility:latest',
  latestRSI: () => 'market:rsi:latest',
  recentQuotes: (limit: number) => `market:quotes:recent:${limit}`,
  recentEMA: (limit: number) => `market:ema:recent:${limit}`,
  recentVolatility: (limit: number) => `market:volatility:recent:${limit}`,
  recentRSI: (limit: number) => `market:rsi:recent:${limit}`,
  openLots: () => 'positions:lots:open',
  positionSummary: () => 'positions:summary',
  performance: () => 'positions:performance',
  systemState: () => 'state:system',
  systemHealth: () => 'state:health',
};
