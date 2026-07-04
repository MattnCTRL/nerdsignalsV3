/**
 * Audit Logger
 * Comprehensive audit trail for security and compliance
 * Tracks all important actions, config changes, and access
 */

import { getDatabase } from './database.js';
import { getLogger } from './logger.js';

const logger = getLogger('audit-logger');

/**
 * Audit event types
 */
export enum AuditEventType {
  // Authentication & Access
  API_ACCESS = 'API_ACCESS',
  AUTH_SUCCESS = 'AUTH_SUCCESS',
  AUTH_FAILURE = 'AUTH_FAILURE',

  // Control Actions
  TRADING_PAUSED = 'TRADING_PAUSED',
  TRADING_RESUMED = 'TRADING_RESUMED',
  TRADING_STOPPED = 'TRADING_STOPPED',
  TARGET_CHANGED = 'TARGET_CHANGED',

  // Configuration
  CONFIG_UPDATED = 'CONFIG_UPDATED',
  CONFIG_RELOADED = 'CONFIG_RELOADED',

  // Trading
  TRADE_EXECUTED = 'TRADE_EXECUTED',
  TRADE_FAILED = 'TRADE_FAILED',

  // System
  SYSTEM_STARTED = 'SYSTEM_STARTED',
  SYSTEM_STOPPED = 'SYSTEM_STOPPED',
  SERVICE_STARTED = 'SERVICE_STARTED',
  SERVICE_STOPPED = 'SERVICE_STOPPED',

  // Cache
  CACHE_CLEARED = 'CACHE_CLEARED',

  // Database
  DATABASE_OPTIMIZED = 'DATABASE_OPTIMIZED',
  DATABASE_BACKUP = 'DATABASE_BACKUP',
}

/**
 * Audit event severity levels
 */
export enum AuditSeverity {
  INFO = 'INFO',
  WARNING = 'WARNING',
  ERROR = 'ERROR',
  CRITICAL = 'CRITICAL',
}

/**
 * Audit log entry
 */
export interface AuditLogEntry {
  timestamp: number;
  eventType: AuditEventType;
  severity: AuditSeverity;
  userId?: string;
  ipAddress?: string;
  userAgent?: string;
  action: string;
  resource?: string;
  oldValue?: string;
  newValue?: string;
  success: boolean;
  errorMessage?: string;
  metadata?: Record<string, any>;
}

/**
 * Audit logger class
 */
