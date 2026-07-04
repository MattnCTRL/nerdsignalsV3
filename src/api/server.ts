/**
 * Express API Server
 * REST API and WebSocket server for NerdSignals V3
 */

import 'dotenv/config';
import express, { type Express, type Request, type Response, type NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createServer, type Server } from 'http';
import { fileURLToPath } from 'url';
import { resolve as pathResolve, join as pathJoin } from 'path';
import { existsSync } from 'fs';

import { loadConfig } from '../lib/config-loader.js';
import { initializeDatabase, closeDatabase, getDatabase } from '../lib/database.js';
import { initializeLogger, getLogger } from '../lib/logger.js';
import { loadState, updateServiceHealth, updateSystemStatus } from '../lib/state-manager.js';
import type { Config } from '../types/config.js';
import type { ApiError } from '../types/api.js';

// Import route handlers
import { createMarketRouter } from './routes/market.js';
import { createPositionsRouter } from './routes/positions.js';
import { createTradesRouter } from './routes/trades.js';
import { createConfigRouter } from './routes/config.js';
import { createSettingsRouter, setSettingsTradingServiceInstance } from './routes/settings.js';
import { createControlRouter } from './routes/control.js';
import { createStateRouter } from './routes/state.js';
import { createWalletRouter } from './routes/wallet.js';
import { createFilesystemRouter } from './routes/filesystem.js';
import { createErrorRouter } from './routes/errors.js';
import { createAuditRouter } from './routes/audit.js';
import { createSupervisorRouter } from './routes/supervisor.js';
import databaseRouter from './routes/database.js';
import { initializeWebSocket, getWebSocketServer } from './websocket.js';
import { startMarketBroadcaster, stopMarketBroadcaster } from './market-broadcaster.js';
import { startErrorMonitoring, stopErrorMonitoring } from '../services/error-monitor.js';
import { startSupervisor, stopSupervisor } from '../services/supervisor-controller.js';
import { startDatabaseMonitor, stopDatabaseMonitor } from './database-monitor.js';
import { TradingRunnerService } from '../services/trading-runner.js';
import { setTradingServiceInstance } from './routes/control.js';
import { setTradingServiceInstance as setConfigTradingServiceInstance } from './routes/config.js';

const __filename = fileURLToPath(import.meta.url);

const logger = getLogger('api-server');

let app: Express;
let server: Server;
let config: Config;
let isShuttingDown = false;
let tradingService: TradingRunnerService | null = null;

/**
 * Error handling middleware
 */
function errorHandler(
  err: Error,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  logger.error({ err, path: req.path, method: req.method }, 'API error');

  const error: ApiError = {
    error: err.message || 'Internal server error',
    code: 'INTERNAL_ERROR',
    timestamp: Date.now(),
  };

  res.status(500).json(error);
}

/**
 * 404 handler
 */
function notFoundHandler(req: Request, res: Response): void {
  const error: ApiError = {
    error: 'Endpoint not found',
    code: 'NOT_FOUND',
    details: {
      path: req.path,
      method: req.method,
    },
    timestamp: Date.now(),
  };

  res.status(404).json(error);
}

/**
 * Request logging middleware
 */
function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const start = Date.now();

  res.on('finish', () => {
    const duration = Date.now() - start;
    logger.info(
      {
        method: req.method,
        path: req.path,
        status: res.statusCode,
        duration,
        ip: req.ip,
      },
      'API request'
    );
  });

  next();
}

/**
 * Health check middleware
 */
function healthCheckMiddleware(_req: Request, res: Response, next: NextFunction): void {
  if (isShuttingDown) {
    res.status(503).json({
      error: 'Server is shutting down',
      code: 'SHUTTING_DOWN',
      timestamp: Date.now(),
    });
    return;
  }
  next();
}

/**
 * Initialize Express app
 */
