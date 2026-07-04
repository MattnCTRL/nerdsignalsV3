/**
 * Market Header Component
 * Futuristic top bar with live market data
 */

import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/api/client';
import { useWSStore } from '@/stores/wsStore';

/**
 * Extract the mid price from either message shape:
 * - WebSocket quote_update: { quote: { priceMid, ... }, ema: number }
 * - REST /market/latest:    { quote: { priceMid, ... }, ema: { emaValue } }
 */
function readPrice(marketData: any, state: any): number | null {
  const mid = marketData?.quote?.priceMid;
  if (typeof mid === 'number' && isFinite(mid) && mid > 0) return mid;
  const last = state?.market?.last_price;
  if (typeof last === 'number' && isFinite(last) && last > 0) return last;
  return null;
}

/** EMA arrives as a raw number over WebSocket and as a record over REST */
function readEma(marketData: any, state: any): number | null {
  const ema = marketData?.ema;
  if (typeof ema === 'number' && isFinite(ema) && ema > 0) return ema;
  if (typeof ema?.emaValue === 'number' && isFinite(ema.emaValue) && ema.emaValue > 0) {
    return ema.emaValue;
  }
  const last = state?.market?.last_ema;
  if (typeof last === 'number' && isFinite(last) && last > 0) return last;
  return null;
}

/**
 * Spread in percent. Computed from bid/ask when a quote is present (robust to
 * unit differences in the broadcast spreadBps field), otherwise falls back to
 * the state manager's last_spread_pct which is stored in percent units.
 */
function readSpreadPct(marketData: any, state: any): number | null {
  const quote = marketData?.quote;
  if (
    typeof quote?.priceBid === 'number' &&
    typeof quote?.priceAsk === 'number' &&
    typeof quote?.priceMid === 'number' &&
    isFinite(quote.priceBid) &&
    isFinite(quote.priceAsk) &&
    quote.priceMid > 0
  ) {
    return (Math.abs(quote.priceAsk - quote.priceBid) / quote.priceMid) * 100;
  }
  const last = state?.market?.last_spread_pct;
  if (typeof last === 'number' && isFinite(last)) return last;
  return null;
}