export class AuditLogger {
  /**
   * Log an audit event
   */
  static log(entry: Partial<AuditLogEntry> & { eventType: AuditEventType; action: string }): void {
    try {
      const db = getDatabase();

      const fullEntry: AuditLogEntry = {
        timestamp: Date.now(),
        severity: entry.severity || AuditSeverity.INFO,
        success: entry.success !== undefined ? entry.success : true,
        ...entry,
      };

      // Insert into audit_logs table
      db.prepare(`
        INSERT INTO audit_logs (
          timestamp,
          event_type,
          severity,
          user_id,
          ip_address,
          user_agent,
          action,
          resource,
          old_value,
          new_value,
          success,
          error_message,
          metadata
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        fullEntry.timestamp,
        fullEntry.eventType,
        fullEntry.severity,
        fullEntry.userId || null,
        fullEntry.ipAddress || null,
        fullEntry.userAgent || null,
        fullEntry.action,
        fullEntry.resource || null,
        fullEntry.oldValue || null,
        fullEntry.newValue || null,
        fullEntry.success ? 1 : 0,
        fullEntry.errorMessage || null,
        fullEntry.metadata ? JSON.stringify(fullEntry.metadata) : null
      );

      // Also log to regular logger for real-time monitoring
      const logData = {
        eventType: fullEntry.eventType,
        action: fullEntry.action,
        success: fullEntry.success,
        userId: fullEntry.userId,
        resource: fullEntry.resource,
      };

      if (fullEntry.severity === AuditSeverity.ERROR || fullEntry.severity === AuditSeverity.CRITICAL) {
        logger.error(logData, `Audit: ${fullEntry.action}`);
      } else if (fullEntry.severity === AuditSeverity.WARNING) {
        logger.warn(logData, `Audit: ${fullEntry.action}`);
      } else {
        logger.info(logData, `Audit: ${fullEntry.action}`);
      }
    } catch (error) {
      logger.error({ error, entry }, 'Failed to write audit log');
    }
  }

  /**
   * Log API access
   */
  static logApiAccess(req: any, res: any): void {
    this.log({
      eventType: AuditEventType.API_ACCESS,
      action: `${req.method} ${req.path}`,
      ipAddress: req.ip || req.connection?.remoteAddress,
      userAgent: req.get('user-agent'),
      metadata: {
        method: req.method,
        path: req.path,
        query: req.query,
        statusCode: res.statusCode,
      },
      success: res.statusCode < 400,
    });
  }

  /**
   * Log control action
   */
  static logControlAction(
    action: string,
    eventType: AuditEventType,
    oldValue?: any,
    newValue?: any,
    userId?: string
  ): void {
    this.log({
      eventType,
      action,
      severity: AuditSeverity.WARNING,
      oldValue: oldValue !== undefined ? JSON.stringify(oldValue) : undefined,
      newValue: newValue !== undefined ? JSON.stringify(newValue) : undefined,
      userId,
    });
  }

  /**
   * Log configuration change
   */
  static logConfigChange(
    section: string,
    oldConfig: any,
    newConfig: any,
    reason?: string,
    userId?: string
  ): void {
    this.log({
      eventType: AuditEventType.CONFIG_UPDATED,
      action: `Configuration updated: ${section}`,
      severity: AuditSeverity.WARNING,
      resource: section,
      oldValue: JSON.stringify(oldConfig),
      newValue: JSON.stringify(newConfig),
      userId,
      metadata: { reason },
    });
  }

  /**
   * Log trade execution
   */
  static logTradeExecution(
    side: string,
    baseQty: number,
    quoteQty: number,
    price: number,
    signature: string,
    success: boolean,
    errorMessage?: string
  ): void {
    this.log({
      eventType: success ? AuditEventType.TRADE_EXECUTED : AuditEventType.TRADE_FAILED,
      action: `Trade ${side}`,
      severity: success ? AuditSeverity.INFO : AuditSeverity.ERROR,
      resource: signature,
      success,
      errorMessage,
      metadata: {
        side,
        baseQty,
        quoteQty,
        price,
        signature,
      },
    });
  }

  /**
   * Log system event
   */
  static logSystemEvent(
    eventType: AuditEventType,
    action: string,
    severity: AuditSeverity = AuditSeverity.INFO,
    metadata?: Record<string, any>
  ): void {
    this.log({
      eventType,
      action,
      severity,
      metadata,
    });
  }

  /**
   * Query audit logs
   */
  static query(options: {
    eventType?: AuditEventType;
    severity?: AuditSeverity;
    userId?: string;
    from?: number;
    to?: number;
    limit?: number;
    success?: boolean;
  }): AuditLogEntry[] {
    try {
      const db = getDatabase();
      const conditions: string[] = [];
      const params: any[] = [];

      if (options.eventType) {
        conditions.push('event_type = ?');
        params.push(options.eventType);
      }

      if (options.severity) {
        conditions.push('severity = ?');
        params.push(options.severity);
      }

      if (options.userId) {
        conditions.push('user_id = ?');
        params.push(options.userId);
      }

      if (options.from) {
        conditions.push('timestamp >= ?');
        params.push(options.from);
      }

      if (options.to) {
        conditions.push('timestamp <= ?');
        params.push(options.to);
      }

      if (options.success !== undefined) {
        conditions.push('success = ?');
        params.push(options.success ? 1 : 0);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const limit = options.limit || 100;
      params.push(limit);

      const query = `
        SELECT * FROM audit_logs
        ${whereClause}
        ORDER BY timestamp DESC
        LIMIT ?
      `;

      const results = db.prepare(query).all(...params) as any[];

      return results.map(row => ({
        timestamp: row.timestamp,
        eventType: row.event_type,
        severity: row.severity,
        userId: row.user_id,
        ipAddress: row.ip_address,
        userAgent: row.user_agent,
        action: row.action,
        resource: row.resource,
        oldValue: row.old_value,
        newValue: row.new_value,
        success: row.success === 1,
        errorMessage: row.error_message,
        metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
      }));
    } catch (error) {
      logger.error({ error, options }, 'Failed to query audit logs');
      return [];
    }
  }

  /**
   * Get audit log statistics
   */
  static getStats(from?: number, to?: number): {
    totalEvents: number;
    eventsByType: Record<string, number>;
    eventsBySeverity: Record<string, number>;
    successRate: number;
  } {
    try {
      const db = getDatabase();
      const conditions: string[] = [];
      const params: any[] = [];

      if (from) {
        conditions.push('timestamp >= ?');
        params.push(from);
      }

      if (to) {
        conditions.push('timestamp <= ?');
        params.push(to);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      // Total events
      const totalResult = db.prepare(`SELECT COUNT(*) as count FROM audit_logs ${whereClause}`).get(...params) as { count: number };
      const totalEvents = totalResult.count;

      // Events by type
      const byType = db.prepare(`
        SELECT event_type, COUNT(*) as count
        FROM audit_logs ${whereClause}
        GROUP BY event_type
      `).all(...params) as { event_type: string; count: number }[];

      const eventsByType: Record<string, number> = {};
      byType.forEach(row => {
        eventsByType[row.event_type] = row.count;
      });

      // Events by severity
      const bySeverity = db.prepare(`
        SELECT severity, COUNT(*) as count
        FROM audit_logs ${whereClause}
        GROUP BY severity
      `).all(...params) as { severity: string; count: number }[];

      const eventsBySeverity: Record<string, number> = {};
      bySeverity.forEach(row => {
        eventsBySeverity[row.severity] = row.count;
      });

      // Success rate
      const successResult = db.prepare(`
        SELECT COUNT(*) as count FROM audit_logs
        ${whereClause}${whereClause ? ' AND' : 'WHERE'} success = 1
      `).get(...params) as { count: number };

      const successRate = totalEvents > 0 ? (successResult.count / totalEvents) * 100 : 0;

      return {
        totalEvents,
        eventsByType,
        eventsBySeverity,
        successRate: parseFloat(successRate.toFixed(2)),
      };
    } catch (error) {
      logger.error({ error }, 'Failed to get audit log stats');
      return {
        totalEvents: 0,
        eventsByType: {},
        eventsBySeverity: {},
        successRate: 0,
      };
    }
  }
}
