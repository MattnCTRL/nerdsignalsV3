/**
 * Error Monitor Service
 * Continuously monitors error logs and reports issues
 */

import { getLogger } from '../lib/logger.js';
import { getDatabase } from '../lib/database.js';

const logger = getLogger('error-monitor');

interface ErrorSummary {
  totalErrors: number;
  totalWarnings: number;
  recentErrors: Array<{
    timestamp: number;
    level: string;
    service?: string;
    message: string;
  }>;
  errorsByService: Record<string, number>;
}

let monitorInterval: NodeJS.Timeout | null = null;
let isRunning = false;

/**
 * Clear old resolved errors from database
 * Removes errors older than the specified age
 */
export function clearOldErrors(maxAgeMs: number = 300000): void {
  try {
    const db = getDatabase();
    const cutoffTime = Date.now() - maxAgeMs;

    // The events table is NOT cleaned here. It is the operational audit
    // trail: STOP_LOSS_EXIT, CIRCUIT_BREAKER_*, SIM_RESET (which anchors the
    // MTM breaker's era), reconciliation halts — all WARN/ERROR severity.
    // A previous version deleted WARN/ERROR events older than 5 minutes,
    // which silently destroyed the record of every stop-loss and breaker
    // trip (the 2026-07-04 stop-loss cascade left zero events). Every reader
    // of events already windows its queries; long-term growth is handled by
    // the database retention policy, not by this monitor.
    const eventsDeleted = { changes: 0 };

    // Clear old errors from errors table
    let errorsDeleted = { changes: 0 };
    try {
      const tableExists = db.prepare(`
        SELECT name FROM sqlite_master
        WHERE type='table' AND name='errors'
      `).get();

      if (tableExists) {
        errorsDeleted = db.prepare(`
          DELETE FROM errors
          WHERE timestamp < ?
        `).run(cutoffTime);
      }
    } catch (err) {
      logger.debug({ err }, 'Could not clear errors from errors table');
    }

    const totalDeleted = eventsDeleted.changes + errorsDeleted.changes;
    if (totalDeleted > 0) {
      logger.info(
        { totalDeleted, eventsDeleted: eventsDeleted.changes, errorsDeleted: errorsDeleted.changes, maxAgeMs },
        'Cleared old resolved errors from database'
      );
    }
  } catch (error) {
    logger.error({ error }, 'Failed to clear old errors');
  }
}

/**
 * Get error summary from logs
 */
export function getErrorSummary(since: number = Date.now() - 10000): ErrorSummary {
  try {
    const db = getDatabase();

    // Get all errors and warnings from events table (only recent ones)
    const eventsErrors = db.prepare(`
      SELECT timestamp, severity as level, service, message
      FROM events
      WHERE severity IN ('ERROR', 'WARN')
        AND timestamp >= ?
      ORDER BY timestamp DESC
      LIMIT 100
    `).all(since) as Array<{
      timestamp: number;
      level: string;
      service?: string;
      message: string;
    }>;

    // Get all errors from errors table (the error-handler writes here)
    let errorsTableErrors: Array<{
      timestamp: number;
      level: string;
      service?: string;
      message: string;
    }> = [];

    try {
      // Check if errors table exists
      const tableExists = db.prepare(`
        SELECT name FROM sqlite_master
        WHERE type='table' AND name='errors'
      `).get();

      if (tableExists) {
        errorsTableErrors = db.prepare(`
          SELECT
            timestamp,
            severity as level,
            service,
            message
          FROM errors
          WHERE severity IN ('ERROR', 'WARNING', 'CRITICAL', 'FATAL')
            AND timestamp >= ?
          ORDER BY timestamp DESC
          LIMIT 100
        `).all(since) as Array<{
          timestamp: number;
          level: string;
          service?: string;
          message: string;
        }>;
      }
    } catch (err) {
      logger.debug({ err }, 'Could not query errors table');
    }

    // Combine and deduplicate errors from both tables
    const allErrors = [...eventsErrors, ...errorsTableErrors];

    // Deduplicate by timestamp + message + service
    const uniqueErrors = Array.from(
      new Map(
        allErrors.map(e => [
          `${e.timestamp}-${e.message}-${e.service || 'unknown'}`,
          e
        ])
      ).values()
    );

    // Sort by timestamp descending
    uniqueErrors.sort((a, b) => b.timestamp - a.timestamp);

    // Normalize level names (ERROR/WARNING/CRITICAL/FATAL all count as errors)
    const normalizedErrors = uniqueErrors.map(e => ({
      ...e,
      level: ['ERROR', 'CRITICAL', 'FATAL'].includes(e.level) ? 'ERROR' :
             e.level === 'WARNING' ? 'WARN' : e.level
    }));

    const totalErrors = normalizedErrors.filter(e => e.level === 'ERROR').length;
    const totalWarnings = normalizedErrors.filter(e => e.level === 'WARN').length;

    // Group by service
    const errorsByService: Record<string, number> = {};
    normalizedErrors.forEach(error => {
      const service = error.service || 'unknown';
      errorsByService[service] = (errorsByService[service] || 0) + 1;
    });

    return {
      totalErrors,
      totalWarnings,
      recentErrors: normalizedErrors.slice(0, 100),
      errorsByService,
    };
  } catch (error) {
    logger.error({ error }, 'Failed to get error summary');
    return {
      totalErrors: 0,
      totalWarnings: 0,
      recentErrors: [],
      errorsByService: {},
    };
  }
}

