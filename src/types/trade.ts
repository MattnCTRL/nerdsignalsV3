/**
 * Trade and Position Type Definitions
 */

export type TradeSide = 'BUY' | 'SELL';
export type LotStatus = 'OPEN' | 'CLOSED' | 'PARTIAL';

export interface Fill {
  id?: number;
  signature: string;
  timestamp: number;
  side: TradeSide;
  baseQty: number;
  quoteQty: number;
  price: number;
  slot?: number;
  fee?: number;
  jupiterRoute?: string; // JSON
  confirmedAt?: number;
  createdAt?: number;
}

export interface Lot {
  id?: number;
  openedFillId: number;
  openedAt: number;
  costBasis: number;
  qtyOriginal: number;
  qtyRemaining: number;
  avgCostPerBase: number;
  status: LotStatus;
  closedAt?: number;
  createdAt?: number;
}

export interface Realization {
  id?: number;
  sellFillId: number;
  lotId: number;
  qtySold: number;
  proceedsQuote: number;
  costQuote: number;
  realizedPnl: number;
  realizedPnlPct: number;
  holdDurationSeconds?: number;
  createdAt?: number;
}

export interface Position {
  totalQty: number;
  totalCost: number;
  avgCost: number;
  openLots: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
}

export interface PositionSummary {
  openLots: number;
  totalQty: number;
  totalCost: number;
  avgCost: number;
  bestCost: number;
  worstCost: number;
  currentPrice: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
}

export interface TradePerformance {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  totalPnl: number;
  avgPnl: number;
  avgWin: number;
  avgLoss: number;
  profitFactor: number;
  maxWin: number;
  maxLoss: number;
  avgHoldSeconds: number;
}

export interface OrderExecution {
  side: TradeSide;
  notionalUsdc: number;
  expectedQtySol?: number;
  slippageBps: number;
}
