/**
 * VolumeChart Component
 * Trading volume distribution and analysis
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
} from 'recharts';

interface ChartDataPoint {
  time: string;
  timestamp: number;
  buyVolume: number;
  sellVolume: number;
  netVolume: number;
}

export function VolumeChart() {
  const { data: tradesData, isLoading } = useTrades({ limit: 200 });

  if (isLoading) {
    return (
      <Card title="Volume Chart">
        <Loading />
      </Card>
    );
  }

  const trades = tradesData?.data || [];

  if (trades.length === 0) {
    return (
      <Card title="Volume Chart">
        <div className="text-gray-500 text-sm">No trade volume data available</div>
      </Card>
    );
  }

  // Group trades by 5-minute intervals
  const intervalMs = 5 * 60 * 1000; // 5 minutes
  const volumeMap = new Map<number, { buyVolume: number; sellVolume: number }>();

  trades.forEach(trade => {
    const intervalStart = Math.floor(trade.timestamp / intervalMs) * intervalMs;
    const existing = volumeMap.get(intervalStart) || { buyVolume: 0, sellVolume: 0 };

    if (trade.side === 'BUY') {
      existing.buyVolume += trade.baseQty ?? 0;
    } else {
      existing.sellVolume += trade.baseQty ?? 0;
    }

    volumeMap.set(intervalStart, existing);
  });

  // Convert to chart data
  const chartData: ChartDataPoint[] = Array.from(volumeMap.entries())
    .map(([timestamp, { buyVolume, sellVolume }]) => ({
      time: new Date(timestamp).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
      timestamp,
      buyVolume,
      sellVolume,
      netVolume: buyVolume - sellVolume,
    }))
    .sort((a, b) => a.timestamp - b.timestamp);

  // Calculate statistics
  const totalBuyVolume = chartData.reduce((sum, d) => sum + d.buyVolume, 0);
  const totalSellVolume = chartData.reduce((sum, d) => sum + d.sellVolume, 0);
  const totalVolume = totalBuyVolume + totalSellVolume;
  const buyRatio = (totalBuyVolume / totalVolume) * 100;

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      const data = payload[0].payload;
      return (
        <div className="bg-white p-3 border border-gray-300 rounded shadow-lg">
          <p className="text-xs text-gray-600 mb-2">
            {new Date(data.timestamp).toLocaleString()}
          </p>
          <p className="text-sm font-medium text-green-600">
            Buy: {data.buyVolume.toFixed(4)} SOL
          </p>
          <p className="text-sm font-medium text-red-600">
            Sell: {data.sellVolume.toFixed(4)} SOL
          </p>
          <p className="text-sm font-medium text-gray-700 mt-1">
            Net: {data.netVolume > 0 ? '+' : ''}{data.netVolume.toFixed(4)} SOL
          </p>
        </div>
      );
    }
    return null;
  };

  return (
    <Card title="Trading Volume" subtitle="Buy/Sell volume distribution (5-min intervals)">
      <div className="w-full h-80">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={chartData}
            margin={{ top: 5, right: 30, left: 20, bottom: 5 }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
            <XAxis
              dataKey="time"
              stroke="#6b7280"
              style={{ fontSize: '12px' }}
              interval="preserveStartEnd"
              minTickGap={50}
            />
            <YAxis
              stroke="#6b7280"
              style={{ fontSize: '12px' }}
              tickFormatter={(value) => `${value.toFixed(2)}`}
              label={{ value: 'SOL', angle: -90, position: 'insideLeft', style: { fontSize: '12px' } }}
            />
            <Tooltip content={<CustomTooltip />} />
            <Bar dataKey="buyVolume" fill="#22c55e" name="Buy Volume" />
            <Bar dataKey="sellVolume" fill="#ef4444" name="Sell Volume" />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-4 grid grid-cols-4 gap-2 text-xs">
        <div>
          <span className="text-gray-500">Total Buy: </span>
          <span className="font-medium text-green-600">{totalBuyVolume.toFixed(4)} SOL</span>
        </div>
        <div>
          <span className="text-gray-500">Total Sell: </span>
          <span className="font-medium text-red-600">{totalSellVolume.toFixed(4)} SOL</span>
        </div>
        <div>
          <span className="text-gray-500">Total: </span>
          <span className="font-medium text-gray-700">{totalVolume.toFixed(4)} SOL</span>
        </div>
        <div>
          <span className="text-gray-500">Buy %: </span>
          <span className="font-medium text-blue-600">{buyRatio.toFixed(1)}%</span>
        </div>
      </div>
    </Card>
  );
}
