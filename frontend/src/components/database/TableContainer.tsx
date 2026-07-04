import React, { useState, useEffect } from 'react';
import { Card } from '../common/Card';

interface TableContainerProps {
  tableName: string;
  rowCount: number;
  recentRows: any[];
  lastOperation?: {
    operation: 'INSERT' | 'UPDATE' | 'DELETE';
    timestamp: number;
  };
}

export const TableContainer: React.FC<TableContainerProps> = ({
  tableName,
  rowCount,
  recentRows,
  lastOperation,
}) => {
  const [isPulsing, setIsPulsing] = useState(false);
  const [operationHistory, setOperationHistory] = useState<
    Array<{ operation: string; timestamp: number; id: string }>
  >([]);

  // Pulse effect when operation occurs
  useEffect(() => {
    if (lastOperation) {
      setIsPulsing(true);
      const timer = setTimeout(() => setIsPulsing(false), 1000);

      // Add to operation history
      setOperationHistory((prev) => {
        const newHistory = [
          {
            operation: lastOperation.operation,
            timestamp: lastOperation.timestamp,
            id: `${lastOperation.timestamp}-${Math.random()}`,
          },
          ...prev.slice(0, 4), // Keep last 5 operations
        ];
        return newHistory;
      });

      return () => clearTimeout(timer);
    }
  }, [lastOperation]);

  // Get operation color
  const getOperationColor = (operation: string) => {
    switch (operation) {
      case 'INSERT':
        return 'bg-green-500/20 text-green-400 border-green-500/30';
      case 'UPDATE':
        return 'bg-blue-500/20 text-blue-400 border-blue-500/30';
      case 'DELETE':
        return 'bg-red-500/20 text-red-400 border-red-500/30';
      default:
        return 'bg-gray-500/20 text-gray-400 border-gray-500/30';
    }
  };

  // Get table display name
  const getTableDisplayName = (name: string) => {
    return name
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  };

  // Get table icon based on name
  const getTableIcon = (name: string) => {
    if (name.includes('quote')) return '💱';
    if (name.includes('ema')) return '📊';
    if (name.includes('volatility')) return '📈';
    if (name.includes('rsi')) return '📉';
    if (name.includes('fill')) return '✅';
    if (name.includes('lot')) return '📦';
    if (name.includes('realization')) return '💰';
    if (name.includes('algorithm')) return '🤖';
    if (name.includes('event')) return '📝';
    if (name.includes('config')) return '⚙️';
    if (name.includes('metric')) return '📊';
    if (name.includes('px_stats')) return '📊';
    return '📄';
  };

  return (
    <div className="animate-fade-in">
      <Card
        className={`relative overflow-hidden transition-all duration-300 ${
          isPulsing ? 'ring-2 ring-purple-500/50 shadow-lg shadow-purple-500/20' : ''
        }`}
      >
        {/* Pulse overlay */}
        {isPulsing && (
          <div
            className="absolute inset-0 bg-gradient-to-br from-purple-500/20 to-blue-500/20 pointer-events-none animate-pulse-fade"
          />
        )}

        {/* Header */}
        <div className="flex items-center justify-between mb-4 pb-3 border-b border-gray-700/50">
          <div className="flex items-center gap-3">
            <span className="text-3xl">{getTableIcon(tableName)}</span>
            <div>
              <h3 className="text-lg font-semibold text-white">
                {getTableDisplayName(tableName)}
              </h3>
              <p className="text-sm text-gray-400 mt-0.5">
                {rowCount.toLocaleString()} rows
              </p>
            </div>
          </div>

          {/* Operation indicator */}
          {lastOperation && (
            <div
              className={`px-3 py-1 rounded-full text-xs font-medium border animate-scale-in ${getOperationColor(
                lastOperation.operation
              )}`}
            >
              {lastOperation.operation}
            </div>
          )}
        </div>

        {/* Operation history timeline */}
        {operationHistory.length > 0 && (
          <div className="mb-4">
            <div className="flex items-center gap-2 overflow-x-auto pb-2">
              <span className="text-xs text-gray-500 whitespace-nowrap">Recent:</span>
              {operationHistory.map((op) => (
                <div
                  key={op.id}
                  className={`px-2 py-1 rounded text-xs font-medium border whitespace-nowrap animate-slide-in ${getOperationColor(
                    op.operation
                  )}`}
                >
                  {op.operation}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Recent rows preview */}
        {recentRows.length > 0 && (
          <div className="space-y-2">
            <h4 className="text-sm font-medium text-gray-400 mb-2">Latest Entries</h4>
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {recentRows.slice(0, 5).map((row, index) => (
                <div
                  key={`${tableName}-${row.id || row.ts_ms || index}`}
                  className="bg-gray-800/40 rounded-lg p-3 border border-gray-700/30 hover:border-gray-600/50 transition-all animate-slide-in"
                  style={{ animationDelay: `${index * 50}ms` }}
                >
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    {Object.entries(row)
                      .slice(0, 6)
                      .map(([key, value]) => (
                        <div key={key} className="flex flex-col">
                          <span className="text-gray-500 mb-1">{key}</span>
                          <span className="text-gray-300 font-mono truncate">
                            {value !== null && value !== undefined
                              ? typeof value === 'object'
                                ? JSON.stringify(value)
                                : String(value)
                              : 'null'}
                          </span>
                        </div>
                      ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Empty state */}
        {recentRows.length === 0 && (
          <div className="text-center py-8 text-gray-500">
            <p className="text-sm">No data yet</p>
          </div>
        )}

        {/* Activity indicator */}
        <div className="mt-4 pt-3 border-t border-gray-700/50">
          <div className="flex items-center justify-between text-xs text-gray-500">
            <span>Activity</span>
            <div className="flex items-center gap-2">
              {isPulsing ? (
                <>
                  <div className="w-2 h-2 rounded-full bg-green-500 animate-ping" />
                  <span className="text-green-500">Active</span>
                </>
              ) : (
                <>
                  <div className="w-2 h-2 rounded-full bg-gray-600" />
                  <span>Idle</span>
                </>
              )}
            </div>
          </div>
        </div>
      </Card>
    </div>
  );
};
