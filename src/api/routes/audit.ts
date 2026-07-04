/**
 * Audit Routes
 * Endpoints for accessing and querying audit logs
 */

import { Router, type Request, type Response } from 'express';
import { AuditLogger, AuditEventType, AuditSeverity } from '../../lib/audit-logger.js';
import { getLogger } from '../../lib/logger.js';
import type { ApiResponse } from '../../types/api.js';

const logger = getLogger('api:audit');

export function createAuditRouter(): Router {
  const router = Router();

  /**
   * GET /api/audit/logs
   * Query audit logs with filters
   * Query params: eventType, severity, userId, from, to, limit, success
   */
  router.get('/logs', (req: Request, res: Response) => {
    try {
      const options = {
        eventType: req.query.eventType as AuditEventType | undefined,
        severity: req.query.severity as AuditSeverity | undefined,
        userId: req.query.userId as string | undefined,
        from: req.query.from ? parseInt(req.query.from as string) : undefined,
        to: req.query.to ? parseInt(req.query.to as string) : undefined,
        limit: req.query.limit ? parseInt(req.query.limit as string) : 100,
        success: req.query.success !== undefined ? req.query.success === 'true' : undefined,
      };

      // Validate limit
      if (options.limit && (options.limit < 1 || options.limit > 1000)) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 1000',
          timestamp: Date.now(),
        });
        return;
      }

      const logs = AuditLogger.query(options);

      const response: ApiResponse<typeof logs> = {
        success: true,
        data: logs,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to query audit logs');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve audit logs',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/audit/stats
   * Get audit log statistics
   * Query params: from, to
   */
  router.get('/stats', (req: Request, res: Response) => {
    try {
      const from = req.query.from ? parseInt(req.query.from as string) : undefined;
      const to = req.query.to ? parseInt(req.query.to as string) : undefined;

      const stats = AuditLogger.getStats(from, to);

      const response: ApiResponse<typeof stats> = {
        success: true,
        data: stats,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get audit stats');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve audit statistics',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/audit/events/critical
   * Get recent critical and error events
   */
  router.get('/events/critical', (req: Request, res: Response) => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 50;

      if (limit < 1 || limit > 500) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 500',
          timestamp: Date.now(),
        });
        return;
      }

      const logs = AuditLogger.query({
        severity: AuditSeverity.ERROR,
        limit: limit * 2, // Query more to account for both ERROR and CRITICAL
      });

      // Also get CRITICAL events
      const criticalLogs = AuditLogger.query({
        severity: AuditSeverity.CRITICAL,
        limit,
      });

      // Combine and sort
      const combined = [...logs, ...criticalLogs]
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, limit);

      const response: ApiResponse<typeof combined> = {
        success: true,
        data: combined,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get critical events');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve critical events',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/audit/events/config-changes
   * Get recent configuration changes
   */
  router.get('/events/config-changes', (req: Request, res: Response) => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 50;

      if (limit < 1 || limit > 500) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 500',
          timestamp: Date.now(),
        });
        return;
      }

      const logs = AuditLogger.query({
        eventType: AuditEventType.CONFIG_UPDATED,
        limit,
      });

      const response: ApiResponse<typeof logs> = {
        success: true,
        data: logs,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get config changes');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve configuration changes',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/audit/events/control-actions
   * Get recent control actions (pause, resume, stop, target changes)
   */
  router.get('/events/control-actions', (req: Request, res: Response) => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 50;

      if (limit < 1 || limit > 500) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 500',
          timestamp: Date.now(),
        });
        return;
      }

      // Query multiple control event types
      const eventTypes = [
        AuditEventType.TRADING_PAUSED,
        AuditEventType.TRADING_RESUMED,
        AuditEventType.TRADING_STOPPED,
        AuditEventType.TARGET_CHANGED,
      ];

      const allLogs = eventTypes.flatMap(eventType =>
        AuditLogger.query({ eventType, limit: limit / eventTypes.length })
      );

      // Sort by timestamp and limit
      const logs = allLogs
        .sort((a, b) => b.timestamp - a.timestamp)
        .slice(0, limit);

      const response: ApiResponse<typeof logs> = {
        success: true,
        data: logs,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get control actions');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve control actions',
        timestamp: Date.now(),
      });
    }
  });

  return router;
}