/**
 * Check for new errors
 */
function checkForErrors(): void {
  try {
    const summary = getErrorSummary();

    if (summary.totalErrors > 0 || summary.totalWarnings > 0) {
      logger.info(
        {
          totalErrors: summary.totalErrors,
          totalWarnings: summary.totalWarnings,
          services: Object.keys(summary.errorsByService),
          errorsByService: summary.errorsByService,
        },
        'Error monitor: Issues detected'
      );

      // Group errors by service for better reporting
      const errorsByService: Record<string, Array<typeof summary.recentErrors[0]>> = {};
      summary.recentErrors.forEach(error => {
        const service = error.service || 'unknown';
        if (!errorsByService[service]) {
          errorsByService[service] = [];
        }
        errorsByService[service].push(error);
      });

      // Log details of recent errors grouped by service
      Object.entries(errorsByService).forEach(([service, errors]) => {
        // Get unique error messages for this service
        const uniqueMessages = Array.from(new Set(errors.map(e => e.message)));

        if (errors.length > 0 && errors[0]?.level === 'ERROR') {
          logger.error(
            {
              service,
              errorCount: errors.length,
              uniqueErrors: uniqueMessages.length,
              recentMessages: uniqueMessages.slice(0, 3),
            },
            `Service ${service} has ${errors.length} error(s)`
          );
        } else {
          logger.warn(
            {
              service,
              warningCount: errors.length,
              uniqueWarnings: uniqueMessages.length,
              recentMessages: uniqueMessages.slice(0, 3),
            },
            `Service ${service} has ${errors.length} warning(s)`
          );
        }
      });
    } else {
      logger.debug('Error monitor: No errors in last 10 seconds');
    }
  } catch (error) {
    logger.error({ error }, 'Error in error monitor');
  }
}

let clearErrorsCounter = 0;

/**
 * Start monitoring errors every 10 seconds
 */
export function startErrorMonitoring(): void {
  if (isRunning) {
    logger.warn('Error monitoring already running');
    return;
  }

  logger.info('Starting error monitoring (10-second intervals)');
  isRunning = true;

  // Check immediately
  checkForErrors();

  // Clear old errors immediately
  clearOldErrors();

  // Then check every 10 seconds
  monitorInterval = setInterval(() => {
    checkForErrors();

    // Clear old resolved errors every 5 minutes (30 checks * 10 seconds = 5 minutes)
    clearErrorsCounter++;
    if (clearErrorsCounter >= 30) {
      clearOldErrors();
      clearErrorsCounter = 0;
    }
  }, 10000);
}

/**
 * Stop monitoring errors
 */
export function stopErrorMonitoring(): void {
  if (!isRunning) {
    return;
  }

  logger.info('Stopping error monitoring');
  isRunning = false;

  if (monitorInterval) {
    clearInterval(monitorInterval);
    monitorInterval = null;
  }
}

/**
 * Check if monitoring is running
 */
export function isMonitoringRunning(): boolean {
  return isRunning;
}
