/**
 * SimulationSettingsModal Component
 * Modal for configuring simulation settings (initial wallet balances)
 */

import { useState, useEffect } from 'react';
import { Button } from '@/components/common/Button';
import { useConfigureSimulation, useSimulationStatus } from '@/hooks/useSimulation';
import { XMarkIcon } from '@heroicons/react/24/outline';

interface SimulationSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export function SimulationSettingsModal({ isOpen, onClose }: SimulationSettingsModalProps) {
  const { data: simulationStatus } = useSimulationStatus();
  const configureMutation = useConfigureSimulation();

  const [solBalance, setSolBalance] = useState('10.0');
  const [usdcBalance, setUsdcBalance] = useState('10000.0');

  useEffect(() => {
    if (simulationStatus?.balances && isOpen) {
      setSolBalance(simulationStatus.balances.sol?.toString() ?? '10.0');
      setUsdcBalance(simulationStatus.balances.usdc?.toString() ?? '10000.0');
    }
  }, [simulationStatus, isOpen]);

  const handleSave = () => {
    const sol = parseFloat(solBalance);
    const usdc = parseFloat(usdcBalance);

    if (isNaN(sol) || sol < 0) {
      alert('Invalid SOL balance');
      return;
    }

    if (isNaN(usdc) || usdc < 0) {
      alert('Invalid USDC balance');
      return;
    }

    configureMutation.mutate(
      {
        initial_sol_balance: sol,
        initial_usdc_balance: usdc,
      },
      {
        onSuccess: () => {
          onClose();
        },
      }
    );
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50">
      <div className="bg-white dark:bg-gray-900 rounded-lg shadow-xl max-w-md w-full mx-4">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-gray-700">
          <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
            Configure Simulation Settings
          </h3>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-4">
          <div className="bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-3">
            <p className="text-xs text-yellow-800 dark:text-yellow-300">
              These settings control the initial wallet balances for simulation mode. Changes take effect immediately.
            </p>
          </div>

          {/* SOL Balance */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Initial SOL Balance
            </label>
            <input
              type="number"
              step="0.0001"
              value={solBalance}
              onChange={(e) => setSolBalance(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-yellow-500 dark:bg-gray-800 dark:text-gray-100"
              placeholder="10.0"
            />
          </div>

          {/* USDC Balance */}
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Initial USDC Balance
            </label>
            <input
              type="number"
              step="0.01"
              value={usdcBalance}
              onChange={(e) => setUsdcBalance(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-700 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-yellow-500 dark:bg-gray-800 dark:text-gray-100"
              placeholder="10000.0"
            />
          </div>

          {configureMutation.isError && (
            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-md p-2">
              <p className="text-xs text-red-800 dark:text-red-300">
                Failed to update settings. Please try again.
              </p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 p-4 border-t border-gray-200 dark:border-gray-700">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleSave}
            loading={configureMutation.isPending}
          >
            Save Changes
          </Button>
        </div>
      </div>
    </div>
  );
}
