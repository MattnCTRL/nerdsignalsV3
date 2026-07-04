/**
 * WebSocket Server
 * Real-time updates for quotes, trades, positions, and system state
 */

import { WebSocketServer, WebSocket, type RawData } from 'ws';
import { type Server } from 'http';
import { getLogger } from '../lib/logger.js';
import type { Config } from '../types/config.js';
import type {
  WebSocketEvent,
  QuoteUpdateEvent,
  TradeExecutedEvent,
  PositionUpdateEvent,
  AlgorithmExecutionEvent,
  StateChangeEvent,
  HealthUpdateEvent,
} from '../types/api.js';
import type { Quote } from '../types/market.js';
import type { Fill, PositionSummary } from '../types/trade.js';
import type { SystemStatus, ServiceHealth } from '../types/state.js';
import type { AlgorithmExecution } from '../types/api.js';

const logger = getLogger('websocket');

let wss: WebSocketServer | null = null;

/**
 * Initialize WebSocket server
 */
export function initializeWebSocket(httpServer: Server, _cfg: Config): void {

  logger.info('Initializing WebSocket server...');

  wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    clientTracking: true,
  });

  wss.on('connection', (ws: WebSocket, req) => {
    const clientId = `${req.socket.remoteAddress}:${req.socket.remotePort}`;
    logger.info({ clientId, path: req.url }, 'WebSocket client connected');

    // Send welcome message. Typed 'connection', NOT 'state_change':
    // state_change payloads are StateChangeEvent objects, and consumers store
    // them as system state — a welcome banner must never masquerade as one.
    const welcomeEvent: WebSocketEvent = {
      type: 'connection',
      data: {
        message: 'Connected to NerdSignals V3 WebSocket',
      },
      timestamp: Date.now(),
    };
    ws.send(JSON.stringify(welcomeEvent));

    // Handle messages from client
    ws.on('message', (message: RawData) => {
      try {
        const data = JSON.parse(message.toString());
        logger.debug({ clientId, data }, 'Received WebSocket message');

        // Handle subscription requests or other client messages
        if (data.type === 'subscribe') {
          // Client can subscribe to specific event types
          // Store subscription preferences on ws object
          (ws as any).subscriptions = data.topics || [];
          ws.send(JSON.stringify({
            type: 'subscription_confirmed',
            data: { topics: (ws as any).subscriptions },
            timestamp: Date.now(),
          }));
        } else if (data.type === 'ping') {
          ws.send(JSON.stringify({
            type: 'pong',
            data: {},
            timestamp: Date.now(),
          }));
        }
      } catch (error) {
        logger.error({ error, clientId }, 'Failed to parse WebSocket message');
      }
    });

    // Handle errors
    ws.on('error', (error) => {
      logger.error({ error, clientId }, 'WebSocket error');
    });

    // Handle disconnection
    ws.on('close', (code, reason) => {
      logger.info({ clientId, code, reason: reason.toString() }, 'WebSocket client disconnected');
    });

    // Setup ping/pong for keep-alive
    const pingInterval = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }, 30000); // Ping every 30 seconds

    ws.on('pong', () => {
      logger.debug({ clientId }, 'Received pong');
    });

    ws.on('close', () => {
      clearInterval(pingInterval);
    });
  });

  wss.on('error', (error) => {
    logger.error({ error }, 'WebSocket server error');
  });

  logger.info({ clientCount: 0 }, 'WebSocket server initialized');
}

/**
 * Get WebSocket server instance
 */
export function getWebSocketServer(): WebSocketServer | null {
  return wss;
}

/**
 * Broadcast event to all connected clients
 */
function broadcast(event: WebSocketEvent): void {
  if (!wss) {
    return;
  }

  const message = JSON.stringify(event);
  let sentCount = 0;

  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      // Check if client is subscribed to this event type
      const subscriptions = (client as any).subscriptions;
      if (!subscriptions || subscriptions.length === 0 || subscriptions.includes(event.type)) {
        client.send(message);
        sentCount++;
      }
    }
  });

  if (sentCount > 0) {
    logger.debug({ type: event.type, clients: sentCount }, 'Broadcasted WebSocket event');
  }
}

