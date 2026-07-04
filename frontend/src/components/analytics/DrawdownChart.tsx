/**
 * Drawdown Chart Component
 * Display drawdown analysis and maximum drawdown tracking
 */

import { Card } from '@/components/common/Card';
import { Loading } from '@/components/common/Loading';
import { usePositions } from '@/hooks/usePositions';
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
import { useMemo } from 'react';

interface DrawdownPoint {
  timestamp: number;
  time: string;
  drawdown: number;
  drawdownPct: number;
}

export function DrawdownChart() {
  const { isLoading } = usePositions();

  if (isLoading) {
    return (
      <Card title="Drawdown Analysis">
        <Loading />
      </Card>
    );
  }

  // TODO: This is a placeholder. We need historical equity data to calculate proper drawdowns
  // For now, we'll create sample data based on current unrealized P&L
  const drawdownData = useMemo(() => {
    const data: DrawdownPoint[] = [];
    const now = Date.now();
    const hoursBack = 24;

    for (let i = hoursBack; i >= 0; i--) {
      const timestamp = now - i * 60 * 60 * 1000;
      // Simulate drawdown data (this should come from actual equity history)
      const drawdown = Math.random() * -500; // Random drawdown
      const drawdownPct = (drawdown / 10000) * 100;

      data.push({
        timestamp,
        time: new Date(timestamp).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }),
        drawdown,
        drawdownPct,
      });
    }

    return data;
  }, []);

  // Calculate maximum drawdown
  const maxDrawdown = Math.min(...drawdownData.map(d => d.drawdown));
  const maxDrawdownPct = Math.min(...drawdownData.map(d => d.drawdownPct));
  const currentDrawdown = drawdownData[drawdownData.length - 1]?.drawdown || 0;
  const currentDrawdownPct = drawdownData[drawdownData.length - 1]?.drawdownPct || 0;

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      return (
        <div className="bg-white p-3 border border-gray-300 rounded shadow-lg">
          <p className="text-xs text-gray-600 mb-1">
            {new Date(payload[0].payload.timestamp).toLocaleString()}
          </p>
          <p className="text-sm font-medium text-red-600">
            Drawdown: ${payload[0].value.toFixed(2)}
          </p>
          <p className="text-xs text-gray-500">
            {payload[0].payload.drawdownPct.toFixed(2)}%
          </p>
        </div>
      );
    }
    return null;
  };

  return (
    <Card title="Drawdown Analysis" subtitle="Maximum drawdown tracking">
      <div className="w-full h-80">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={drawdownData}
            margin={{ top: 5, right: 30, left: 20, bottom: 5 }}
          >
            <defs>
              <linearGradient id="colorDrawdown" x1="0" y1="1" x2="0" y2="0">
                <stop offset="5%" stopColor="#ef4444" stopOpacity={0.8} />
                <stop offset="95%" stopColor="#ef4444" stopOpacity={0.1} />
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
              tickFormatter={(value) => `$${value.toFixed(0)}`}
            />
            <Tooltip content={<CustomTooltip />} />
            <ReferenceLine y={0} stroke="#9ca3af" strokeDasharray="3 3" />
            <ReferenceLine
              y={maxDrawdown}
              stroke="#dc2626"
              strokeDasharray="5 5"
              label={{
                value: `Max DD: $${maxDrawdown.toFixed(0)}`,
                position: 'right',
                fill: '#dc2626',
                fontSize: 12,
              }}
            />
            <Area
              type="monotone"
              dataKey="drawdown"
              stroke="#ef4444"
              strokeWidth={2}
              fill="url(#colorDrawdown)"
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-4 grid grid-cols-4 gap-4 text-xs">
        <div>
          <span className="text-gray-500">Current DD: </span>
          <span className="font-medium text-red-600">${currentDrawdown.toFixed(2)}</span>
        </div>
        <div>
          <span className="text-gray-500">Current DD %: </span>
          <span className="font-medium text-red-600">{currentDrawdownPct.toFixed(2)}%</span>
        </div>
        <div>
          <span className="text-gray-500">Max DD: </span>
          <span className="font-medium text-red-700">${maxDrawdown.toFixed(2)}</span>
        </div>
        <div>
          <span className="text-gray-500">Max DD %: </span>
          <span className="font-medium text-red-700">{maxDrawdownPct.toFixed(2)}%</span>
        </div>
      </div>
      <div className="mt-2 text-xs text-gray-500 text-center">
        Note: Drawdown data is simulated. Historical equity tracking coming soon.
      </div>
    </Card>
  );
}
