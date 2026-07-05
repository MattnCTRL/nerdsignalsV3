/**
 * State Routes
 * Endpoints for system state, health, and algorithm execution history
 */

import { Router, type Request, type Response } from 'express';
import { getState, getSimulationMode } from '../../lib/state-manager.js';
import { getDatabase } from '../../lib/database.js';
import { getLogger } from '../../lib/logger.js';
import type { ApiResponse, SystemStateResponse, HealthCheckResponse, AlgorithmExecution, AlgorithmHistoryParams } from '../../types/api.js';
import type { SystemState } from '../../types/state.js';

const logger = getLogger('api:state');

/**
 * Balances for the CURRENT mode, honestly labeled. In simulation mode the
 * live wallet is irrelevant (and typically 0/0) — the paper balances live in
 * the simulated_wallet table, which the trader debits/credits on every
 * simulated fill. In live mode this is the tracked live wallet.
 */
function resolveEffectiveBalances(state: SystemState): NonNullable<SystemStateResponse['effective_balances']> {
  if (getSimulationMode()) {
    try {
      const row = getDatabase()
        .prepare('SELECT sol_balance, usdc_balance, last_updated FROM simulated_wallet WHERE id = 1')
        .get() as { sol_balance: number; usdc_balance: number; last_updated: number } | undefined;

      if (row) {
        return {
          sol: row.sol_balance,
          usdc: row.usdc_balance,
          last_updated: row.last_updated ?? null,
          source: 'simulated',
        };
      }
    } catch (error) {
      logger.warn({ error }, 'Failed to read simulated_wallet; falling back to state.simulation balances');
    }

    return {
      sol: state.simulation?.balances.sol ?? 0,
      usdc: state.simulation?.balances.usdc ?? 0,
      last_updated: state.simulation?.balances.last_updated ?? null,
      source: 'simulated',
    };
  }

  return {
    sol: state.balances.sol ?? 0,
    usdc: state.balances.usdc ?? 0,
    last_updated: state.balances.last_updated ?? null,
    source: 'live',
  };
}

