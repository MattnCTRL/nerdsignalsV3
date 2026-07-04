/**
 * Error Monitor Panel
 * Displays real-time error monitoring information
 */

import { useEffect, useState } from 'react';
import { apiClient } from '@/api/client';

interface ErrorSummary {
  totalErrors: number;
  totalWarnings: number;
  recentErrors: Array<{
    timestamp: number;
    level: string;
    service?: string;
    message: string;
  }>;
  errorsByService: Record<string, number>;
  monitoringActive: boolean;
}

export function ErrorMonitorPanel() {
  const [summary, setSummary] = useState<ErrorSummary | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const fetchSummary = async () => {
      try {
        const response = await apiClient.get<ErrorSummary>('/errors/summary');
        setSummary(response.data);
        setLoading(false);
      } catch (error) {
        console.error('Failed to fetch error summary:', error);
        setLoading(false);
      }
    };

    fetchSummary();
    const interval = setInterval(fetchSummary, 10000); // Refresh every 10 seconds

    return () => clearInterval(interval);
  }, []);

  if (loading) {
    return (
      <div className="p-4 bg-gray-900 rounded-lg">
        <p className="text-gray-400">Loading error monitor...</p>
      </div>
    );
  }

  if (!summary) {
    return (
      <div className="p-4 bg-gray-900 rounded-lg">
        <p className="text-red-400">Failed to load error monitor</p>
      </div>
    );
  }

  const hasErrors = summary.totalErrors > 0 || summary.totalWarnings > 0;

  return (
    <div className="bg-gray-900/90 backdrop-blur-sm border border-gray-700 rounded-lg shadow-xl overflow-hidden flex flex-col">
      {/* Header */}
      <div className="flex items-center justify-between p-3 border-b border-gray-700 bg-gray-800/50 flex-shrink-0">
        <h3 className="text-base font-semibold text-white">Error Monitor</h3>
        <div className="flex items-center space-x-2">
          <div className={`w-2 h-2 rounded-full ${summary.monitoringActive ? 'bg-green-500 animate-pulse' : 'bg-gray-500'}`} />
          <span className="text-xs text-gray-400">
            {summary.monitoringActive ? 'Active' : 'Inactive'}
          </span>
        </div>
      </div>

      {/* Content - scrollable */}
      <div className="p-3 space-y-3 overflow-y-auto flex-1">
        {/* Stats */}
        <div className="grid grid-cols-2 gap-3">
          <div className="p-2 bg-gray-800 rounded">
            <p className="text-xs text-gray-400">Errors (10s)</p>
            <p className={`text-xl font-bold ${summary.totalErrors > 0 ? 'text-red-500' : 'text-green-500'}`}>
              {summary.totalErrors}
            </p>
          </div>
          <div className="p-2 bg-gray-800 rounded">
            <p className="text-xs text-gray-400">Warnings (10s)</p>
            <p className={`text-xl font-bold ${summary.totalWarnings > 0 ? 'text-yellow-500' : 'text-green-500'}`}>
              {summary.totalWarnings}
            </p>
          </div>
        </div>

        {/* Status */}
        {!hasErrors && (
          <div className="p-2 bg-green-900/20 border border-green-500/30 rounded">
            <p className="text-xs text-green-400">✓ No errors in last 10s</p>
          </div>
        )}

        {/* Errors by Service */}
        {Object.keys(summary.errorsByService).length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-gray-300">Errors by Service:</p>
            <div className="space-y-1">
              {Object.entries(summary.errorsByService).map(([service, count]) => (
                <div key={service} className="flex justify-between items-center p-1.5 bg-gray-800 rounded">
                  <span className="text-xs text-gray-300 truncate flex-1">{service}</span>
                  <span className="text-xs font-medium text-red-400 flex-shrink-0 ml-2">{count}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Recent Errors */}
        {summary.recentErrors.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-gray-300">Recent Errors:</p>
            <div className="space-y-1.5">
              {summary.recentErrors.slice(0, 3).map((error, i) => (
                <div key={i} className="p-2 bg-gray-800 rounded text-xs">
                  <div className="flex items-center justify-between mb-1">
                    <span className={`font-medium text-xs ${error.level === 'ERROR' ? 'text-red-400' : 'text-yellow-400'}`}>
                      {error.level}
                    </span>
                    <span className="text-gray-500 text-xs">
                      {new Date(error.timestamp).toLocaleTimeString()}
                    </span>
                  </div>
                  {error.service && (
                    <p className="text-gray-400 text-xs mb-1 truncate">{error.service}</p>
                  )}
                  <p className="text-gray-300 text-xs line-clamp-2">{error.message}</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
