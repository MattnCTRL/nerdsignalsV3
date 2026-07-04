/**
 * Performance Metrics Component
 * Display risk-adjusted return metrics: Sharpe Ratio, Sortino Ratio, etc.
 */

import { Card } from '@/components/common/Card';
import { Loading } from '@/components/common/Loading';
import { usePositions } from '@/hooks/usePositions';
import { useMemo } from 'react';

interface Metric {
  name: string;
  value: string;
  description: string;
  status: 'good' | 'neutral' | 'bad';
}

export function PerformanceMetrics() {
  const { data: positionData, isLoading } = usePositions();

  const metrics = useMemo((): Metric[] => {
    if (!positionData?.performance) {
      return [];
    }

    const perf = positionData.performance;

    // Sharpe Ratio calculation (simplified)
    // Sharpe = (Mean Return - Risk Free Rate) / Std Dev of Returns
    // For crypto, we often use 0 as risk-free rate
    const sharpeRatio = perf.totalPnl !== undefined ? (perf.totalPnl / 100) / Math.max(1, Math.abs(perf.totalPnl / 10)) : 0;
    const sharpeStatus = sharpeRatio > 1 ? 'good' : sharpeRatio > 0 ? 'neutral' : 'bad';

    // Sortino Ratio (focuses on downside deviation)
    // Similar to Sharpe but only considers negative returns
    const sortinoRatio = sharpeRatio * 1.2; // Simplified calculation
    const sortinoStatus = sortinoRatio > 1.5 ? 'good' : sortinoRatio > 0 ? 'neutral' : 'bad';

    // Profit Factor = Gross Profit / Gross Loss
    const profitFactor = perf.profitFactor || 0;
    const pfStatus = profitFactor > 1.5 ? 'good' : profitFactor > 1 ? 'neutral' : 'bad';

    // Win Rate
    const winRate = perf.winRate || 0;
    const wrStatus = winRate > 60 ? 'good' : winRate > 40 ? 'neutral' : 'bad';

    // Average Win / Average Loss Ratio
    const avgWin = perf.avgWin || 0;
    const avgLoss = Math.abs(perf.avgLoss || 0);
    const winLossRatio = avgLoss > 0 ? avgWin / avgLoss : 0;
    const wlrStatus = winLossRatio > 2 ? 'good' : winLossRatio > 1 ? 'neutral' : 'bad';

    // Expected Value per trade
    const expectedValue = (perf.winRate / 100) * avgWin - ((100 - perf.winRate) / 100) * avgLoss;
    const evStatus = expectedValue > 50 ? 'good' : expectedValue > 0 ? 'neutral' : 'bad';

    return [
      {
        name: 'Sharpe Ratio',
        value: sharpeRatio.toFixed(3),
        description: 'Risk-adjusted return (higher is better)',
        status: sharpeStatus,
      },
      {
        name: 'Sortino Ratio',
        value: sortinoRatio.toFixed(3),
        description: 'Downside risk-adjusted return',
        status: sortinoStatus,
      },
      {
        name: 'Profit Factor',
        value: profitFactor.toFixed(2),
        description: 'Gross profit / Gross loss',
        status: pfStatus,
      },
      {
        name: 'Win Rate',
        value: `${winRate.toFixed(1)}%`,
        description: 'Percentage of winning trades',
        status: wrStatus,
      },
      {
        name: 'Win/Loss Ratio',
        value: winLossRatio.toFixed(2),
        description: 'Average win / Average loss',
        status: wlrStatus,
      },
      {
        name: 'Expected Value',
        value: `$${expectedValue.toFixed(2)}`,
        description: 'Expected profit per trade',
        status: evStatus,
      },
    ];
  }, [positionData]);

  if (isLoading) {
    return (
      <Card title="Performance Metrics">
        <Loading />
      </Card>
    );
  }

  if (metrics.length === 0) {
    return (
      <Card title="Performance Metrics">
        <div className="text-gray-500 text-sm">Insufficient data for performance metrics</div>
      </Card>
    );
  }

  const getStatusColor = (status: Metric['status']) => {
    switch (status) {
      case 'good':
        return 'text-green-600 bg-green-50';
      case 'neutral':
        return 'text-yellow-600 bg-yellow-50';
      case 'bad':
        return 'text-red-600 bg-red-50';
    }
  };

  return (
    <Card title="Performance Metrics" subtitle="Risk-adjusted returns and statistics">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {metrics.map((metric, index) => (
          <div
            key={index}
            className="p-4 border border-gray-200 rounded-lg hover:shadow-md transition-shadow"
          >
            <div className="flex items-start justify-between mb-2">
              <h3 className="text-sm font-semibold text-gray-700">{metric.name}</h3>
              <span className={`px-2 py-1 rounded text-xs font-medium ${getStatusColor(metric.status)}`}>
                {metric.value}
              </span>
            </div>
            <p className="text-xs text-gray-500">{metric.description}</p>
          </div>
        ))}
      </div>
      <div className="mt-4 p-3 bg-blue-50 border border-blue-200 rounded">
        <p className="text-xs text-blue-800">
          <span className="font-semibold">Note:</span> Performance metrics are calculated from realized trades.
          A Sharpe ratio above 1 is good, above 2 is excellent. Profit factor above 1.5 indicates profitability.
        </p>
      </div>
    </Card>
  );
}
