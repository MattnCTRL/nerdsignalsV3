/**
 * MarketCard Component
 * Display current price, EMA, delta, spread, volatility
 */

import { Card } from '@/components/common/Card';
import { useLatestMarketData } from '@/hooks/useMarketData';
import { Loading } from '@/components/common/Loading';

export function MarketCard() {
  const { data: marketData, isLoading, error } = useLatestMarketData();

  // Show loading only on first load (no cached data)
  if (isLoading && !marketData) {
    return (
      <Card title="Market Data">
        <Loading />
      </Card>
    );
  }

  // Show error only if no cached data available
  if (error && !marketData) {
    return (
      <Card title="Market Data">
        <div className="text-red-600 text-sm">Failed to load market data</div>
      </Card>
    );
  }

  if (!marketData) {
    return (
      <Card title="Market Data">
        <div className="text-gray-500 dark:text-gray-400 text-sm">No market data available</div>
      </Card>
    );
  }

  const formatPrice = (price: number | null | undefined) =>
    (price != null && !isNaN(price)) ? `$${price.toFixed(4)}` : 'N/A';

  const formatPercent = (value: number | null | undefined) =>
    (value != null && !isNaN(value)) ? `${(value * 100).toFixed(2)}%` : 'N/A';

  const formatBps = (bps: number | null | undefined) =>
    (bps != null && !isNaN(bps)) ? `${bps.toFixed(2)} bps` : 'N/A';

  return (
    <Card title="Market Data" padding="sm" className="h-full">
      <div className="space-y-3 flex flex-col h-full">
        {/* Main Price Display */}
        <div className="bg-gray-50 dark:bg-gray-800 rounded-lg p-3 flex-1 flex flex-col justify-center">
          <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">SOL/USDC</p>
          <p className="text-2xl font-bold text-gray-900 dark:text-gray-100">
            {formatPrice(marketData.quote?.priceMid)}
          </p>
          <div className="flex gap-4 mt-1">
            <span className="text-xs text-gray-500 dark:text-gray-400">
              Bid: {formatPrice(marketData.quote?.priceBid)}
            </span>
            <span className="text-xs text-gray-500 dark:text-gray-400">
              Ask: {formatPrice(marketData.quote?.priceAsk)}
            </span>
          </div>
        </div>

        {/* EMA & Delta */}
        <div className={`rounded-lg p-3 ${marketData.delta && marketData.delta > 0 ? 'bg-green-50 dark:bg-green-900/20' : marketData.delta && marketData.delta < 0 ? 'bg-red-50 dark:bg-red-900/20' : 'bg-gray-50 dark:bg-gray-800'}`}>
          <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">EMA</p>
          <p className="text-xl font-bold text-gray-900 dark:text-gray-100">
            {formatPrice(marketData.ema?.emaValue)}
          </p>
          <p className={`text-xs font-semibold mt-1 ${marketData.delta && marketData.delta > 0 ? 'text-green-600' : marketData.delta && marketData.delta < 0 ? 'text-red-600' : 'text-gray-500'}`}>
            {marketData.delta && marketData.delta > 0 ? '+' : ''}{formatPercent(marketData.delta)} vs price
          </p>
        </div>

        {/* Bottom Stats Grid */}
        <div className="grid grid-cols-2 gap-3 pt-3 border-t border-gray-200 dark:border-gray-700">
          <div>
            <p className="text-xs text-gray-500 dark:text-gray-400">Spread</p>
            <p className="text-sm font-semibold text-gray-700 dark:text-gray-300 mt-1">
              {formatBps(marketData.quote?.spreadBps)}
            </p>
          </div>
          <div>
            <p className="text-xs text-gray-500 dark:text-gray-400">Volatility</p>
            <p className="text-sm font-semibold text-gray-700 dark:text-gray-300 mt-1">
              {formatPercent(marketData.volatility?.volatility)}
            </p>
          </div>
        </div>
      </div>
    </Card>
  );
}
