/**
 * WebSocket Store
 * WebSocket connection state management
 */

import { create } from 'zustand';
import type { Quote, PositionSummary, AlgorithmExecution } from '@/types/api';

interface WSState {
  // Connection status
  isConnected: boolean;
  setConnected: (connected: boolean) => void;

  // Latest data from WebSocket
  latestQuote: Quote | null;
  setLatestQuote: (quote: Quote) => void;

  latestMarketData: any | null;
  setLatestMarketData: (data: any) => void;

  latestPosition: PositionSummary | null;
  setLatestPosition: (position: PositionSummary) => void;

  latestAlgorithmExecution: AlgorithmExecution | null;
  setLatestAlgorithmExecution: (execution: AlgorithmExecution) => void;

  systemState: any | null;
  setSystemState: (state: any) => void;

  openLots: any[] | null;
  setOpenLots: (lots: any[]) => void;

  recentFills: any[] | null;
  setRecentFills: (fills: any[] | ((prev: any[] | null) => any[])) => void;

  healthStatus: any | null;
  setHealthStatus: (health: any) => void;

  // Event counters
  quoteUpdateCount: number;
  tradeExecutedCount: number;
  incrementQuoteUpdateCount: () => void;
  incrementTradeExecutedCount: () => void;
  incrementFillsUpdate: () => void;
}

export const useWSStore = create<WSState>((set) => ({
  // Connection status
  isConnected: false,
  setConnected: (connected) => set({ isConnected: connected }),

  // Latest data
  latestQuote: null,
  setLatestQuote: (quote) => set({ latestQuote: quote }),

  latestMarketData: null,
  setLatestMarketData: (data) => set({ latestMarketData: data }),

  latestPosition: null,
  setLatestPosition: (position) => set({ latestPosition: position }),

  latestAlgorithmExecution: null,
  setLatestAlgorithmExecution: (execution) =>
    set({ latestAlgorithmExecution: execution }),

  systemState: null,
  setSystemState: (state) => set({ systemState: state }),

  openLots: null,
  setOpenLots: (lots) => set({ openLots: lots }),

  recentFills: null,
  setRecentFills: (fillsOrUpdater) => {
    if (typeof fillsOrUpdater === 'function') {
      set((state) => ({ recentFills: fillsOrUpdater(state.recentFills) }));
    } else {
      set({ recentFills: fillsOrUpdater });
    }
  },

  healthStatus: null,
  setHealthStatus: (health) => set({ healthStatus: health }),

  // Event counters
  quoteUpdateCount: 0,
  tradeExecutedCount: 0,
  incrementQuoteUpdateCount: () =>
    set((state) => ({ quoteUpdateCount: state.quoteUpdateCount + 1 })),
  incrementTradeExecutedCount: () =>
    set((state) => ({ tradeExecutedCount: state.tradeExecutedCount + 1 })),
  incrementFillsUpdate: () =>
    set((state) => ({ tradeExecutedCount: state.tradeExecutedCount + 1 })),
}));
