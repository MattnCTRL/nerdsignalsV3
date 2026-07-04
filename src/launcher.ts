#!/usr/bin/env node
/**
 * NerdSignals V3 - Unified Service Launcher
 *
 * Single launcher that orchestrates all services with comprehensive
 * health monitoring, logging, and error handling.
 */

import 'dotenv/config';
import { spawn, ChildProcess } from 'child_process';
import { createRequire } from 'module';
import { createLogger } from './lib/logger.js';
import { createErrorHandler, setupGlobalErrorHandlers, ErrorCategory, ErrorSeverity } from './lib/error-handler.js';
import { createOperationLogger, OperationType } from './lib/operation-logger.js';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const __filename = fileURLToPath(import.meta.url);

// Absolute URL of tsx's ESM loader. Services are spawned as a single node
// process (`node --import <loader> <script>`) so the tracked pid IS the
// service. Spawning through the npx/tsx CLIs instead puts the real service
// two processes below the tracked child: the launcher then watches a wrapper,
// health checks report live services as dead, and restarts spawn duplicates.
const TSX_LOADER_URL = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

/**
 * Spawn a service script as a directly-tracked child process.
 */
export function spawnServiceProcess(
  scriptPath: string,
  env: NodeJS.ProcessEnv = process.env
): ChildProcess {
  return spawn(process.execPath, ['--import', TSX_LOADER_URL, scriptPath], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env,
    detached: false
  });
}

const logger = createLogger({ service: 'launcher' });
const errorHandler = createErrorHandler('launcher');
const opLogger = createOperationLogger('launcher');

// Setup global error handlers
setupGlobalErrorHandlers('launcher');

interface ServiceConfig {
  name: string;
  script: string;
  enabled: boolean;
  critical: boolean; // If true, launcher exits if this service fails
  restartOnFail: boolean;
  maxRestarts: number;
  restartDelay: number; // ms
  healthCheckInterval?: number; // ms
  startupDelay?: number; // ms to wait before starting next service
}

interface ServiceState {
  process: ChildProcess | null;
  restartCount: number;
  recentExits: number[]; // timestamps of recent unexpected exits, newest last
  lastStart: number;
  lastRestart: number;
  status: 'starting' | 'running' | 'stopped' | 'failed' | 'restarting';
  pid?: number;
  healthy: boolean; // result of the most recent liveness probe
  stopRequested: boolean; // launcher-initiated stop in progress
  lastExit?: { code: number | null; signal: string | null; at: number };
  errors: Array<{ timestamp: number; message: string }>;
}

// ─── Pure health / restart decision helpers ─────────────────────────────────
// Kept side-effect free so the launcher's decision logic is unit-testable.

/** A service exiting this many times within the window is crash-looping. */
export const CRASH_LOOP_MAX_EXITS = 5;
export const CRASH_LOOP_WINDOW_MS = 60_000;

/**
 * Liveness of a tracked child process handle. This is the single source of
 * truth used by both per-service health checks and the status summary.
 */
export function isProcessAlive(
  proc: Pick<ChildProcess, 'pid' | 'killed' | 'exitCode' | 'signalCode'> | null
): boolean {
  return (
    proc !== null &&
    proc.pid !== undefined &&
    !proc.killed &&
    proc.exitCode === null &&
    proc.signalCode === null
  );
}

export type HealthTransition = 'still-up' | 'went-down' | 'still-down' | 'came-up';

/**
 * Classify a health-check result against the previous one so state changes
 * are logged once instead of on every interval.
 */
export function healthTransition(wasUp: boolean, isUp: boolean): HealthTransition {
  if (wasUp) {
    return isUp ? 'still-up' : 'went-down';
  }
  return isUp ? 'came-up' : 'still-down';
}

export interface RestartPolicy {
  restartOnFail: boolean;
  maxRestarts: number;
}

export interface RestartHistory {
  restartCount: number;
  recentExits: number[];
}

export type RestartDecision =
  | { action: 'restart' }
  | { action: 'fail'; reason: 'restart-disabled' | 'crash-loop' | 'max-restarts' };

/**
 * Record an unexpected exit, pruning entries outside the crash-loop window.
 */
export function recordExit(recentExits: number[], now: number): number[] {
  const cutoff = now - CRASH_LOOP_WINDOW_MS;
  return [...recentExits.filter(t => t > cutoff), now];
}

