/**
 * Advanced PriceChart Component
 * High-tech chart with Bollinger Bands, multiple EMAs, and advanced indicators
 */

import { Card } from '@/components/common/Card';
import { Loading } from '@/components/common/Loading';
import { useRecentQuotes, useEMAHistory, useRSIHistory } from '@/hooks/useMarketData';
import { useState, useMemo } from 'react';
import {
  ComposedChart,
  Line,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  Bar,
} from 'recharts';

interface ChartDataPoint {
  timestamp: number;
  time: string;
  price?: number;
  ema?: number;
  ema9?: number;
  ema21?: number;
  ema50?: number;
  bollingerUpper?: number;
  bollingerMiddle?: number;
  bollingerLower?: number;
  volume?: number;
  rsi?: number;
}

interface IndicatorSettings {
  showEMA9: boolean;
  showEMA21: boolean;
  showEMA50: boolean;
  showBollinger: boolean;
  showVolume: boolean;
  showRSI: boolean;
  bollingerPeriod: number;
  bollingerStdDev: number;
}

// Calculate Simple Moving Average
function calculateSMA(data: number[], period: number): number[] {
  const result: number[] = [];
  for (let i = 0; i < data.length; i++) {
    if (i < period - 1) {
      result.push(NaN);
      continue;
    }
    const sum = data.slice(i - period + 1, i + 1).reduce((a, b) => a + b, 0);
    result.push(sum / period);
  }
  return result;
}

// Calculate Standard Deviation
function calculateStdDev(data: number[], mean: number, period: number, index: number): number {
  if (index < period - 1) return NaN;
  const slice = data.slice(index - period + 1, index + 1);
  const variance = slice.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / period;
  return Math.sqrt(variance);
}

// Calculate EMA
function calculateEMA(data: number[], period: number): number[] {
  const result: number[] = [];
  const multiplier = 2 / (period + 1);

  let ema = data[0];
  result.push(ema);

  for (let i = 1; i < data.length; i++) {
    ema = (data[i] - ema) * multiplier + ema;
    result.push(ema);
  }

  return result;
}

// Calculate Bollinger Bands
function calculateBollingerBands(prices: number[], period: number, stdDev: number) {
  const sma = calculateSMA(prices, period);
  const upper: number[] = [];
  const lower: number[] = [];

  for (let i = 0; i < prices.length; i++) {
    if (isNaN(sma[i])) {
      upper.push(NaN);
      lower.push(NaN);
      continue;
    }
    const std = calculateStdDev(prices, sma[i], period, i);
    upper.push(sma[i] + std * stdDev);
    lower.push(sma[i] - std * stdDev);
  }

  return { upper, middle: sma, lower };
}

