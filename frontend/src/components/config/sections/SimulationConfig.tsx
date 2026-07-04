/**
 * SimulationConfig Component
 * Configuration panel for simulation mode settings
 */

import { useState, useEffect } from 'react';
import { ConfigCard, ConfigButton, ConfigBadge, ConfigLoading } from '../ConfigUI';

interface SimulationBalances {
  sol: number | null;
  usdc: number | null;
  last_updated: number | null;
}

interface SimulationStatus {
  enabled: boolean;
  balances: SimulationBalances | null;
  config: {
    enabled?: boolean;
    initial_sol_balance?: number;
    initial_usdc_balance?: number;
    use_real_slippage?: boolean;
    slippage_bps_override?: number | null;
    simulate_transaction_failures?: boolean;
    failure_rate_pct?: number;
    trade_delay_ms?: number;
  } | null;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Normalize the /api/control/simulation/status response.
 *
 * The response shape has drifted over time: the current backend returns
 * top-level `enabled`/`active` plus `balances: { sol, usdc, last_updated }`,
 * while older builds used `simulated_balances` with `sol_balance`/`usdc_balance`
 * keys. Reading a single hard-coded path is what left the status card empty,
 * so accept every known shape and fall back to null (rendered as an em dash).
 */
export function normalizeSimulationStatus(raw: any): SimulationStatus {
  const rawBalances = raw?.balances ?? raw?.simulated_balances ?? null;

  const balances: SimulationBalances | null = rawBalances
    ? {
        sol: asFiniteNumber(rawBalances.sol) ?? asFiniteNumber(rawBalances.sol_balance),
        usdc: asFiniteNumber(rawBalances.usdc) ?? asFiniteNumber(rawBalances.usdc_balance),
        last_updated: asFiniteNumber(rawBalances.last_updated),
      }
    : null;

  return {
    enabled: Boolean(raw?.enabled ?? raw?.active ?? raw?.config?.enabled ?? false),
    balances,
    config: raw?.config ?? null,
  };
}

function formatTimestamp(timestamp: number | null | undefined): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) {
    return '—';
  }
  return new Date(timestamp).toLocaleString();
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
  const [formInitialized, setFormInitialized] = useState(false);

  useEffect(() => {
    fetchSimulationStatus();
    // Poll status every 10 seconds
    const interval = setInterval(fetchSimulationStatus, 10000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    // Seed the form once from server config; don't clobber in-progress edits
    // on every poll.
    if (simStatus?.config && !formInitialized) {
      setSolBalance((simStatus.config.initial_sol_balance ?? 10).toString());
      setUsdcBalance((simStatus.config.initial_usdc_balance ?? 10000).toString());
      setTradeDelayMs((simStatus.config.trade_delay_ms ?? 0).toString());
      setSimulateFailures(simStatus.config.simulate_transaction_failures ?? false);
      setFailureRate((simStatus.config.failure_rate_pct ?? 0).toString());
      setFormInitialized(true);
    }
  }, [simStatus, formInitialized]);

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

      setSimStatus(normalizeSimulationStatus(result));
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
    return <ConfigLoading text="Loading simulation status..." />;
  }

  const inputClasses =
    'w-full px-3 py-2 bg-gray-800/60 border border-blue-500/30 rounded-lg text-sm font-mono text-gray-200 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500 disabled:opacity-50 disabled:cursor-not-allowed';

  const solText = simStatus?.balances?.sol != null ? `${simStatus.balances.sol.toFixed(4)} SOL` : '—';
  const usdcText = simStatus?.balances?.usdc != null ? `$${simStatus.balances.usdc.toFixed(2)}` : '—';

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
      <ConfigCard title="Simulation Mode Status">
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <span className="text-sm text-gray-300">Simulation Mode:</span>
            {simStatus == null ? (
              <span className="text-sm font-mono text-gray-400">—</span>
            ) : simStatus.enabled ? (
              <ConfigBadge variant="success">ON</ConfigBadge>
            ) : (
              <ConfigBadge variant="default">OFF</ConfigBadge>
            )}
          </div>

          <div className="flex items-center justify-between">
            <span className="text-sm text-gray-300">Simulated SOL Balance:</span>
            <span className="text-sm font-mono font-semibold text-blue-400">{solText}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm text-gray-300">Simulated USDC Balance:</span>
            <span className="text-sm font-mono font-semibold text-green-400">{usdcText}</span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-sm text-gray-300">Last Updated:</span>
            <span className="text-sm font-mono text-gray-300">
              {formatTimestamp(simStatus?.balances?.last_updated)}
            </span>
          </div>
        </div>
      </ConfigCard>

      {/* Wallet Configuration */}
      <ConfigCard title="Wallet Configuration">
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
              className={inputClasses}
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
              className={inputClasses}
              disabled={isSaving}
            />
            <p className="text-xs text-gray-400 mt-1">
              Starting USDC balance for simulation mode
            </p>
          </div>

          <div className="pt-2 border-t border-blue-500/20">
            <p className="text-xs text-amber-400/90 mb-2 font-semibold">
              Destructive: overwrites the current simulated balances with the values above and
              purges the simulated trade history (P&amp;L and win-rate statistics restart from zero).
            </p>
            <ConfigButton
              onClick={handleResetBalances}
              variant="warning"
              size="sm"
              disabled={isSaving}
            >
              {isSaving ? 'Resetting...' : 'Reset Balances Now'}
            </ConfigButton>
          </div>
        </div>
      </ConfigCard>

      {/* Trade Simulation Settings */}
      <ConfigCard title="Trade Simulation Settings">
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
              className={inputClasses}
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
              className="w-4 h-4 rounded bg-gray-800 border-gray-600 text-blue-500 accent-blue-500 focus:ring-2 focus:ring-blue-500/50"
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
                className={inputClasses}
                disabled={isSaving}
              />
              <p className="text-xs text-gray-400 mt-1">
                Percentage of trades that should fail (0-100). For example, 5 means 5 out of 100 trades will fail randomly.
              </p>
            </div>
          )}
        </div>
      </ConfigCard>

      {/* Save Configuration */}
      <div className="flex justify-end space-x-3">
        <ConfigButton onClick={fetchSimulationStatus} variant="secondary" disabled={isSaving}>
          Refresh
        </ConfigButton>
        <ConfigButton onClick={handleSaveConfig} variant="primary" disabled={isSaving}>
          {isSaving ? 'Saving...' : 'Save Configuration'}
        </ConfigButton>
      </div>
    </div>
  );
}
