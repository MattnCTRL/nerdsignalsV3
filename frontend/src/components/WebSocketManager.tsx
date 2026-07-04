/**
 * WebSocket Manager Component
 * Centralized WebSocket connection management and message handling
 */

import { useEffect, useCallback, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useWebSocket } from '@/hooks/useWebSocket';
import { useWSStore } from '@/stores/wsStore';
import type { WebSocketMessage, Fill } from '@/types/api';

/** Query keys the dashboard panels render from; WS events write into these. */
export const OPEN_LOTS_QUERY_KEY = ['lots', 'open'] as const;
export const RECENT_FILLS_QUERY_KEY = ['fills', 'recent'] as const;

/** Trade-related tables whose inserts/deletes should refresh the panels. */
const TRADE_TABLES = new Set(['fills', 'lots', 'realizations']);

/** Two fills are the same row if their ids or signatures match. */
function isSameFill(a: Partial<Fill> | null | undefined, b: Partial<Fill> | null | undefined): boolean {
  if (!a || !b) return false;
  if (a.id != null && b.id != null) return a.id === b.id;
  return a.signature != null && a.signature === b.signature;
}

export function WebSocketManager() {
  const queryClient = useQueryClient();
  const {
    setConnected,
    setLatestQuote,
    setLatestMarketData,
    setLatestPosition,
    setLatestAlgorithmExecution,
    setSystemState,
    setOpenLots,
    setRecentFills,
    setHealthStatus,
    incrementQuoteUpdateCount,
    incrementTradeExecutedCount,
    incrementFillsUpdate,
  } = useWSStore();

  // A single trade inserts into fills, lots, and realizations within the
  // same engine tick, and each insert produces its own database_operation
  // event. Coalesce those bursts into one refetch of the panel queries so
  // the REST rows (with authoritative P&L) replace any optimistic WS data.
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refreshTradeQueries = useCallback(() => {
    if (refreshTimer.current) return;
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = null;
      queryClient.invalidateQueries({ queryKey: OPEN_LOTS_QUERY_KEY });
      queryClient.invalidateQueries({ queryKey: RECENT_FILLS_QUERY_KEY });
      // Stat cards poll slowly to stay inside the API rate budget; refresh
      // them promptly when a trade actually lands.
      queryClient.invalidateQueries({ queryKey: ['positions', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['trades', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['trades', 'recent'] });
    }, 750);
  }, [queryClient]);

  useEffect(() => {
    return () => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
    };
  }, []);

  const handleMessage = useCallback((message: WebSocketMessage) => {
    switch (message.type) {
      case 'quote_update':
        if (message.data?.quote) {
          setLatestQuote(message.data.quote);
          setLatestMarketData(message.data);
          incrementQuoteUpdateCount();
        }
        break;

      case 'position_update':
        if (message.data?.position) {
          setLatestPosition(message.data.position);
        }
        // The backend's position_update carries openLots as a COUNT
        // (number); only a full lot array can replace the rendered list.
        if (Array.isArray(message.data?.openLots)) {
          setOpenLots(message.data.openLots);
          queryClient.setQueryData(OPEN_LOTS_QUERY_KEY, message.data.openLots);
        }
        break;

      case 'trade_executed':
        incrementTradeExecutedCount();
        incrementFillsUpdate();
        if (message.data?.position) {
          setLatestPosition(message.data.position);
        }
        if (message.data?.fill) {
          const fill = message.data.fill as Fill;
          // Add new fill to recent fills, replacing any earlier copy
          setRecentFills((prev: any) => {
            const fills = (prev || []).filter((f: Fill) => !isSameFill(f, fill));
            return [fill, ...fills].slice(0, 50);
          });
          queryClient.setQueryData<Fill[] | undefined>(RECENT_FILLS_QUERY_KEY, (prev) => {
            const fills = (Array.isArray(prev) ? prev : []).filter((f) => !isSameFill(f, fill));
            return [fill, ...fills].slice(0, 50);
          });
        }
        if (Array.isArray(message.data?.openLots)) {
          setOpenLots(message.data.openLots);
          queryClient.setQueryData(OPEN_LOTS_QUERY_KEY, message.data.openLots);
        }
        // Refetch the authoritative rows (per-fill P&L, lot consumption)
        refreshTradeQueries();
        break;

      case 'algorithm_execution':
        if (message.data?.execution) {
          setLatestAlgorithmExecution(message.data.execution);
        }
        break;

      case 'state_change': {
        // Only accept payloads that actually look like a system state object.
        // The backend also sends state_change events that carry a status
        // string ({ previous, current, reason }) or a connect greeting
        // ({ message }); storing those would shadow the REST-fetched state
        // and blank out balances / last-execution data in the UI.
        const looksLikeState = (value: unknown): value is Record<string, unknown> =>
          typeof value === 'object' &&
          value !== null &&
          ('position' in value || 'balances' in value || 'last_execution' in value);

        if (looksLikeState(message.data?.current)) {
          setSystemState(message.data.current);
        } else if (looksLikeState(message.data)) {
          setSystemState(message.data);
        }
        break;
      }

      case 'health_update':
        if (message.data) {
          setHealthStatus(message.data);
        }
        break;

      case 'database_operation':
        // The API server broadcasts an event whenever the engine (a separate
        // process) inserts trade rows. This is the only live signal for new
        // fills/lots today, so use it to refresh the dashboard panels.
        if (typeof message.data?.table === 'string' && TRADE_TABLES.has(message.data.table)) {
          refreshTradeQueries();
        }
        break;

      case 'connection':
        // Welcome banner sent on connect; no state to store
        break;

      case 'error':
        console.error('WebSocket Error:', message.data);
        break;

      case 'ping':
      case 'pong':
        // Keep-alive messages, no action needed
        break;

      default:
        console.warn('Unknown WebSocket message type:', message.type);
    }
  }, [
    setLatestQuote,
    setLatestMarketData,
    setLatestPosition,
    setLatestAlgorithmExecution,
    setSystemState,
    setOpenLots,
    setRecentFills,
    setHealthStatus,
    incrementQuoteUpdateCount,
    incrementTradeExecutedCount,
    incrementFillsUpdate,
    queryClient,
    refreshTradeQueries,
  ]);

  const handleOpen = useCallback(() => {
    setConnected(true);
  }, [setConnected]);

  const handleClose = useCallback(() => {
    setConnected(false);
  }, [setConnected]);

  const handleError = useCallback((error: Event) => {
    console.error('WebSocket connection error:', error);
    setConnected(false);
  }, [setConnected]);

  const { isConnected } = useWebSocket({
    url: '/ws',
    onMessage: handleMessage,
    onOpen: handleOpen,
    onClose: handleClose,
    onError: handleError,
  });

  // Update connection status whenever it changes
  useEffect(() => {
    setConnected(isConnected);
  }, [isConnected, setConnected]);

  // This component doesn't render anything
  return null;
}
