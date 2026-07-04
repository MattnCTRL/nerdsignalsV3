/**
 * Charts Page
 * Display all available chart types for market analysis
 */

import { PriceChart } from '@/components/charts/PriceChart';
import { VolatilityChart } from '@/components/charts/VolatilityChart';
import { RSIChart } from '@/components/charts/RSIChart';
import { SpreadChart } from '@/components/charts/SpreadChart';
import { MomentumChart } from '@/components/charts/MomentumChart';
import { VolumeChart } from '@/components/charts/VolumeChart';

export function Charts() {
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div>
        <h1 className="text-3xl font-bold text-gray-900">Market Charts</h1>
        <p className="text-gray-600 mt-1">
          Comprehensive market analysis and technical indicators
        </p>
      </div>

      {/* Primary Charts - Price and EMA */}
      <div className="grid grid-cols-1 gap-6">
        <PriceChart />
      </div>

      {/* Technical Indicators - 2 columns */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <RSIChart />
        <MomentumChart />
      </div>

      {/* Market Metrics - 2 columns */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <VolatilityChart />
        <SpreadChart />
      </div>

      {/* Trading Volume */}
      <div className="grid grid-cols-1 gap-6">
        <VolumeChart />
      </div>
    </div>
  );
}
