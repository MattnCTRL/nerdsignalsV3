/**
 * Performance Metrics Component
 * Compact horizontal strip with key performance indicators, led by P&L
 */

import { useQuery } from '@tanstack/react-query';
import { apiClient } from '@/api/client';
import { useWSStore } from '@/stores/wsStore';
import { useTradesSummary, useRecentTrades } from '@/hooks/useTrades';
import { usePositionSummary } from '@/hooks/usePositions';
import { useControlStatus } from '@/hooks/useSystemState';
import { formatSignedUSD, formatUSD } from '@/utils/format';
import {
  ArrowTrendingUpIcon,
  BanknotesIcon,
  ChartBarIcon,
  ClockIcon,
  CurrencyDollarIcon,
  ScaleIcon,
} from '@heroicons/react/24/solid';

type CardColor = 'green' | 'red' | 'blue' | 'purple' | 'cyan' | 'amber' | 'gray';

const COLOR_STYLES: Record<
  CardColor,
  { gradient: string; border: string; text: string; shadow: string; iconGlow: string }
> = {
  green: {
    gradient: 'from-green-500/20 via-green-600/10 to-green-500/20',
    border: 'border-green-500/40',
    text: 'text-green-400',
    shadow: 'shadow-[0_0_20px_rgba(34,197,94,0.3)]',
    iconGlow: 'text-green-400/60 drop-shadow-[0_0_8px_rgba(34,197,94,0.8)]',
  },
  red: {
    gradient: 'from-red-500/20 via-red-600/10 to-red-500/20',
    border: 'border-red-500/40',
    text: 'text-red-400',
    shadow: 'shadow-[0_0_20px_rgba(239,68,68,0.3)]',
    iconGlow: 'text-red-400/60 drop-shadow-[0_0_8px_rgba(239,68,68,0.8)]',
  },
  blue: {
    gradient: 'from-blue-500/20 via-blue-600/10 to-blue-500/20',
    border: 'border-blue-500/40',
    text: 'text-blue-400',
    shadow: 'shadow-[0_0_20px_rgba(59,130,246,0.3)]',
    iconGlow: 'text-blue-400/60 drop-shadow-[0_0_8px_rgba(59,130,246,0.8)]',
  },
  purple: {
    gradient: 'from-purple-500/20 via-purple-600/10 to-purple-500/20',
    border: 'border-purple-500/40',
    text: 'text-purple-400',
    shadow: 'shadow-[0_0_20px_rgba(168,85,247,0.3)]',
    iconGlow: 'text-purple-400/60 drop-shadow-[0_0_8px_rgba(168,85,247,0.8)]',
  },
  cyan: {
    gradient: 'from-cyan-500/20 via-cyan-600/10 to-cyan-500/20',
    border: 'border-cyan-500/40',
    text: 'text-cyan-400',
    shadow: 'shadow-[0_0_20px_rgba(6,182,212,0.3)]',
    iconGlow: 'text-cyan-400/60 drop-shadow-[0_0_8px_rgba(6,182,212,0.8)]',
  },
  amber: {
    gradient: 'from-amber-500/20 via-amber-600/10 to-amber-500/20',
    border: 'border-amber-500/40',
    text: 'text-amber-400',
    shadow: 'shadow-[0_0_20px_rgba(245,158,11,0.3)]',
    iconGlow: 'text-amber-400/60 drop-shadow-[0_0_8px_rgba(245,158,11,0.8)]',
  },
  gray: {
    gradient: 'from-gray-500/20 via-gray-600/10 to-gray-500/20',
    border: 'border-gray-500/40',
    text: 'text-gray-300',
    shadow: 'shadow-[0_0_20px_rgba(107,114,128,0.2)]',
    iconGlow: 'text-gray-400/60 drop-shadow-[0_0_8px_rgba(107,114,128,0.6)]',
  },
};

/** Card color based on the sign of a P&L value */
function pnlCardColor(value: number | null | undefined): CardColor {
  if (value == null || isNaN(value)) return 'gray';
  if (value > 0) return 'green';
  if (value < 0) return 'red';
  return 'gray';
}

