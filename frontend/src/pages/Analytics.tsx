/**
 * Analytics Page
 * Display comprehensive performance analytics and metrics
 */

import { EquityCurve } from '@/components/analytics/EquityCurve';
import { DrawdownChart } from '@/components/analytics/DrawdownChart';
import { PerformanceMetrics } from '@/components/analytics/PerformanceMetrics';
import { WinLossDistribution } from '@/components/analytics/WinLossDistribution';

export function Analytics() {
  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div>
        <h1 className="text-3xl font-bold text-gray-900">Performance Analytics</h1>
        <p className="text-gray-600 mt-1">
          Advanced performance metrics and risk analysis
        </p>
      </div>

      {/* Performance Metrics Cards */}
      <div className="grid grid-cols-1 gap-6">
        <PerformanceMetrics />
      </div>

      {/* Equity and Drawdown - Side by Side */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        <EquityCurve />
        <DrawdownChart />
      </div>

      {/* Win/Loss Distribution */}
      <div className="grid grid-cols-1 gap-6">
        <WinLossDistribution />
      </div>

      {/* Info Banner */}
      <div className="p-4 bg-yellow-50 border border-yellow-200 rounded-lg">
        <h3 className="text-sm font-semibold text-yellow-900 mb-1">Development Note</h3>
        <p className="text-xs text-yellow-800">
          Some analytics components are using simulated data for demonstration purposes.
          Full historical P&L tracking and realized gains/losses will be implemented with
          proper equity curve calculation from the database.
        </p>
      </div>
    </div>
  );
}
