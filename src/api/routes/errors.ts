/**
 * Error Monitoring Routes
 * API endpoints for error monitoring and resolution
 */

import { Router, type Request, type Response } from 'express';
import { getLogger } from '../../lib/logger.js';
import { getErrorSummary, startErrorMonitoring, stopErrorMonitoring, isMonitoringRunning } from '../../services/error-monitor.js';

const logger = getLogger('error-routes');

/**
 * Create error monitoring router
 */
export function createErrorRouter(): Router {
  const router = Router();

  /**
   * GET /api/errors/summary
   * Get error summary for last N milliseconds
   */
  router.get('/summary', (req: Request, res: Response) => {
    try {
      const since = req.query.since ? parseInt(req.query.since as string) : Date.now() - 10000;
      const summary = getErrorSummary(since);

      res.json({
        ...summary,
        timestamp: Date.now(),
        monitoringActive: isMonitoringRunning(),
      });
    } catch (error) {
      logger.error({ error }, 'Error getting error summary');
      res.status(500).json({
        error: 'Failed to get error summary',
        code: 'SUMMARY_ERROR',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * POST /api/errors/monitor/start
   * Start error monitoring
   */
  router.post('/monitor/start', (_req: Request, res: Response) => {
    try {
      startErrorMonitoring();
      res.json({
        success: true,
        message: 'Error monitoring started',
        timestamp: Date.now(),
      });
    } catch (error) {
      logger.error({ error }, 'Error starting error monitoring');
      res.status(500).json({
        error: 'Failed to start error monitoring',
        code: 'START_ERROR',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * POST /api/errors/monitor/stop
   * Stop error monitoring
   */
  router.post('/monitor/stop', (_req: Request, res: Response) => {
    try {
      stopErrorMonitoring();
      res.json({
        success: true,
        message: 'Error monitoring stopped',
        timestamp: Date.now(),
      });
    } catch (error) {
      logger.error({ error }, 'Error stopping error monitoring');
      res.status(500).json({
        error: 'Failed to stop error monitoring',
        code: 'STOP_ERROR',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/errors/monitor/status
   * Get monitoring status
   */
  router.get('/monitor/status', (_req: Request, res: Response) => {
    try {
      res.json({
        running: isMonitoringRunning(),
        timestamp: Date.now(),
      });
    } catch (error) {
      logger.error({ error }, 'Error getting monitoring status');
      res.status(500).json({
        error: 'Failed to get monitoring status',
        code: 'STATUS_ERROR',
        timestamp: Date.now(),
      });
    }
  });

  return router;
}
