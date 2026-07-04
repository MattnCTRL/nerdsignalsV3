/**
 * Supervisor Controller
 *
 * High-level controller that manages the health monitor system lifecycle.
 * This stays running while the health monitor can restart independently,
 * ensuring continuous monitoring oversight even during health monitor restarts.
 *
 * Key Features:
 * - Keeps the main controller process alive
 * - Manages health monitor lifecycle (start, stop, restart)
 * - Monitors health monitor health itself
 * - Automatic health monitor restart on failure
 * - Graceful shutdown coordination
 */

import { getLogger } from '../lib/logger.js';
import { createErrorHandler, ErrorCategory, ErrorSeverity } from '../lib/error-handler.js';
import { startHealthMonitor, stopHealthMonitor } from './health-monitor.js';
import { getState } from '../lib/state-manager.js';

const logger = getLogger('supervisor-controller');
const errorHandler = createErrorHandler('supervisor-controller');

interface SupervisorConfig {
  /** How often to check health monitor status (ms) */
  checkInterval: number;
  /** How long health monitor can be inactive before restart (ms) */
  inactivityThreshold: number;
  /** Max consecutive restart attempts before giving up */
  maxRestartAttempts: number;
  /** Cooldown period between restarts (ms) */
  restartCooldown: number;
}

interface HealthMonitorStatus {
  isRunning: boolean;
  lastCheck: number;
  lastSuccessfulCheck: number;
  consecutiveFailures: number;
  restartCount: number;
  lastRestartTime: number | null;
}

class SupervisorController {
  private config: SupervisorConfig;
  private healthMonitorStatus: HealthMonitorStatus;
  private monitorInterval: NodeJS.Timeout | null = null;
  private healthMonitorInterval: NodeJS.Timeout | null = null;
  private isShuttingDown = false;

  constructor(config?: Partial<SupervisorConfig>) {
    this.config = {
      checkInterval: 30000, // Check every 30 seconds
      inactivityThreshold: 60000, // 60 seconds without activity = problem
      maxRestartAttempts: 5,
      restartCooldown: 30000, // Wait 30 seconds between restarts
      ...config,
    };

    this.healthMonitorStatus = {
      isRunning: false,
      lastCheck: Date.now(),
      lastSuccessfulCheck: Date.now(),
      consecutiveFailures: 0,
      restartCount: 0,
      lastRestartTime: null,
    };
  }

  /**
   * Start the supervisor controller
   */
  async start(): Promise<void> {
    logger.info('[SupervisorController] Starting supervisor controller');

    try {
      // Start the health monitor
      await this.startHealthMonitor();

      // Start monitoring the health monitor itself
      this.startMonitoring();

      logger.info('[SupervisorController] Supervisor controller started successfully');
    } catch (error) {
      const err = error as Error;
      errorHandler.handle(err, ErrorCategory.SERVICE_START, ErrorSeverity.ERROR, {
        service: 'supervisor-controller',
        operation: 'start',
      });
      throw error;
    }
  }

  /**
   * Start the health monitor service
   */
  private async startHealthMonitor(): Promise<void> {
    if (this.healthMonitorStatus.isRunning) {
      logger.warn('[SupervisorController] Health monitor already running');
      return;
    }

    try {
      logger.info('[SupervisorController] Starting health monitor...');

      // Start health monitor with 10-second interval
      this.healthMonitorInterval = startHealthMonitor(10000);

      this.healthMonitorStatus.isRunning = true;
      this.healthMonitorStatus.lastCheck = Date.now();
      this.healthMonitorStatus.lastSuccessfulCheck = Date.now();
      this.healthMonitorStatus.consecutiveFailures = 0;

      logger.info('[SupervisorController] Health monitor started successfully');
    } catch (error) {
      const err = error as Error;
      errorHandler.handle(err, ErrorCategory.SERVICE_START, ErrorSeverity.ERROR, {
        service: 'supervisor-controller',
        operation: 'startHealthMonitor',
      });

      this.healthMonitorStatus.isRunning = false;
      throw error;
    }
  }

