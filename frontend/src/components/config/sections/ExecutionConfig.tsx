/**
 * ExecutionConfig Component
 * Form for editing execution configuration
 */

import { FormField } from '../FormField';

interface ExecutionConfigProps {
  config: {
    loop_interval_seconds: number;
    min_trade_usdc: number;
    max_trade_usdc: number;
    max_slippage_bps: number;
    priority_fee_lamports: number;
    confirmation: {
      commitment: string;
      timeout_seconds: number;
      max_retries: number;
    };
  };
  onUpdate: (updates: any) => void;
}

export function ExecutionConfig({ config, onUpdate }: ExecutionConfigProps) {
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
      {/* Info banner */}
      <div className="p-4 bg-blue-500/10 border border-blue-500/30 rounded-lg text-blue-300 shadow-[0_0_20px_rgba(59,130,246,0.15)] text-sm">
        <p className="font-bold mb-1 text-gray-200">Trade Execution Parameters</p>
        <p>
          Configure how trades are executed including loop timing, trade sizes,
          slippage tolerance, and transaction confirmation settings.
        </p>
      </div>

      {/* Trading Loop Settings */}
      <div>
        <h4 className="text-md font-bold text-blue-400 mb-4 pb-2 border-b border-blue-500/30">
          Trading Loop
        </h4>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField
            label="Loop Interval"
            value={config.loop_interval_seconds}
            onChange={(v) => handleNestedUpdate('root', 'loop_interval_seconds', v)}
            step={1}
            min={5}
            max={300}
            unit="seconds"
            description="How often the algorithm evaluates and executes trades"
          />
        </div>
        <div className="mt-3 p-3 bg-gray-800/40 border border-gray-700/50 rounded-lg text-xs text-gray-300">
          <p className="font-bold mb-1 text-gray-200">Current Frequency:</p>
          <p>
            Algorithm runs every {config.loop_interval_seconds} seconds
            ({Math.floor(60 / config.loop_interval_seconds)} times per minute)
          </p>
        </div>
      </div>

      {/* Trade Size Limits */}
      <div>
        <h4 className="text-md font-bold text-blue-400 mb-4 pb-2 border-b border-blue-500/30">
          Trade Size Limits
        </h4>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField
            label="Minimum Trade Size"
            value={config.min_trade_usdc}
            onChange={(v) => handleNestedUpdate('root', 'min_trade_usdc', v)}
            step={5}
            min={1}
            unit="USDC"
            description="Smallest trade that will be executed"
          />
          <FormField
            label="Maximum Trade Size"
            value={config.max_trade_usdc}
            onChange={(v) => handleNestedUpdate('root', 'max_trade_usdc', v)}
            step={100}
            min={config.min_trade_usdc}
            unit="USDC"
            description="Largest single trade allowed"
          />
        </div>
        <div className="mt-3 p-3 bg-gray-800/40 border border-gray-700/50 rounded-lg text-xs text-gray-300">
          <p className="font-bold mb-1 text-gray-200">Trade Range:</p>
          <p>
            ${(config.min_trade_usdc ?? 0).toFixed(0)} - ${(config.max_trade_usdc ?? 0).toFixed(0)} USDC
            (Range: ${((config.max_trade_usdc ?? 0) - (config.min_trade_usdc ?? 0)).toFixed(0)})
          </p>
        </div>
      </div>

      {/* Slippage & Fees */}
      <div>
        <h4 className="text-md font-bold text-blue-400 mb-4 pb-2 border-b border-blue-500/30">
          Slippage & Transaction Fees
        </h4>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <FormField
            label="Max Slippage"
            value={config.max_slippage_bps}
            onChange={(v) => handleNestedUpdate('root', 'max_slippage_bps', v)}
            step={5}
            min={10}
            max={500}
            unit="basis points"
            description="Maximum acceptable slippage (50 bps = 0.5%)"
          />
          <FormField
            label="Priority Fee"
            value={config.priority_fee_lamports}
            onChange={(v) => handleNestedUpdate('root', 'priority_fee_lamports', v)}
            step={1000}
            min={0}
            unit="lamports"
            description="Solana transaction priority fee"
          />
        </div>
        <div className="mt-3 p-3 bg-gray-800/40 border border-gray-700/50 rounded-lg text-xs text-gray-300">
          <p className="font-bold mb-1 text-gray-200">Current Settings:</p>
          <p>Max Slippage: {((config.max_slippage_bps ?? 0) / 100).toFixed(2)}%</p>
          <p>Priority Fee: {((config.priority_fee_lamports ?? 0) / 1_000_000_000).toFixed(6)} SOL</p>
        </div>
      </div>

      {/* Confirmation Settings */}
      <div>
        <h4 className="text-md font-bold text-blue-400 mb-4 pb-2 border-b border-blue-500/30">
          Transaction Confirmation
        </h4>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-1">
            <label className="block text-sm font-semibold text-gray-300">
              Commitment Level
            </label>
            <select
              value={config.confirmation.commitment}
              onChange={(e) => handleNestedUpdate('confirmation', 'commitment', e.target.value)}
              className="w-full px-3 py-2 bg-gray-800/60 border border-blue-500/30 rounded-lg text-sm text-gray-200 focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500"
            >
              <option value="processed">Processed (Fastest)</option>
              <option value="confirmed">Confirmed (Recommended)</option>
              <option value="finalized">Finalized (Slowest, Most Secure)</option>
            </select>
            <p className="text-xs text-gray-400">
              Higher levels = slower but more secure confirmations
            </p>
          </div>
          <FormField
            label="Confirmation Timeout"
            value={config.confirmation.timeout_seconds}
            onChange={(v) => handleNestedUpdate('confirmation', 'timeout_seconds', v)}
            step={5}
            min={10}
            max={120}
            unit="seconds"
            description="How long to wait for transaction confirmation"
          />
          <FormField
            label="Max Retries"
            value={config.confirmation.max_retries}
            onChange={(v) => handleNestedUpdate('confirmation', 'max_retries', v)}
            step={1}
            min={0}
            max={10}
            description="Number of times to retry failed transactions"
          />
        </div>
        <div className="mt-3 p-3 bg-gray-800/40 border border-gray-700/50 rounded-lg text-xs text-gray-300">
          <p className="font-bold mb-1 text-gray-200">Confirmation Strategy:</p>
          <p>
            Wait up to {config.confirmation.timeout_seconds}s for {config.confirmation.commitment} confirmation,
            retry up to {config.confirmation.max_retries} time{config.confirmation.max_retries !== 1 ? 's' : ''}
          </p>
        </div>
      </div>

      {/* Warning banner */}
      <div className="p-4 bg-yellow-500/10 border border-yellow-500/30 rounded-lg text-yellow-400 shadow-[0_0_15px_rgba(234,179,8,0.1)] text-sm">
        <p className="font-bold mb-1 text-gray-200">Important:</p>
        <ul className="list-disc list-inside space-y-1 mt-2">
          <li>Lower loop intervals = more frequent trades and API calls</li>
          <li>Higher slippage tolerance = trades execute more easily but may have worse prices</li>
          <li>Higher priority fees = faster transaction processing but higher costs</li>
          <li>Confirmed commitment is recommended for production trading</li>
        </ul>
      </div>
    </div>
  );
}
