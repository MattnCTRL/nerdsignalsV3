/**
 * Dashboard Page - Futuristic Design
 * High-density, visually stunning trading interface
 */

import { MarketHeader } from '@/components/dashboard/MarketHeader';
import { ControlSidebar } from '@/components/dashboard/ControlSidebar';
import { OpenLotsTable } from '@/components/dashboard/OpenLotsTable';
import { TransactionsTable } from '@/components/dashboard/TransactionsTable';
import { PerformanceMetrics } from '@/components/dashboard/PerformanceMetrics';
import { PriceChart } from '@/components/dashboard/PriceChart';

export function Dashboard() {
  return (
    <div className="h-full w-full overflow-hidden bg-gradient-to-br from-gray-950 via-blue-950 to-gray-900 text-white relative">
      {/* Cyberpunk grid background */}
      <div className="absolute inset-0 bg-[linear-gradient(rgba(59,130,246,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(59,130,246,0.03)_1px,transparent_1px)] bg-[size:50px_50px] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,black,transparent)]" />

      {/* Main Layout */}
      <div className="relative h-full flex flex-col overflow-hidden">
        {/* Top Bar - Live Market Data */}
        <MarketHeader />

        {/* Main Content Area */}
        <div className="flex-1 flex min-h-0 min-w-0 p-2 gap-2 overflow-hidden">
          {/* Left Sidebar - Controls & Health */}
          <div className="flex-none w-80 min-w-0">
            <ControlSidebar />
          </div>

          {/* Center Content */}
          <div className="flex-1 flex flex-col gap-2 min-w-0 min-h-0 overflow-hidden">
            {/* Performance Metrics Strip */}
            <div className="flex-none">
              <PerformanceMetrics />
            </div>

            {/* Chart and Data Grid */}
            <div className="flex-1 grid grid-cols-5 gap-2 min-h-0 min-w-0 overflow-hidden">
              {/* Left: Charts and Transactions - Takes 3 columns */}
              <div className="col-span-3 flex flex-col gap-2 min-h-0 min-w-0 overflow-hidden">
                {/* REAL Price Chart - Larger (increased by 1/4) */}
                <div className="h-72 flex-none rounded-xl border-2 border-blue-500/30 bg-gradient-to-br from-gray-900/60 via-blue-950/20 to-gray-900/60 backdrop-blur-xl overflow-hidden shadow-[0_0_30px_rgba(59,130,246,0.3)] relative">
                  {/* Inner glow effect */}
                  <div className="absolute inset-0 bg-gradient-to-br from-blue-500/5 via-transparent to-purple-500/5 pointer-events-none" />
                  <PriceChart />
                </div>

                {/* Transactions Table - Takes remaining space to bottom */}
                <div className="flex-1 min-h-0 min-w-0 overflow-hidden">
                  <TransactionsTable />
                </div>
              </div>

              {/* Right Column - Open Lots - Takes 2 columns, full height */}
              <div className="col-span-2 min-h-0 min-w-0 overflow-hidden">
                <OpenLotsTable />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
