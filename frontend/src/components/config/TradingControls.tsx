/**
 * TradingControls Component
 * Control trading system with start/pause/stop buttons and safeguards
 */

import { useState, useEffect } from 'react';
import { ConfigButton, ConfigBadge, ConfigLoading } from './ConfigUI';

interface SystemStatus {
  status: 'running' | 'paused' | 'stopped' | 'unknown';
  position?: {
    x?: number;
    x_target?: number;
    /** Current backend reports total_exposure_usdc; older builds used exposure_usdc */
    exposure_usdc?: number;
    total_exposure_usdc?: number;
    open_lots?: number;
  };
  last_execution?: {
    timestamp: number;
    /** Not present in the current state shape; derived from orders_executed when absent */
    success?: boolean;
    orders_executed?: number;
  };
  halt_reason?: string | null;
  flatten_mode?: boolean;
}

export function TradingControls() {
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isExecuting, setIsExecuting] = useState(false);
  const [showConfirm, setShowConfirm] = useState<string | null>(null); // 'pause' | 'resume' | 'stop'
  const [confirmReason, setConfirmReason] = useState('');
  const [targetValue, setTargetValue] = useState<string>('');
  const [showTargetForm, setShowTargetForm] = useState(false);

  useEffect(() => {
    fetchStatus();
    // Poll status every 5 seconds
    const interval = setInterval(fetchStatus, 5000);
    return () => clearInterval(interval);
  }, []);

  const fetchStatus = async () => {
    try {
      setError(null);

      const response = await fetch('/api/control/status');
      if (!response.ok) {
        throw new Error(`Failed to fetch status: ${response.statusText}`);
      }

      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error || 'Failed to load system status');
      }

      setSystemStatus(result.data);
      console.info('[TradingControls] System status updated', result.data);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to load system status';
      setError(errorMessage);
      console.error('[TradingControls] Failed to load status:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const executeAction = async (action: 'pause' | 'resume' | 'stop', reason?: string) => {
    try {
      setIsExecuting(true);
      setError(null);

      const response = await fetch(`/api/control/${action}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ reason: reason || `User action: ${action}` }),
      });

      if (!response.ok) {
        throw new Error(`Failed to ${action}: ${response.statusText}`);
      }

      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error || `Failed to ${action} system`);
      }

      console.info(`[TradingControls] System ${action} successful`, result);
      setShowConfirm(null);
      setConfirmReason('');

      // Refresh status immediately
      await fetchStatus();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : `Failed to ${action} system`;
      setError(errorMessage);
      console.error(`[TradingControls] Failed to ${action}:`, err);
    } finally {
      setIsExecuting(false);
    }
  };

  const handleSetTarget = async () => {
    try {
      const target = parseFloat(targetValue);
      if (isNaN(target) || target < 0) {
        setError('Target must be a non-negative number');
        return;
      }

      setIsExecuting(true);
      setError(null);

      const response = await fetch('/api/control/set-target', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          x_target: target,
          reason: confirmReason || 'User set target via UI',
        }),
      });

      if (!response.ok) {
        throw new Error(`Failed to set target: ${response.statusText}`);
      }

      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error || 'Failed to set target');
      }

      console.info('[TradingControls] Target set successfully', result);
      setShowTargetForm(false);
      setTargetValue('');
      setConfirmReason('');

      // Refresh status immediately
      await fetchStatus();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to set target';
      setError(errorMessage);
      console.error('[TradingControls] Failed to set target:', err);
    } finally {
      setIsExecuting(false);
    }
  };

  if (isLoading) {
    return <ConfigLoading text="Loading system status..." />;
  }

  if (!systemStatus) {
    return (
      <div className="text-gray-300 text-sm">
        <p>System status unavailable</p>
        <ConfigButton onClick={fetchStatus} variant="secondary" className="mt-4" size="sm">
          Retry
        </ConfigButton>
      </div>
    );
  }

  const getStatusBadge = () => {
    switch (systemStatus.status) {
      case 'running':
        return <ConfigBadge variant="success">Running</ConfigBadge>;
      case 'paused':
        return <ConfigBadge variant="warning">Paused</ConfigBadge>;
      case 'stopped':
        return <ConfigBadge variant="danger">Stopped</ConfigBadge>;
      default:
        return <ConfigBadge variant="default">Unknown</ConfigBadge>;
    }
  };

  return (
    <div className="space-y-6">
      {/* Error banner */}
      {error && (
        <div className="p-4 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400 text-sm shadow-[0_0_20px_rgba(239,68,68,0.2)]">
          <p className="font-bold mb-1 text-red-300">Error:</p>
          <p>{error}</p>
        </div>
      )}

      {/* Safety state banners */}
      {systemStatus?.halt_reason && (
        <div className="p-4 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400 text-sm shadow-[0_0_20px_rgba(239,68,68,0.2)]">
          <p className="font-bold mb-1 text-red-300">Trading Halted</p>
          <p>{systemStatus.halt_reason}</p>
        </div>
      )}
      {systemStatus?.flatten_mode === true && (
        <div className="p-4 bg-yellow-500/10 border border-yellow-500/30 rounded-lg text-yellow-300 text-sm shadow-[0_0_15px_rgba(234,179,8,0.1)]">
          <p className="font-bold mb-1 text-yellow-400">Flatten Mode Active</p>
          <p>The system is exiting all positions. This clears automatically once the position is flat.</p>
        </div>
      )}

      {/* System Status */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div>
          <h3 className="text-lg font-bold text-blue-400 mb-4 pb-2 border-b border-blue-500/30">System Status</h3>
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-300">Status:</span>
              {getStatusBadge()}
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-300">Current Position:</span>
              <span className="text-sm font-mono font-semibold text-blue-400">
                {(systemStatus.position?.x ?? 0).toFixed(4)} SOL
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-300">Target Position:</span>
              <span className="text-sm font-mono font-semibold text-purple-400">
                {(systemStatus.position?.x_target ?? 0).toFixed(4)} SOL
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-300">Exposure:</span>
              <span className="text-sm font-mono font-semibold text-green-400">
                ${(systemStatus.position?.exposure_usdc ?? systemStatus.position?.total_exposure_usdc ?? 0).toFixed(2)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm text-gray-300">Open Lots:</span>
              <span className="text-sm font-mono font-semibold text-cyan-400">
                {systemStatus.position?.open_lots ?? '—'}
              </span>
            </div>
          </div>
        </div>

        {/* Last Execution */}
        <div>
          <h3 className="text-lg font-bold text-blue-400 mb-4 pb-2 border-b border-blue-500/30">Last Execution</h3>
          {systemStatus.last_execution ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm text-gray-300">Time:</span>
                <span className="text-sm font-mono text-gray-200">
                  {new Date(systemStatus.last_execution.timestamp).toLocaleTimeString()}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-gray-300">Status:</span>
                {typeof systemStatus.last_execution.success === 'boolean' ? (
                  systemStatus.last_execution.success ? (
                    <ConfigBadge variant="success">Success</ConfigBadge>
                  ) : (
                    <ConfigBadge variant="danger">Failed</ConfigBadge>
                  )
                ) : typeof systemStatus.last_execution.orders_executed === 'number' ? (
                  <ConfigBadge variant="info">
                    {systemStatus.last_execution.orders_executed} order
                    {systemStatus.last_execution.orders_executed === 1 ? '' : 's'} executed
                  </ConfigBadge>
                ) : (
                  <ConfigBadge variant="default">—</ConfigBadge>
                )}
              </div>
            </div>
          ) : (
            <p className="text-sm text-gray-400">No executions yet</p>
          )}
        </div>
      </div>

      {/* Control Actions */}
      <div>
        <h3 className="text-lg font-bold text-blue-400 mb-4 pb-2 border-b border-blue-500/30">Control Actions</h3>

        {/* Warning banner */}
        <div className="mb-4 p-4 bg-yellow-500/10 border border-yellow-500/30 rounded-lg text-yellow-300 text-sm shadow-[0_0_15px_rgba(234,179,8,0.1)]">
          <p className="font-bold mb-1 text-yellow-400">⚠️ Safeguards Active</p>
          <p>
            All actions require confirmation. Stop action will set target to 0 and exit all positions safely.
            Check risk limits in the Risk tab before starting trading.
          </p>
        </div>

        {/* Main controls */}
        <div className="flex flex-wrap gap-3 mb-6">
          {systemStatus.status === 'paused' && (
            <ConfigButton
              onClick={() => setShowConfirm('resume')}
              variant="primary"
              disabled={isExecuting}
            >
              Resume Trading
            </ConfigButton>
          )}

          {systemStatus.status === 'running' && (
            <ConfigButton
              onClick={() => setShowConfirm('pause')}
              variant="secondary"
              disabled={isExecuting}
            >
              Pause Trading
            </ConfigButton>
          )}

          <ConfigButton
            onClick={() => setShowConfirm('stop')}
            variant="danger"
            disabled={isExecuting}
          >
            Stop & Exit All
          </ConfigButton>

          <ConfigButton
            onClick={() => setShowTargetForm(!showTargetForm)}
            variant="secondary"
            disabled={isExecuting}
          >
            Set Target Position
          </ConfigButton>

          <ConfigButton onClick={fetchStatus} variant="secondary" disabled={isExecuting} size="sm">
            Refresh Status
          </ConfigButton>
        </div>

        {/* Confirmation dialogs */}
        {showConfirm && (
          <div className="p-4 bg-blue-500/10 border border-blue-500/30 rounded-lg shadow-[0_0_20px_rgba(59,130,246,0.15)]">
            <h4 className="font-bold text-blue-400 mb-2">
              Confirm {showConfirm.charAt(0).toUpperCase() + showConfirm.slice(1)}
            </h4>
            <p className="text-sm text-blue-300 mb-4">
              {showConfirm === 'stop' &&
                'This will set target position to 0 and exit all open positions. This action cannot be undone.'}
              {showConfirm === 'pause' &&
                'This will pause trading. The system will not execute new trades but will keep monitoring.'}
              {showConfirm === 'resume' &&
                'This will resume trading based on the current configuration and targets.'}
            </p>
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-semibold text-gray-300 mb-1">
                  Reason (optional):
                </label>
                <input
                  type="text"
                  value={confirmReason}
                  onChange={(e) => setConfirmReason(e.target.value)}
                  placeholder="e.g., Market volatility, end of day, testing, etc."
                  className="w-full px-3 py-2 bg-gray-800/60 border border-blue-500/30 rounded-lg text-sm text-gray-200 placeholder-gray-500 focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500"
                  disabled={isExecuting}
                />
              </div>
              <div className="flex gap-2">
                <ConfigButton
                  onClick={() => executeAction(showConfirm as 'pause' | 'resume' | 'stop', confirmReason)}
                  variant={showConfirm === 'stop' ? 'danger' : 'primary'}
                  disabled={isExecuting}
                  size="sm"
                >
                  {isExecuting ? 'Executing...' : `Confirm ${showConfirm.charAt(0).toUpperCase() + showConfirm.slice(1)}`}
                </ConfigButton>
                <ConfigButton
                  onClick={() => {
                    setShowConfirm(null);
                    setConfirmReason('');
                  }}
                  variant="secondary"
                  disabled={isExecuting}
                  size="sm"
                >
                  Cancel
                </ConfigButton>
              </div>
            </div>
          </div>
        )}

        {/* Set target form */}
        {showTargetForm && (
          <div className="p-4 bg-purple-500/10 border border-purple-500/30 rounded-lg shadow-[0_0_20px_rgba(168,85,247,0.15)]">
            <h4 className="font-bold text-purple-400 mb-2">Set Target Position</h4>
            <p className="text-sm text-purple-300 mb-4">
              Set the target SOL position. The algorithm will work towards this target.
              Current target: <span className="font-bold text-purple-400">{(systemStatus.position?.x_target ?? 0).toFixed(4)} SOL</span>
            </p>
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-semibold text-gray-300 mb-1">
                  Target Position (SOL):
                </label>
                <input
                  type="number"
                  step="0.0001"
                  min="0"
                  value={targetValue}
                  onChange={(e) => setTargetValue(e.target.value)}
                  placeholder="e.g., 5.0000"
                  className="w-full px-3 py-2 bg-gray-800/60 border border-purple-500/30 rounded-lg text-sm font-mono text-gray-200 placeholder-gray-500 focus:ring-2 focus:ring-purple-500/50 focus:border-purple-500"
                  disabled={isExecuting}
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-300 mb-1">
                  Reason (optional):
                </label>
                <input
                  type="text"
                  value={confirmReason}
                  onChange={(e) => setConfirmReason(e.target.value)}
                  placeholder="e.g., Adjusting position size, market conditions, etc."
                  className="w-full px-3 py-2 bg-gray-800/60 border border-purple-500/30 rounded-lg text-sm text-gray-200 placeholder-gray-500 focus:ring-2 focus:ring-purple-500/50 focus:border-purple-500"
                  disabled={isExecuting}
                />
              </div>
              <div className="flex gap-2">
                <ConfigButton
                  onClick={handleSetTarget}
                  variant="primary"
                  disabled={isExecuting || !targetValue}
                  size="sm"
                >
                  {isExecuting ? 'Setting...' : 'Set Target'}
                </ConfigButton>
                <ConfigButton
                  onClick={() => {
                    setShowTargetForm(false);
                    setTargetValue('');
                    setConfirmReason('');
                  }}
                  variant="secondary"
                  disabled={isExecuting}
                  size="sm"
                >
                  Cancel
                </ConfigButton>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
