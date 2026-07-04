/**
 * RiskConfig Component
 * Form for editing risk management configuration
 */

import { FormField } from '../FormField';
import { ConfigBadge } from '../ConfigUI';

interface RiskConfigProps {
  config: {
    max_position_sol: number;
    max_exposure_usdc: number;
    emergency_stop_loss_pct: number;
    max_open_lots: number;
    circuit_breakers: {
      max_loss_per_hour_usdc: number;
      max_loss_per_day_usdc: number;
      min_balance_usdc: number;
      min_balance_sol: number;
    };
  };
  onUpdate: (updates: any) => void;
}

export function RiskConfig({ config, onUpdate }: RiskConfigProps) {
  const handleNestedUpdate = (section: string, field: string, value: any) => {
    if (section === 'root') {
      onUpdate({ [field]: value });
    } else {
      const sectionData = config[section as keyof typeof config];
      if (typeof sectionData === 'object' && sectionData !== null) {
        onUpdate({
          [section]: {
            ...sectionData,
            [field]: value,
          },
        });
      }
    }
  };

  return (
    <div className="space-y-8">
      {/* Critical Warning banner */}
      <div className="p-4 bg-red-500/10 border-2 border-red-500/50 rounded-lg text-red-300 shadow-[0_0_20px_rgba(239,68,68,0.2)] text-sm">
        <p className="font-bold mb-2 text-base text-red-400">⚠️ CRITICAL: Risk Management Settings</p>
        <p>
          These settings are your primary defense against losses. Set conservative limits
          appropriate for your capital and risk tolerance. Always test changes in development first.
        </p>
      </div>

      {/* Position Limits */}
      <div>
        <div className="flex items-center justify-between mb-4 pb-2 border-b border-blue-500/30">
          <h4 className="text-md font-bold text-blue-400">Position Limits</h4>
          <ConfigBadge variant="danger">Hard Limits</ConfigBadge>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField
            label="Max Position Size"
            value={config.max_position_sol}
            onChange={(v) => handleNestedUpdate('root', 'max_position_sol', v)}
            step={0.1}
            min={0.1}
            unit="SOL"
            description="Maximum SOL position allowed (prevents over-leveraging)"
          />
          <FormField
            label="Max Exposure"
            value={config.max_exposure_usdc}
            onChange={(v) => handleNestedUpdate('root', 'max_exposure_usdc', v)}
            step={100}
            min={100}
            unit="USDC"
            description="Maximum capital at risk (total notional exposure limit)"
          />
          <FormField
            label="Emergency Stop Loss"
            value={config.emergency_stop_loss_pct}
            onChange={(v) => handleNestedUpdate('root', 'emergency_stop_loss_pct', v)}
            step={0.5}
            min={1}
            max={50}
            unit="%"
            description="Triggers emergency exit if unrealized loss exceeds this %"
          />
          <FormField
            label="Max Open Lots"
            value={config.max_open_lots}
            onChange={(v) => handleNestedUpdate('root', 'max_open_lots', v)}
            step={1}
            min={1}
            max={50}
            description="Maximum number of concurrent open positions"
          />
        </div>
        <div className="mt-3 p-3 bg-gray-800/40 border border-gray-700/50 rounded-lg text-xs text-gray-300">
          <p className="font-bold mb-2 text-blue-400">Current Position Limits:</p>
          <ul className="space-y-1">
            <li>Max Position: {(config.max_position_sol ?? 0).toFixed(2)} SOL</li>
            <li>Max Exposure: ${(config.max_exposure_usdc ?? 0).toFixed(0)} USDC</li>
            <li>Emergency Stop: {(config.emergency_stop_loss_pct ?? 0).toFixed(1)}%</li>
            <li>Max Lots: {config.max_open_lots ?? 0}</li>
          </ul>
        </div>
      </div>

      {/* Circuit Breakers */}
      <div>
        <div className="flex items-center justify-between mb-4 pb-2 border-b border-blue-500/30">
          <h4 className="text-md font-bold text-blue-400">Circuit Breakers</h4>
          <ConfigBadge variant="warning">Auto-Pause Triggers</ConfigBadge>
        </div>
        <div className="p-3 bg-blue-500/10 border border-blue-500/30 rounded-lg text-blue-300 shadow-[0_0_20px_rgba(59,130,246,0.15)] text-xs mb-4">
          <p className="font-bold mb-1 text-gray-200">How Circuit Breakers Work:</p>
          <p>
            If any limit is exceeded, trading automatically pauses to prevent further losses.
            You must manually resume trading after addressing the issue.
          </p>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField
            label="Max Loss Per Hour"
            value={config.circuit_breakers.max_loss_per_hour_usdc}
            onChange={(v) => handleNestedUpdate('circuit_breakers', 'max_loss_per_hour_usdc', v)}
            step={50}
            min={0}
            unit="USDC"
            description="Pause if losses exceed this amount in any 1-hour period"
          />
          <FormField
            label="Max Loss Per Day"
            value={config.circuit_breakers.max_loss_per_day_usdc}
            onChange={(v) => handleNestedUpdate('circuit_breakers', 'max_loss_per_day_usdc', v)}
            step={100}
            min={0}
            unit="USDC"
            description="Pause if losses exceed this amount in any 24-hour period"
          />
          <FormField
            label="Min Balance (USDC)"
            value={config.circuit_breakers.min_balance_usdc}
            onChange={(v) => handleNestedUpdate('circuit_breakers', 'min_balance_usdc', v)}
            step={10}
            min={0}
            unit="USDC"
            description="Pause if USDC balance falls below this amount"
          />
          <FormField
            label="Min Balance (SOL)"
            value={config.circuit_breakers.min_balance_sol}
            onChange={(v) => handleNestedUpdate('circuit_breakers', 'min_balance_sol', v)}
            step={0.01}
            min={0}
            unit="SOL"
            description="Pause if SOL balance falls below this (needed for tx fees)"
          />
        </div>
        <div className="mt-3 p-3 bg-gray-800/40 border border-gray-700/50 rounded-lg text-xs text-gray-300">
          <p className="font-bold mb-2 text-blue-400">Active Circuit Breakers:</p>
          <ul className="space-y-1">
            <li>
              Hourly Loss Limit: ${(config.circuit_breakers?.max_loss_per_hour_usdc ?? 0).toFixed(0)}
              {(config.circuit_breakers?.max_loss_per_hour_usdc ?? 0) === 0 && (
                <span className="ml-2 text-red-400 font-semibold">(DISABLED - NOT RECOMMENDED)</span>
              )}
            </li>
            <li>
              Daily Loss Limit: ${(config.circuit_breakers?.max_loss_per_day_usdc ?? 0).toFixed(0)}
              {(config.circuit_breakers?.max_loss_per_day_usdc ?? 0) === 0 && (
                <span className="ml-2 text-red-400 font-semibold">(DISABLED - NOT RECOMMENDED)</span>
              )}
            </li>
            <li>Min USDC Balance: ${(config.circuit_breakers?.min_balance_usdc ?? 0).toFixed(2)}</li>
            <li>Min SOL Balance: {(config.circuit_breakers?.min_balance_sol ?? 0).toFixed(4)} SOL</li>
          </ul>
        </div>
      </div>

      {/* Risk Assessment */}
      <div>
        <h4 className="text-md font-bold text-blue-400 mb-4 pb-2 border-b border-blue-500/30">
          Risk Assessment
        </h4>
        <div className="space-y-3">
          <div className="p-4 bg-gray-800/40 border border-gray-700/50 rounded-lg">
            <p className="text-sm font-semibold text-gray-300 mb-2">Maximum Single Trade Loss:</p>
            <p className="text-lg font-mono text-red-400">
              ${((config.max_position_sol ?? 0) * 200 * ((config.emergency_stop_loss_pct ?? 0) / 100)).toFixed(2)} USDC
            </p>
            <p className="text-xs text-gray-400 mt-1">
              (Assuming SOL @ $200, {config.emergency_stop_loss_pct}% stop loss)
            </p>
          </div>

          <div className="p-4 bg-gray-800/40 border border-gray-700/50 rounded-lg">
            <p className="text-sm font-semibold text-gray-300 mb-2">Daily Loss Capacity:</p>
            <p className="text-lg font-mono text-yellow-400">
              ${(config.circuit_breakers?.max_loss_per_day_usdc ?? 0).toFixed(0)} USDC
            </p>
            <p className="text-xs text-gray-400 mt-1">
              Approximately {Math.floor(((config.circuit_breakers?.max_loss_per_day_usdc ?? 0) / (config.circuit_breakers?.max_loss_per_hour_usdc ?? 1)) || 0)} hours of max hourly losses
            </p>
          </div>

          <div className="p-4 bg-gray-800/40 border border-gray-700/50 rounded-lg">
            <p className="text-sm font-semibold text-gray-300 mb-2">Leverage Ratio:</p>
            <p className="text-lg font-mono text-purple-400">
              {((config.max_exposure_usdc ?? 0) / 1000).toFixed(2)}x
            </p>
            <p className="text-xs text-gray-400 mt-1">
              (Assuming $1,000 account balance)
            </p>
          </div>
        </div>
      </div>

      {/* Best Practices */}
      <div className="p-4 bg-green-500/10 border border-green-500/30 rounded-lg text-green-300 shadow-[0_0_15px_rgba(34,197,94,0.1)] text-sm">
        <p className="font-bold mb-2 text-green-400">Risk Management Best Practices:</p>
        <ul className="list-disc list-inside space-y-1 text-gray-300">
          <li>Never risk more than 1-2% of your capital per trade</li>
          <li>Set daily loss limits to 5-10% of your total capital</li>
          <li>Keep emergency stop loss between 3-10% depending on volatility</li>
          <li>Maintain sufficient SOL balance for transaction fees (min 0.1 SOL)</li>
          <li>Monitor positions actively when testing new settings</li>
          <li>Start with smaller limits and increase gradually as you gain confidence</li>
        </ul>
      </div>

      {/* Final Warning */}
      <div className="p-4 bg-red-500/10 border-2 border-red-500/50 rounded-lg text-red-300 shadow-[0_0_20px_rgba(239,68,68,0.2)] text-sm">
        <p className="font-bold mb-2 text-red-400">⚠️ Final Warning:</p>
        <p>
          <strong className="text-red-400">Trading carries significant risk of loss.</strong> These settings can help manage
          risk but cannot eliminate it. Never trade with money you cannot afford to lose.
          Always test configuration changes thoroughly before using them with real capital.
        </p>
      </div>
    </div>
  );
}