export function createStateRouter(): Router {
  const router = Router();

  /**
   * Latest engine gate verdict, from the most recent algorithm_executions
   * row. blocked_by carries the algorithm-side reason (edge gate / no signal,
   * written at insert) or the runner-side gate that stopped the loop
   * (entry_spacing, cooldown, risk caps, mtm breaker, profit gate). null on
   * an executed loop or on rows predating the column.
   */
  const resolveEngineGate = (): {
    blocked_by: string | null;
    direction: number;
    timestamp: number;
  } | null => {
    try {
      const row = getDatabase()
        .prepare(
          'SELECT blocked_by, direction, timestamp FROM algorithm_executions ORDER BY timestamp DESC LIMIT 1'
        )
        .get() as { blocked_by: string | null; direction: number; timestamp: number } | undefined;
      return row ?? null;
    } catch {
      // Column may not exist yet on a pre-migration database
      return null;
    }
  };

  /**
   * GET /api/state
   * Get current system state
   */
  router.get('/', (_req: Request, res: Response): void => {
    try {
      const state = getState();

      // Add runtime metrics
      const uptime = process.uptime();
      const memory = process.memoryUsage();

      const stateResponse: SystemStateResponse = {
        ...state,
        // balances (live wallet) is kept as-is for backward compatibility;
        // consumers that want mode-correct numbers use effective_balances
        effective_balances: resolveEffectiveBalances(state),
        engine_gate: resolveEngineGate(),
        uptime,
        memory: {
          heapUsed: memory.heapUsed,
          heapTotal: memory.heapTotal,
          external: memory.external,
          rss: memory.rss,
        },
      };

      const response: ApiResponse<SystemStateResponse> = {
        success: true,
        data: stateResponse,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get system state');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve system state',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/state/health
   * Get system health check
   */
  router.get('/health', (_req: Request, res: Response): void => {
    try {
      const state = getState();
      const db = getDatabase();
      const now = Date.now();

      // Get last activity timestamps from database
      const getLastTimestamp = (table: string): number | null => {
        try {
          const result = db.prepare(`SELECT timestamp FROM ${table} ORDER BY timestamp DESC LIMIT 1`).get() as { timestamp: number } | undefined;
          return result?.timestamp || null;
        } catch {
          return null;
        }
      };

      // Get error counts for each service (last 5 minutes)
      const getServiceErrors = (service: string): { errors: number; warnings: number } => {
        try {
          const since = now - 300000; // 5 minutes
          const errors = db.prepare(
            'SELECT COUNT(*) as count FROM events WHERE service = ? AND severity = ? AND timestamp > ?'
          ).get(service, 'ERROR', since) as { count: number } | undefined;
          const warnings = db.prepare(
            'SELECT COUNT(*) as count FROM events WHERE service = ? AND severity = ? AND timestamp > ?'
          ).get(service, 'WARN', since) as { count: number } | undefined;
          return { errors: errors?.count || 0, warnings: warnings?.count || 0 };
        } catch {
          return { errors: 0, warnings: 0 };
        }
      };

      // Get memory and CPU metrics
      const memory = process.memoryUsage();
      const cpuUsage = process.cpuUsage();

      // Build service health with performance metrics
      const lastQuoteTime = getLastTimestamp('quotes');
      const lastEmaTime = getLastTimestamp('ema_history');
      const lastVolTime = getLastTimestamp('volatility_history');
      // Loop liveness for the runner: every algorithm evaluation counts as
      // activity; tradeless stretches are normal under the entry/profit gates.
      const lastLoopTime = getLastTimestamp('algorithm_executions');
      const lastExecTime = Math.max(lastLoopTime ?? 0, state.last_execution.timestamp ?? 0) || null;

      const services = {
        price_ingestor: {
          status: state.health.price_ingestor,
          lastUpdate: lastQuoteTime || undefined,
          timeSinceUpdate: lastQuoteTime ? now - lastQuoteTime : undefined,
          ...getServiceErrors('price_ingestor'),
        },
        ema_calculator: {
          status: state.health.ema_calculator,
          lastUpdate: lastEmaTime || undefined,
          timeSinceUpdate: lastEmaTime ? now - lastEmaTime : undefined,
          ...getServiceErrors('ema_calculator'),
        },
        volatility_tracker: {
          status: state.health.volatility_tracker,
          lastUpdate: lastVolTime || undefined,
          timeSinceUpdate: lastVolTime ? now - lastVolTime : undefined,
          ...getServiceErrors('volatility_tracker'),
        },
        trading_runner: {
          status: state.health.trading_runner,
          lastUpdate: lastExecTime || undefined,
          timeSinceUpdate: lastExecTime ? now - lastExecTime : undefined,
          ...getServiceErrors('trading_runner'),
        },
        api_server: {
          status: state.health.api_server,
          lastUpdate: now,
          timeSinceUpdate: 0,
          ...getServiceErrors('api_server'),
        },
      };

      // Calculate overall status
      let overallStatus: 'healthy' | 'degraded' | 'unhealthy' = 'healthy';

      const statuses = Object.values(state.health);
      if (statuses.some((s) => s === 'unhealthy')) {
        overallStatus = 'unhealthy';
      } else if (statuses.some((s) => s === 'degraded' || s === 'unknown')) {
        overallStatus = 'degraded';
      }

      const healthResponse: HealthCheckResponse = {
        status: overallStatus,
        services,
        timestamp: now,
        performance: {
          uptime: process.uptime(),
          memory: {
            heapUsed: memory.heapUsed,
            heapTotal: memory.heapTotal,
            heapUsedPercent: (memory.heapUsed / memory.heapTotal) * 100,
            rss: memory.rss,
          },
          cpu: {
            user: cpuUsage.user,
            system: cpuUsage.system,
          },
        },
      };

      const response: ApiResponse<HealthCheckResponse> = {
        success: true,
        data: healthResponse,
        timestamp: now,
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get health status');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve health status',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/state/algorithm
   * Get recent algorithm executions
   */
  router.get('/algorithm', (req: Request, res: Response): void => {
    try {
      const params: AlgorithmHistoryParams = {
        from: req.query.from ? parseInt(req.query.from as string) : undefined,
        to: req.query.to ? parseInt(req.query.to as string) : undefined,
        limit: req.query.limit ? parseInt(req.query.limit as string) : 100,
      };

      // Validate params
      if (params.limit && (params.limit < 1 || params.limit > 1000)) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 1000',
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();

      // Build WHERE clause
      const conditions: string[] = [];
      const queryParams: any[] = [];

      if (params.from) {
        conditions.push('timestamp >= ?');
        queryParams.push(params.from);
      }

      if (params.to) {
        conditions.push('timestamp <= ?');
        queryParams.push(params.to);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

      // Add limit
      queryParams.push(params.limit);

      // Get algorithm executions
      const executions = db
        .prepare(`
          SELECT * FROM algorithm_executions
          ${whereClause}
          ORDER BY timestamp DESC
          LIMIT ?
        `)
        .all(...queryParams) as AlgorithmExecution[];

      const response: ApiResponse<AlgorithmExecution[]> = {
        success: true,
        data: executions.reverse(), // Return in chronological order
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get algorithm executions');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve algorithm executions',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/state/algorithm/latest
   * Get latest algorithm execution
   */
  router.get('/algorithm/latest', (_req: Request, res: Response): void => {
    try {
      const db = getDatabase();

      const execution = db
        .prepare('SELECT * FROM algorithm_executions ORDER BY timestamp DESC LIMIT 1')
        .get() as AlgorithmExecution | undefined;

      if (!execution) {
        res.status(404).json({
          success: false,
          error: 'No algorithm executions found',
          timestamp: Date.now(),
        });
        return;
      }

      const response: ApiResponse<AlgorithmExecution> = {
        success: true,
        data: execution,
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get latest algorithm execution');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve latest algorithm execution',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/state/events
   * Get system events
   */
  router.get('/events', (req: Request, res: Response): void => {
    try {
      const limit = req.query.limit ? parseInt(req.query.limit as string) : 100;
      const type = req.query.type as string | undefined;

      if (limit < 1 || limit > 1000) {
        res.status(400).json({
          success: false,
          error: 'Limit must be between 1 and 1000',
          timestamp: Date.now(),
        });
        return;
      }

      const db = getDatabase();

      let events: any[];

      if (type) {
        events = db
          .prepare('SELECT * FROM events WHERE type = ? ORDER BY timestamp DESC LIMIT ?')
          .all(type, limit);
      } else {
        events = db
          .prepare('SELECT * FROM events ORDER BY timestamp DESC LIMIT ?')
          .all(limit);
      }

      const response: ApiResponse<any[]> = {
        success: true,
        data: events.reverse(), // Return in chronological order
        timestamp: Date.now(),
      };

      res.json(response);
    } catch (error) {
      logger.error({ error }, 'Failed to get events');
      res.status(500).json({
        success: false,
        error: 'Failed to retrieve events',
        timestamp: Date.now(),
      });
    }
  });

  return router;
}