function initializeApp(): Express {
  const app = express();

  // Security middleware. connect-src must allow same-origin WebSocket
  // upgrades for the dashboard's live market feed.
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        ...helmet.contentSecurityPolicy.getDefaultDirectives(),
        'connect-src': ["'self'", 'ws:', 'wss:'],
      },
    },
  }));
  app.use(cors({
    origin: config.api.cors_origins,
    credentials: true,
  }));

  // Rate limiting
  const limiter = rateLimit({
    windowMs: config.api.rate_limiting.window_ms,
    max: config.api.rate_limiting.max_requests,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({
        error: 'Too many requests',
        code: 'RATE_LIMIT_EXCEEDED',
        timestamp: Date.now(),
      });
    },
  });

  app.use(limiter);

  // Body parsing
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: true, limit: '1mb' }));

  // Custom middleware
  app.use(requestLogger);
  app.use(healthCheckMiddleware);

  // Health check endpoint
  app.get('/health', (_req, res) => {
    const state = loadState();
    res.json({
      status: 'healthy',
      services: state.health,
      timestamp: Date.now(),
    });
  });

  // API routes
  app.use('/api/market', createMarketRouter());
  app.use('/api/positions', createPositionsRouter());
  app.use('/api/trades', createTradesRouter());
  app.use('/api/config', createConfigRouter());
  app.use('/api/settings', createSettingsRouter());
  app.use('/api/control', createControlRouter());
  app.use('/api/state', createStateRouter());
  app.use('/api/wallet', createWalletRouter());
  app.use('/api/filesystem', createFilesystemRouter());
  app.use('/api/errors', createErrorRouter());
  app.use('/api/audit', createAuditRouter());
  app.use('/api/supervisor', createSupervisorRouter());
  app.use('/api/database', databaseRouter);

  // Serve the built dashboard when it exists, so `npm run launch` brings up
  // the whole system on one port. SPA routes fall back to index.html;
  // /api and /ws are excluded.
  const dashboardDist = pathResolve(process.cwd(), 'frontend/dist');
  if (existsSync(pathJoin(dashboardDist, 'index.html'))) {
    app.use(express.static(dashboardDist));
    app.get(/^\/(?!api\/|ws$).*/, (_req, res) => {
      res.sendFile(pathJoin(dashboardDist, 'index.html'));
    });
    logger.info({ dashboardDist }, 'Serving dashboard from frontend/dist');
  } else {
    logger.warn('frontend/dist not found — dashboard not served (build it with: cd frontend && npm run build)');
  }

  // Error handlers (must be last)
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

/**
 * Start API server
 */
async function start(): Promise<void> {
  try {
    logger.info('Starting API server...');

    // Load configuration
    config = loadConfig();

    // Initialize logger
    initializeLogger(config);

    // Initialize database
    initializeDatabase(config);

    // Initialize Trading Runner Service
    tradingService = new TradingRunnerService();
    setTradingServiceInstance(tradingService);
    setConfigTradingServiceInstance(tradingService);
    setSettingsTradingServiceInstance(tradingService);
    logger.info('Trading Runner Service initialized and registered with API');

    // Initialize Express app
    app = initializeApp();

    // Create HTTP server
    server = createServer(app);

    // Initialize WebSocket server (attaches to the HTTP server; passive
    // until connections arrive)
    initializeWebSocket(server, config);

    // Start listening BEFORE any background service spins up: a failed bind
    // (e.g. EADDRINUSE from a zombie instance) must reject and exit instead
    // of leaving a headless process running monitors and timers.
    const port = config.api.port;
    const host = config.api.host;

    await new Promise<void>((resolve, reject) => {
      const onListenError = (error: Error): void => {
        reject(error);
      };
      server.once('error', onListenError);
      server.listen(port, host, () => {
        server.removeListener('error', onListenError);
        logger.info({ host, port }, 'API server started');
        resolve();
      });
    });

    // Post-listen runtime errors must be visible, not unhandled
    server.on('error', (error) => {
      logger.error({ error }, 'HTTP server error');
    });

    // Start market data broadcaster (polls DB and broadcasts via WebSocket)
    startMarketBroadcaster(1000); // Broadcast every 1 second

    // Start database monitor (watches for DB changes and broadcasts them)
    startDatabaseMonitor(500); // Check every 500ms

    // Start error monitoring
    startErrorMonitoring();

    // Start supervisor controller (manages health monitor lifecycle)
    // The supervisor will start the health monitor and keep it running
    await startSupervisor({
      checkInterval: 30000, // Check health monitor every 30 seconds
      inactivityThreshold: 60000, // Restart if no updates for 60 seconds
      maxRestartAttempts: 5,
      restartCooldown: 30000,
    });

    // Crash-mid-flatten recovery: if a previous run was interrupted while
    // unwinding the position, resume the unwind. This is the ONLY auto-start:
    // the loop will only flatten (sells toward flat) because flatten_mode is
    // set and clearing it requires an explicit operator flag.
    resumeFlattenIfInterrupted();

    // Update health status
    updateServiceHealth('api_server', 'healthy');

    // Setup graceful shutdown
    setupGracefulShutdown();

  } catch (error) {
    logger.fatal({ error }, 'Failed to start API server');
    updateServiceHealth('api_server', 'unhealthy');
    process.exit(1);
  }
}