/**
 * Decide whether a service that just exited unexpectedly should be restarted
 * or latched as failed (crash loop / restart budget exhausted).
 */
export function shouldRestart(
  history: RestartHistory,
  policy: RestartPolicy,
  now: number
): RestartDecision {
  if (!policy.restartOnFail) {
    return { action: 'fail', reason: 'restart-disabled' };
  }

  const cutoff = now - CRASH_LOOP_WINDOW_MS;
  const exitsInWindow = history.recentExits.filter(t => t > cutoff).length;
  if (exitsInWindow >= CRASH_LOOP_MAX_EXITS) {
    return { action: 'fail', reason: 'crash-loop' };
  }

  if (history.restartCount >= policy.maxRestarts) {
    return { action: 'fail', reason: 'max-restarts' };
  }

  return { action: 'restart' };
}

export interface HealthSummary {
  running: number;
  total: number;
  allHealthy: boolean;
  downServices: string[];
  message: string;
}

/**
 * Build the periodic status summary from per-service liveness results.
 */
export function summarizeHealth(entries: Array<{ name: string; up: boolean }>): HealthSummary {
  const downServices = entries.filter(e => !e.up).map(e => e.name);
  const running = entries.length - downServices.length;
  const allHealthy = downServices.length === 0;
  const message = allHealthy
    ? `All services healthy: ${running}/${entries.length} running`
    : `Services degraded: ${running}/${entries.length} running (down: ${downServices.join(', ')})`;

  return { running, total: entries.length, allHealthy, downServices, message };
}

const SERVICES: ServiceConfig[] = [
  {
    name: 'wallet-balance-tracker',
    script: 'src/services/wallet-balance-tracker.ts',
    enabled: true,
    critical: false,
    restartOnFail: true,
    maxRestarts: 10,
    restartDelay: 5000,
    healthCheckInterval: 30000,
    startupDelay: 1000
  },
  {
    name: 'price-ingestor',
    script: 'src/services/price-ingestor.ts',
    enabled: true,
    critical: true,
    restartOnFail: true,
    maxRestarts: 10,
    restartDelay: 5000,
    healthCheckInterval: 30000,
    startupDelay: 2000
  },
  {
    name: 'enhanced-price-logger',
    script: 'src/services/enhanced-price-logger-service.ts',
    enabled: true, // Provides fallback pricing via CoinGecko and Binance
    critical: false, // Not critical while price-ingestor is the primary source
    restartOnFail: true,
    maxRestarts: 10,
    restartDelay: 5000,
    healthCheckInterval: 30000,
    startupDelay: 2000
  },
  {
    name: 'price-analyzer',
    script: 'src/services/price-analyzer-service.ts',
    enabled: true, // Analyzes pricing data from the enhanced price logger
    critical: false,
    restartOnFail: true,
    maxRestarts: 10,
    restartDelay: 5000,
    healthCheckInterval: 30000,
    startupDelay: 3000
  },
  {
    name: 'ema-calculator',
    script: 'src/services/ema-calculator.ts',
    enabled: true,
    critical: false,
    restartOnFail: true,
    maxRestarts: 10,
    restartDelay: 5000,
    healthCheckInterval: 30000,
    startupDelay: 3000
  },
  {
    name: 'volatility-tracker',
    script: 'src/services/volatility-tracker.ts',
    enabled: true,
    critical: false,
    restartOnFail: true,
    maxRestarts: 10,
    restartDelay: 5000,
    healthCheckInterval: 30000,
    startupDelay: 3000
  },
  {
    name: 'rsi-calculator',
    script: 'src/services/rsi-calculator.ts',
    enabled: true,
    critical: false,
    restartOnFail: true,
    maxRestarts: 10,
    restartDelay: 5000,
    healthCheckInterval: 30000,
    startupDelay: 3000
  },
  // NOTE: trading-runner is intentionally NOT spawned here. The single
  // TradingRunnerService engine lives inside api-server. Spawning it here as
  // well created the historical
  // dual-engine bug where two engines traded the same wallet concurrently.
  {
    name: 'api-server',
    script: 'src/api/server.ts',
    enabled: true,
    critical: true,
    restartOnFail: true,
    maxRestarts: 10,
    restartDelay: 5000,
    healthCheckInterval: 30000,
    startupDelay: 2000
  }
];

