/**
 * Equity Curve Component
 * Display account value over time
 */

import { Card } from '@/components/common/Card';
import { Loading } from '@/components/common/Loading';
import { useTrades } from '@/hooks/useTrades';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
  ReferenceLine,
} from 'recharts';

interface EquityPoint {
  timestamp: number;
  time: string;
  realizedPnL: number;
  cumulativePnL: number;
}

export function EquityCurve() {
  const { data: tradesData, isLoading } = useTrades({ limit: 1000 });

  if (isLoading) {
    return (
      <Card title="Equity Curve">
        <Loading />
      </Card>
    );
  }

  const trades = tradesData?.data || [];

  if (trades.length === 0) {
    return (
      <Card title="Equity Curve">
        <div className="text-gray-500 text-sm">No trade data available for equity curve</div>
      </Card>
    );
  }

  // Calculate cumulative P&L over time
  // For each SELL trade, we realize profit/loss
  let cumulativePnL = 0;
  const equityData: EquityPoint[] = [];

  trades.forEach(trade => {
    if (trade.side === 'SELL') {
      // This is a simplified calculation - in reality, we'd need to track lots
      // For now, we'll use a proxy calculation based on trade price vs average entry
      const realizedPnL = 0; // TODO: Calculate actual realized P&L from lots
      cumulativePnL += realizedPnL;
    }

    equityData.push({
      timestamp: trade.timestamp,
      time: new Date(trade.timestamp).toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }),
      realizedPnL: 0, // TODO: Get actual realized P&L
      cumulativePnL,
    });
  });

  // Calculate statistics
  const maxEquity = Math.max(...equityData.map(d => d.cumulativePnL));
  const minEquity = Math.min(...equityData.map(d => d.cumulativePnL));
  const currentEquity = equityData[equityData.length - 1]?.cumulativePnL || 0;
  const totalReturn = currentEquity;

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      return (
        <div className="bg-white p-3 border border-gray-300 rounded shadow-lg">
          <p className="text-xs text-gray-600 mb-1">
            {new Date(payload[0].payload.timestamp).toLocaleString()}
          </p>
          <p className="text-sm font-medium text-blue-600">
            Cumulative P&L: ${payload[0].value.toFixed(2)}
          </p>
        </div>
      );
    }
    return null;
  };

  return (
    <Card title="Equity Curve" subtitle="Account value over time">
      <div className="w-full h-80">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={equityData}
            margin={{ top: 5, right: 30, left: 20, bottom: 5 }}
          >
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />
            <XAxis
              dataKey="time"
              stroke="#6b7280"
              style={{ fontSize: '12px' }}
              interval="preserveStartEnd"
              minTickGap={100}
            />
            <YAxis
              stroke="#6b7280"
              style={{ fontSize: '12px' }}
              tickFormatter={(value) => `$${value.toFixed(0)}`}
            />
            <Tooltip content={<CustomTooltip />} />
            <Legend wrapperStyle={{ fontSize: '14px' }} />
            <ReferenceLine y={0} stroke="#9ca3af" strokeDasharray="3 3" />
            <Line
              type="monotone"
              dataKey="cumulativePnL"
              stroke="#3b82f6"
              strokeWidth={2}
              dot={false}
              name="Cumulative P&L"
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-4 grid grid-cols-4 gap-4 text-xs">
        <div>
          <span className="text-gray-500">Current: </span>
          <span className={`font-medium ${currentEquity >= 0 ? 'text-green-600' : 'text-red-600'}`}>
            ${currentEquity.toFixed(2)}
          </span>
        </div>
        <div>
          <span className="text-gray-500">Peak: </span>
          <span className="font-medium text-blue-600">${maxEquity.toFixed(2)}</span>
        </div>
        <div>
          <span className="text-gray-500">Trough: </span>
          <span className="font-medium text-gray-700">${minEquity.toFixed(2)}</span>
        </div>
        <div>
          <span className="text-gray-500">Return: </span>
          <span className={`font-medium ${totalReturn >= 0 ? 'text-green-600' : 'text-red-600'}`}>
            ${totalReturn.toFixed(2)}
          </span>
        </div>
      </div>
      <div className="mt-2 text-xs text-gray-500 text-center">
        Note: This is a simplified equity curve. Full P&L tracking coming soon.
      </div>
    </Card>
  );
}
