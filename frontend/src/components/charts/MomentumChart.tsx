/**
 * MomentumChart Component
 * Momentum indicator showing price rate of change
 */

import { Card } from '@/components/common/Card';
import { Loading } from '@/components/common/Loading';
import { useRecentQuotes } from '@/hooks/useMarketData';
import {
  AreaChart,
  Area,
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
  momentum: number;
}

export function MomentumChart() {
  const { data: quotes, isLoading } = useRecentQuotes(200);

  if (isLoading) {
    return (
      <Card title="Momentum Chart">
        <Loading />
      </Card>
    );
  }

  if (!quotes || quotes.length < 2) {
    return (
      <Card title="Momentum Chart">
        <div className="text-gray-500 text-sm">Insufficient data for momentum calculation</div>
      </Card>
    );
  }

  // Calculate momentum as percentage change over 60-second window
  const chartData: ChartDataPoint[] = [];
  for (let i = 1; i < quotes.length; i++) {
    const currentQuote = quotes[i];
    // Find quote approximately 60 seconds ago
    const lookbackQuote = quotes.slice(0, i).reverse().find(
      q => currentQuote.timestamp - q.timestamp >= 60000
    ) || quotes[i - 1];

    const momentum = ((currentQuote.priceMid - lookbackQuote.priceMid) / lookbackQuote.priceMid) * 100;

    chartData.push({
      timestamp: currentQuote.timestamp,
      time: new Date(currentQuote.timestamp).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      }),
      momentum,
    });
  }

  // Calculate statistics
  const momentums = chartData.map(d => d.momentum);
  const currentMomentum = momentums[momentums.length - 1];

  // Determine momentum state
  let momentumState = 'Neutral';
  let momentumColor = '#6b7280';
  if (currentMomentum > 0.5) {
    momentumState = 'Strong Bullish';
    momentumColor = '#22c55e';
  } else if (currentMomentum > 0) {
    momentumState = 'Bullish';
    momentumColor = '#86efac';
  } else if (currentMomentum < -0.5) {
    momentumState = 'Strong Bearish';
    momentumColor = '#ef4444';
  } else if (currentMomentum < 0) {
    momentumState = 'Bearish';
    momentumColor = '#fca5a5';
  }

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      const momentum = payload[0].value;
      const isPositive = momentum > 0;
      const color = isPositive ? '#22c55e' : '#ef4444';

      return (
        <div className="bg-white p-3 border border-gray-300 rounded shadow-lg">
          <p className="text-xs text-gray-600 mb-1">
            {new Date(payload[0].payload.timestamp).toLocaleString()}
          </p>
          <p className="text-sm font-medium" style={{ color }}>
            Momentum: {isPositive ? '+' : ''}{momentum.toFixed(3)}%
          </p>
        </div>
      );
    }
    return null;
  };

  return (
    <Card title="Momentum Indicator" subtitle="Price rate of change (60s window)">
      <div className="w-full h-80">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={chartData}
            margin={{ top: 5, right: 30, left: 20, bottom: 5 }}
          >
            <defs>
              <linearGradient id="colorMomentumPositive" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#22c55e" stopOpacity={0.8} />
                <stop offset="95%" stopColor="#22c55e" stopOpacity={0.1} />
              </linearGradient>
              <linearGradient id="colorMomentumNegative" x1="0" y1="1" x2="0" y2="0">
                <stop offset="5%" stopColor="#ef4444" stopOpacity={0.8} />
                <stop offset="95%" stopColor="#ef4444" stopOpacity={0.1} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" stroke="#e5e7eb" />

            {/* Positive momentum zone */}
            <ReferenceArea y1={0} y2={5} fill="#22c55e" fillOpacity={0.05} />

            {/* Negative momentum zone */}
            <ReferenceArea y1={-5} y2={0} fill="#ef4444" fillOpacity={0.05} />

            {/* Zero line */}
            <ReferenceLine y={0} stroke="#9ca3af" strokeDasharray="3 3" strokeWidth={2} />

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
              tickFormatter={(value) => `${value > 0 ? '+' : ''}${value.toFixed(2)}%`}
            />
            <Tooltip content={<CustomTooltip />} />
            <Area
              type="monotone"
              dataKey="momentum"
              stroke="#3b82f6"
              strokeWidth={2}
              fill={currentMomentum >= 0 ? 'url(#colorMomentumPositive)' : 'url(#colorMomentumNegative)'}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-4 text-xs">
        <div>
          <span className="text-gray-500">Current: </span>
          <span className="font-medium" style={{ color: momentumColor }}>
            {currentMomentum > 0 ? '+' : ''}{currentMomentum.toFixed(3)}%
          </span>
        </div>
        <div>
          <span className="text-gray-500">State: </span>
          <span className="font-medium" style={{ color: momentumColor }}>
            {momentumState}
          </span>
        </div>
        <div className="text-gray-500 text-right">
          {chartData.length} data points
        </div>
      </div>
    </Card>
  );
}