/**
 * Broadcast quote update
 */
export function broadcastQuoteUpdate(quote: Quote, ema?: number, volatility?: number): void {
  const data: QuoteUpdateEvent = {
    quote,
    ema,
    volatility,
  };

  const event: WebSocketEvent<QuoteUpdateEvent> = {
    type: 'quote_update',
    data,
    timestamp: Date.now(),
  };

  broadcast(event);
}

/**
 * Broadcast trade executed
 */
export function broadcastTradeExecuted(fill: Fill, position: PositionSummary, pnl?: number): void {
  const data: TradeExecutedEvent = {
    fill,
    position,
    pnl,
  };

  const event: WebSocketEvent<TradeExecutedEvent> = {
    type: 'trade_executed',
    data,
    timestamp: Date.now(),
  };

  broadcast(event);
}

/**
 * Broadcast position update
 */
export function broadcastPositionUpdate(position: PositionSummary, openLots: number, exposure: number): void {
  const data: PositionUpdateEvent = {
    position,
    openLots,
    exposure,
  };

  const event: WebSocketEvent<PositionUpdateEvent> = {
    type: 'position_update',
    data,
    timestamp: Date.now(),
  };

  broadcast(event);
}

/**
 * Broadcast algorithm execution
 */
export function broadcastAlgorithmExecution(
  execution: AlgorithmExecution,
  ordersGenerated: number,
  ordersExecuted: number
): void {
  const data: AlgorithmExecutionEvent = {
    execution,
    ordersGenerated,
    ordersExecuted,
  };

  const event: WebSocketEvent<AlgorithmExecutionEvent> = {
    type: 'algorithm_execution',
    data,
    timestamp: Date.now(),
  };

  broadcast(event);
}

/**
 * Broadcast state change
 */
export function broadcastStateChange(previous: SystemStatus, current: SystemStatus, reason?: string): void {
  const data: StateChangeEvent = {
    previous,
    current,
    reason,
  };

  const event: WebSocketEvent<StateChangeEvent> = {
    type: 'state_change',
    data,
    timestamp: Date.now(),
  };

  broadcast(event);
}

/**
 * Broadcast health update
 */
export function broadcastHealthUpdate(service: string, status: ServiceHealth, message?: string): void {
  const data: HealthUpdateEvent = {
    service,
    status,
    message,
  };

  const event: WebSocketEvent<HealthUpdateEvent> = {
    type: 'health_update',
    data,
    timestamp: Date.now(),
  };

  broadcast(event);
}

/**
 * Broadcast error
 */
export function broadcastError(error: string, details?: any): void {
  const event: WebSocketEvent = {
    type: 'error',
    data: {
      error,
      details,
    },
    timestamp: Date.now(),
  };

  broadcast(event);
}

/**
 * Broadcast database operation
 */
export function broadcastDatabaseOperation(
  table: string,
  operation: 'INSERT' | 'UPDATE' | 'DELETE',
  rowData: any,
  rowCount?: number,
  stats?: {
    /** Current total row count of the affected table */
    tableRowCount?: number;
    /** Cumulative operations observed across all tables since server start */
    totalOpsSinceStart?: number;
    /** Operations per minute over a rolling window (all tables) */
    opsPerMinute?: number;
  }
): void {
  const event: WebSocketEvent = {
    type: 'database_operation',
    data: {
      table,
      operation,
      rowData,
      rowCount,
      // Additive fields — older clients ignore them.
      ...stats,
    },
    timestamp: Date.now(),
  };

  broadcast(event);
}

/**
 * Get connected client count
 */
export function getClientCount(): number {
  return wss ? wss.clients.size : 0;
}

/**
 * Close all WebSocket connections
 */
export function closeAllConnections(): void {
  if (!wss) {
    return;
  }

  logger.info({ clientCount: wss.clients.size }, 'Closing all WebSocket connections');

  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.close(1000, 'Server shutting down');
    }
  });
}
