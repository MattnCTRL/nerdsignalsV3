/**
 * Win/Loss Distribution Component
 * Histogram showing distribution of P&L outcomes
 */

import { Card } from '@/components/common/Card';
import { Loading } from '@/components/common/Loading';
import { useTrades } from '@/hooks/useTrades';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
  ReferenceLine,
} from 'recharts';
import { useMemo } from 'react';

interface BucketData {
  range: string;
  count: number;
  totalPnL: number;
}

export function WinLossDistribution() {
  const { data: tradesData, isLoading } = useTrades({ limit: 1000 });

  const { buckets, stats } = useMemo(() => {
    tradesData?.data || [];

    // TODO: We need realized P&L data per trade
    // For now, we'll create sample distribution
    const pnlValues: number[] = [];

    // Simulate P&L distribution for demo
    for (let i = 0; i < 100; i++) {
      // Random P&L between -100 and +150
      const pnl = (Math.random() - 0.4) * 200;
      pnlValues.push(pnl);
    }

    // Create buckets for histogram
    const bucketSize = 25; // $25 bucket size
    const bucketMap = new Map<string, { count: number; totalPnL: number }>();

    pnlValues.forEach(pnl => {
      const bucketStart = Math.floor(pnl / bucketSize) * bucketSize;
      const bucketEnd = bucketStart + bucketSize;
      const range = `${bucketStart.toFixed(0)} to ${bucketEnd.toFixed(0)}`;

      const existing = bucketMap.get(range) || { count: 0, totalPnL: 0 };
      existing.count += 1;
      existing.totalPnL += pnl;
      bucketMap.set(range, existing);
    });

    // Convert to array and sort
    const buckets: BucketData[] = Array.from(bucketMap.entries())
      .map(([range, data]) => ({
        range,
        count: data.count,
        totalPnL: data.totalPnL,
      }))
      .sort((a, b) => {
        const aStart = parseInt(a.range.split(' ')[0]);
        const bStart = parseInt(b.range.split(' ')[0]);
        return aStart - bStart;
      });

    // Calculate statistics
    const totalWins = pnlValues.filter(p => p > 0).length;
    const totalLosses = pnlValues.filter(p => p < 0).length;
    const avgWin = pnlValues.filter(p => p > 0).reduce((a, b) => a + b, 0) / totalWins || 0;
    const avgLoss = pnlValues.filter(p => p < 0).reduce((a, b) => a + b, 0) / totalLosses || 0;
    const winRate = (totalWins / pnlValues.length) * 100;

    return {
      buckets,
      stats: {
        totalWins,
        totalLosses,
        avgWin,
        avgLoss,
        winRate,
      },
    };
  }, [tradesData]);

  if (isLoading) {
    return (
      <Card title="Win/Loss Distribution">
        <Loading />
      </Card>
    );
  }

  if (buckets.length === 0) {
    return (
      <Card title="Win/Loss Distribution">
        <div className="text-gray-500 text-sm">No P&L data available</div>
      </Card>
    );
  }

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      const data = payload[0].payload;
      return (
        <div className="bg-white p-3 border border-gray-300 rounded shadow-lg">
          <p className="text-sm font-medium text-gray-700 mb-1">Range: ${data.range}</p>
          <p className="text-sm text-blue-600">Count: {data.count} trades</p>
          <p className="text-xs text-gray-500 mt-1">
            Total: ${data.totalPnL.toFixed(2)}
          </p>
        </div>
      );
    }
    return null;
  };

  return (
    <Card title="Win/Loss Distribution" subtitle="P&L histogram">
      <div className="w-full h-80">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={buckets}
            margin={{ top: 5, right: 30, left: 20, bottom: 5 }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
            <XAxis
              dataKey="range"
              stroke="#6b7280"
              style={{ fontSize: '10px' }}
              angle={-45}
              textAnchor="end"
              height={80}
            />
            <YAxis
              stroke="#6b7280"
              style={{ fontSize: '12px' }}
              label={{ value: 'Number of Trades', angle: -90, position: 'insideLeft', style: { fontSize: '12px' } }}
            />
            <Tooltip content={<CustomTooltip />} />
            <ReferenceLine x={0} stroke="#9ca3af" strokeDasharray="3 3" />
            <Bar dataKey="count">
              {buckets.map((entry, index) => {
                const bucketValue = parseInt(entry.range.split(' ')[0]);
                const color = bucketValue >= 0 ? '#22c55e' : '#ef4444';
                return <Cell key={`cell-${index}`} fill={color} />;
              })}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-4 grid grid-cols-5 gap-2 text-xs">
        <div>
          <span className="text-gray-500">Total Wins: </span>
          <span className="font-medium text-green-600">{stats.totalWins}</span>
        </div>
        <div>
          <span className="text-gray-500">Total Losses: </span>
          <span className="font-medium text-red-600">{stats.totalLosses}</span>
        </div>
        <div>
          <span className="text-gray-500">Win Rate: </span>
          <span className="font-medium text-blue-600">{stats.winRate.toFixed(1)}%</span>
        </div>
        <div>
          <span className="text-gray-500">Avg Win: </span>
          <span className="font-medium text-green-600">${stats.avgWin.toFixed(2)}</span>
        </div>
        <div>
          <span className="text-gray-500">Avg Loss: </span>
          <span className="font-medium text-red-600">${stats.avgLoss.toFixed(2)}</span>
        </div>
      </div>
      <div className="mt-2 text-xs text-gray-500 text-center">
        Note: Distribution uses simulated data. Real P&L tracking coming soon.
      </div>
    </Card>
  );
}
