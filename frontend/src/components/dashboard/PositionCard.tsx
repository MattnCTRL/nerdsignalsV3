/**
 * PositionCard Component
 * Show wallet balances (SOL/USDC), position, open lots, unrealized P&L
 */

import { Card } from '@/components/common/Card';
import { Badge } from '@/components/common/Badge';
import { usePositionSummary } from '@/hooks/usePositions';
import { useSimulationStatus } from '@/hooks/useSimulation';
import { useSystemState } from '@/hooks/useSystemState';
import { Loading } from '@/components/common/Loading';
import { formatPercent } from '@/utils/format';
import { BeakerIcon } from '@heroicons/react/24/outline';

export function PositionCard() {
  const { data: positionData, isLoading, error } = usePositionSummary();
  const { data: simulationStatus } = useSimulationStatus();
  const { data: systemState } = useSystemState();

  // Show loading only on first load (no cached data)
  if (isLoading && !positionData) {
    return (
      <Card title="Wallet & Balance">
        <Loading />
      </Card>
    );
  }

  // Show error only if no cached data available
  if (error && !positionData) {
    return (
      <Card title="Wallet & Balance">
        <div className="text-red-600 dark:text-red-400 text-sm">Failed to load data</div>
      </Card>
    );
  }

  if (!positionData) {
    return (
      <Card title="Wallet & Balance">
        <div className="text-gray-600 dark:text-gray-300 text-sm">No data available</div>
      </Card>
    );
  }

  const { summary } = positionData;
  const formatNumber = (num: number | null | undefined) => num != null && !isNaN(num) ? num.toFixed(4) : 'N/A';
  const formatCurrency = (num: number | null | undefined) => num != null && !isNaN(num) ? `$${num.toFixed(2)}` : 'N/A';

  // Get wallet balances - use simulated if in simulation mode, otherwise use real balances
  const isSimulated = simulationStatus?.active || false;
  const solBalance = isSimulated
    ? (simulationStatus?.balances?.sol ?? 0)
    : (systemState?.balances?.sol ?? 0);
  const usdcBalance = isSimulated
    ? (simulationStatus?.balances?.usdc ?? 0)
    : (systemState?.balances?.usdc ?? 0);

  return (
    <Card
      title={
        <div className="flex items-center gap-2">
          <span>Wallet & Balance</span>
          {isSimulated && (
            <Badge variant="warning" size="sm">
              <div className="flex items-center gap-1">
                <BeakerIcon className="w-3 h-3" />
                <span>Simulated</span>
              </div>
            </Badge>
          )}
        </div>
      }
      padding="sm"
      className="h-full"
    >
      <div className="space-y-3 flex flex-col h-full">
        {/* Wallet Balances */}
        <div className="bg-blue-50 dark:bg-blue-950/30 rounded-lg p-3">
          <p className="text-xs font-semibold text-blue-900 dark:text-blue-200 mb-2">Available Balance</p>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <p className="text-xs text-blue-700 dark:text-blue-300">SOL</p>
              <p className="text-lg font-bold text-blue-900 dark:text-blue-100">
                {formatNumber(solBalance)}
              </p>
            </div>
            <div>
              <p className="text-xs text-blue-700 dark:text-blue-300">USDC</p>
              <p className="text-lg font-bold text-blue-900 dark:text-blue-100">
                {formatCurrency(usdcBalance)}
              </p>
            </div>
          </div>
        </div>

        {/* Position Display */}
        <div className="bg-gray-50 dark:bg-gray-800/50 rounded-lg p-3">
          <p className="text-xs font-semibold text-gray-700 dark:text-gray-200 mb-2">Current Position</p>
          <p className="text-xl font-bold text-gray-900 dark:text-white">
            {formatNumber(summary.totalQty)} SOL
          </p>
          <p className="text-xs text-gray-600 dark:text-gray-300 mt-1">
            {summary.openLots} {summary.openLots === 1 ? 'lot' : 'lots'} open
          </p>
        </div>

        {/* Unrealized P&L */}
        <div className={`rounded-lg p-3 ${summary.unrealizedPnl >= 0 ? 'bg-green-50 dark:bg-green-950/30' : 'bg-red-50 dark:bg-red-950/30'}`}>
          <p className="text-xs font-semibold mb-2 ${summary.unrealizedPnl >= 0 ? 'text-green-900 dark:text-green-200' : 'text-red-900 dark:text-red-200'}">Unrealized P&L</p>
          <p className={`text-xl font-bold ${summary.unrealizedPnl >= 0 ? 'text-green-700 dark:text-green-300' : 'text-red-700 dark:text-red-300'}`}>
            {summary.unrealizedPnl > 0 ? '+' : ''}{formatCurrency(summary.unrealizedPnl)}
          </p>
          <p className={`text-xs mt-1 ${summary.unrealizedPnl >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
            {formatPercent(summary.unrealizedPnlPct / 100)}
          </p>
        </div>
      </div>
    </Card>
  );
}
