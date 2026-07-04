/**
 * RSIChart Component
 * RSI indicator with overbought/oversold zones
 */

import { Card } from '@/components/common/Card';
import { Loading } from '@/components/common/Loading';
import { useRSIHistory } from '@/hooks/useMarketData';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceLine,
  ReferenceArea,
} from 'recharts';

interface ChartDataPoint {
  timestamp: number;
  time: string;
  rsi: number;
}

export function RSIChart() {
  const { data: rsiData, isLoading } = useRSIHistory(200);

  if (isLoading) {
    return (
      <Card title="RSI Chart">
        <Loading />
      </Card>
    );
  }

  if (!rsiData || rsiData.length === 0) {
    return (
      <Card title="RSI Chart">
        <div className="text-gray-500 text-sm">No RSI data available</div>
      </Card>
    );
  }

  // Transform data for chart
  const chartData: ChartDataPoint[] = rsiData.map((record) => ({
    timestamp: record.timestamp,
    time: new Date(record.timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    }),
    rsi: record.rsiValue,
  }));

  const currentRSI = chartData[chartData.length - 1]?.rsi || 50;

  // Determine RSI zone
  let rsiZone = 'Neutral';
  let rsiColor = '#6b7280';
  if (currentRSI > 70) {
    rsiZone = 'Overbought';
    rsiColor = '#ef4444';
  } else if (currentRSI < 30) {
    rsiZone = 'Oversold';
    rsiColor = '#22c55e';
  }

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      const rsi = payload[0].value;
      let zone = 'Neutral';
      let color = '#6b7280';

      if (rsi > 70) {
        zone = 'Overbought';
        color = '#ef4444';
      } else if (rsi < 30) {
        zone = 'Oversold';
        color = '#22c55e';
      }

      return (
        <div className="bg-white p-3 border border-gray-300 rounded shadow-lg">
          <p className="text-xs text-gray-600 mb-1">
            {new Date(payload[0].payload.timestamp).toLocaleString()}
          </p>
          <p className="text-sm font-medium" style={{ color }}>
            RSI: {rsi.toFixed(2)}
          </p>
          <p className="text-xs text-gray-500">{zone}</p>
        </div>
      );
    }
    return null;
  };

  return (
    <Card title="RSI Indicator" subtitle="Relative Strength Index with zones">
      <div className="w-full h-80">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={chartData}
            margin={{ top: 5, right: 30, left: 20, bottom: 5 }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />

            {/* Overbought zone (70-100) */}
            <ReferenceArea y1={70} y2={100} fill="#ef4444" fillOpacity={0.1} />

            {/* Oversold zone (0-30) */}
            <ReferenceArea y1={0} y2={30} fill="#22c55e" fillOpacity={0.1} />

            {/* Reference lines */}
            <ReferenceLine y={70} stroke="#ef4444" strokeDasharray="3 3" />
            <ReferenceLine y={50} stroke="#9ca3af" strokeDasharray="3 3" />
            <ReferenceLine y={30} stroke="#22c55e" strokeDasharray="3 3" />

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
              domain={[0, 100]}
              ticks={[0, 30, 50, 70, 100]}
            />
            <Tooltip content={<CustomTooltip />} />
            <Line
              type="monotone"
              dataKey="rsi"
              stroke="#3b82f6"
              strokeWidth={2}
              dot={false}
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-4 text-xs">
        <div>
          <span className="text-gray-500">Current RSI: </span>
          <span className="font-medium" style={{ color: rsiColor }}>
            {currentRSI.toFixed(2)}
          </span>
        </div>
        <div>
          <span className="text-gray-500">Zone: </span>
          <span className="font-medium" style={{ color: rsiColor }}>
            {rsiZone}
          </span>
        </div>
        <div className="text-gray-500 text-right">
          {chartData.length} data points
        </div>
      </div>
    </Card>
  );
}
