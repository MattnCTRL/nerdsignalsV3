/**
 * Dashboard Page - Futuristic Design
 * High-density, visually stunning trading interface
 */

import { MarketHeader } from '@/components/dashboard/MarketHeader';
import { ControlSidebar } from '@/components/dashboard/ControlSidebar';
import { OpenLotsTable } from '@/components/dashboard/OpenLotsTable';
import { TransactionsTable } from '@/components/dashboard/TransactionsTable';
import { PerformanceMetrics } from '@/components/dashboard/PerformanceMetrics';

export function Dashboard() {
  return (
    <div className="h-screen w-screen overflow-hidden bg-gradient-to-br from-gray-950 via-blue-950 to-gray-900 text-white">
      {/* Cyberpunk grid background */}
      <div className="absolute inset-0 bg-[linear-gradient(rgba(59,130,246,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(59,130,246,0.03)_1px,transparent_1px)] bg-[size:50px_50px] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,black,transparent)]" />

      {/* Main Layout */}
      <div className="relative h-full flex flex-col">
        {/* Top Bar - Live Market Data */}
        <MarketHeader />

        {/* Main Content Area */}
        <div className="flex-1 flex min-h-0 p-2 gap-2">
          {/* Left Sidebar - Controls & Health */}
          <ControlSidebar />

          {/* Center Content */}
          <div className="flex-1 flex flex-col gap-2 min-w-0">
            {/* Performance Metrics Strip */}
            <PerformanceMetrics />

            {/* Chart and Data Grid */}
            <div className="flex-1 grid grid-cols-3 gap-2 min-h-0">
              {/* Main Chart - Takes 2 columns */}
              <div className="col-span-2 flex flex-col gap-2">
                {/* Price Chart Placeholder */}
                <div className="flex-1 rounded-lg border border-blue-500/20 bg-gray-900/40 backdrop-blur-xl overflow-hidden shadow-[0_0_50px_rgba(59,130,246,0.15)] flex items-center justify-center">
                  <div className="text-center">
                    <div className="text-6xl mb-4 opacity-20">📈</div>
                    <div className="text-lg font-semibold text-gray-400">Price Chart</div>
                    <div className="text-sm text-gray-500">Coming soon</div>
                  </div>
                </div>

                {/* Transactions Table */}
                <div className="h-64">
                  <TransactionsTable />
                </div>
              </div>

              {/* Right Column - Open Lots */}
              <div className="flex flex-col gap-2">
                <OpenLotsTable />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
