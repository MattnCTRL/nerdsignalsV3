/**
 * Control Sidebar Component
 * Compact futuristic controls and system health
 */

import { useState } from 'react';
import { useSystemState } from '@/hooks/useSystemState';
import { useSimulationStatus } from '@/hooks/useSimulation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { controlAPI } from '@/api/endpoints';
import {
  PlayIcon,
  PauseIcon,
  StopIcon,
  BeakerIcon,
  CpuChipIcon,
  SignalIcon,
  BoltIcon
} from '@heroicons/react/24/solid';
import { CountdownModal } from '@/components/common/CountdownModal';

export function ControlSidebar() {
  const { data: systemState } = useSystemState();
  const { data: simulationStatus } = useSimulationStatus();
  const queryClient = useQueryClient();
  const [showCountdown, setShowCountdown] = useState(false);
  const [targetValue, setTargetValue] = useState('');
  const [startError, setStartError] = useState<string | null>(null);
  // Halt reason captured from a 409 refusal (the state poll also carries it;
  // this covers the gap until the next poll)
  const [haltFrom409, setHaltFrom409] = useState<string | null>(null);

  // A latched safety halt (reconciliation divergence, trade-failure breaker)
  // survives restarts and makes /start-trading answer 409 until the operator
  // explicitly acknowledges it. It MUST be visible — a silent revert of the
  // Start button reads as "broken" instead of "halted for a reason".
  const haltReason = (systemState as any)?.halt_reason ?? haltFrom409;

  const startMutation = useMutation({
    mutationFn: (opts?: { acknowledgeHalt?: boolean }) =>
      controlAPI.startTrading({
        reason: opts?.acknowledgeHalt ? 'Manual start (halt acknowledged)' : 'Manual start',
        ...(opts?.acknowledgeHalt ? { acknowledge_halt: true } : {}),
      }),
    onSuccess: () => {
      setShowCountdown(false);
      setStartError(null);
      setHaltFrom409(null);
      setTimeout(() => queryClient.invalidateQueries({ queryKey: ['state'] }), 100);
    },
    onError: (err: any) => {
      // Close the countdown modal so a rejected start cannot leave the modal
      // stuck at zero — and SURFACE the refusal instead of swallowing it.
      setShowCountdown(false);
      const data = err?.response?.data;
      if (err?.response?.status === 409 && data?.halt_reason) {
        setHaltFrom409(String(data.halt_reason));
        setStartError(null);
      } else {
        setStartError(String(data?.error ?? err?.message ?? 'Start failed'));
      }
      queryClient.invalidateQueries({ queryKey: ['state'] });
    },
  });

  const pauseMutation = useMutation({
    mutationFn: () => controlAPI.pause({ reason: 'Manual pause' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['state'] }),
  });

  const resumeMutation = useMutation({
    mutationFn: () => controlAPI.resume({ reason: 'Manual resume' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['state'] }),
  });

  const stopMutation = useMutation({
    mutationFn: () => controlAPI.stop({ reason: 'Manual stop' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['state'] }),
  });

  const setTargetMutation = useMutation({
    mutationFn: (target: number) => controlAPI.setTarget({ x_target: target, reason: 'Manual target' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['state'] });
      setTargetValue('');
    },
  });

  const toggleSimulationMutation = useMutation({
    mutationFn: async (enabled: boolean) => {
      const response = await fetch('/api/control/simulation/toggle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      });
      if (!response.ok) throw new Error('Failed to toggle simulation');
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['simulation'] });
      queryClient.invalidateQueries({ queryKey: ['state'] });
    },
  });

  const status = systemState?.status || 'stopped';
  const isPaused = systemState?.is_paused || false;
  const isRunning = status === 'running' && !isPaused;

  const healthServices = [
    { name: 'Price Ingestor', status: systemState?.health?.price_ingestor || 'unknown', icon: SignalIcon },
    { name: 'EMA Calculator', status: systemState?.health?.ema_calculator || 'unknown', icon: CpuChipIcon },
    { name: 'Volatility Tracker', status: systemState?.health?.volatility_tracker || 'unknown', icon: BoltIcon },
    { name: 'Trading Runner', status: systemState?.health?.trading_runner || 'unknown', icon: CpuChipIcon },
  ];

  const getStatusColor = (status: string) => {
    if (status === 'healthy') return 'bg-green-500';
    if (status === 'degraded') return 'bg-yellow-500';
    if (status === 'unhealthy') return 'bg-red-500';
    return 'bg-gray-500';
  };

  return (
    <div className="w-72 flex flex-col gap-2">
      {/* Trading Controls */}
      <div className="rounded-lg bg-gray-900/60 backdrop-blur-xl border border-blue-500/20 p-4 shadow-[0_0_30px_rgba(59,130,246,0.1)]">
        <h3 className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-3">
          Trading Controls
        </h3>

        {/* Status Indicator */}
        <div className="mb-4 p-3 rounded-lg bg-gradient-to-r from-blue-500/10 to-purple-500/10 border border-blue-500/20">
          <div className="flex items-center justify-between">
            <span className="text-sm text-gray-400">Status</span>
            <div className="flex items-center gap-2">
              <div className={`w-2 h-2 rounded-full ${isRunning ? 'bg-green-500 animate-pulse shadow-[0_0_10px_rgba(34,197,94,0.8)]' : 'bg-gray-500'}`} />
              <span className="text-sm font-semibold">
                {isRunning ? 'ACTIVE' : isPaused ? 'PAUSED' : 'STOPPED'}
              </span>
            </div>
          </div>
        </div>

        {/* Position Info */}
        <div className="grid grid-cols-2 gap-2 mb-4">
          <div className="p-2 rounded bg-gray-800/60 border border-gray-700/50">
            <div className="text-xs text-gray-400 mb-1">Current</div>
            <div className="text-lg font-bold tabular-nums text-blue-400">
              {(systemState?.position?.x || 0).toFixed(4)}
            </div>
          </div>
          <div className="p-2 rounded bg-gray-800/60 border border-gray-700/50">
            <div className="text-xs text-gray-400 mb-1">Target</div>
            <div className="text-lg font-bold tabular-nums text-purple-400">
              {(systemState?.position?.x_target || 0).toFixed(4)}
            </div>
          </div>
        </div>

        {/* Latched safety halt: visible + acknowledgeable, never silent */}
        {haltReason && !isRunning && (
          <div className="mb-4 p-3 rounded-lg bg-red-500/10 border border-red-500/40 space-y-2">
            <div className="text-[10px] font-bold uppercase tracking-wider text-red-300">
              Safety halt latched
            </div>
            <p className="text-xs text-red-200/90 break-words">{haltReason}</p>
            <p className="text-[10px] text-gray-400">
              The engine refuses to trade until this is acknowledged. Investigate first —
              this latch usually means the ledger and wallet disagreed.
            </p>
            <button
              onClick={() => startMutation.mutate({ acknowledgeHalt: true })}
              disabled={startMutation.isPending}
              className="w-full py-2 rounded-lg font-semibold text-xs bg-red-500/20 border border-red-500/50 text-red-300 hover:bg-red-500/30 transition-all disabled:opacity-50"
            >
              {startMutation.isPending ? 'Starting…' : 'Acknowledge halt & start trading'}
            </button>
          </div>
        )}

        {/* Non-halt start failures: show the reason instead of silently reverting */}
        {startError && (
          <div className="mb-4 p-2 rounded-lg bg-amber-500/10 border border-amber-500/40">
            <p className="text-xs text-amber-300 break-words">{startError}</p>
          </div>
        )}

        {/* Control Buttons */}
        {!isRunning ? (
          <button
            onClick={() => setShowCountdown(true)}
            disabled={startMutation.isPending}
            className="w-full py-3 rounded-lg font-bold text-sm bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-400 hover:to-emerald-500 shadow-[0_0_20px_rgba(34,197,94,0.5)] hover:shadow-[0_0_30px_rgba(34,197,94,0.7)] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <PlayIcon className="w-5 h-5 inline mr-2" />
            START TRADING
          </button>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => isPaused ? resumeMutation.mutate() : pauseMutation.mutate()}
              className="py-2 rounded-lg font-semibold text-xs bg-yellow-500/20 border border-yellow-500/50 text-yellow-400 hover:bg-yellow-500/30 transition-all"
            >
              {isPaused ? <PlayIcon className="w-4 h-4 inline mr-1" /> : <PauseIcon className="w-4 h-4 inline mr-1" />}
              {isPaused ? 'RESUME' : 'PAUSE'}
            </button>
            <button
              onClick={() => {
                if (window.confirm('Stop and exit all positions?')) {
                  stopMutation.mutate();
                }
              }}
              className="py-2 rounded-lg font-semibold text-xs bg-red-500/20 border border-red-500/50 text-red-400 hover:bg-red-500/30 transition-all"
            >
              <StopIcon className="w-4 h-4 inline mr-1" />
              STOP
            </button>
          </div>
        )}

        {/* Set Target */}
        <div className="mt-4 pt-4 border-t border-gray-700/50">
          <label className="text-xs text-gray-400 uppercase tracking-wider mb-2 block">
            Set Target SOL
          </label>
          <div className="flex gap-2">
            <input
              type="number"
              step="0.01"
              value={targetValue}
              onChange={(e) => setTargetValue(e.target.value)}
              placeholder="0.00"
              className="flex-1 px-3 py-2 rounded bg-gray-800/60 border border-gray-700/50 text-sm focus:outline-none focus:border-blue-500/50 tabular-nums"
            />
            <button
              onClick={() => {
                const target = parseFloat(targetValue);
                if (!isNaN(target)) setTargetMutation.mutate(target);
              }}
              disabled={!targetValue || setTargetMutation.isPending}
              className="px-4 py-2 rounded bg-blue-500/20 border border-blue-500/50 text-blue-400 font-semibold text-xs hover:bg-blue-500/30 transition-all disabled:opacity-50"
            >
              SET
            </button>
          </div>
        </div>
      </div>

      {/* Simulation Mode */}
      <div className={`rounded-lg backdrop-blur-xl border p-3 ${
        simulationStatus?.active
          ? 'bg-yellow-500/10 border-yellow-500/30 shadow-[0_0_20px_rgba(234,179,8,0.2)]'
          : 'bg-gray-900/60 border-blue-500/20 shadow-[0_0_20px_rgba(59,130,246,0.1)]'
      }`}>
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <BeakerIcon className={`w-5 h-5 ${simulationStatus?.active ? 'text-yellow-400' : 'text-gray-400'}`} />
            <span className={`text-sm font-bold ${simulationStatus?.active ? 'text-yellow-400' : 'text-gray-400'}`}>
              SIMULATION MODE
            </span>
          </div>
          <button
            onClick={() => toggleSimulationMutation.mutate(!simulationStatus?.active)}
            disabled={toggleSimulationMutation.isPending}
            className={`px-3 py-1 rounded-lg text-xs font-bold transition-all ${
              simulationStatus?.active
                ? 'bg-red-500/20 border border-red-500/50 text-red-400 hover:bg-red-500/30'
                : 'bg-green-500/20 border border-green-500/50 text-green-400 hover:bg-green-500/30'
            }`}
          >
            {simulationStatus?.active ? 'DISABLE' : 'ENABLE'}
          </button>
        </div>
        {simulationStatus?.active ? (
          <>
            <div className="text-xs text-yellow-200/80 mb-2">
              Trading with virtual funds - No real money at risk
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="text-xs">
                <div className="text-yellow-400/60">SOL</div>
                <div className="font-semibold text-yellow-400">{(simulationStatus.balances?.sol || 0).toFixed(4)}</div>
              </div>
              <div className="text-xs">
                <div className="text-yellow-400/60">USDC</div>
                <div className="font-semibold text-yellow-400">${(simulationStatus.balances?.usdc || 0).toFixed(2)}</div>
              </div>
            </div>
          </>
        ) : (
          <div className="text-xs text-gray-400">
            Enable to trade with virtual funds for testing
          </div>
        )}
      </div>

      {/* System Health */}
      <div className="flex-1 rounded-lg bg-gray-900/60 backdrop-blur-xl border border-blue-500/20 p-4 shadow-[0_0_30px_rgba(59,130,246,0.1)] overflow-auto">
        <h3 className="text-xs font-bold uppercase tracking-wider text-gray-400 mb-3">
          System Health
        </h3>
        <div className="space-y-2">
          {healthServices.map((service) => (
            <div key={service.name} className="flex items-center justify-between py-2 px-3 rounded bg-gray-800/40 border border-gray-700/30">
              <div className="flex items-center gap-2">
                <service.icon className="w-4 h-4 text-gray-400" />
                <span className="text-xs text-gray-300">{service.name}</span>
              </div>
              <div className={`w-2 h-2 rounded-full ${getStatusColor(service.status)}`} />
            </div>
          ))}
        </div>
      </div>

      <CountdownModal
        isOpen={showCountdown}
        onConfirm={() => startMutation.mutate(undefined)}
        onCancel={() => setShowCountdown(false)}
        title="Starting Trading"
        message="Trading will begin in..."
        countdownSeconds={10}
      />
    </div>
  );
}
