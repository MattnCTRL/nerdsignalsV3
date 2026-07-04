/**
 * Null-safe formatting helpers for the Database Monitor page.
 * Raw SQLite rows arrive as arbitrary key/value maps; these helpers turn
 * epoch timestamps into local time and round long floats sensibly.
 */

/** Column names whose numeric values are epoch timestamps. */
const TIMESTAMP_KEY_RE =
  /(^|_)(timestamp|time|ts_ms|created_at|updated_at|confirmed_at|closed_at|opened_at|executed_at|last_updated)$/i;

/** True when a column key + numeric value look like an epoch timestamp. */
export function isTimestampField(key: string, value: unknown): boolean {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 1e9 && // sanity floor: Sep 2001 in seconds
    value < 1e14 && // sanity ceiling: year ~5138 in ms
    TIMESTAMP_KEY_RE.test(key)
  );
}

/**
 * Format an epoch timestamp (seconds or milliseconds) as local time.
 * Same-day values render as time only; older values include a short date.
 */
export function formatEpoch(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const ms = value >= 1e12 ? value : value * 1000;
  const date = new Date(ms);
  if (isNaN(date.getTime())) return String(value);

  const time = date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const sameDay = date.toDateString() === new Date().toDateString();
  if (sameDay) return time;
  return `${date.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}

/** Trim trailing zeros from a fixed-decimal string ("0.020000" -> "0.02"). */
function trimZeros(text: string): string {
  if (!text.includes('.')) return text;
  return text.replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * Format a numeric cell value:
 * - integers verbatim (ids, slots, counts)
 * - |value| >= 1 rounded to 4 decimal places (prices)
 * - small fractions to 6 decimal places
 * - tiny values (<0.001) in scientific notation
 */
export function formatNumericCell(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (Number.isInteger(value)) return String(value);

  const abs = Math.abs(value);
  if (abs >= 1) return trimZeros(value.toFixed(4));
  if (abs >= 0.001) return trimZeros(value.toFixed(6));
  return value.toExponential(3);
}

/**
 * Format any raw SQLite cell value for display. Null-safe.
 */
export function formatCellValue(key: string, value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (isTimestampField(key, value)) return formatEpoch(value);
    return formatNumericCell(value);
  }
  if (typeof value === 'string') return value === '' ? '—' : value;
  try {
    const text = JSON.stringify(value);
    return text.length > 120 ? `${text.slice(0, 120)}…` : text;
  } catch {
    return String(value);
  }
}
