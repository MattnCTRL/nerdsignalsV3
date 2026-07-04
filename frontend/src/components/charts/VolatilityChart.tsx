/**
 * VolatilityChart Component
 * Line/area chart showing historical volatility visualization
 */

import { Card } from '@/components/common/Card';
import { Loading } from '@/components/common/Loading';
import { useVolatilityHistory } from '@/hooks/useMarketData';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
} from 'recharts';

interface ChartDataPoint {
  timestamp: number;
  time: string;
  volatility: number;
}

export function VolatilityChart() {
  const { data: volData, isLoading } = useVolatilityHistory(200);

  if (isLoading) {
    return (
      <Card title="Volatility Chart">
        <Loading />
      </Card>
    );
  }

  if (!volData || volData.length === 0) {
    return (
      <Card title="Volatility Chart">
        <div className="text-gray-500 text-sm">No volatility data available</div>
      </Card>
    );
  }

  // Transform data for chart
  const chartData: ChartDataPoint[] = volData.map((record) => ({
    timestamp: record.timestamp,
    time: new Date(record.timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    }),
    volatility: record.volatility * 100, // Convert to percentage
  }));

  // Calculate statistics
  const volatilities = chartData.map(d => d.volatility);
  const avgVolatility = volatilities.reduce((a, b) => a + b, 0) / volatilities.length;
  const currentVolatility = volatilities[volatilities.length - 1];

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      return (
        <div className="bg-white p-3 border border-gray-300 rounded shadow-lg">
          <p className="text-xs text-gray-600 mb-1">
            {new Date(payload[0].payload.timestamp).toLocaleString()}
          </p>
          <p className="text-sm font-medium text-purple-600">
            Volatility: {payload[0].value.toFixed(3)}%
          </p>
        </div>
      );
    }
    return null;
  };

  return (
    <Card title="Historical Volatility" subtitle="Realized volatility over time">
      <div className="w-full h-80">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={chartData}
            margin={{ top: 5, right: 30, left: 20, bottom: 5 }}
          >
            <defs>
              <linearGradient id="colorVolatility" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#a855f7" stopOpacity={0.8} />
                <stop offset="95%" stopColor="#a855f7" stopOpacity={0.1} />
              </linearGradient>
            </defs>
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
              tickFormatter={(value) => `${value.toFixed(2)}%`}
            />
            <Tooltip content={<CustomTooltip />} />
            <ReferenceLine
              y={avgVolatility}
              stroke="#9333ea"
              strokeDasharray="5 5"
              label={{
                value: `Avg: ${avgVolatility.toFixed(3)}%`,
                position: 'right',
                fill: '#9333ea',
                fontSize: 12,
              }}
            />
            <Area
              type="monotone"
              dataKey="volatility"
              stroke="#a855f7"
              strokeWidth={2}
              fill="url(#colorVolatility)"
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-4 grid grid-cols-2 gap-4 text-xs">
        <div>
          <span className="text-gray-500">Current: </span>
          <span className="font-medium text-purple-600">{currentVolatility.toFixed(3)}%</span>
        </div>
        <div>
          <span className="text-gray-500">Average: </span>
          <span className="font-medium text-gray-700">{avgVolatility.toFixed(3)}%</span>
        </div>
      </div>
    </Card>
  );
}