class ServiceLauncher {
  private services: Map<string, ServiceState>;
  private healthCheckIntervals: Map<string, NodeJS.Timeout>;
  private isShuttingDown: boolean;
  private shutdownInProgress: boolean = false;

  constructor() {
    this.services = new Map();
    this.healthCheckIntervals = new Map();
    this.isShuttingDown = false;

    // Initialize service states
    for (const config of SERVICES) {
      this.services.set(config.name, {
        process: null,
        restartCount: 0,
        recentExits: [],
        lastStart: 0,
        lastRestart: 0,
        status: 'stopped',
        healthy: false,
        stopRequested: false,
        errors: []
      });
    }
  }

  /**
   * Start all enabled services
   */
  async startAll(): Promise<void> {
    const opId = opLogger.start(OperationType.SERVICE_START, {
      totalServices: SERVICES.filter(s => s.enabled).length
    });

    try {
      logger.info('NerdSignals V3 - Starting All Services');

      for (const config of SERVICES) {
        if (!config.enabled) {
          logger.info(`Skipping disabled service: ${config.name}`);
          continue;
        }

        try {
          await this.startService(config);

          // Wait for startup delay before starting next service
          if (config.startupDelay) {
            logger.debug(`Waiting ${config.startupDelay}ms before starting next service...`);
            await this.sleep(config.startupDelay);
          }
        } catch (error) {
          errorHandler.handle(
            error as Error,
            ErrorCategory.SERVICE_START,
            config.critical ? ErrorSeverity.CRITICAL : ErrorSeverity.ERROR,
            { service: config.name, critical: config.critical }
          );

          if (config.critical) {
            throw new Error(`Critical service ${config.name} failed to start`);
          }
        }
      }

      logger.info('All services started successfully');

      opLogger.success(opId, {
        runningServices: Array.from(this.services.values()).filter(s => s.status === 'running').length
      });

      // Setup health checks
      this.setupHealthChecks();

      // Log service status every 60 seconds
      this.startStatusLogger();

    } catch (error) {
      opLogger.failure(opId, error);
      throw error;
    }
  }

  /**
   * Start a single service
   */
  private async startService(config: ServiceConfig): Promise<void> {
    const state = this.services.get(config.name);
    if (!state) {
      throw new Error(`Service state not found: ${config.name}`);
    }

    // Never spawn a second copy of a service that is still alive.
    if (isProcessAlive(state.process)) {
      logger.warn({
        service: config.name,
        pid: state.process?.pid
      }, `Service ${config.name} is already running; skipping duplicate start`);
      return;
    }

    const opId = opLogger.start(OperationType.SERVICE_START, {
      service: config.name,
      script: config.script
    });

    try {
      logger.info(`Starting service: ${config.name}`);
      state.status = 'starting';
      state.stopRequested = false;
      state.lastStart = Date.now();

      // Resolve script path
      const scriptPath = path.resolve(process.cwd(), config.script);
      logger.debug({ scriptPath }, `Resolved script path for ${config.name}`);

      // Spawn the service as a single directly-tracked process.
      // Use 'inherit' for stdio to let services output directly to console.
      const serviceProcess = spawnServiceProcess(scriptPath, {
        ...process.env,
        SERVICE_NAME: config.name,
        LAUNCHED_BY: 'unified-launcher'
      });

      state.process = serviceProcess;
      state.pid = serviceProcess.pid;

      logger.info({
        service: config.name,
        pid: serviceProcess.pid
      }, `Service ${config.name} started with PID ${serviceProcess.pid}`);

      // Handle process exit
      serviceProcess.on('exit', (code: number | null, signal: string | null) => {
        this.handleServiceExit(config, state, code, signal);
      });

      // Handle process error
      serviceProcess.on('error', (error: Error) => {
        logger.error({ service: config.name, error }, `Service ${config.name} encountered an error`);
        errorHandler.handle(
          error,
          ErrorCategory.SERVICE_START,
          ErrorSeverity.ERROR,
          { service: config.name }
        );
      });

      // Give the service a moment to start
      await this.sleep(1000);

      // Check if process is still running
      if (!isProcessAlive(serviceProcess)) {
        throw new Error(`Service ${config.name} exited immediately after start`);
      }

      state.status = 'running';
      state.healthy = true;
      opLogger.success(opId, { pid: serviceProcess.pid });

    } catch (error) {
      state.status = 'failed';
      opLogger.failure(opId, error);
      throw error;
    }
  }

