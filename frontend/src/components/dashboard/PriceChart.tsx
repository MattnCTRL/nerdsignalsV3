/**
 * Price Chart Component
 *
 * Live SOL/USDC price line with trade overlays:
 * - green dots = BUY fills, red dots = SELL fills
 * - tracer segments connect each lot's opening BUY to the SELL that realized
 *   it; the slope is the gain trajectory (green = net profit, red = net loss)
 *
 * The X axis is numeric (epoch ms) so markers land at their true times;
 * ticks are formatted to HH:mm.
 */

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/api/client';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceDot,
  ReferenceLine,
} from 'recharts';
import { format } from 'date-fns';
import { useWSStore } from '@/stores/wsStore';

interface ChartMarkerFill {
  timestamp: number;
  side: 'BUY' | 'SELL';
  price: number;
}

interface ChartTrace {
  buy_ts: number;
  buy_price: number;
  sell_ts: number;
  sell_price: number;
  qty: number;
  pnl_net: number;
}

const BUY_COLOR = '#22c55e';
const SELL_COLOR = '#ef4444';

export function PriceChart() {
  const latestQuote = useWSStore((state) => state.latestQuote);
  const currentPrice = latestQuote?.priceMid || 0;

  const { data: historyData, isLoading } = useQuery({
    queryKey: ['market', 'history'],
    queryFn: async () => {
      const response = await apiClient.get('/market/history?limit=200');
      return response.data.data;
    },
    staleTime: 60000,
    refetchInterval: 60000,
  });

  const chartData = React.useMemo(() => {
    if (!historyData?.quotes) return [];

    return historyData.quotes
      .map((quote: any) => ({
        timestamp: Number(quote.timestamp) || 0,
        price: Number(quote.priceMid) || 0,
      }))
      .filter((d: any) => d.price > 0 && d.timestamp > 0)
      .sort((a: any, b: any) => a.timestamp - b.timestamp);
  }, [historyData]);

  const windowStart = chartData.length > 0 ? chartData[0].timestamp : null;
  const windowEnd = chartData.length > 0 ? chartData[chartData.length - 1].timestamp : null;

  // Trade markers for the visible window. Feature-detected: an older backend
  // has no /trades/chart-markers route — its /:id catch-all rejects the path
  // with 400 (non-numeric id), and a 404 is possible too. Both mean "no
  // overlay support yet": return null, render the chart without overlays,
  // and never enter a retry loop.
  const { data: markers } = useQuery<{ fills: ChartMarkerFill[]; traces: ChartTrace[] } | null>({
    queryKey: ['trades', 'chart-markers', windowStart],
    queryFn: async () => {
      const response = await apiClient.get(`/trades/chart-markers?since_ms=${windowStart}`, {
        validateStatus: (s) => s === 200 || s === 400 || s === 404,
      });
      if (response.status !== 200) return null;
      return response.data.data;
    },
    enabled: windowStart != null,
    staleTime: 30000,
    refetchInterval: 60000,
  });

  const visibleFills = React.useMemo(() => {
    if (!markers?.fills || windowStart == null || windowEnd == null) return [];
    return markers.fills.filter(
      (f) => f.timestamp >= windowStart && f.timestamp <= windowEnd && f.price > 0
    );
  }, [markers, windowStart, windowEnd]);

  const visibleTraces = React.useMemo(() => {
    if (!markers?.traces || windowStart == null || windowEnd == null) return [];
    // Keep traces whose sell is in-window; clamp a pre-window buy end onto
    // the window edge by linear interpolation so the slope is preserved.
    return markers.traces
      .filter((t) => t.sell_ts >= windowStart && t.sell_ts <= windowEnd && t.buy_price > 0)
      .map((t) => {
        if (t.buy_ts >= windowStart) return t;
        const slope = (t.sell_price - t.buy_price) / Math.max(1, t.sell_ts - t.buy_ts);
        return {
          ...t,
          buy_ts: windowStart,
          buy_price: t.sell_price - slope * (t.sell_ts - windowStart),
        };
      });
  }, [markers, windowStart, windowEnd]);

  // Human-readable span of the plotted window (e.g. "1h 42m")
  const windowLabel = React.useMemo(() => {
    if (chartData.length < 2) return null;
    const spanMs = chartData[chartData.length - 1].timestamp - chartData[0].timestamp;
    const totalMinutes = Math.max(1, Math.round(spanMs / 60000));
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m`;
  }, [chartData]);

  if (isLoading || chartData.length === 0) {
    return (
      <div className="h-full flex items-center justify-center">
        <div className="text-sm text-gray-400">Loading chart...</div>
      </div>
    );
  }

  // Calculate dynamic domain: hug the observed range so small moves stay
  // visible, with proportional headroom and a floor for flat stretches.
  // Marker prices are folded in so a fill dot can never sit off-plot.
  const prices = chartData.map((d: any) => d.price);
  for (const f of visibleFills) prices.push(f.price);
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  const padding = Math.max((maxPrice - minPrice) * 0.15, 0.05);

  return (
    <div className="h-full w-full relative">
      <div className="absolute top-4 left-4 z-10 flex gap-4">
        <div
          className="px-4 py-2 rounded-lg bg-gray-900/80 backdrop-blur-xl border border-blue-500/30"
          title={`${chartData.length} price samples`}
        >
          <div className="text-xs text-gray-400">SOL/USDC</div>
          <div className="text-lg font-bold text-blue-400">
            {windowLabel ? `last ${windowLabel}` : `${chartData.length} pts`}
          </div>
        </div>
        {currentPrice > 0 && (
          <div className="px-4 py-2 rounded-lg bg-gray-900/80 backdrop-blur-xl border border-green-500/30">
            <div className="text-xs text-gray-400">LIVE PRICE</div>
            <div className="text-xl font-bold text-green-400">${currentPrice.toFixed(2)}</div>
          </div>
        )}
        {visibleFills.length > 0 && (
          <div className="px-4 py-2 rounded-lg bg-gray-900/80 backdrop-blur-xl border border-gray-500/30 flex items-center gap-3">
            <span className="flex items-center gap-1.5 text-xs text-gray-300">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: BUY_COLOR }} />
              buy
            </span>
            <span className="flex items-center gap-1.5 text-xs text-gray-300">
              <span className="w-2.5 h-2.5 rounded-full" style={{ backgroundColor: SELL_COLOR }} />
              sell
            </span>
            <span
              className="text-xs text-gray-500"
              title="Tracer lines connect a lot's buy to its sell; the slope is the gain trajectory"
            >
              ─ lot trace
            </span>
          </div>
        )}
      </div>

      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chartData} margin={{ top: 20, right: 40, left: 20, bottom: 20 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#1e40af" opacity={0.1} />

          <XAxis
            dataKey="timestamp"
            type="number"
            domain={['dataMin', 'dataMax']}
            scale="time"
            stroke="#3b82f6"
            tick={{ fill: '#60a5fa', fontSize: 11 }}
            tickFormatter={(ts) => format(new Date(Number(ts)), 'HH:mm')}
            tickCount={8}
          />

          <YAxis
            stroke="#3b82f6"
            tick={{ fill: '#60a5fa', fontSize: 11, fontWeight: 600 }}
            domain={[minPrice - padding, maxPrice + padding]}
            tickFormatter={(value) => `$${Number(value ?? 0).toFixed(2)}`}
          />

          <Tooltip
            contentStyle={{
              backgroundColor: '#1e293b',
              border: '1px solid #3b82f6',
              borderRadius: '8px',
            }}
            labelFormatter={(ts) => format(new Date(Number(ts)), 'HH:mm:ss')}
            formatter={(value: any) => [`$${Number(value ?? 0).toFixed(2)}`, 'Price']}
          />

          {/* Lot tracers under the price line: buy -> sell, slope = trajectory */}
          {visibleTraces.map((t, i) => (
            <ReferenceLine
              key={`trace-${i}`}
              segment={[
                { x: t.buy_ts, y: t.buy_price },
                { x: t.sell_ts, y: t.sell_price },
              ]}
              stroke={t.pnl_net >= 0 ? BUY_COLOR : SELL_COLOR}
              strokeWidth={1.5}
              strokeDasharray="5 3"
              strokeOpacity={0.65}
              ifOverflow="hidden"
            />
          ))}

          <Line
            type="monotone"
            dataKey="price"
            stroke="#3b82f6"
            strokeWidth={3}
            dot={false}
          />

          {/* Fill markers over the line: green buys, red sells */}
          {visibleFills.map((f, i) => (
            <ReferenceDot
              key={`fill-${i}`}
              x={f.timestamp}
              y={f.price}
              r={5}
              fill={f.side === 'BUY' ? BUY_COLOR : SELL_COLOR}
              stroke="#0f172a"
              strokeWidth={1.5}
              ifOverflow="hidden"
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
