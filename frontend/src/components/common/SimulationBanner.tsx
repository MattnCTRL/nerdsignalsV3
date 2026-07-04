/**
 * SimulationBanner Component
 *
 * Displays a prominent banner at the top of the application when simulation mode is active.
 * Warns users that they are not trading with real funds.
 */

import React from 'react';
import { ExclamationTriangleIcon } from '@heroicons/react/24/outline';

interface SimulationBannerProps {
  isActive: boolean;
  solBalance?: number | null;
  usdcBalance?: number | null;
}

export const SimulationBanner: React.FC<SimulationBannerProps> = ({
  isActive,
  solBalance,
  usdcBalance,
}) => {
  if (!isActive) return null;

  return (
    <div className="bg-yellow-500 dark:bg-yellow-600 text-black dark:text-gray-900 px-4 py-3 flex items-center justify-center font-semibold shadow-lg z-50">
      <ExclamationTriangleIcon className="w-5 h-5 mr-3 flex-shrink-0" />
      <div className="flex items-center gap-4">
        <span className="text-sm md:text-base">
          SIMULATION MODE ACTIVE - Not Trading Real Funds
        </span>
        {(solBalance != null || usdcBalance != null) && (
          <span className="text-xs md:text-sm font-normal opacity-90">
            Simulated Balance:{' '}
            {solBalance != null && `${solBalance.toFixed(4)} SOL`}
            {solBalance != null && usdcBalance != null && ' / '}
            {usdcBalance != null && `$${usdcBalance.toFixed(2)} USDC`}
          </span>
        )}
      </div>
    </div>
  );
};