  /**
   * Handle service exit
   */
  private handleServiceExit(
    config: ServiceConfig,
    state: ServiceState,
    code: number | null,
    signal: string | null
  ): void {
    const now = Date.now();
    const opId = opLogger.start(OperationType.SERVICE_STOP, {
      service: config.name,
      exitCode: code,
      signal: signal
    });

    state.process = null;
    state.pid = undefined;
    state.healthy = false;
    state.lastExit = { code, signal, at: now };

    // Exits the launcher itself initiated (shutdown or an explicit stop) are
    // expected: record the stop and skip error handling and restarts.
    if (this.isShuttingDown || state.stopRequested) {
      const reason = this.isShuttingDown ? 'graceful-shutdown' : 'stop-requested';
      state.stopRequested = false;
      state.status = 'stopped';
      logger.info({
        service: config.name,
        exitCode: code,
        signal: signal
      }, `Service ${config.name} stopped by launcher`);
      opLogger.success(opId, { reason });
      return;
    }

    logger.warn({
      service: config.name,
      exitCode: code,
      signal: signal,
      restartCount: state.restartCount
    }, `Service ${config.name} exited (code: ${code}, signal: ${signal})`);

    state.recentExits = recordExit(state.recentExits, now);
    const decision = shouldRestart(
      { restartCount: state.restartCount, recentExits: state.recentExits },
      { restartOnFail: config.restartOnFail, maxRestarts: config.maxRestarts },
      now
    );

    if (decision.action === 'restart') {
      state.status = 'restarting';
      state.restartCount++;
      state.lastRestart = now;

      logger.info({
        service: config.name,
        restartCount: state.restartCount,
        maxRestarts: config.maxRestarts,
        delay: config.restartDelay
      }, `Restarting service ${config.name} in ${config.restartDelay}ms (attempt ${state.restartCount}/${config.maxRestarts})`);

      setTimeout(() => {
        // The stack may have changed while the restart was pending.
        if (this.isShuttingDown || isProcessAlive(state.process)) {
          return;
        }

        this.startService(config).catch(error => {
          errorHandler.handle(
            error as Error,
            ErrorCategory.SERVICE_START,
            config.critical ? ErrorSeverity.CRITICAL : ErrorSeverity.ERROR,
            { service: config.name, restartAttempt: state.restartCount }
          );

          if (config.critical) {
            logger.fatal(`Critical service ${config.name} failed to restart. Shutting down...`);
            this.shutdown();
          }
        });
      }, config.restartDelay);

      opLogger.success(opId, { action: 'restart-scheduled' });
      return;
    }

    // Latch the service as failed and stop restarting it; the rest of the
    // stack keeps running (unless the service is critical, below).
    state.status = 'failed';

    const reasonText =
      decision.reason === 'crash-loop'
        ? `exited ${CRASH_LOOP_MAX_EXITS} times within ${CRASH_LOOP_WINDOW_MS / 1000}s`
        : decision.reason === 'max-restarts'
          ? `exceeded max restarts (${config.maxRestarts})`
          : 'restart on failure is disabled';
    const errorMsg =
      `Service ${config.name} marked failed (${reasonText}); ` +
      `last exit code: ${code}, signal: ${signal}; not restarting`;

    logger.error({
      service: config.name,
      reason: decision.reason,
      exitCode: code,
      signal: signal,
      restartCount: state.restartCount
    }, errorMsg);

    errorHandler.handle(
      new Error(errorMsg),
      ErrorCategory.SERVICE_CRASH,
      config.critical ? ErrorSeverity.CRITICAL : ErrorSeverity.ERROR,
      { service: config.name, restartCount: state.restartCount, data: { reason: decision.reason } }
    );

    opLogger.failure(opId, new Error(errorMsg));

    if (config.critical) {
      logger.fatal(`Critical service ${config.name} failed permanently. Shutting down...`);
      this.shutdown();
    }
  }

