/**
 * Trades Page
 * Trade history with P&L summary and table
 */

import { Card } from '@/components/common/Card';
import { Badge } from '@/components/common/Badge';
import { Loading } from '@/components/common/Loading';
import { useTrades, useTradesSummary } from '@/hooks/useTrades';
import {
  formatNumber,
  formatUSD,
  formatSignedUSD,
  normalizeWinRatePct,
} from '@/utils/format';
import { fillGrossPnl, fillNetPnl } from '@/utils/pnl';
import { useState } from 'react';

/** Text color for signed P&L values (light + dark theme) */
function pnlTextClass(value: number | null | undefined): string {
  if (value == null || isNaN(value)) return 'text-gray-500 dark:text-gray-400';
  if (value > 0) return 'text-green-600 dark:text-green-400';
  if (value < 0) return 'text-red-600 dark:text-red-400';
  return 'text-gray-500 dark:text-gray-400';
}

export function Trades() {
  const [page, setPage] = useState(1);
  const limit = 20;
  const { data: tradesData, isLoading, error } = useTrades({ page, limit });
  const { data: summary } = useTradesSummary();

  // Net of fees is the honest number; fall back to gross for older backends
  const netPnl = summary?.realizedPnlNet ?? null;
  const grossPnl = summary?.realizedPnlGross ?? summary?.totalPnl ?? null;
  const headlinePnl = netPnl ?? grossPnl;
  const headlineIsNet = netPnl != null;
  const feesTotal = summary?.feesTotal ?? null;
  const winRatePct = normalizeWinRatePct(summary?.winRate);
  const tradeCount = summary?.totalTrades ?? null;
  const netToday = summary?.realizedPnlNetToday ?? null;

  const headlineTooltip = [
    headlineIsNet
      ? 'Realized P&L net of fees'
      : 'Realized P&L GROSS of fees (net unavailable from backend)',
    grossPnl != null ? `Gross: ${formatSignedUSD(grossPnl)}` : null,
    feesTotal != null ? `Fees: ${formatUSD(feesTotal)}` : null,
  ]
    .filter(Boolean)
    .join(' | ');

  const summaryTiles = [
    {
      label: headlineIsNet ? 'Net P&L' : 'P&L (gross)',
      value: formatSignedUSD(headlinePnl, 2, '—'),
      valueClass: `text-2xl font-bold tabular-nums ${pnlTextClass(headlinePnl)}`,
      sub:
        netToday != null
          ? `Today: ${formatSignedUSD(netToday)}`
          : headlineIsNet
            ? 'net of fees'
            : 'before fees',
      title: headlineTooltip,
    },
    {
      label: 'Fees Paid',
      value: feesTotal == null ? '—' : formatUSD(feesTotal),
      valueClass: 'text-2xl font-bold tabular-nums text-gray-900 dark:text-gray-100',
      sub: 'total transaction fees',
      title: 'Total transaction fees paid (USD)',
    },
    {
      label: 'Win Rate',
      value: winRatePct == null ? '—' : `${formatNumber(winRatePct, 1)}%`,
      valueClass: 'text-2xl font-bold tabular-nums text-gray-900 dark:text-gray-100',
      sub: 'closed trades',
      title: 'Share of closed trades with positive net P&L',
    },
    {
      label: 'Trades',
      value: tradeCount == null ? '—' : formatNumber(tradeCount, 0),
      valueClass: 'text-2xl font-bold tabular-nums text-gray-900 dark:text-gray-100',
      sub:
        summary != null
          ? `${formatNumber(summary.totalBuys ?? 0, 0)} buys / ${formatNumber(summary.totalSells ?? 0, 0)} sells`
          : undefined,
      title: 'Total number of fills',
    },
  ];

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="space-y-6">
        {/* Page Title */}
        <div>
          <h1 className="text-3xl font-bold text-gray-900 dark:text-white">Trade History</h1>
          <p className="text-gray-600 dark:text-gray-400 mt-1">View all executed trades</p>
        </div>

        {/* P&L Summary Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {summaryTiles.map((tile) => (
            <div
              key={tile.label}
              className="rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 p-4"
              title={tile.title}
            >
              <div className="text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">
                {tile.label}
              </div>
              <div className={`mt-1 ${tile.valueClass}`}>{tile.value}</div>
              {tile.sub && (
                <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">{tile.sub}</div>
              )}
            </div>
          ))}
        </div>

        {/* Trades Table */}
        <Card>
          {isLoading && <Loading />}

          {error && (
            <div className="text-red-600 text-sm">Failed to load trades</div>
          )}

          {tradesData && (
            <>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-700">
                  <thead className="bg-gray-50 dark:bg-gray-800">
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                        Time
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                        Side
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                        Quantity
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                        Price
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                        Notional
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                        Fee
                      </th>
                      <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                        P&L
                      </th>
                    </tr>
                  </thead>
                  <tbody className="bg-white dark:bg-gray-900 divide-y divide-gray-200 dark:divide-gray-700">
                    {tradesData.data.map((trade) => {
                      const netPnlValue = fillNetPnl(trade);
                      const grossPnlValue = fillGrossPnl(trade);
                      return (
                        <tr key={trade.id} className="hover:bg-gray-50 dark:hover:bg-gray-800">
                          <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                            {new Date(trade.timestamp).toLocaleString()}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <Badge
                                variant={trade.side === 'BUY' ? 'success' : 'danger'}
                                size="sm"
                              >
                                {trade.side}
                              </Badge>
                              {trade.simulated === 1 && (
                                <Badge variant="warning" size="sm">SIM</Badge>
                              )}
                            </div>
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                            {formatNumber(trade.baseQty, 4)}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                            {formatUSD(trade.price, 4)}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-900 dark:text-gray-100">
                            {formatUSD(trade.quoteQty, 2)}
                          </td>
                          <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500 dark:text-gray-400">
                            {formatUSD(trade.fee, 4)}
                          </td>
                          <td
                            className={`px-6 py-4 whitespace-nowrap text-sm text-right font-medium tabular-nums ${pnlTextClass(netPnlValue)}`}
                            title={
                              trade.side === 'SELL' && grossPnlValue != null
                                ? `Gross (before fees): ${formatSignedUSD(grossPnlValue, 4)}`
                                : undefined
                            }
                          >
                            {trade.side === 'SELL'
                              ? formatSignedUSD(netPnlValue, 2, '—')
                              : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              <div className="px-6 py-4 border-t border-gray-200 dark:border-gray-700 flex items-center justify-between">
                <div className="text-sm text-gray-700 dark:text-gray-300">
                  Showing page {tradesData.pagination.page} of {Math.max(tradesData.pagination.totalPages ?? 1, 1)}
                  {' '}({tradesData.pagination.total ?? 0} total trades)
                </div>
                <div className="flex space-x-2">
                  <button
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                    disabled={page === 1}
                    className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Previous
                  </button>
                  <button
                    onClick={() => setPage(p => Math.min(Math.max(tradesData.pagination.totalPages ?? 1, 1), p + 1))}
                    disabled={page >= (tradesData.pagination.totalPages ?? 1)}
                    className="px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-md text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    Next
                  </button>
                </div>
              </div>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
