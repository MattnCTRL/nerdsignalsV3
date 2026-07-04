/**
 * Transactions Table Component - Futuristic Design
 * Displays completed transactions with sleek cyberpunk styling
 */

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/api/client';
import { useWSStore } from '@/stores/wsStore';
import { RECENT_FILLS_QUERY_KEY } from '@/components/WebSocketManager';
import { fillGrossPnl, fillNetPnl } from '@/utils/pnl';
import { formatSignedUSD, pnlColorClass } from '@/utils/format';
import type { Fill } from '@/types/api';

export function TransactionsTable() {
  // Get WebSocket data
  const wsFills = useWSStore((state) => state.recentFills);

  // REST load on mount, scoped to the current sim/live mode by default and
  // carrying per-fill realized P&L. WebSocket events (trade_executed /
  // database_operation inserts on trade tables) invalidate this query; the
  // interval is a safety net for missed events or a dropped socket.
  const { data: queryFills, isLoading } = useQuery({
    queryKey: RECENT_FILLS_QUERY_KEY,
    queryFn: async () => {
      const response = await apiClient.get<{ success: boolean; data: Fill[] }>(
        '/trades/recent/latest',
        { params: { limit: 50 } }
      );
      return response.data.data;
    },
    staleTime: 5000,
    refetchInterval: 30000,
  });

  // The query cache is the source of truth (WS fills are merged into it);
  // fall back to the raw WS list only while the query has no data yet.
  // Dedupe by fill id / signature so a WS push can never double a REST row.
  const fills = useMemo(() => {
    const source: Fill[] = queryFills ?? (Array.isArray(wsFills) ? wsFills : []);
    const seen = new Set<string>();
    return source.filter((fill) => {
      const key = String(fill?.id ?? fill?.signature ?? '');
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [queryFills, wsFills]);

  const formatNumber = (value: number | null | undefined, decimals: number = 4) => {
    if (value == null || isNaN(value)) return '—';
    return new Intl.NumberFormat('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value);
  };

  const formatTime = (timestamp: number | null | undefined) => {
    if (timestamp == null) return '—';
    const date = new Date(timestamp);
    return date.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  const shortenSignature = (sig: string | null | undefined) => {
    if (!sig) return '—';
    if (sig.startsWith('SIM_')) {
      return 'SIM-' + sig.slice(4, 12);
    }
    return sig.slice(0, 6) + '...' + sig.slice(-4);
  };

  return (
    <div className="h-full rounded-lg bg-gray-900/60 backdrop-blur-xl border border-blue-500/20 shadow-[0_0_30px_rgba(59,130,246,0.1)] overflow-hidden flex flex-col">
      {/* Header */}
      <div className="flex-none px-4 py-3 bg-gradient-to-r from-blue-500/10 to-purple-500/10 border-b border-blue-500/20">
        <h3 className="text-xs font-bold uppercase tracking-wider text-gray-300">
          Recent Transactions {fills && fills.length > 0 && <span className="text-blue-400">({fills.length})</span>}
        </h3>
      </div>

      {/* Table */}
      <div className="flex-1 overflow-y-auto">
        {isLoading ? (
          <div className="p-8 text-center text-gray-500">
            <div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
            Loading...
          </div>
        ) : fills.length === 0 ? (
          <div className="p-8 text-center text-gray-500">
            <div className="text-4xl mb-2 opacity-20">💱</div>
            <div className="text-sm">No transactions yet</div>
          </div>
        ) : (
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-gray-800/80 backdrop-blur-sm border-b border-gray-700/50">
              <tr>
                <th className="px-3 py-2 text-left font-semibold text-gray-400">TIME</th>
                <th className="px-3 py-2 text-left font-semibold text-gray-400">SIDE</th>
                <th className="px-3 py-2 text-right font-semibold text-gray-400">AMOUNT</th>
                <th className="px-3 py-2 text-right font-semibold text-gray-400">PRICE</th>
                <th className="px-3 py-2 text-right font-semibold text-gray-400">TOTAL</th>
                <th className="px-3 py-2 text-right font-semibold text-gray-400">P&amp;L</th>
                <th className="px-3 py-2 text-left font-semibold text-gray-400">SIGNATURE</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-800/50">
              {fills.map((fill) => {
                const netPnl = fillNetPnl(fill);
                const grossPnl = fillGrossPnl(fill);
                return (
                <tr key={fill.id ?? fill.signature} className="hover:bg-blue-500/5 transition-colors">
                  <td className="px-3 py-2 font-mono text-gray-400 whitespace-nowrap">
                    {formatTime(fill.timestamp)}
                  </td>
                  <td className="px-3 py-2">
                    {fill.side === 'BUY' ? (
                      <span className="px-2 py-1 rounded-md text-[10px] font-bold bg-green-500/20 text-green-400 border border-green-500/30 shadow-[0_0_10px_rgba(34,197,94,0.2)]">
                        BUY
                      </span>
                    ) : (
                      <span className="px-2 py-1 rounded-md text-[10px] font-bold bg-red-500/20 text-red-400 border border-red-500/30 shadow-[0_0_10px_rgba(239,68,68,0.2)]">
                        SELL
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-gray-200">
                    {formatNumber(fill.baseQty, 6)}
                    <span className="text-gray-500 ml-1">SOL</span>
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-gray-200">
                    ${formatNumber(fill.price, 2)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono font-semibold text-gray-200">
                    ${formatNumber(fill.quoteQty, 2)}
                  </td>
                  <td
                    className={`px-3 py-2 text-right font-mono font-semibold ${pnlColorClass(netPnl, 'text-gray-500')}`}
                    title={
                      fill.side === 'SELL' && grossPnl != null
                        ? `Net of fees. Gross: ${formatSignedUSD(grossPnl, 4)}`
                        : undefined
                    }
                  >
                    {fill.side === 'SELL' ? formatSignedUSD(netPnl, 2, '—') : '—'}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      {fill.simulated === 1 && (
                        <span className="text-yellow-400" title="Simulated">⚠</span>
                      )}
                      <span className="font-mono text-gray-500 text-[10px]">
                        {shortenSignature(fill.signature)}
                      </span>
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