  /**
   * Setup health checks for all services
   */
  private setupHealthChecks(): void {
    for (const config of SERVICES) {
      if (!config.enabled || !config.healthCheckInterval) {
        continue;
      }

      const interval = setInterval(() => {
        this.checkServiceHealth(config);
      }, config.healthCheckInterval);

      this.healthCheckIntervals.set(config.name, interval);
    }

    logger.info('Health checks configured for all services');
  }

  /**
   * Liveness probe for a service. Single source of truth shared by the
   * per-service health checks and the periodic status summary.
   */
  private isServiceUp(state: ServiceState): boolean {
    if (!isProcessAlive(state.process)) {
      return false;
    }

    try {
      // Signal 0 checks that the process exists without killing it.
      return state.process!.kill(0);
    } catch {
      return false;
    }
  }

  /**
   * Check health of a single service. Only state transitions are logged at
   * warn/info; repeat results between transitions stay at debug so a down
   * service does not flood the logs on every interval.
   */
  private checkServiceHealth(config: ServiceConfig): void {
    if (this.isShuttingDown) return;

    const state = this.services.get(config.name);
    if (!state) return;

    const up = this.isServiceUp(state);
    const transition = healthTransition(state.healthy, up);
    state.healthy = up;

    switch (transition) {
      case 'went-down': {
        // A Ctrl+C in the launcher terminal delivers SIGINT to the whole
        // process group: the children die before the launcher's own signal
        // handler runs, so a queued health sweep can observe them first.
        // A signal-terminated child is an external stop, not a malfunction.
        const signal = state.process?.signalCode;
        if (signal === 'SIGINT' || signal === 'SIGTERM') {
          logger.info(
            { service: config.name, signal },
            `Service ${config.name} terminated by ${signal}`
          );
          break;
        }

        // Exit handling normally observes the exit first and updates the
        // status; reaching this branch with status still 'running' means the
        // launcher lost track of the service without an exit event.
        if (state.status === 'running') {
          const opId = opLogger.start(OperationType.SERVICE_HEALTH_CHECK, {
            service: config.name
          });
          opLogger.failure(opId, new Error('Service not running'));

          errorHandler.handle(
            new Error(`Service ${config.name} stopped unexpectedly`),
            ErrorCategory.SERVICE_HEALTH,
            ErrorSeverity.WARNING,
            { service: config.name, status: state.status }
          );
        } else {
          logger.debug({
            service: config.name,
            status: state.status
          }, `Health check: service ${config.name} is down (${state.status})`);
        }
        break;
      }

      case 'still-down':
        logger.debug({
          service: config.name,
          status: state.status
        }, `Health check: service ${config.name} is still down (${state.status})`);
        break;

      case 'came-up':
        logger.info({
          service: config.name,
          pid: state.pid
        }, `Health check: service ${config.name} is running again`);
        break;

      case 'still-up':
        logger.debug({
          service: config.name,
          pid: state.pid,
          uptime: Date.now() - state.lastStart
        }, `Health check passed for ${config.name}`);
        break;
    }
  }

  /**
   * Start periodic status logging
   */
  private startStatusLogger(): void {
    setInterval(() => {
      this.logStatus();
    }, 60000); // Every 60 seconds

    // Log immediately
    this.logStatus();
  }

  /**
   * Log current status of all services. Derived from the same liveness probe
   * as the per-service health checks (never from the stale status field), so
   * the summary cannot claim services are running while health checks fail.
   */
  private logStatus(): void {
    const entries = SERVICES.filter(s => s.enabled).map(config => {
      const state = this.services.get(config.name);
      return { name: config.name, up: state ? this.isServiceUp(state) : false };
    });

    const summary = summarizeHealth(entries);

    if (summary.allHealthy) {
      logger.info(summary.message);
    } else {
      logger.warn({ downServices: summary.downServices }, summary.message);
    }
  }

