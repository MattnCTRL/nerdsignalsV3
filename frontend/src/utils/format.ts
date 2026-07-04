/**
 * Formatting Utilities
 * Number, date, and currency formatting functions
 */

import { format as formatDate, formatDistanceToNow } from 'date-fns';

/**
 * Format a number as USD currency
 */
export function formatUSD(value: number | null | undefined, decimals = 2): string {
  if (value == null || isNaN(value)) return 'N/A';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

/**
 * Format a signed USD amount for P&L display, e.g. "+$1.23" / "-$0.45".
 * Null-safe: returns the placeholder for missing values.
 */
export function formatSignedUSD(
  value: number | null | undefined,
  decimals = 2,
  placeholder = 'N/A'
): string {
  if (value == null || isNaN(value)) return placeholder;
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  return `${sign}${formatUSD(Math.abs(value), decimals)}`;
}

/**
 * Tailwind text color class for a P&L value (green positive, red negative).
 * Null-safe: missing values render in the neutral color.
 */
export function pnlColorClass(
  value: number | null | undefined,
  neutral = 'text-gray-400'
): string {
  if (value == null || isNaN(value) || value === 0) return neutral;
  return value > 0 ? 'text-green-400' : 'text-red-400';
}

/**
 * Normalize a win rate that may arrive as a fraction (0-1) or percent (0-100)
 * into percent units. Null-safe.
 */
export function normalizeWinRatePct(value: number | null | undefined): number | null {
  if (value == null || isNaN(value)) return null;
  return value <= 1 ? value * 100 : value;
}

/**
 * Format a number with specified decimals
 */
export function formatNumber(value: number | null | undefined, decimals = 2): string {
  if (value == null || isNaN(value)) return 'N/A';
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

/**
 * Format a percentage
 */
export function formatPercent(value: number | null | undefined, decimals = 2): string {
  if (value == null || isNaN(value)) return 'N/A';
  return `${value >= 0 ? '+' : ''}${formatNumber(value, decimals)}%`;
}

/**
 * Format basis points
 */
export function formatBps(value: number | null | undefined): string {
  if (value == null || isNaN(value)) return 'N/A';
  return `${formatNumber(value, 2)} bps`;
}

/**
 * Format SOL quantity
 */
export function formatSOL(value: number | null | undefined): string {
  if (value == null || isNaN(value)) return 'N/A';
  return `${formatNumber(value, 4)} SOL`;
}

/**
 * Format timestamp as date/time
 */
export function formatTimestamp(timestamp: number, pattern = 'PPpp'): string {
  return formatDate(new Date(timestamp), pattern);
}

/**
 * Format timestamp as relative time (e.g., "2 minutes ago")
 */
export function formatRelativeTime(timestamp: number): string {
  return formatDistanceToNow(new Date(timestamp), { addSuffix: true });
}

/**
 * Format large numbers with K, M, B suffixes
 */
export function formatCompact(value: number | null | undefined): string {
  if (value == null || isNaN(value)) return 'N/A';
  if (Math.abs(value) >= 1e9) {
    return `${(value / 1e9).toFixed(2)}B`;
  }
  if (Math.abs(value) >= 1e6) {
    return `${(value / 1e6).toFixed(2)}M`;
  }
  if (Math.abs(value) >= 1e3) {
    return `${(value / 1e3).toFixed(2)}K`;
  }
  return formatNumber(value, 2);
}

/**
 * Format seconds as duration
 */
export function formatDuration(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  if (hours > 0) {
    return `${hours}h ${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${secs}s`;
  }
  return `${secs}s`;
}

/**
 * Truncate a transaction signature
 */
export function truncateSignature(sig: string, length = 8): string {
  if (sig.length <= length * 2) return sig;
  return `${sig.slice(0, length)}...${sig.slice(-length)}`;
}
