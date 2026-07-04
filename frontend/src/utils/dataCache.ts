/**
 * Data Cache Utility
 * Provides localStorage-backed caching with TTL and fallback support
 */

interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttl: number; // milliseconds
}

interface CacheConfig {
  maxSize: number; // max entries
  defaultTTL: number; // default TTL in ms
}

const DEFAULT_CONFIG: CacheConfig = {
  maxSize: 100,
  defaultTTL: 5 * 60 * 1000, // 5 minutes
};

class DataCache {
  private config: CacheConfig;
  private memoryCache: Map<string, CacheEntry<any>>;

  constructor(config: Partial<CacheConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.memoryCache = new Map();
    this.loadFromLocalStorage();
  }

  /**
   * Set cache entry with optional TTL
   */
  set<T>(key: string, data: T, ttl?: number): void {
    const entry: CacheEntry<T> = {
      data,
      timestamp: Date.now(),
      ttl: ttl ?? this.config.defaultTTL,
    };

    // Add to memory cache
    this.memoryCache.set(key, entry);

    // Enforce max size
    if (this.memoryCache.size > this.config.maxSize) {
      const oldestKey = Array.from(this.memoryCache.keys())[0];
      this.memoryCache.delete(oldestKey);
    }

    // Persist to localStorage
    this.saveToLocalStorage(key, entry);
  }

  /**
   * Get cache entry if valid (not expired)
   */
  get<T>(key: string): T | null {
    // Try memory cache first
    let entry: CacheEntry<any> | undefined = this.memoryCache.get(key);

    // Fall back to localStorage
    if (!entry) {
      const loadedEntry = this.loadFromLocalStorageKey(key);
      if (loadedEntry) {
        entry = loadedEntry;
        this.memoryCache.set(key, loadedEntry);
      }
    }

    if (!entry) {
      return null;
    }

    // Check if expired
    const age = Date.now() - entry.timestamp;
    if (age > entry.ttl) {
      this.delete(key);
      return null;
    }

    return entry.data as T;
  }

  /**
   * Get stale data (even if expired) - useful for fallback
   */
  getStale<T>(key: string): { data: T; age: number } | null {
    let entry: CacheEntry<any> | undefined = this.memoryCache.get(key);

    if (!entry) {
      const loadedEntry = this.loadFromLocalStorageKey(key);
      if (loadedEntry) {
        entry = loadedEntry;
      }
    }

    if (!entry) {
      return null;
    }

    const age = Date.now() - entry.timestamp;
    return {
      data: entry.data as T,
      age,
    };
  }

  /**
   * Check if cache has valid (non-expired) data
   */
  has(key: string): boolean {
    return this.get(key) !== null;
  }

  /**
   * Check if cache has any data (even if expired)
   */
  hasStale(key: string): boolean {
    return this.getStale(key) !== null;
  }

  /**
   * Delete cache entry
   */
  delete(key: string): void {
    this.memoryCache.delete(key);
    try {
      localStorage.removeItem(`cache:${key}`);
    } catch (error) {
      console.warn('Failed to delete from localStorage:', error);
    }
  }

  /**
   * Clear all cache entries
   */
  clear(): void {
    this.memoryCache.clear();
    try {
      const keys = Object.keys(localStorage);
      keys.forEach((key) => {
        if (key.startsWith('cache:')) {
          localStorage.removeItem(key);
        }
      });
    } catch (error) {
      console.warn('Failed to clear localStorage:', error);
    }
  }

  /**
   * Get cache age in milliseconds
   */
  getAge(key: string): number | null {
    const entry = this.memoryCache.get(key) || this.loadFromLocalStorageKey(key);
    if (!entry) {
      return null;
    }
    return Date.now() - entry.timestamp;
  }

  /**
   * Check if data is stale (older than threshold)
   */
  isStale(key: string, threshold: number = 30000): boolean {
    const age = this.getAge(key);
    return age !== null && age > threshold;
  }

  private saveToLocalStorage(key: string, entry: CacheEntry<any>): void {
    try {
      localStorage.setItem(`cache:${key}`, JSON.stringify(entry));
    } catch (error) {
      console.warn('Failed to save to localStorage:', error);
      // If localStorage is full, try to clear old entries
      this.clearOldEntries();
    }
  }

  private loadFromLocalStorageKey(key: string): CacheEntry<any> | null {
    try {
      const item = localStorage.getItem(`cache:${key}`);
      if (!item) {
        return null;
      }
      return JSON.parse(item);
    } catch (error) {
      console.warn('Failed to load from localStorage:', error);
      return null;
    }
  }

  private loadFromLocalStorage(): void {
    try {
      const keys = Object.keys(localStorage);
      keys.forEach((key) => {
        if (key.startsWith('cache:')) {
          const cacheKey = key.replace('cache:', '');
          const entry = this.loadFromLocalStorageKey(cacheKey);
          if (entry) {
            this.memoryCache.set(cacheKey, entry);
          }
        }
      });
    } catch (error) {
      console.warn('Failed to load from localStorage:', error);
    }
  }

  private clearOldEntries(): void {
    try {
      const keys = Object.keys(localStorage);
      const entries: Array<{ key: string; timestamp: number }> = [];

      keys.forEach((key) => {
        if (key.startsWith('cache:')) {
          const entry = this.loadFromLocalStorageKey(key.replace('cache:', ''));
          if (entry) {
            entries.push({ key, timestamp: entry.timestamp });
          }
        }
      });

      // Sort by timestamp and remove oldest 25%
      entries.sort((a, b) => a.timestamp - b.timestamp);
      const removeCount = Math.ceil(entries.length * 0.25);
      for (let i = 0; i < removeCount; i++) {
        localStorage.removeItem(entries[i].key);
      }
    } catch (error) {
      console.warn('Failed to clear old entries:', error);
    }
  }
}

// Export singleton instance
export const dataCache = new DataCache({
  maxSize: 100,
  defaultTTL: 5 * 60 * 1000, // 5 minutes
});

// Export type for use in components
export type { CacheEntry };
