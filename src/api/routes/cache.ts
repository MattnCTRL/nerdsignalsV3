/**
 * Cache Routes
 * Endpoints for cache management and statistics
 */

import { Router, type Request, type Response } from 'express';
import { getCache } from '../../lib/cache-manager.js';
import { getLogger } from '../../lib/logger.js';
import type { ApiResponse } from '../../types/api.js';

const logger = getLogger('api:cache');

export function createCacheRouter(): Router {
  const router = Router();

  /**
   * GET /api/cache/stats
   * Get cache statistics
   */
  router.get('/stats', (_req: Request, res: Response): void => {
    try {
      const cache = getCache();
      const stats = cache.getStats();

      const response: ApiResponse<typeof stats> = {
        success: true,
        data: stats,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get cache stats');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve cache statistics',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * POST /api/cache/clear
   * Clear entire cache
   */
  router.post('/clear', (_req: Request, res: Response): void => {
    try {
      const cache = getCache();
      cache.clear();

      logger.info('Cache cleared via API');

      const response: ApiResponse<{ message: string }> = {
        success: true,
        data: { message: 'Cache cleared successfully' },
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to clear cache');
      res.status(500).json({
        success: false,
        error: 'Failed to clear cache',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * POST /api/cache/clear/:pattern
   * Clear cache entries matching pattern
   */
  router.post('/clear/:pattern', (req: Request, res: Response): void => {
    try {
      const pattern = req.params.pattern as string;
      const cache = getCache();
      const count = cache.deletePattern(pattern);

      logger.info({ pattern, count }, 'Cache pattern cleared via API');

      const response: ApiResponse<{ message: string; count: number }> = {
        success: true,
        data: {
          message: `Cleared ${count} cache entries matching pattern`,
          count,
        },
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to clear cache pattern');
      res.status(500).json({
        success: false,
        error: 'Failed to clear cache pattern',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * POST /api/cache/stats/reset
   * Reset cache statistics
   */
  router.post('/stats/reset', (_req: Request, res: Response): void => {
    try {
      const cache = getCache();
      cache.resetStats();

      logger.info('Cache stats reset via API');

      const response: ApiResponse<{ message: string }> = {
        success: true,
        data: { message: 'Cache statistics reset successfully' },
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to reset cache stats');
      res.status(500).json({
        success: false,
        error: 'Failed to reset cache statistics',
        timestamp: Date.now(),
      });
    }
  });

  return router;
}
