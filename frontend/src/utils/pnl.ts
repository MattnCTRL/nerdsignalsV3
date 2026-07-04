/**
 * P&L Utilities
 * Per-fill realized P&L derivation with null-safe fallbacks
 */

import type { Fill } from '@/types/api';

/** Gross realized P&L for a fill (SELLs only) */
export function fillGrossPnl(fill: Fill): number | null {
  if (fill.side !== 'SELL') return null;
  if (fill.realizedPnl != null) return fill.realizedPnl;
  if (fill.realizations && fill.realizations.length > 0) {
    return fill.realizations.reduce((sum, r) => sum + (r.realizedPnl ?? 0), 0);
  }
  return null;
}

/**
 * Net realized P&L for a fill (SELLs only). Prefers the backend-computed
 * net (which allocates buy-side fees); falls back to gross minus the sell
 * fee when only legacy fields are available.
 */
export function fillNetPnl(fill: Fill): number | null {
  if (fill.side !== 'SELL') return null;
  if (fill.realizedPnlNet != null) return fill.realizedPnlNet;
  const gross = fillGrossPnl(fill);
  if (gross == null) return null;
  return fill.fee != null ? gross - fill.fee : gross;
}
