/**
 * Supervisor Controller API Routes
 * Endpoints for monitoring and controlling the supervisor
 */

import { Router, Request, Response } from 'express';
import { getSupervisorStatus, restartHealthMonitorManually } from '../../services/supervisor-controller.js';
import { createErrorHandler, ErrorCategory, ErrorSeverity } from '../../lib/error-handler.js';
import { getLogger } from '../../lib/logger.js';

const logger = getLogger('supervisor-api');
const errorHandler = createErrorHandler('supervisor-api');

export function createSupervisorRouter(): Router {
  const router = Router();

  /**
   * GET /api/supervisor/status
   * Get supervisor and health monitor status
   */
  router.get('/status', (_req: Request, res: Response) => {
    try {
      const status = getSupervisorStatus();
      res.json({
        success: true,
        data: status,
        timestamp: Date.now(),
      });
    } catch (error) {
      const err = error as Error;
      errorHandler.handle(err, ErrorCategory.API, ErrorSeverity.ERROR, {
        data: { endpoint: '/api/supervisor/status' },
      });

      res.status(500).json({
        success: false,
        error: err.message,
        timestamp: Date.now(),
      });
    }
  });

  /**
   * POST /api/supervisor/restart-health-monitor
   * Manually trigger health monitor restart
   */
  router.post('/restart-health-monitor', async (_req: Request, res: Response) => {
    try {
      logger.info('Manual health monitor restart requested');

      await restartHealthMonitorManually();

      res.json({
        success: true,
        message: 'Health monitor restart initiated',
        timestamp: Date.now(),
      });
    } catch (error) {
      const err = error as Error;
      errorHandler.handle(err, ErrorCategory.API, ErrorSeverity.ERROR, {
        data: { endpoint: '/api/supervisor/restart-health-monitor' },
      });

      res.status(500).json({
        success: false,
        error: err.message,
        timestamp: Date.now(),
      });
    }
  });

  return router;
}
