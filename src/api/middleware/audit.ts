/**
 * Audit Middleware
 * Automatically log API access for security auditing
 */

import { Request, Response, NextFunction } from 'express';
import { AuditLogger } from '../../lib/audit-logger.js';

/**
 * Audit logging middleware
 * Logs all API requests for security and compliance
 */
export function auditMiddleware(req: Request, res: Response, next: NextFunction) {
  // Capture original send function
  const originalSend = res.send;

  // Override send to capture response
  res.send = function (data: any): Response {
    // Log the API access
    AuditLogger.logApiAccess(req, res);

    // Call original send
    return originalSend.call(this, data);
  };

  next();
}

/**
 * Sensitive route audit middleware
 * Enhanced logging for sensitive operations (control actions, config changes)
 */
export function sensitiveRouteAudit(req: Request, _res: Response, next: NextFunction) {
  // This will be logged with enhanced detail
  // The actual audit log entry will be created in the route handler
  // This middleware just marks the request as sensitive
  (req as any).isSensitiveRoute = true;
  next();
}