export function MarketHeader() {
  // Get WebSocket data
  const latestMarketData = useWSStore((state) => state.latestMarketData);
  const systemState = useWSStore((state) => state.systemState);
  const isConnected = useWSStore((state) => state.isConnected);

  // Polled fallbacks (WebSocket updates take precedence when present)
  const { data: initialMarketData } = useQuery({
    queryKey: ['market', 'latest'],
    queryFn: async () => {
      const response = await apiClient.get('/market/latest');
      return response.data.data;
    },
    refetchInterval: 30000,
    staleTime: 10000,
  });

  const { data: initialState } = useQuery({
    queryKey: ['state'],
    queryFn: async () => {
      const response = await apiClient.get('/state');
      return response.data.data;
    },
    refetchInterval: 30000,
    staleTime: 5000,
  });

  // Use WebSocket data if available, otherwise fallback to polled fetch
  const marketData = latestMarketData || initialMarketData;
  const state = systemState || initialState;

  const price = readPrice(marketData, state) ?? readPrice(initialMarketData, initialState);
  const ema = readEma(marketData, state) ?? readEma(initialMarketData, initialState);
  const spread = readSpreadPct(marketData, state) ?? readSpreadPct(initialMarketData, initialState);
  const delta = ema != null && ema > 0 && price != null ? ((price - ema) / ema) * 100 : null;

  // 60s price momentum from the REST snapshot (fraction), shown as percent
  const momentumRaw = initialMarketData?.momentum;
  const priceChange =
    typeof momentumRaw === 'number' && isFinite(momentumRaw) ? momentumRaw * 100 : null;

  // Sim-aware balances: the API's effective_balances is authoritative
  // (simulated paper balances in sim mode, live wallet balances otherwise);
  // older payloads without it fall back to the raw state fields.
  const simMode =
    state?.effective_balances?.source === 'simulated' || state?.simulation?.mode === true;
  const balances =
    state?.effective_balances ??
    (simMode ? state?.simulation?.balances : state?.balances);
  const solBalance = typeof balances?.sol === 'number' ? balances.sol : null;
  const usdcBalance = typeof balances?.usdc === 'number' ? balances.usdc : null;

  // Safe formatting functions (placeholder for missing data)
  const formatPrice = (val: number | null | undefined) =>
    val == null || !isFinite(val) ? '—' : val.toFixed(2);
  const formatPercent = (val: number | null | undefined) =>
    val == null || !isFinite(val) ? '—' : val.toFixed(3);

  // Determine market mode based on delta
  const getMarketMode = () => {
    if (delta == null) return { label: 'NO DATA', color: 'text-gray-500' };
    if (Math.abs(delta) < 0.01) return { label: 'FLAT', color: 'text-gray-400' };
    if (delta < -0.08) return { label: 'RETREAT', color: 'text-red-400' };
    if (delta > 0.08) return { label: 'BULLISH', color: 'text-green-400' };
    return { label: 'VOLATILE', color: 'text-yellow-400' };
  };

  const marketMode = getMarketMode();

  return (
    <div className="flex-none h-16 px-6 flex items-center justify-between bg-gray-900/60 backdrop-blur-xl border-b border-blue-500/20 shadow-[0_4px_20px_rgba(59,130,246,0.1)]">
      {/* Left: Brand */}
      <div className="flex items-center gap-3">
        <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-blue-500 to-purple-600 flex items-center justify-center font-bold text-sm shadow-[0_0_20px_rgba(59,130,246,0.5)]">
          NS
        </div>
        <span className="text-lg font-bold bg-gradient-to-r from-blue-400 to-purple-400 bg-clip-text text-transparent">
          NerdSignals
        </span>
      </div>

      {/* Center: Market Data */}
      <div className="flex items-center gap-6">
        {/* Live Price */}
        <div className="flex items-center gap-2">
          <div className="flex flex-col">
            <span className="text-xs text-gray-400 uppercase tracking-wider">LIVE PRICE</span>
            <span className="text-2xl font-bold tabular-nums">{formatPrice(price)}</span>
          </div>
          <span className="text-sm text-gray-400">USDC/SOL</span>
          <div
            className={`flex items-center gap-1 px-2 py-0.5 rounded ${
              priceChange == null
                ? 'bg-gray-700/40 text-gray-400'
                : priceChange >= 0
                  ? 'bg-green-500/20 text-green-400'
                  : 'bg-red-500/20 text-red-400'
            }`}
            title="Price change over the last 60 seconds"
          >
            <span className="text-xs font-semibold">
              {priceChange == null
                ? '—'
                : `${priceChange >= 0 ? '+' : ''}${priceChange.toFixed(3)}%`}
            </span>
          </div>
        </div>

        <div className="w-px h-10 bg-gray-700" />

        {/* EMA */}
        <div className="flex flex-col">
          <span className="text-xs text-gray-400 uppercase tracking-wider">EMA (20m)</span>
          <div className="flex items-baseline gap-2">
            <span className="text-lg font-semibold tabular-nums">{formatPrice(ema)}</span>
            <span
              className={`text-xs font-medium ${
                delta == null ? 'text-gray-500' : delta >= 0 ? 'text-green-400' : 'text-red-400'
              }`}
            >
              {delta == null ? '—' : `${delta >= 0 ? '+' : ''}${formatPercent(delta)}%`}
            </span>
          </div>
        </div>

        <div className="w-px h-10 bg-gray-700" />

        {/* Market Mode */}
        <div className="flex flex-col">
          <span className="text-xs text-gray-400 uppercase tracking-wider">MARKET MODE</span>
          <div className={`px-2 py-0.5 rounded font-bold text-sm ${marketMode.color} bg-gray-800/60 border border-current/30`}>
            {marketMode.label}
          </div>
        </div>

        <div className="w-px h-10 bg-gray-700" />

        {/* Spread */}
        <div className="flex flex-col">
          <span className="text-xs text-gray-400 uppercase tracking-wider">SPREAD</span>
          <span className="text-lg font-semibold tabular-nums">
            {spread == null ? '—' : `${formatPercent(spread)}%`}
          </span>
        </div>
      </div>

      {/* Right: WebSocket Status + Wallet Balance */}
      <div className="flex items-center gap-4">
        {/* WebSocket Status */}
        <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-gray-800/60 border border-blue-500/30">
          <div className={`w-2 h-2 rounded-full ${isConnected ? 'bg-green-500 animate-pulse' : 'bg-red-500'}`} />
          <span className="text-xs font-medium text-gray-300">
            {isConnected ? 'Connected' : 'Disconnected'}
          </span>
          <span className={`text-xs font-semibold ${isConnected ? 'text-green-400' : 'text-red-400'}`}>
            {isConnected ? 'Live' : 'Offline'}
          </span>
        </div>

        <div className="w-px h-10 bg-gray-700" />

        {/* Wallet Balance (simulated balances while in simulation mode) */}
        <div className="flex items-center gap-4 px-3 py-1.5 rounded-lg bg-gradient-to-r from-blue-500/10 to-purple-500/10 border border-blue-500/20">
          {simMode && (
            <span
              className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-yellow-500/20 text-yellow-400 border border-yellow-500/30"
              title="Simulation mode: showing simulated wallet balances"
            >
              SIM
            </span>
          )}
          <div className="flex flex-col items-end">
            <span className="text-xs text-gray-400">SOL</span>
            <span className="text-base font-bold tabular-nums text-blue-400">
              {solBalance == null ? '—' : solBalance.toFixed(4)}
            </span>
          </div>
          <div className="w-px h-8 bg-blue-500/20" />
          <div className="flex flex-col items-end">
            <span className="text-xs text-gray-400">USDC</span>
            <span className="text-base font-bold tabular-nums text-green-400">
              {usdcBalance == null ? '—' : `$${usdcBalance.toFixed(2)}`}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
