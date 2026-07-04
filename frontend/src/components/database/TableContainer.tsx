/**
 * TableContainer — one database table card on the Database Monitor page.
 * V3 dark styling: navy glass surfaces, monospace numerics, live activity
 * pulse driven by the parent's WebSocket / row-count change detection.
 */

import React from 'react';
import { formatCellValue, formatEpoch } from './format';

export type TableCategory = 'market' | 'trading' | 'algorithm' | 'system';

const CATEGORY_STYLES: Record<TableCategory, { badge: string; label: string }> = {
  market: {
    badge: 'bg-cyan-500/10 text-cyan-400 border-cyan-500/30',
    label: 'Market',
  },
  trading: {
    badge: 'bg-green-500/10 text-green-400 border-green-500/30',
    label: 'Trading',
  },
  algorithm: {
    badge: 'bg-purple-500/10 text-purple-400 border-purple-500/30',
    label: 'Algorithm',
  },
  system: {
    badge: 'bg-amber-500/10 text-amber-400 border-amber-500/30',
    label: 'System',
  },
};

const OPERATION_STYLES: Record<string, string> = {
  INSERT: 'bg-green-500/15 text-green-400 border-green-500/30',
  UPDATE: 'bg-blue-500/15 text-blue-400 border-blue-500/30',
  DELETE: 'bg-red-500/15 text-red-400 border-red-500/30',
};

interface TableContainerProps {
  /** Physical table name, e.g. "ema_history" */
  name: string;
  /** Human-readable label, e.g. "EMA History" */
  label: string;
  category: TableCategory;
  rowCount: number;
  /** Latest rows, most recent first; only the first 2 are rendered */
  latestRows: Record<string, unknown>[];
  /** True while writes have been observed within the activity window */
  isWriting: boolean;
  lastOp: 'INSERT' | 'UPDATE' | 'DELETE' | null;
  /** Epoch ms of the most recent observed write, if any */
  lastOpAt: number | null;
  /** Rows added recently (0 hides the chip) */
  delta: number;
}

export const TableContainer: React.FC<TableContainerProps> = ({
  name,
  label,
  category,
  rowCount,
  latestRows,
  isWriting,
  lastOp,
  lastOpAt,
  delta,
}) => {
  const categoryStyle = CATEGORY_STYLES[category] ?? CATEGORY_STYLES.system;
  const rows = Array.isArray(latestRows) ? latestRows.slice(0, 2) : [];

  return (
    <div
      className={`rounded-xl border backdrop-blur-xl bg-gradient-to-br from-gray-900/80 via-blue-950/30 to-gray-900/80 p-4 transition-all duration-500 ${
        isWriting
          ? 'border-green-500/40 shadow-[0_0_20px_rgba(34,197,94,0.15)]'
          : 'border-blue-500/30'
      }`}
    >
      {/* Header: table name + category | row count */}
      <div className="flex items-start justify-between gap-3 pb-3 border-b border-blue-500/20">
        <div className="min-w-0">
          <h3 className="font-mono text-base font-semibold text-gray-100 truncate" title={name}>
            {name}
          </h3>
          <div className="flex items-center gap-2 mt-1">
            <span className="text-xs text-gray-400 truncate">{label}</span>
            <span
              className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium border whitespace-nowrap ${categoryStyle.badge}`}
            >
              {categoryStyle.label}
            </span>
          </div>
        </div>

        <div className="text-right flex-none">
          <div className="flex items-center justify-end gap-2">
            {delta > 0 && (
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-mono font-medium bg-green-500/10 text-green-400 border border-green-500/30 animate-scale-in">
                +{delta.toLocaleString()}
              </span>
            )}
            <span className="font-mono text-xl font-bold text-gray-100 tabular-nums">
              {(rowCount ?? 0).toLocaleString()}
            </span>
          </div>
          <div className="text-[10px] text-gray-500 uppercase tracking-widest mt-0.5">rows</div>
        </div>
      </div>

      {/* Latest entries */}
      <div className="mt-3 space-y-2">
        <div className="text-[10px] uppercase tracking-widest text-gray-500">Latest entries</div>
        {rows.length === 0 ? (
          <div className="text-center py-4 text-xs text-gray-500 bg-gray-950/40 rounded-lg border border-blue-500/10">
            No data yet
          </div>
        ) : (
          rows.map((row, index) => {
            const entries = Object.entries(row ?? {}).slice(0, 6);
            const rowKey =
              (row as any)?.id ?? (row as any)?.timestamp ?? (row as any)?.ts_ms ?? index;
            return (
              <div
                key={`${name}-${rowKey}-${index}`}
                className="bg-gray-950/60 rounded-lg p-2.5 border border-blue-500/15"
              >
                <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                  {entries.map(([key, value]) => {
                    const formatted = formatCellValue(key, value);
                    return (
                      <div key={key} className="min-w-0">
                        <div className="text-[10px] text-gray-500 truncate" title={key}>
                          {key}
                        </div>
                        <div
                          className="font-mono text-xs text-gray-300 tabular-nums truncate"
                          title={formatted}
                        >
                          {formatted}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Activity footer */}
      <div className="mt-3 pt-3 border-t border-blue-500/20 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="text-[10px] uppercase tracking-widest text-gray-500">Activity</span>
          {isWriting && lastOp && (
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                OPERATION_STYLES[lastOp] ?? OPERATION_STYLES.INSERT
              }`}
            >
              {lastOp}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {lastOpAt != null && (
            <span className="font-mono text-[10px] text-gray-500 tabular-nums">
              {formatEpoch(lastOpAt)}
            </span>
          )}
          {isWriting ? (
            <>
              <span className="relative flex w-2 h-2">
                <span className="absolute inline-flex w-full h-full rounded-full bg-green-500 opacity-60 animate-ping" />
                <span className="relative inline-flex w-2 h-2 rounded-full bg-green-500" />
              </span>
              <span className="text-xs font-medium text-green-400">Writing</span>
            </>
          ) : (
            <>
              <span className="w-2 h-2 rounded-full bg-gray-600" />
              <span className="text-xs text-gray-500">Idle</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
