/**
 * Open Lots Table Component - Futuristic Design
 * Displays currently open position lots with sleek styling
 */

import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/api/client';
import { useWSStore } from '@/stores/wsStore';

interface Lot {
  id: number;
  openedFillId: number;
  qtyOriginal: number;
  qtyRemaining: number;
  costBasis: number;
  avgCostPerBase: number;
  openedAt: number;
  status: string;
}

export function OpenLotsTable() {
  // Get WebSocket data
  const wsLots = useWSStore((state) => state.openLots);
  const wsMarketData = useWSStore((state) => state.latestMarketData);

  // Initial fetch only (no polling)
  const { data: initialLots, isLoading } = useQuery({
    queryKey: ['lots', 'open'],
    queryFn: async () => {
      const response = await apiClient.get<{ success: boolean; data: Lot[] }>('/positions/lots');
      return response.data.data;
    },
    staleTime: Infinity,
  });

  const { data: initialMarketData } = useQuery({
    queryKey: ['market', 'latest'],
    queryFn: async () => {
      const response = await apiClient.get('/market/latest');
      return response.data.data;
    },
    staleTime: Infinity,
  });

  // Use WebSocket data if available
  const lots = wsLots || initialLots;
  const marketData = wsMarketData || initialMarketData;

  // Both the WebSocket quote_update payload and REST /market/latest carry the
  // price at quote.priceMid; there is no top-level price field.
  const rawPrice = marketData?.quote?.priceMid ?? initialMarketData?.quote?.priceMid;
  const currentPrice: number | null =
    typeof rawPrice === 'number' && isFinite(rawPrice) && rawPrice > 0 ? rawPrice : null;

  const formatNumber = (value: number | null | undefined, decimals: number = 4) => {
    if (value == null || isNaN(value)) return '—';
    return new Intl.NumberFormat('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value);
  };

  return (
    <div className="h-full rounded-lg bg-gray-900/60 backdrop-blur-xl border border-blue-500/20 shadow-[0_0_30px_rgba(59,130,246,0.1)] overflow-hidden flex flex-col">
      {/* Header */}
      <div className="flex-none px-4 py-3 bg-gradient-to-r from-blue-500/10 to-purple-500/10 border-b border-blue-500/20">
        <h3 className="text-xs font-bold uppercase tracking-wider text-gray-300">
          Open Lots {lots && lots.length > 0 && <span className="text-blue-400">({lots.length})</span>}
        </h3>
      </div>

      {/* Table */}
      <div className="flex-1 overflow-y-auto">
        {isLoading ? (
          <div className="p-8 text-center text-gray-500">
            <div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto mb-2" />
            Loading...
          </div>
        ) : !lots || lots.length === 0 ? (
          <div className="p-8 text-center text-gray-500">
            <div className="text-4xl mb-2 opacity-20">📊</div>
            <div className="text-sm">No open lots</div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-gray-800/80 backdrop-blur-sm border-b border-gray-700/50">
                <tr>
                  <th className="px-2 py-2 text-left font-semibold text-gray-400 text-[10px]">ID</th>
                  <th className="px-2 py-2 text-right font-semibold text-gray-400 text-[10px]">QTY</th>
                  <th className="px-2 py-2 text-right font-semibold text-gray-400 text-[10px]">COST</th>
                  <th className="px-2 py-2 text-right font-semibold text-gray-400 text-[10px]">P&L</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800/50">
                {lots.map((lot) => {
                  const avgCost = lot.avgCostPerBase ?? 0;
                  const pnlPct =
                    currentPrice != null && avgCost > 0
                      ? ((currentPrice - avgCost) / avgCost) * 100
                      : null;

                  return (
                    <tr key={lot.id} className="hover:bg-blue-500/5 transition-colors">
                      <td className="px-2 py-2">
                        <div className="flex items-center gap-1">
                          <div className="w-5 h-5 rounded bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center text-[10px] font-bold">
                            {lot.id}
                          </div>
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right">
                        <div className="font-mono text-[11px] text-gray-200">
                          {formatNumber(lot.qtyRemaining, 4)}
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right">
                        <div className="font-mono text-[11px] text-gray-200">
                          ${formatNumber(lot.avgCostPerBase, 2)}
                        </div>
                      </td>
                      <td className="px-2 py-2 text-right">
                        <div
                          className={`font-mono font-semibold text-[11px] ${
                            pnlPct == null
                              ? 'text-gray-500'
                              : pnlPct >= 0
                                ? 'text-green-400'
                                : 'text-red-400'
                          }`}
                        >
                          {pnlPct == null
                            ? '—'
                            : `${pnlPct >= 0 ? '+' : ''}${formatNumber(pnlPct, 1)}%`}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Footer Summary */}
      {lots && lots.length > 0 && (
        <div className="flex-none px-3 py-2 bg-gray-800/40 border-t border-gray-700/50 text-[10px]">
          <div className="flex justify-between mb-1">
            <span className="text-gray-400">Total:</span>
            <span className="text-gray-200 font-mono">{formatNumber(lots.reduce((sum, lot) => sum + (lot.qtyRemaining ?? 0), 0), 4)} SOL</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-400">Avg:</span>
            <span className="text-gray-200 font-mono">${formatNumber(lots.reduce((sum, lot) => sum + (lot.costBasis ?? 0), 0) / lots.length, 2)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
