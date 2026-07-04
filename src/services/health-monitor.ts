/**
 * Health Monitor Service
 * Automatically detects and updates service health status based on activity
 */

import { getDatabase } from '../lib/database.js';
import { getState, updateServiceHealth } from '../lib/state-manager.js';
import { getLogger } from '../lib/logger.js';
import type { ServiceHealth } from '../types/state.js';

const logger = getLogger('health-monitor');

// Service-specific thresholds
const SERVICE_CONFIG = {
  price_ingestor: {
    activityThreshold: 30000, // 30 seconds (should update frequently)
    errorThreshold: 5,
  },
  ema_calculator: {
    activityThreshold: 60000, // 1 minute
    errorThreshold: 5,
  },
  volatility_tracker: {
    activityThreshold: 120000, // 2 minutes
    errorThreshold: 5,
  },
  trading_runner: {
    activityThreshold: 300000, // 5 minutes
    errorThreshold: 3,
  },
  api_server: {
    activityThreshold: 60000, // 1 minute
    errorThreshold: 10,
  },
};

/**
 * Get last activity timestamp for a service
 */
function getLastActivity(service: keyof typeof SERVICE_CONFIG): number | null {
  const state = getState();

  switch (service) {
    case 'price_ingestor':
      // Check last quote timestamp
      try {
        const db = getDatabase();
        const result = db.prepare('SELECT timestamp FROM quotes ORDER BY timestamp DESC LIMIT 1').get() as { timestamp: number } | undefined;
        return result?.timestamp || null;
      } catch (error) {
        logger.error({ error, service }, 'Failed to get last activity');
        return null;
      }

    case 'ema_calculator':
      // Check last EMA timestamp
      try {
        const db = getDatabase();
        const result = db.prepare('SELECT timestamp FROM ema_history ORDER BY timestamp DESC LIMIT 1').get() as { timestamp: number } | undefined;
        return result?.timestamp || null;
      } catch (error) {
        logger.error({ error, service }, 'Failed to get last activity');
        return null;
      }

    case 'volatility_tracker':
      // Check last volatility timestamp
      try {
        const db = getDatabase();
        const result = db.prepare('SELECT timestamp FROM volatility_history ORDER BY timestamp DESC LIMIT 1').get() as { timestamp: number } | undefined;
        return result?.timestamp || null;
      } catch (error) {
        logger.error({ error, service }, 'Failed to get last activity');
        return null;
      }

    case 'trading_runner': {
      // Loop liveness, not last trade: the engine records every algorithm
      // evaluation, and long tradeless stretches are correct behavior
      // (profit/entry gates holding). Fall back to the last execution.
      try {
        const db = getDatabase();
        const row = db
          .prepare('SELECT MAX(timestamp) AS ts FROM algorithm_executions')
          .get() as { ts: number | null };
        if (row?.ts) {
          return Math.max(row.ts, state.last_execution?.timestamp ?? 0);
        }
      } catch {
        // fall through to last execution
      }
      return state.last_execution.timestamp;
    }

    case 'api_server':
      // API server is always considered active if this code is running
      return Date.now();

    default:
      return null;
  }
}

/**
 * Get error/warning counts for a service from recent logs
 */
function getErrorCounts(service: string, lookbackMs: number = 300000): { errors: number; warnings: number } {
  try {
    const db = getDatabase();
    const since = Date.now() - lookbackMs;

    const errors = db.prepare(
      'SELECT COUNT(*) as count FROM events WHERE service = ? AND severity = ? AND timestamp > ?'
    ).get(service, 'ERROR', since) as { count: number };

    const warnings = db.prepare(
      'SELECT COUNT(*) as count FROM events WHERE service = ? AND severity = ? AND timestamp > ?'
    ).get(service, 'WARN', since) as { count: number };

    return {
      errors: errors?.count || 0,
      warnings: warnings?.count || 0,
    };
  } catch (error) {
    logger.error({ error, service }, 'Failed to get error counts');
    return { errors: 0, warnings: 0 };
  }
}

/**
 * Calculate health status for a service
 */
function calculateHealthStatus(service: keyof typeof SERVICE_CONFIG): ServiceHealth {
  const config = SERVICE_CONFIG[service];
  const lastActivity = getLastActivity(service);
  const { errors } = getErrorCounts(service);

  // A deliberately stopped or paused engine is not degraded — inactivity
  // only counts against services that are supposed to be acting.
  if (service === 'trading_runner') {
    const status = getState().status;
    if (status !== 'running') {
      return errors >= config.errorThreshold ? 'unhealthy' : 'healthy';
    }
  }

  // If no activity data, return unknown
  if (lastActivity === null) {
    return 'unknown';
  }

  // Calculate time since last activity
  const timeSinceActivity = Date.now() - lastActivity;

  // Check if service is stale (no recent activity)
  const isStale = timeSinceActivity > config.activityThreshold;

  // Check error threshold
  const hasExcessiveErrors = errors >= config.errorThreshold;

  // Determine health status. Warnings alone never degrade a service —
  // gates and skips log warnings as part of normal operation.
  if (hasExcessiveErrors) {
    return 'unhealthy'; // Too many errors
  } else if (isStale) {
    return 'degraded'; // No recent activity
  } else if (errors > 0) {
    return 'degraded'; // Some errors
  } else {
    return 'healthy'; // All good
  }
}

/**
 * Monitor all services and update their health status
 */
export function monitorServiceHealth(): void {
  try {
    const services = Object.keys(SERVICE_CONFIG) as Array<keyof typeof SERVICE_CONFIG>;

    for (const service of services) {
      const currentHealth = getState().health[service];
      const calculatedHealth = calculateHealthStatus(service);

      // Only update if status changed
      if (currentHealth !== calculatedHealth) {
        logger.info(
          { service, oldStatus: currentHealth, newStatus: calculatedHealth },
          'Service health status changed'
        );
        updateServiceHealth(service, calculatedHealth);
      }
    }
  } catch (error) {
    logger.error({ error }, 'Failed to monitor service health');
  }
}

/**
 * Start health monitoring (runs periodically)
 */
export function startHealthMonitor(intervalMs: number = 10000): NodeJS.Timeout {
  logger.info({ intervalMs }, 'Starting health monitor');

  // Run immediately
  monitorServiceHealth();

  // Then run periodically
  return setInterval(() => {
    monitorServiceHealth();
  }, intervalMs);
}

/**
 * Stop health monitoring
 */
export function stopHealthMonitor(interval: NodeJS.Timeout): void {
  logger.info('Stopping health monitor');
  clearInterval(interval);
}
