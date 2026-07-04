/**
 * SimulationConfig Component
 * Configuration panel for simulation mode settings
 */

import { useState, useEffect } from 'react';
import { Card } from '@/components/common/Card';
import { Button } from '@/components/common/Button';
import { Badge } from '@/components/common/Badge';
import { Loading } from '@/components/common/Loading';

interface SimulationStatus {
  enabled: boolean;
  active: boolean;
  balances: {
    sol: number;
    usdc: number;
    last_updated: number;
  } | null;
  config?: {
    enabled: boolean;
    initial_sol_balance: number;
    initial_usdc_balance: number;
    use_real_slippage: boolean;
    slippage_bps_override: number | null;
    simulate_transaction_failures: boolean;
    failure_rate_pct: number;
    trade_delay_ms?: number;
  } | null;
}

export function SimulationConfig() {
  const [simStatus, setSimStatus] = useState<SimulationStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Form states
  const [solBalance, setSolBalance] = useState<string>('10.0');
  const [usdcBalance, setUsdcBalance] = useState<string>('10000.0');
  const [tradeDelayMs, setTradeDelayMs] = useState<string>('0');
  const [simulateFailures, setSimulateFailures] = useState(false);
  const [failureRate, setFailureRate] = useState<string>('0');

  useEffect(() => {
    fetchSimulationStatus();
    // Poll status every 10 seconds
    const interval = setInterval(fetchSimulationStatus, 10000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    if (simStatus?.config) {
      setSolBalance(simStatus.config.initial_sol_balance.toString());
      setUsdcBalance(simStatus.config.initial_usdc_balance.toString());
      setTradeDelayMs((simStatus.config.trade_delay_ms ?? 0).toString());
      setSimulateFailures(simStatus.config.simulate_transaction_failures);
      setFailureRate(simStatus.config.failure_rate_pct.toString());
    }
  }, [simStatus]);

  const fetchSimulationStatus = async () => {
    try {
      setError(null);

      const response = await fetch('/api/control/simulation/status');
      if (!response.ok) {
        throw new Error(`Failed to fetch simulation status: ${response.statusText}`);
      }

      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error || 'Failed to load simulation status');
      }

      setSimStatus(result);
      console.info('[SimulationConfig] Simulation status updated', result);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to load simulation status';
      setError(errorMessage);
      console.error('[SimulationConfig] Failed to load status:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSaveConfig = async () => {
    try {
      setIsSaving(true);
      setError(null);

      const sol = parseFloat(solBalance);
      const usdc = parseFloat(usdcBalance);
      const delay = parseInt(tradeDelayMs);
      const rate = parseFloat(failureRate);

      if (isNaN(sol) || sol <= 0) {
        throw new Error('SOL balance must be a positive number');
      }
      if (isNaN(usdc) || usdc <= 0) {
        throw new Error('USDC balance must be a positive number');
      }
      if (isNaN(delay) || delay < 0) {
        throw new Error('Trade delay must be a non-negative number');
      }
      if (isNaN(rate) || rate < 0 || rate > 100) {
        throw new Error('Failure rate must be between 0 and 100');
      }

      const response = await fetch('/api/control/simulation/configure', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          initial_sol_balance: sol,
          initial_usdc_balance: usdc,
          trade_delay_ms: delay,
          simulate_transaction_failures: simulateFailures,
          failure_rate_pct: rate,
        }),
      });

      if (!response.ok) {
        throw new Error(`Failed to save configuration: ${response.statusText}`);
      }

      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error || 'Failed to save configuration');
      }

      console.info('[SimulationConfig] Configuration saved successfully', result);
      await fetchSimulationStatus();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to save configuration';
      setError(errorMessage);
      console.error('[SimulationConfig] Failed to save config:', err);
    } finally {
      setIsSaving(false);
    }
  };

  const handleResetBalances = async () => {
    try {
      setIsSaving(true);
      setError(null);

      const sol = parseFloat(solBalance);
      const usdc = parseFloat(usdcBalance);

      const response = await fetch('/api/control/simulation/reset-balances', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sol,
          usdc,
        }),
      });

      if (!response.ok) {
        throw new Error(`Failed to reset balances: ${response.statusText}`);
      }

      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error || 'Failed to reset balances');
      }

      console.info('[SimulationConfig] Balances reset successfully', result);
      await fetchSimulationStatus();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to reset balances';
      setError(errorMessage);
      console.error('[SimulationConfig] Failed to reset balances:', err);
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading) {
    return <Loading />;
  }

  return (
    <div className="space-y-6">
      {/* Error banner */}
      {error && (
        <div className="p-4 bg-red-500/10 border border-red-500/30 rounded-lg text-red-400 text-sm shadow-[0_0_20px_rgba(239,68,68,0.2)]">
          <p className="font-bold mb-1 text-red-300">Error:</p>
          <p>{error}</p>
        </div>
      )}

      {/* Simulation Mode Status */}
      <Card title="Simulation Mode Status">
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-sm text-gray-300">Simulation Mode:</span>
            {simStatus?.enabled ? (
              <Badge variant="success">Enabled</Badge>
            ) : (
              <Badge variant="default">Disabled</Badge>
            )}
          </div>

          {simStatus?.balances && (
            <>
              <div className="flex items-center justify-between">
                <span className="text-sm text-gray-300">Simulated SOL Balance:</span>
                <span className="text-sm font-mono font-semibold text-white">
                  {simStatus.balances.sol.toFixed(4)} SOL
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-gray-300">Simulated USDC Balance:</span>
                <span className="text-sm font-mono font-semibold text-white">
                  ${simStatus.balances.usdc.toFixed(2)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-gray-300">Last Updated:</span>
                <span className="text-sm font-mono text-gray-300">
                  {new Date(simStatus.balances.last_updated).toLocaleString()}
                </span>
              </div>
            </>
          )}
        </div>
      </Card>

      {/* Wallet Configuration */}
      <Card title="Wallet Configuration">
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-gray-300 mb-1">
              Initial SOL Balance
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={solBalance}
              onChange={(e) => setSolBalance(e.target.value)}
              className="w-full px-3 py-2 bg-gray-800/60 border border-blue-500/30 rounded-lg text-sm font-mono text-gray-200 focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500"
              disabled={isSaving}
            />
            <p className="text-xs text-gray-400 mt-1">
              Starting SOL balance for simulation mode
            </p>
          </div>

          <div>
            <label className="block text-sm font-semibold text-gray-300 mb-1">
              Initial USDC Balance
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={usdcBalance}
              onChange={(e) => setUsdcBalance(e.target.value)}
              className="w-full px-3 py-2 bg-gray-800/60 border border-blue-500/30 rounded-lg text-sm font-mono text-gray-200 focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500"
              disabled={isSaving}
            />
            <p className="text-xs text-gray-400 mt-1">
              Starting USDC balance for simulation mode
            </p>
          </div>

          <Button
            onClick={handleResetBalances}
            variant="secondary"
            size="sm"
            disabled={isSaving}
          >
            {isSaving ? 'Resetting...' : 'Reset Balances Now'}
          </Button>
        </div>
      </Card>

      {/* Trade Simulation Settings */}
      <Card title="Trade Simulation Settings">
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-semibold text-gray-300 mb-1">
              Trade Delay (milliseconds)
            </label>
            <input
              type="number"
              step="1"
              min="0"
              value={tradeDelayMs}
              onChange={(e) => setTradeDelayMs(e.target.value)}
              className="w-full px-3 py-2 bg-gray-800/60 border border-blue-500/30 rounded-lg text-sm font-mono text-gray-200 focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500"
              disabled={isSaving}
            />
            <p className="text-xs text-gray-400 mt-1">
              Artificial delay to simulate transaction execution time. Set to 0 for default (50-200ms random).
            </p>
          </div>

          <div className="flex items-center space-x-3">
            <input
              type="checkbox"
              id="simulateFailures"
              checked={simulateFailures}
              onChange={(e) => setSimulateFailures(e.target.checked)}
              className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
              disabled={isSaving}
            />
            <label htmlFor="simulateFailures" className="text-sm font-semibold text-gray-300">
              Simulate Transaction Failures
            </label>
          </div>

          {simulateFailures && (
            <div>
              <label className="block text-sm font-semibold text-gray-300 mb-1">
                Failure Rate (%)
              </label>
              <input
                type="number"
                step="0.1"
                min="0"
                max="100"
                value={failureRate}
                onChange={(e) => setFailureRate(e.target.value)}
                className="w-full px-3 py-2 bg-gray-800/60 border border-blue-500/30 rounded-lg text-sm font-mono text-gray-200 focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500"
                disabled={isSaving}
              />
              <p className="text-xs text-gray-400 mt-1">
                Percentage of trades that should fail (0-100). For example, 5 means 5 out of 100 trades will fail randomly.
              </p>
            </div>
          )}
        </div>
      </Card>

      {/* Save Configuration */}
      <div className="flex justify-end space-x-3">
        <Button onClick={fetchSimulationStatus} variant="secondary" disabled={isSaving}>
          Refresh
        </Button>
        <Button onClick={handleSaveConfig} variant="primary" disabled={isSaving}>
          {isSaving ? 'Saving...' : 'Save Configuration'}
        </Button>
      </div>
    </div>
  );
}
