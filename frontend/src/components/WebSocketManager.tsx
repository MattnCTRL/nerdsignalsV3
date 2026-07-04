/**
 * WebSocket Manager Component
 * Centralized WebSocket connection management and message handling
 */

import { useEffect, useCallback } from 'react';
import { useWebSocket } from '@/hooks/useWebSocket';
import { useWSStore } from '@/stores/wsStore';
import type { WebSocketMessage } from '@/types/api';

export function WebSocketManager() {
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
        if (message.data?.openLots) {
          setOpenLots(message.data.openLots);
        }
        break;

      case 'trade_executed':
        incrementTradeExecutedCount();
        incrementFillsUpdate();
        if (message.data?.position) {
          setLatestPosition(message.data.position);
        }
        if (message.data?.fill) {
          // Add new fill to recent fills
          setRecentFills((prev: any) => {
            const fills = prev || [];
            return [message.data.fill, ...fills].slice(0, 50);
          });
        }
        if (message.data?.openLots) {
          setOpenLots(message.data.openLots);
        }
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
        // Database operations handled by Database page component
        // No action needed in global manager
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
