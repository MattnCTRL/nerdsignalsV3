/**
 * ControlPanel Component
 * System controls and trading operations
 */

import { useState } from 'react';
import { Card } from '@/components/common/Card';
import { Button } from '@/components/common/Button';
import { Badge } from '@/components/common/Badge';
import { CountdownModal } from '@/components/common/CountdownModal';
import { useSystemState, useControlStatus } from '@/hooks/useSystemState';
import { useSimulationStatus, useResetSimulatedBalances, useToggleSimulationMode } from '@/hooks/useSimulation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { controlAPI } from '@/api/endpoints';
import { BeakerIcon, Cog6ToothIcon } from '@heroicons/react/24/outline';
import { SimulationSettingsModal } from './SimulationSettingsModal';
import { SettingsProfilesModal } from './SettingsProfilesModal';

export function ControlPanel() {
  const { data: systemState, isLoading: stateLoading } = useSystemState();
  const { data: controlStatus } = useControlStatus();
  const { data: simulationStatus } = useSimulationStatus();
  const queryClient = useQueryClient();
  const [targetValue, setTargetValue] = useState('');
  const [showCountdownModal, setShowCountdownModal] = useState(false);
  const [showSimulationSettingsModal, setShowSimulationSettingsModal] = useState(false);
  const [showSettingsProfilesModal, setShowSettingsProfilesModal] = useState(false);
  const resetBalancesMutation = useResetSimulatedBalances();
  const toggleSimulationMutation = useToggleSimulationMode();

  const startTradingMutation = useMutation({
    mutationFn: () => controlAPI.startTrading({ reason: 'Manual trading start from dashboard' }),
    onSuccess: () => {
      setShowCountdownModal(false);
      // Delay invalidation slightly to prevent render loop
      setTimeout(() => {
        queryClient.invalidateQueries({ queryKey: ['state'] });
      }, 100);
    },
    onError: () => {
      // Close the countdown modal so a rejected start (e.g. HTTP 409 while
      // halted/flattening) cannot leave the modal stuck at zero.
      setShowCountdownModal(false);
      queryClient.invalidateQueries({ queryKey: ['state'] });
    },
  });

  const pauseMutation = useMutation({
    mutationFn: () => controlAPI.pause({ reason: 'Manual pause from dashboard' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['state'] });
    },
  });

  const resumeMutation = useMutation({
    mutationFn: () => controlAPI.resume({ reason: 'Manual resume from dashboard' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['state'] });
    },
  });

  const stopMutation = useMutation({
    mutationFn: () => controlAPI.stop({ reason: 'Manual stop from dashboard' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['state'] });
    },
  });

  const setTargetMutation = useMutation({
    mutationFn: (target: number) => controlAPI.setTarget({ x_target: target, reason: 'Manual target set from dashboard' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['state'] });
      setTargetValue('');
    },
  });

  const handleStartTrading = () => {
    setShowCountdownModal(true);
  };

  const handleConfirmStartTrading = () => {
    startTradingMutation.mutate();
  };

  const handleCancelStartTrading = () => {
    setShowCountdownModal(false);
  };

  const handleSetTarget = () => {
    const target = parseFloat(targetValue);
    if (!isNaN(target)) {
      setTargetMutation.mutate(target);
    }
  };

  const isPaused = systemState?.is_paused ?? false;
  const status = systemState?.status || 'stopped';
  const isRunning = status === 'running' && !isPaused;
  const isStopped = status === 'stopped';
  const isLoading = stateLoading;
  const haltReason = controlStatus?.halt_reason ?? systemState?.halt_reason ?? null;
  const flattenMode = (controlStatus?.flatten_mode ?? systemState?.flatten_mode) === true;

  // Debug logging
  if (!systemState && !stateLoading) {
    console.log('ControlPanel: No system state available');
  }

  const formatNumber = (value: number, decimals: number = 4) => {
    return new Intl.NumberFormat('en-US', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value);
  };

  return (
    <Card title="System Controls" padding="sm" className="h-full">
      <div className="space-y-3 flex flex-col h-full">
        {/* System Status */}
        <div className="bg-gray-50 dark:bg-gray-800 rounded-lg p-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Trading Status</span>
            <Badge variant={isRunning ? 'success' : isPaused ? 'warning' : 'default'} size="sm">
              {isRunning ? 'Active' : isPaused ? 'Paused' : 'Stopped'}
            </Badge>
          </div>
          {systemState?.updated_at && (
            <div className="text-xs text-gray-500 dark:text-gray-400">
              Last updated: {new Date(systemState.updated_at).toLocaleTimeString()}
            </div>
          )}
          {isRunning && systemState?.position.x === 0 && systemState?.position.x_target === 0 && (
            <div className="text-xs text-yellow-600 dark:text-yellow-400 italic">
              Waiting for target position to be set or market conditions...
            </div>
          )}
          {isStopped && (
            <div className="text-xs text-gray-500 dark:text-gray-400 italic">
              Click START TRADING below to begin
            </div>
          )}
        </div>

        {/* Safety States */}
        {haltReason && (
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-3 space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-red-900 dark:text-red-300">Trading Halted</span>
              <Badge variant="danger" size="sm">HALT</Badge>
            </div>
            <p className="text-xs text-red-800 dark:text-red-400">{haltReason}</p>
          </div>
        )}
        {flattenMode && (
          <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-3 space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-yellow-900 dark:text-yellow-300">Flatten Mode</span>
              <Badge variant="warning" size="sm">FLATTENING</Badge>
            </div>
            <p className="text-xs text-yellow-800 dark:text-yellow-400">
              Exiting all positions - clears automatically once flat
            </p>
          </div>
        )}

        {/* Position Info */}
        <div className="bg-blue-50 dark:bg-blue-900/20 rounded-lg p-3 space-y-2">
          <div className="flex justify-between items-center">
            <span className="text-xs text-gray-600 dark:text-gray-400">Current Position</span>
            <span className="text-sm font-semibold text-gray-900 dark:text-gray-100">
              {(systemState?.position.x != null) ? formatNumber(systemState.position.x, 4) : 'N/A'} SOL
            </span>
          </div>
          <div className="flex justify-between items-center">
            <span className="text-xs text-gray-600 dark:text-gray-400">Target Position</span>
            <span className="text-sm font-semibold text-gray-900 dark:text-gray-100">
              {(systemState?.position.x_target != null) ? formatNumber(systemState.position.x_target, 4) : 'N/A'} SOL
            </span>
          </div>
        </div>

        {/* Control Buttons */}
        <div className="space-y-2 flex-1 flex flex-col justify-center">
          {/* Always show START button if not running, even if loading */}
          {!isRunning ? (
            <div className="space-y-2">
              <Button
                variant="success"
                size="lg"
                fullWidth
                onClick={handleStartTrading}
                loading={startTradingMutation.isPending}
                disabled={startTradingMutation.isPending}
              >
                {startTradingMutation.isPending ? 'Starting...' : 'START TRADING'}
              </Button>
              <p className="text-xs text-gray-500 dark:text-gray-400 text-center">
                10-second countdown before execution
              </p>
              {isLoading && (
                <p className="text-xs text-blue-500 dark:text-blue-400 text-center">
                  Loading system state...
                </p>
              )}
            </div>
          ) : null}

          {isRunning && (
            <div className="grid grid-cols-3 gap-2">
              <Button
                variant={isPaused ? 'success' : 'warning'}
                size="md"
                fullWidth
                onClick={() => isPaused ? resumeMutation.mutate() : pauseMutation.mutate()}
                loading={pauseMutation.isPending || resumeMutation.isPending}
                disabled={isLoading}
              >
                {isPaused ? 'Resume' : 'Pause'}
              </Button>

              <Button
                variant="danger"
                size="md"
                fullWidth
                onClick={() => {
                  if (window.confirm('Are you sure you want to stop and exit all positions?')) {
                    stopMutation.mutate();
                  }
                }}
                loading={stopMutation.isPending}
                disabled={isLoading}
              >
                Stop
              </Button>

              <Button
                variant="secondary"
                size="md"
                fullWidth
                onClick={() => queryClient.invalidateQueries()}
                disabled={isLoading}
              >
                Refresh
              </Button>
            </div>
          )}
        </div>

        {/* Set Target Position */}
        <div className="space-y-2 border-t border-gray-200 dark:border-gray-700 pt-3">
          <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">
            Set Target SOL
          </label>
          <div className="flex gap-2">
            <input
              type="number"
              step="0.0001"
              value={targetValue}
              onChange={(e) => setTargetValue(e.target.value)}
              placeholder="Enter target"
              className="flex-1 px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 dark:bg-gray-800 dark:text-gray-100"
              disabled={setTargetMutation.isPending}
            />
            <Button
              variant="primary"
              size="md"
              onClick={handleSetTarget}
              loading={setTargetMutation.isPending}
              disabled={!targetValue || setTargetMutation.isPending}
            >
              Update
            </Button>
          </div>
        </div>

        {/* Simulation Mode Section */}
        <div className="space-y-2 border-t border-gray-200 dark:border-gray-700 pt-3">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <BeakerIcon className="w-5 h-5 text-yellow-600 dark:text-yellow-500" />
              <label className="block text-xs font-semibold text-gray-700 dark:text-gray-300">
                Simulation Mode
              </label>
              <Badge variant={simulationStatus?.active ? 'warning' : 'default'} size="sm">
                {simulationStatus?.active ? 'ON' : 'OFF'}
              </Badge>
            </div>

            {/* Toggle Switch */}
            <button
              onClick={() => {
                const newState = !simulationStatus?.active;
                const message = newState
                  ? 'Enable simulation mode? This will switch to simulated trading (no real funds).'
                  : 'Disable simulation mode? This will switch to REAL TRADING with actual funds!';
                if (window.confirm(message)) {
                  toggleSimulationMutation.mutate(newState);
                }
              }}
              disabled={toggleSimulationMutation.isPending}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-yellow-500 ${
                simulationStatus?.active
                  ? 'bg-yellow-500'
                  : 'bg-gray-300 dark:bg-gray-600'
              } ${toggleSimulationMutation.isPending ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  simulationStatus?.active ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {simulationStatus?.active ? (
            <>
              <div className="bg-yellow-50 dark:bg-yellow-900/20 rounded-lg p-3 space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-xs text-gray-600 dark:text-gray-400">Simulated SOL</span>
                  <span className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                    {(simulationStatus.balances?.sol ?? 0).toFixed(4)} SOL
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-xs text-gray-600 dark:text-gray-400">Simulated USDC</span>
                  <span className="text-sm font-semibold text-gray-900 dark:text-gray-100">
                    ${(simulationStatus.balances?.usdc ?? 0).toFixed(2)}
                  </span>
                </div>
              </div>

              <div className="flex gap-2">
                <Button
                  variant="warning"
                  size="sm"
                  fullWidth
                  onClick={() => setShowSimulationSettingsModal(true)}
                >
                  <Cog6ToothIcon className="w-4 h-4 mr-1 inline-block" />
                  Configure
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  fullWidth
                  onClick={() => {
                    if (window.confirm('Reset simulated balances to initial values?')) {
                      resetBalancesMutation.mutate({});
                    }
                  }}
                  loading={resetBalancesMutation.isPending}
                >
                  Reset
                </Button>
              </div>

              <p className="text-xs text-yellow-700 dark:text-yellow-500 text-center italic">
                No real funds at risk - Safe for testing
              </p>
            </>
          ) : (
            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-3 space-y-2">
              <p className="text-xs font-bold text-red-900 dark:text-red-300">
                LIVE MODE - Real funds at risk!
              </p>
              <p className="text-xs text-red-800 dark:text-red-400">
                Trades will execute on the blockchain using actual SOL and USDC.
              </p>
            </div>
          )}
        </div>

        {/* Settings Profiles Section */}
        <div className="space-y-2 border-t border-gray-200 dark:border-gray-700 pt-3">
          <Button
            variant="secondary"
            size="sm"
            fullWidth
            onClick={() => setShowSettingsProfilesModal(true)}
          >
            <Cog6ToothIcon className="w-4 h-4 mr-1 inline-block" />
            Manage Settings Profiles
          </Button>
        </div>

        {/* Error Messages */}
        {(startTradingMutation.isError || pauseMutation.isError || resumeMutation.isError || stopMutation.isError || setTargetMutation.isError) && (
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md p-2">
            <div className="text-xs text-red-800 dark:text-red-300 font-medium">
              {startTradingMutation.isError && <div>Failed to start trading</div>}
              {pauseMutation.isError && <div>Failed to pause system</div>}
              {resumeMutation.isError && <div>Failed to resume system</div>}
              {stopMutation.isError && <div>Failed to stop system</div>}
              {setTargetMutation.isError && <div>Failed to set target position</div>}
            </div>
          </div>
        )}
      </div>

      {/* Countdown Modal */}
      <CountdownModal
        isOpen={showCountdownModal}
        onConfirm={handleConfirmStartTrading}
        onCancel={handleCancelStartTrading}
        title="Starting Trading"
        message="Trading will begin in..."
        countdownSeconds={10}
      />

      {/* Simulation Settings Modal */}
      <SimulationSettingsModal
        isOpen={showSimulationSettingsModal}
        onClose={() => setShowSimulationSettingsModal(false)}
      />

      {/* Settings Profiles Modal */}
      <SettingsProfilesModal
        isOpen={showSettingsProfilesModal}
        onClose={() => setShowSettingsProfilesModal(false)}
      />
    </Card>
  );
}