/**
 * Resume an interrupted flatten unwind on boot: when state.json still has
 * flatten_mode set, start the trading service so the position keeps selling
 * toward flat. Failure to start (e.g. live preconditions) is logged and the
 * flatten flag stays set — nothing trades, the operator must intervene.
 */
function resumeFlattenIfInterrupted(): void {
  try {
    const state = loadState();
    if (state.flatten_mode !== true || !tradingService) {
      return;
    }

    // A latched halt outranks the unwind: nothing trades until the operator
    // acknowledges it
    if (state.halt_reason) {
      logger.error(
        { haltReason: state.halt_reason },
        'flatten_mode set at boot but a halt is latched — NOT resuming; acknowledge the halt first'
      );
      return;
    }

    logger.warn('flatten_mode set at boot — resuming position unwind');

    // The loop's status gate requires 'running'; the flatten branch then
    // ensures only sells toward flat execute
    updateSystemStatus('running');
    tradingService.start();

    getDatabase().prepare(`
      INSERT INTO events (timestamp, event_type, severity, message, service, data)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      Date.now(),
      'FLATTEN_RESUMED_ON_BOOT',
      'WARN',
      'flatten_mode was set at boot; trading service started to resume the unwind',
      'api-server',
      JSON.stringify({ status_set_to: 'running' })
    );
  } catch (error) {
    logger.error({ error }, 'Failed to resume interrupted flatten on boot');
  }
}

/**
 * Stop API server
 */
async function stop(): Promise<void> {
  if (isShuttingDown) {
    return;
  }

  isShuttingDown = true;
  logger.info('Stopping API server...');

  try {
    // Stop trading service if running
    if (tradingService) {
      const status = tradingService.getStatus();
      if (status.running) {
        logger.info('Stopping trading service...');
        tradingService.stop();
      }
    }

    // The engine lives in this process (single-engine invariant), so after
    // shutdown state.json must not claim anything is running
    try {
      updateSystemStatus('stopped');
    } catch (stateError) {
      logger.error({ error: stateError }, 'Failed to record stopped status during shutdown');
    }

    // Stop supervisor (which will stop health monitor)
    await stopSupervisor();

    // Stop error monitoring
    stopErrorMonitoring();

    // Stop database monitor
    stopDatabaseMonitor();

    // Stop market broadcaster
    stopMarketBroadcaster();

    // Close WebSocket server
    const wss = getWebSocketServer();
    if (wss) {
      logger.info('Closing WebSocket connections...');
      wss.clients.forEach((client) => {
        client.close(1000, 'Server shutting down');
      });
      wss.close();
    }

    // Close HTTP server
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      });
    }

    // Close database
    closeDatabase();

    // Update health status
    updateServiceHealth('api_server', 'unknown');

    logger.info('API server stopped successfully');
  } catch (error) {
    logger.error({ error }, 'Error during API server shutdown');
    throw error;
  }
}

/**
 * Setup graceful shutdown handlers
 */
function setupGracefulShutdown(): void {
  const signals: NodeJS.Signals[] = ['SIGTERM', 'SIGINT'];

  signals.forEach((signal) => {
    process.on(signal, async () => {
      logger.info({ signal }, 'Received shutdown signal');
      try {
        await stop();
        process.exit(0);
      } catch (error) {
        logger.fatal({ error }, 'Error during shutdown');
        process.exit(1);
      }
    });
  });

  process.on('uncaughtException', (error) => {
    logger.fatal({ error }, 'Uncaught exception');
    stop().finally(() => process.exit(1));
  });

  process.on('unhandledRejection', (reason) => {
    logger.fatal({ reason }, 'Unhandled rejection');
    stop().finally(() => process.exit(1));
  });
}

/**
 * Export server instance and control functions
 */
export { app, server, start, stop };

// Start server ONLY when executed directly (e.g. `tsx src/api/server.ts`).
// NOTE: the old check compared import.meta.url against itself and was therefore
// always true, so merely IMPORTING this module started a second API server
// (the same bug class that caused the historical dual trading engine).
const isRunDirectly =
  typeof process.argv[1] === 'string' && pathResolve(process.argv[1]) === __filename;

if (isRunDirectly) {
  start();
}