  /**
   * Stop the health monitor service
   */
  private stopHealthMonitorService(): void {
    if (!this.healthMonitorStatus.isRunning) {
      return;
    }

    try {
      logger.info('[SupervisorController] Stopping health monitor...');

      if (this.healthMonitorInterval) {
        stopHealthMonitor(this.healthMonitorInterval);
        this.healthMonitorInterval = null;
      }

      this.healthMonitorStatus.isRunning = false;
      logger.info('[SupervisorController] Health monitor stopped');
    } catch (error) {
      const err = error as Error;
      errorHandler.handle(err, ErrorCategory.SERVICE_STOP, ErrorSeverity.ERROR, {
        service: 'supervisor-controller',
        operation: 'stopHealthMonitor',
      });
    }
  }

  /**
   * Restart the health monitor service
   */
  private async restartHealthMonitor(reason: string): Promise<void> {
    const now = Date.now();

    // Check if we're in cooldown period
    if (this.healthMonitorStatus.lastRestartTime) {
      const timeSinceLastRestart = now - this.healthMonitorStatus.lastRestartTime;
      if (timeSinceLastRestart < this.config.restartCooldown) {
        logger.warn(
          `[SupervisorController] Health monitor restart requested but in cooldown (${timeSinceLastRestart}ms since last restart)`
        );
        return;
      }
    }

    // Check if we've exceeded max restart attempts
    if (this.healthMonitorStatus.restartCount >= this.config.maxRestartAttempts) {
      const err = new Error(
        `Health monitor restart limit exceeded (${this.config.maxRestartAttempts} attempts)`
      );
      errorHandler.handle(err, ErrorCategory.SERVICE_CRASH, ErrorSeverity.ERROR, {
        service: 'supervisor-controller',
        operation: 'restartHealthMonitor',
        restartCount: this.healthMonitorStatus.restartCount,
        data: { reason },
      });

      logger.error('[SupervisorController] Health monitor restart limit exceeded, giving up');
      return;
    }

    logger.warn(`[SupervisorController] Restarting health monitor (reason: ${reason})`);

    try {
      // Stop current instance
      this.stopHealthMonitorService();

      // Wait a moment before restarting
      await new Promise((resolve) => setTimeout(resolve, 2000));

      // Start new instance
      await this.startHealthMonitor();

      this.healthMonitorStatus.restartCount++;
      this.healthMonitorStatus.lastRestartTime = now;

      logger.info(
        `[SupervisorController] Health monitor restarted successfully (attempt ${this.healthMonitorStatus.restartCount}/${this.config.maxRestartAttempts})`
      );
    } catch (error) {
      const err = error as Error;
      errorHandler.handle(err, ErrorCategory.SERVICE_CRASH, ErrorSeverity.ERROR, {
        service: 'supervisor-controller',
        operation: 'restartHealthMonitor',
        data: { reason },
      });
    }
  }

  /**
   * Start monitoring the health monitor
   */
  private startMonitoring(): void {
    if (this.monitorInterval) {
      logger.warn('[SupervisorController] Monitoring already active');
      return;
    }

    logger.info(
      `[SupervisorController] Starting health monitor oversight (check interval: ${this.config.checkInterval}ms)`
    );

    this.monitorInterval = setInterval(() => {
      this.checkHealthMonitor();
    }, this.config.checkInterval);
  }

