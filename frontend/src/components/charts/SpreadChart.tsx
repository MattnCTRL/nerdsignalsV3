/**
 * SpreadChart Component
 * Bid-ask spread analysis over time
 */

import { Card } from '@/components/common/Card';
import { Loading } from '@/components/common/Loading';
import { useRecentQuotes } from '@/hooks/useMarketData';
import {
  LineChart,
  Line,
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
  spreadPct: number;
  spreadUsdc: number;
}

export function SpreadChart() {
  const { data: quotes, isLoading } = useRecentQuotes(200);

  if (isLoading) {
    return (
      <Card title="Spread Chart">
        <Loading />
      </Card>
    );
  }

  if (!quotes || quotes.length === 0) {
    return (
      <Card title="Spread Chart">
        <div className="text-gray-500 text-sm">No spread data available</div>
      </Card>
    );
  }

  // Transform data for chart
  const chartData: ChartDataPoint[] = quotes.map((quote) => ({
    timestamp: quote.timestamp,
    time: new Date(quote.timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    }),
    spreadPct: quote.spreadBps / 100, // Convert basis points to percentage
    spreadUsdc: quote.priceAsk - quote.priceBid,
  }));

  // Calculate statistics
  const spreads = chartData.map(d => d.spreadPct);
  const avgSpread = spreads.reduce((a, b) => a + b, 0) / spreads.length;
  const maxSpread = Math.max(...spreads);
  const minSpread = Math.min(...spreads);
  const currentSpread = spreads[spreads.length - 1];

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      return (
        <div className="bg-white p-3 border border-gray-300 rounded shadow-lg">
          <p className="text-xs text-gray-600 mb-1">
            {new Date(payload[0].payload.timestamp).toLocaleString()}
          </p>
          <p className="text-sm font-medium text-orange-600">
            Spread: {payload[0].value.toFixed(4)}%
          </p>
          <p className="text-xs text-gray-500">
            ${payload[0].payload.spreadUsdc.toFixed(4)} USDC
          </p>
        </div>
      );
    }
    return null;
  };

  return (
    <Card title="Bid-Ask Spread" subtitle="Spread analysis over time">
      <div className="w-full h-80">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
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
              tickFormatter={(value) => `${value.toFixed(3)}%`}
            />
            <Tooltip content={<CustomTooltip />} />
            <ReferenceLine
              y={avgSpread}
              stroke="#f97316"
              strokeDasharray="5 5"
              label={{
                value: `Avg: ${avgSpread.toFixed(4)}%`,
                position: 'right',
                fill: '#f97316',
                fontSize: 12,
              }}
            />
            <Line
              type="monotone"
              dataKey="spreadPct"
              stroke="#fb923c"
              strokeWidth={2}
              dot={false}
              name="Spread %"
              isAnimationActive={false}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-4 grid grid-cols-4 gap-2 text-xs">
        <div>
          <span className="text-gray-500">Current: </span>
          <span className="font-medium text-orange-600">{currentSpread.toFixed(4)}%</span>
        </div>
        <div>
          <span className="text-gray-500">Average: </span>
          <span className="font-medium text-gray-700">{avgSpread.toFixed(4)}%</span>
        </div>
        <div>
          <span className="text-gray-500">Min: </span>
          <span className="font-medium text-green-600">{minSpread.toFixed(4)}%</span>
        </div>
        <div>
          <span className="text-gray-500">Max: </span>
          <span className="font-medium text-red-600">{maxSpread.toFixed(4)}%</span>
        </div>
      </div>
    </Card>
  );
}