  /**
   * Stop a specific service
   */
  private stopService(config: ServiceConfig): Promise<void> {
    return new Promise((resolve) => {
      const state = this.services.get(config.name);
      if (!state || !isProcessAlive(state.process)) {
        logger.info({ service: config.name }, `Service ${config.name} is not running`);
        resolve();
        return;
      }

      logger.info({ service: config.name }, `Stopping service ${config.name}...`);

      const process = state.process!;

      // Mark the exit as launcher-initiated so exit handling records a clean
      // stop instead of treating it as a crash and scheduling a restart.
      state.stopRequested = true;

      // Set a timeout to force kill if graceful shutdown fails
      const forceKillTimeout = setTimeout(() => {
        logger.warn({ service: config.name }, `Force killing service ${config.name}`);
        process.kill('SIGKILL');
      }, 10000);

      process.once('exit', () => {
        clearTimeout(forceKillTimeout);
        logger.info({ service: config.name }, `Service ${config.name} stopped`);
        resolve();
      });

      // Try graceful shutdown first
      process.kill('SIGTERM');
    });
  }

  /**
   * Synchronously flag the shutdown and stop health sweeps. Called first
   * from signal handlers so events already in flight (child exits from a
   * process-group SIGINT, queued health intervals) are classified as part
   * of the shutdown instead of as failures.
   */
  markShutdown(): void {
    this.isShuttingDown = true;
    for (const interval of this.healthCheckIntervals.values()) {
      clearInterval(interval);
    }
    this.healthCheckIntervals.clear();
  }

  /**
   * Shutdown all services gracefully
   */
  async shutdown(): Promise<void> {
    if (this.shutdownInProgress) {
      logger.info('Shutdown already in progress...');
      return;
    }

    this.shutdownInProgress = true;
    this.markShutdown();

    logger.info('Shutting down all services...');

    // Stop services in reverse order
    const servicesReversed = [...SERVICES].reverse();

    for (const config of servicesReversed) {
      if (!config.enabled) continue;

      try {
        await this.stopService(config);
      } catch (error) {
        logger.error({ service: config.name, error }, `Error stopping service ${config.name}`);
      }
    }

    logger.info('All services stopped');

    // Exit after a brief delay
    setTimeout(() => {
      process.exit(0);
    }, 1000);
  }

  /**
   * Restart a specific service
   */
  async restartService(serviceName: string): Promise<void> {
    const config = SERVICES.find(s => s.name === serviceName);
    if (!config) {
      throw new Error(`Service not found: ${serviceName}`);
    }

    logger.info(`Restarting service: ${serviceName}`);

    await this.stopService(config);
    await this.sleep(2000);
    await this.startService(config);
  }

  /**
   * Get status of all services
   */
  getStatus(): Record<string, any> {
    const status: Record<string, any> = {};

    for (const config of SERVICES) {
      const state = this.services.get(config.name);
      if (state) {
        status[config.name] = {
          status: state.status,
          pid: state.pid,
          healthy: state.healthy,
          restartCount: state.restartCount,
          uptime: state.lastStart > 0 ? Date.now() - state.lastStart : 0,
          lastExit: state.lastExit,
          recentErrors: state.errors.slice(-10)
        };
      }
    }

    return status;
  }

  /**
   * Sleep utility
   */
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Main execution
async function main() {
  try {
    logger.info('NerdSignals V3 - Unified Launcher v1.0.0');
    logger.info(`Starting at ${new Date().toISOString()}`);
    logger.info(`Process ID: ${process.pid}`);
    logger.info(`Working Directory: ${process.cwd()}`);

    const launcher = new ServiceLauncher();

    // Handle shutdown signals. Mark the shutdown synchronously so any
    // already-queued health sweep or exit event is treated as part of the
    // shutdown rather than as services failing.
    process.on('SIGTERM', () => {
      launcher.markShutdown();
      logger.info('Received SIGTERM signal');
      launcher.shutdown();
    });

    process.on('SIGINT', () => {
      launcher.markShutdown();
      logger.info('Received SIGINT signal (Ctrl+C)');
      launcher.shutdown();
    });

    // Start all services
    await launcher.startAll();

    // Keep the process running
    await new Promise(() => {});

  } catch (error) {
    logger.fatal({ error }, 'Fatal error in launcher');
    errorHandler.handle(
      error as Error,
      ErrorCategory.SYSTEM,
      ErrorSeverity.FATAL,
      { operation: 'main' }
    );
    process.exit(1);
  }
}

// Run ONLY when executed directly. (The old check compared import.meta.url
// against itself and was always true, so importing this module started the
// launcher as a side effect.)
const isRunDirectly =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === __filename;

if (isRunDirectly) {
  main();
}

export { ServiceLauncher, main };