export function PerformanceMetrics() {
  // Get WebSocket data
  const systemState = useWSStore((state) => state.systemState);
  const wsPosition = useWSStore((state) => state.latestPosition);

  // Polled fallback for system state (WebSocket updates take precedence)
  const { data: initialState } = useQuery({
    queryKey: ['state'],
    queryFn: async () => {
      const response = await apiClient.get('/state');
      return response.data.data;
    },
    refetchInterval: 30000,
    staleTime: 5000,
  });

  const { data: tradesSummary } = useTradesSummary();
  const { data: positionData } = usePositionSummary();
  const { data: controlStatus } = useControlStatus();
  const { data: recentFills } = useRecentTrades(1);

  // Use WebSocket data if available
  const state = systemState || initialState;

  // ---- P&L (the answer to "am I making money?") --------------------------
  // Net of fees is the honest number; gross is only a fallback for older
  // backends that do not report the net fields yet.
  const netAllTime = tradesSummary?.realizedPnlNet ?? null;
  const grossAllTime = tradesSummary?.realizedPnlGross ?? tradesSummary?.totalPnl ?? null;
  const pnlValue = netAllTime ?? grossAllTime;
  const pnlIsNet = netAllTime != null;
  const netToday = tradesSummary?.realizedPnlNetToday ?? null;
  const feesTotal = tradesSummary?.feesTotal ?? null;
  const unrealized =
    tradesSummary?.unrealized?.unrealizedPnl ??
    wsPosition?.unrealizedPnl ??
    positionData?.summary?.unrealizedPnl ??
    null;

  const pnlTooltip = [
    pnlIsNet ? 'Realized P&L net of fees' : 'Realized P&L GROSS of fees (net unavailable)',
    grossAllTime != null ? `Gross: ${formatSignedUSD(grossAllTime)}` : null,
    feesTotal != null ? `Fees: ${formatUSD(feesTotal)}` : null,
  ]
    .filter(Boolean)
    .join(' | ');

  // ---- Last execution (with fallbacks) -----------------------------------
  // state manager -> control status -> most recent fill timestamp
  const lastExecution = state?.last_execution ?? controlStatus?.last_execution ?? null;
  const latestFill = recentFills?.[0];
  const lastExecTimestamp = lastExecution?.timestamp ?? latestFill?.timestamp ?? null;
  const ordersExecuted = lastExecution?.orders_executed ?? null;

  const pnlStyles = COLOR_STYLES[pnlCardColor(pnlValue)];

  const metrics: {
    label: string;
    value: string;
    subline?: string;
    color: CardColor;
    title?: string;
    icon: typeof ChartBarIcon;
  }[] = [
    {
      label: 'UNREALIZED P&L',
      value: formatSignedUSD(unrealized, 2, '—'),
      subline: `${state?.position?.open_lots ?? positionData?.summary?.openLots ?? 0} open lots`,
      color: pnlCardColor(unrealized),
      title: 'Unrealized P&L on the open position at the current price',
      icon: ScaleIcon,
    },
    {
      label: 'FEES PAID',
      value: feesTotal == null ? '—' : formatUSD(feesTotal),
      color: 'amber',
      title: 'Total transaction fees paid (USD)',
      icon: BanknotesIcon,
    },
    {
      label: 'TOTAL EXPOSURE',
      value:
        state?.position?.total_exposure_usdc != null
          ? formatUSD(state.position.total_exposure_usdc, 2)
          : '—',
      color: 'purple',
      icon: CurrencyDollarIcon,
    },
    {
      label: 'LAST EXECUTION',
      value: lastExecTimestamp
        ? new Date(lastExecTimestamp).toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          })
        : '—',
      subline:
        lastExecution?.timestamp == null && latestFill != null ? 'latest fill' : undefined,
      color: 'blue',
      title:
        lastExecution?.timestamp == null && latestFill != null
          ? 'No engine execution recorded; showing the most recent fill time'
          : undefined,
      icon: ClockIcon,
    },
    {
      label: 'TRADES (24H)',
      value:
        tradesSummary?.tradeCount24h == null ? '—' : String(tradesSummary.tradeCount24h),
      subline:
        ordersExecuted != null ? `last cycle: ${ordersExecuted}` : undefined,
      color: 'cyan',
      title: 'Fills in the last 24 hours (current mode)',
      icon: ArrowTrendingUpIcon,
    },
  ];

  return (
    <div className="flex gap-3 flex-none">
      {/* Net P&L: the prominent card */}
      <div
        className={`flex-[1.7] rounded-xl bg-gradient-to-br ${pnlStyles.gradient} backdrop-blur-xl border-2 ${pnlStyles.border} p-3 ${pnlStyles.shadow} relative overflow-hidden group hover:scale-105 transition-transform duration-200`}
        title={pnlTooltip}
      >
        <div className="absolute inset-0 bg-gradient-to-br from-white/5 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
        <div className="flex items-center justify-between relative z-10">
          <div className="flex-1 min-w-0">
            <div className="text-[10px] text-gray-400 uppercase tracking-widest mb-1 font-semibold">
              {pnlIsNet ? 'NET P&L (ALL-TIME)' : 'P&L GROSS (ALL-TIME)'}
            </div>
            <div className={`text-xl font-bold tabular-nums ${pnlStyles.text} drop-shadow-[0_0_8px_currentColor]`}>
              {formatSignedUSD(pnlValue, 2, '—')}
            </div>
            <div className="text-[10px] text-gray-400 mt-1 tabular-nums">
              Today:{' '}
              <span className={COLOR_STYLES[pnlCardColor(netToday)].text}>
                {formatSignedUSD(netToday, 2, '—')}
              </span>
            </div>
          </div>
          <ChartBarIcon className={`w-7 h-7 ${pnlStyles.iconGlow}`} />
        </div>
      </div>

      {metrics.map((metric) => {
        const styles = COLOR_STYLES[metric.color];
        return (
          <div
            key={metric.label}
            className={`flex-1 rounded-xl bg-gradient-to-br ${styles.gradient} backdrop-blur-xl border-2 ${styles.border} p-3 ${styles.shadow} relative overflow-hidden group hover:scale-105 transition-transform duration-200`}
            title={metric.title}
          >
            {/* Animated background glow */}
            <div className="absolute inset-0 bg-gradient-to-br from-white/5 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-300" />

            <div className="flex items-center justify-between relative z-10">
              <div className="flex-1 min-w-0">
                <div className="text-[10px] text-gray-400 uppercase tracking-widest mb-1 font-semibold">
                  {metric.label}
                </div>
                <div className={`text-xl font-bold tabular-nums ${styles.text} drop-shadow-[0_0_8px_currentColor]`}>
                  {metric.value}
                </div>
                {metric.subline && (
                  <div className="text-[10px] text-gray-400 mt-1">{metric.subline}</div>
                )}
              </div>
              <metric.icon className={`w-7 h-7 ${styles.iconGlow}`} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