  /**
   * Check if health monitor is functioning properly
   */
  private checkHealthMonitor(): void {
    if (this.isShuttingDown) {
      return;
    }

    const now = Date.now();
    this.healthMonitorStatus.lastCheck = now;

    try {
      // Get current system state to verify health monitor is updating it
      const state = getState();

      // Check if health data exists and is recent
      if (state.health && state.updated_at) {
        const age = now - state.updated_at;
        const hasRecentUpdate = age < this.config.inactivityThreshold;

        if (hasRecentUpdate) {
          this.healthMonitorStatus.lastSuccessfulCheck = now;
          this.healthMonitorStatus.consecutiveFailures = 0;

          // Reset restart count if health monitor has been stable
          if (this.healthMonitorStatus.restartCount > 0) {
            const timeSinceRestart = this.healthMonitorStatus.lastRestartTime
              ? now - this.healthMonitorStatus.lastRestartTime
              : Infinity;

            // Reset counter after 5 minutes of stable operation
            if (timeSinceRestart > 300000) {
              logger.info('[SupervisorController] Health monitor stable, resetting restart counter');
              this.healthMonitorStatus.restartCount = 0;
            }
          }

          return;
        }
      }

      // Health monitor appears to be stale or not updating
      this.healthMonitorStatus.consecutiveFailures++;

      const timeSinceSuccess = now - this.healthMonitorStatus.lastSuccessfulCheck;
      logger.warn(
        `[SupervisorController] Health monitor appears inactive (${timeSinceSuccess}ms since last update, ${this.healthMonitorStatus.consecutiveFailures} consecutive failures)`
      );

      // Restart after 3 consecutive failures
      if (this.healthMonitorStatus.consecutiveFailures >= 3) {
        this.restartHealthMonitor('Multiple consecutive failures detected');
      }

    } catch (error) {
      const err = error as Error;
      errorHandler.handle(err, ErrorCategory.SERVICE_HEALTH, ErrorSeverity.ERROR, {
        service: 'supervisor-controller',
        operation: 'checkHealthMonitor',
      });

      this.healthMonitorStatus.consecutiveFailures++;
    }
  }

  /**
   * Stop the supervisor controller
   */
  async stop(): Promise<void> {
    logger.info('[SupervisorController] Stopping supervisor controller');
    this.isShuttingDown = true;

    try {
      // Stop monitoring
      if (this.monitorInterval) {
        clearInterval(this.monitorInterval);
        this.monitorInterval = null;
      }

      // Stop health monitor
      this.stopHealthMonitorService();

      logger.info('[SupervisorController] Supervisor controller stopped');
    } catch (error) {
      const err = error as Error;
      errorHandler.handle(err, ErrorCategory.SERVICE_STOP, ErrorSeverity.ERROR, {
        service: 'supervisor-controller',
        operation: 'stop',
      });
    }
  }

  /**
   * Get current status
   */
  getStatus() {
    return {
      supervisor: {
        isRunning: this.monitorInterval !== null,
        isShuttingDown: this.isShuttingDown,
      },
      healthMonitor: {
        ...this.healthMonitorStatus,
        timeSinceLastCheck: Date.now() - this.healthMonitorStatus.lastCheck,
        timeSinceLastSuccess: Date.now() - this.healthMonitorStatus.lastSuccessfulCheck,
      },
      config: this.config,
    };
  }
}

// Singleton instance
let supervisorInstance: SupervisorController | null = null;

/**
 * Start the supervisor controller
 */
export async function startSupervisor(config?: Partial<SupervisorConfig>): Promise<void> {
  if (supervisorInstance) {
    logger.warn('[SupervisorController] Supervisor already running');
    return;
  }

  supervisorInstance = new SupervisorController(config);
  await supervisorInstance.start();
}

/**
 * Stop the supervisor controller
 */
export async function stopSupervisor(): Promise<void> {
  if (!supervisorInstance) {
    return;
  }

  await supervisorInstance.stop();
  supervisorInstance = null;
}

/**
 * Get supervisor status
 */
export function getSupervisorStatus() {
  if (!supervisorInstance) {
    return {
      supervisor: {
        isRunning: false,
        isShuttingDown: false,
      },
      healthMonitor: null,
    };
  }

  return supervisorInstance.getStatus();
}

/**
 * Force restart of health monitor (manual trigger)
 */
export async function restartHealthMonitorManually(): Promise<void> {
  if (!supervisorInstance) {
    throw new Error('Supervisor not running');
  }

  // Access private method through reflection (for emergency use)
  await (supervisorInstance as any).restartHealthMonitor('Manual restart requested');
}