export function PriceChart() {
  const { data: quotes, isLoading: quotesLoading } = useRecentQuotes(200);
  const { data: emaData, isLoading: emaLoading } = useEMAHistory(200);
  const { data: rsiData } = useRSIHistory(200);

  const [settings, setSettings] = useState<IndicatorSettings>({
    showEMA9: true,
    showEMA21: true,
    showEMA50: true,
    showBollinger: true,
    showVolume: true,
    showRSI: false,
    bollingerPeriod: 20,
    bollingerStdDev: 2,
  });

  const isLoading = quotesLoading || emaLoading;

  const chartData: ChartDataPoint[] = useMemo(() => {
    if (!quotes || quotes.length === 0) return [];

    // Extract prices for calculations
    const prices = quotes.map(q => q.priceMid);

    // Calculate all EMAs
    const ema9 = calculateEMA(prices, 9);
    const ema21 = calculateEMA(prices, 21);
    const ema50 = calculateEMA(prices, 50);

    // Calculate Bollinger Bands
    const bollinger = calculateBollingerBands(prices, settings.bollingerPeriod, settings.bollingerStdDev);

    // Merge all data
    return quotes.map((quote, index) => {
      const emaRecord = emaData?.find((ema) => Math.abs(ema.timestamp - quote.timestamp) < 1000);
      const rsiRecord = rsiData?.find((rsi) => Math.abs(rsi.timestamp - quote.timestamp) < 1000);

      return {
        timestamp: quote.timestamp,
        time: new Date(quote.timestamp).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
        }),
        price: quote.priceMid,
        ema: emaRecord?.emaValue,
        ema9: ema9[index],
        ema21: ema21[index],
        ema50: ema50[index],
        bollingerUpper: bollinger.upper[index],
        bollingerMiddle: bollinger.middle[index],
        bollingerLower: bollinger.lower[index],
        volume: 0, // Volume data not available in Quote interface
        rsi: rsiRecord?.rsiValue,
      };
    });
  }, [quotes, emaData, rsiData, settings.bollingerPeriod, settings.bollingerStdDev]);

  if (isLoading) {
    return (
      <Card title="Advanced Price Chart">
        <Loading />
      </Card>
    );
  }

  if (!quotes || quotes.length === 0) {
    return (
      <Card title="Advanced Price Chart">
        <div className="text-gray-500 text-sm">No chart data available</div>
      </Card>
    );
  }

  // Calculate Y axis domain
  const allValues = chartData.flatMap(d => [
    d.price,
    settings.showBollinger ? d.bollingerUpper : undefined,
    settings.showBollinger ? d.bollingerLower : undefined,
  ]).filter((v): v is number => v !== undefined && !isNaN(v));

  const minValue = Math.min(...allValues);
  const maxValue = Math.max(...allValues);
  const padding = (maxValue - minValue) * 0.05;

  const CustomTooltip = ({ active, payload }: any) => {
    if (active && payload && payload.length) {
      const data = payload[0].payload;
      return (
        <div className="bg-gray-900/95 backdrop-blur-sm p-4 border border-cyan-500/30 rounded-lg shadow-2xl">
          <p className="text-xs text-cyan-400 mb-2 font-mono">
            {new Date(data.timestamp).toLocaleString()}
          </p>
          <div className="space-y-1">
            {payload.map((entry: any, index: number) => (
              <p key={index} className="text-sm font-medium font-mono flex justify-between gap-4" style={{ color: entry.color }}>
                <span className="opacity-80">{entry.name}:</span>
                <span className="font-bold">${entry.value?.toFixed(4)}</span>
              </p>
            ))}
          </div>
        </div>
      );
    }
    return null;
  };

  const toggleIndicator = (key: keyof IndicatorSettings) => {
    setSettings(prev => ({ ...prev, [key]: !prev[key] }));
  };

  return (
    <Card
      title="Advanced Price Chart"
      subtitle="SOL/USDC with Technical Indicators"
      padding="sm"
    >
      {/* Control Panel */}
      <div className="mb-4 flex flex-wrap gap-2 px-4">
        <button
          onClick={() => toggleIndicator('showBollinger')}
          className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
            settings.showBollinger
              ? 'bg-purple-500/20 text-purple-300 border border-purple-500/40 shadow-lg shadow-purple-500/20'
              : 'bg-gray-800 text-gray-400 border border-gray-700 hover:border-gray-600'
          }`}
        >
          Bollinger Bands
        </button>
        <button
          onClick={() => toggleIndicator('showEMA9')}
          className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
            settings.showEMA9
              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 shadow-lg shadow-emerald-500/20'
              : 'bg-gray-800 text-gray-400 border border-gray-700 hover:border-gray-600'
          }`}
        >
          EMA 9
        </button>
        <button
          onClick={() => toggleIndicator('showEMA21')}
          className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
            settings.showEMA21
              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40 shadow-lg shadow-amber-500/20'
              : 'bg-gray-800 text-gray-400 border border-gray-700 hover:border-gray-600'
          }`}
        >
          EMA 21
        </button>
        <button
          onClick={() => toggleIndicator('showEMA50')}
          className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
            settings.showEMA50
              ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40 shadow-lg shadow-rose-500/20'
              : 'bg-gray-800 text-gray-400 border border-gray-700 hover:border-gray-600'
          }`}
        >
          EMA 50
        </button>
        <button
          onClick={() => toggleIndicator('showVolume')}
          className={`px-3 py-1.5 rounded-md text-xs font-medium transition-all ${
            settings.showVolume
              ? 'bg-blue-500/20 text-blue-300 border border-blue-500/40 shadow-lg shadow-blue-500/20'
              : 'bg-gray-800 text-gray-400 border border-gray-700 hover:border-gray-600'
          }`}
        >
          Volume
        </button>
      </div>

      {/* Chart */}
      <div className="w-full h-96 bg-gradient-to-br from-gray-900 via-gray-900 to-gray-800 rounded-lg p-4 border border-cyan-500/20 shadow-2xl shadow-cyan-500/10">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={chartData}
            margin={{ top: 10, right: 30, left: 10, bottom: 10 }}
          >
            <defs>
              {/* Gradient for price line */}
              <linearGradient id="priceGradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#06b6d4" stopOpacity={0.8} />
                <stop offset="100%" stopColor="#3b82f6" stopOpacity={0.8} />
              </linearGradient>

              {/* Gradient for Bollinger Band area */}
              <linearGradient id="bollingerGradient" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#a855f7" stopOpacity={0.2} />
                <stop offset="50%" stopColor="#a855f7" stopOpacity={0.1} />
                <stop offset="100%" stopColor="#a855f7" stopOpacity={0.2} />
              </linearGradient>

              {/* Glow filter for lines */}
              <filter id="glow">
                <feGaussianBlur stdDeviation="2" result="coloredBlur"/>
                <feMerge>
                  <feMergeNode in="coloredBlur"/>
                  <feMergeNode in="SourceGraphic"/>
                </feMerge>
              </filter>
            </defs>

            <CartesianGrid
              strokeDasharray="3 3"
              stroke="#374151"
              strokeOpacity={0.3}
              vertical={false}
            />

            <XAxis
              dataKey="time"
              stroke="#6b7280"
              style={{ fontSize: '11px', fontFamily: 'monospace' }}
              interval="preserveStartEnd"
              minTickGap={60}
              tick={{ fill: '#9ca3af' }}
            />

            <YAxis
              yAxisId="price"
              stroke="#6b7280"
              style={{ fontSize: '11px', fontFamily: 'monospace' }}
              domain={[minValue - padding, maxValue + padding]}
              tickFormatter={(value) => `$${value.toFixed(2)}`}
              tick={{ fill: '#9ca3af' }}
            />

            {settings.showVolume && (
              <YAxis
                yAxisId="volume"
                orientation="right"
                stroke="#6b7280"
                style={{ fontSize: '11px', fontFamily: 'monospace' }}
                tick={{ fill: '#9ca3af' }}
                tickFormatter={(value) => `${(value / 1000).toFixed(0)}k`}
              />
            )}

            <Tooltip content={<CustomTooltip />} />

            <Legend
              wrapperStyle={{
                fontSize: '11px',
                fontFamily: 'monospace',
                paddingTop: '10px'
              }}
              iconType="line"
            />

            {/* Volume bars (rendered first, behind everything) */}
            {settings.showVolume && (
              <Bar
                yAxisId="volume"
                dataKey="volume"
                fill="#3b82f6"
                opacity={0.15}
                name="Volume"
                isAnimationActive={false}
              />
            )}

            {/* Bollinger Bands Area */}
            {settings.showBollinger && (
              <>
                <Area
                  yAxisId="price"
                  type="monotone"
                  dataKey="bollingerUpper"
                  stroke="none"
                  fill="url(#bollingerGradient)"
                  isAnimationActive={false}
                  connectNulls
                />
                <Area
                  yAxisId="price"
                  type="monotone"
                  dataKey="bollingerLower"
                  stroke="none"
                  fill="url(#bollingerGradient)"
                  isAnimationActive={false}
                  connectNulls
                />
                <Line
                  yAxisId="price"
                  type="monotone"
                  dataKey="bollingerUpper"
                  stroke="#a855f7"
                  strokeWidth={1}
                  strokeDasharray="3 3"
                  dot={false}
                  name="BB Upper"
                  isAnimationActive={false}
                  opacity={0.6}
                  connectNulls
                />
                <Line
                  yAxisId="price"
                  type="monotone"
                  dataKey="bollingerMiddle"
                  stroke="#a855f7"
                  strokeWidth={1}
                  strokeDasharray="1 1"
                  dot={false}
                  name="BB Middle"
                  isAnimationActive={false}
                  opacity={0.4}
                  connectNulls
                />
                <Line
                  yAxisId="price"
                  type="monotone"
                  dataKey="bollingerLower"
                  stroke="#a855f7"
                  strokeWidth={1}
                  strokeDasharray="3 3"
                  dot={false}
                  name="BB Lower"
                  isAnimationActive={false}
                  opacity={0.6}
                  connectNulls
                />
              </>
            )}

            {/* EMA Lines */}
            {settings.showEMA50 && (
              <Line
                yAxisId="price"
                type="monotone"
                dataKey="ema50"
                stroke="#fb7185"
                strokeWidth={2}
                dot={false}
                name="EMA 50"
                isAnimationActive={false}
                filter="url(#glow)"
                connectNulls
              />
            )}

            {settings.showEMA21 && (
              <Line
                yAxisId="price"
                type="monotone"
                dataKey="ema21"
                stroke="#fbbf24"
                strokeWidth={2}
                dot={false}
                name="EMA 21"
                isAnimationActive={false}
                filter="url(#glow)"
                connectNulls
              />
            )}

            {settings.showEMA9 && (
              <Line
                yAxisId="price"
                type="monotone"
                dataKey="ema9"
                stroke="#10b981"
                strokeWidth={2}
                dot={false}
                name="EMA 9"
                isAnimationActive={false}
                filter="url(#glow)"
                connectNulls
              />
            )}

            {/* Main Price Line (on top) */}
            <Line
              yAxisId="price"
              type="monotone"
              dataKey="price"
              stroke="url(#priceGradient)"
              strokeWidth={3}
              dot={false}
              name="Price"
              isAnimationActive={false}
              filter="url(#glow)"
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      {/* Stats Footer */}
      <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-4 text-xs">
        <div className="bg-gray-800/50 rounded-lg p-3 border border-gray-700">
          <div className="text-gray-400 mb-1">Data Points</div>
          <div className="text-cyan-400 font-mono font-bold text-lg">{chartData.length}</div>
        </div>
        <div className="bg-gray-800/50 rounded-lg p-3 border border-gray-700">
          <div className="text-gray-400 mb-1">Current Price</div>
          <div className="text-cyan-400 font-mono font-bold text-lg">
            ${chartData[chartData.length - 1]?.price?.toFixed(4)}
          </div>
        </div>
        <div className="bg-gray-800/50 rounded-lg p-3 border border-gray-700">
          <div className="text-gray-400 mb-1">24h Range</div>
          <div className="text-cyan-400 font-mono font-bold text-lg">
            ${minValue.toFixed(2)} - ${maxValue.toFixed(2)}
          </div>
        </div>
        <div className="bg-gray-800/50 rounded-lg p-3 border border-gray-700">
          <div className="text-gray-400 mb-1">Volatility</div>
          <div className="text-cyan-400 font-mono font-bold text-lg">
            {((maxValue - minValue) / minValue * 100).toFixed(2)}%
          </div>
        </div>
      </div>
    </Card>
  );
}
