/**
 * PerformanceCard Component
 * Display win rate, profit factor, total P&L, avg win/loss
 */

import { Card } from '@/components/common/Card';
import { usePositionSummary } from '@/hooks/usePositions';
import { Loading } from '@/components/common/Loading';

export function PerformanceCard() {
  const { data: positionData, isLoading, error } = usePositionSummary();

  // Show loading only on first load (no cached data)
  if (isLoading && !positionData) {
    return (
      <Card title="Performance">
        <Loading />
      </Card>
    );
  }

  // Show error only if no cached data available
  if (error && !positionData) {
    return (
      <Card title="Performance">
        <div className="text-red-600 text-sm">Failed to load performance data</div>
      </Card>
    );
  }

  if (!positionData) {
    return (
      <Card title="Performance">
        <div className="text-gray-500 dark:text-gray-400 text-sm">No performance data available</div>
      </Card>
    );
  }

  const { performance } = positionData;
  const formatCurrency = (num: number | null | undefined) => (num != null && !isNaN(num)) ? `$${num.toFixed(2)}` : 'N/A';
  const formatPercent = (num: number | null | undefined) => (num != null && !isNaN(num)) ? `${num.toFixed(2)}%` : 'N/A';

  return (
    <Card title="Trading Performance" padding="sm" className="h-full">
      <div className="space-y-3 flex flex-col h-full">
        {/* Total P&L - Main Feature */}
        <div className={`rounded-lg p-3 flex-1 flex flex-col justify-center ${performance.totalPnl >= 0 ? 'bg-green-50 dark:bg-green-900/20' : 'bg-red-50 dark:bg-red-900/20'}`}>
          <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Total P&L</p>
          <p className={`text-2xl font-bold ${performance.totalPnl >= 0 ? 'text-green-600' : 'text-red-600'}`}>
            {performance.totalPnl > 0 ? '+' : ''}{formatCurrency(performance.totalPnl)}
          </p>
        </div>

        {/* Win Rate */}
        <div className={`rounded-lg p-3 ${performance.winRate >= 50 ? 'bg-green-50 dark:bg-green-900/20' : 'bg-yellow-50 dark:bg-yellow-900/20'}`}>
          <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Win Rate</p>
          <p className={`text-xl font-bold ${performance.winRate >= 50 ? 'text-green-600' : 'text-yellow-600'}`}>
            {formatPercent(performance.winRate)}
          </p>
          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
            {performance.winningTrades}W / {performance.losingTrades}L
          </p>
        </div>

        {/* Bottom Stats Grid */}
        <div className="grid grid-cols-2 gap-3 pt-3 border-t border-gray-200 dark:border-gray-700">
          <div>
            <p className="text-xs text-gray-500 dark:text-gray-400">Avg Win</p>
            <p className="text-sm font-semibold text-green-600 mt-1">
              +{formatCurrency(performance.avgWin)}
            </p>
          </div>
          <div>
            <p className="text-xs text-gray-500 dark:text-gray-400">Avg Loss</p>
            <p className="text-sm font-semibold text-red-600 mt-1">
              {formatCurrency(performance.avgLoss)}
            </p>
          </div>
        </div>
      </div>
    </Card>
  );
}
