/**
 * Price Chart Component - SIMPLIFIED
 */

import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/api/client';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { format } from 'date-fns';
import { useWSStore } from '@/stores/wsStore';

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
        time: format(new Date(quote.timestamp), 'HH:mm:ss'),
        timestamp: Number(quote.timestamp) || 0,
        price: Number(quote.priceMid) || 0,
      }))
      .filter((d: any) => d.price > 0);
  }, [historyData]);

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
  const prices = chartData.map((d: any) => d.price);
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
      </div>

      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={chartData} margin={{ top: 20, right: 40, left: 20, bottom: 20 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="#1e40af" opacity={0.1} />

          <XAxis
            dataKey="time"
            stroke="#3b82f6"
            tick={{ fill: '#60a5fa', fontSize: 11 }}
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
              borderRadius: '8px'
            }}
            formatter={(value: any) => [`$${Number(value ?? 0).toFixed(2)}`, 'Price']}
          />

          <Line
            type="monotone"
            dataKey="price"
            stroke="#3b82f6"
            strokeWidth={3}
            dot={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
