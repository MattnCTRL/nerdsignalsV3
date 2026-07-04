import React, { useState, useEffect, useCallback } from 'react';
import { TableContainer } from '../components/database/TableContainer';
import { Card } from '../components/common/Card';
import { useWebSocket } from '@/hooks/useWebSocket';
import type { WebSocketMessage } from '@/types/api';

interface TableStats {
  [tableName: string]: number;
}

interface TableData {
  [tableName: string]: {
    rowCount: number;
    recentRows: any[];
    lastOperation?: {
      operation: 'INSERT' | 'UPDATE' | 'DELETE';
      timestamp: number;
    };
  };
}

const TABLES_TO_DISPLAY = [
  'quotes',
  'ema_history',
  'volatility_history',
  'rsi_history',
  'px_stats',
  'fills',
  'lots',
  'realizations',
  'algorithm_executions',
  'events',
  'config_history',
  'metrics',
];

const TABLE_CATEGORIES = {
  'Market Data': ['quotes', 'ema_history', 'volatility_history', 'rsi_history', 'px_stats'],
  'Trading': ['fills', 'lots', 'realizations'],
  'Algorithm': ['algorithm_executions'],
  'System': ['events', 'config_history', 'metrics'],
};

export const Database: React.FC = () => {
  const [tableData, setTableData] = useState<TableData>({});
  const [totalRows, setTotalRows] = useState(0);
  const [totalOperations, setTotalOperations] = useState(0);
  const [isConnected, setIsConnected] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);

  // Fetch initial table statistics
  useEffect(() => {
    fetchTableStats();
    fetchRecentRows();

    // Refresh periodically
    const interval = setInterval(() => {
      fetchTableStats();
    }, 5000);

    return () => clearInterval(interval);
  }, []);

  // Handle WebSocket messages for database operations
  const handleDatabaseMessage = useCallback((message: WebSocketMessage) => {
    if (message.type === 'database_operation') {
      const { table, operation, rowData } = message.data;

      // Update table data
      setTableData((prev) => {
        const currentTable = prev[table] || {
          rowCount: 0,
          recentRows: [],
        };

        const updatedTable = {
          ...currentTable,
          lastOperation: {
            operation,
            timestamp: message.timestamp,
          },
        };

        if (operation === 'INSERT' && rowData) {
          // Add new row to the beginning
          updatedTable.recentRows = [rowData, ...currentTable.recentRows.slice(0, 9)];
          updatedTable.rowCount = currentTable.rowCount + 1;
        } else if (operation === 'DELETE') {
          updatedTable.rowCount = Math.max(0, currentTable.rowCount - 1);
        }

        return {
          ...prev,
          [table]: updatedTable,
        };
      });

      // Increment operation counter
      setTotalOperations((prev) => prev + 1);
    }
  }, []);

  // Connect to WebSocket for real-time updates using the hook
  const { isConnected: wsConnected, send } = useWebSocket({
    url: '/ws',
    onMessage: handleDatabaseMessage,
    onOpen: () => {
      console.log('Database WebSocket connected');
      setIsConnected(true);
    },
    onClose: () => {
      console.log('Database WebSocket disconnected');
      setIsConnected(false);
    },
    onError: (error) => {
      console.error('Database WebSocket error:', error);
      setIsConnected(false);
    },
  });

  // Subscribe to database operations when connected
  useEffect(() => {
    if (wsConnected) {
      send({
        type: 'subscribe',
        topics: ['database_operation'],
      });
    }
  }, [wsConnected, send]);

  // Fetch table statistics
  const fetchTableStats = async () => {
    try {
      console.log('[Database] Fetching table stats...');
      const response = await fetch('/api/database/tables');

      if (!response.ok) {
        const errorText = await response.text();
        console.error('[Database] Failed to fetch table stats:', errorText);
        throw new Error('Failed to fetch table stats');
      }

      const result = await response.json();
      console.log('[Database] Table stats received:', result);

      if (result.success && result.data) {
        const stats = result.data as TableStats;

        // Update row counts
        setTableData((prev) => {
          const updated: TableData = { ...prev };

          for (const [table, count] of Object.entries(stats)) {
            if (updated[table]) {
              updated[table].rowCount = count;
            } else {
              updated[table] = {
                rowCount: count,
                recentRows: [],
              };
            }
          }

          return updated;
        });

        // Calculate total rows
        const total = Object.values(stats).reduce((sum, count) => sum + count, 0);
        setTotalRows(total);
        console.log('[Database] Total rows:', total, 'Stats:', stats);
      } else {
        console.warn('[Database] Result not successful or missing data:', result);
      }
    } catch (error) {
      console.error('[Database] Failed to fetch table stats:', error);
    }
  };

  // Fetch recent rows for all tables
  const fetchRecentRows = async () => {
    try {
      console.log('[Database] Fetching recent rows for all tables...');
      const promises = TABLES_TO_DISPLAY.map(async (table) => {
        try {
          const url = `/api/database/tables/${table}/recent?limit=5`;
          console.log(`[Database] Fetching ${table} from ${url}`);
          const response = await fetch(url);

          if (!response.ok) {
            const errorText = await response.text();
            console.error(`[Database] Failed to fetch rows for ${table}:`, errorText);
            return { table, rows: [] };
          }

          const result = await response.json();
          console.log(`[Database] ${table} result:`, result);
          return { table, rows: result.data.rows };
        } catch (error) {
          console.error(`[Database] Error fetching ${table}:`, error);
          return { table, rows: [] };
        }
      });

      const results = await Promise.all(promises);
      console.log('[Database] All results:', results);

      setTableData((prev) => {
        const updated: TableData = { ...prev };

        for (const { table, rows } of results) {
          if (updated[table]) {
            updated[table].recentRows = rows;
          } else {
            updated[table] = {
              rowCount: 0,
              recentRows: rows,
            };
          }
        }

        return updated;
      });
    } catch (error) {
      console.error('[Database] Failed to fetch recent rows:', error);
    }
  };

  // Filter tables by category
  const getFilteredTables = () => {
    if (!selectedCategory) return TABLES_TO_DISPLAY;
    return TABLE_CATEGORIES[selectedCategory as keyof typeof TABLE_CATEGORIES] || [];
  };

  return (
    <div className="p-6 space-y-6 bg-gray-50 dark:bg-gray-900 min-h-full">
      {/* Header */}
      <div className="flex items-center justify-between animate-fade-in">
        <div>
          <h1 className="text-3xl font-bold text-gray-900 dark:text-white mb-2">Database Monitor</h1>
          <p className="text-gray-600 dark:text-gray-400">Real-time database operations and statistics</p>
        </div>

        {/* Connection status */}
        <div className="flex items-center gap-2">
          {isConnected ? (
            <>
              <div className="w-3 h-3 rounded-full bg-green-500 animate-pulse" />
              <span className="text-sm text-green-500 font-medium">Connected</span>
            </>
          ) : (
            <>
              <div className="w-3 h-3 rounded-full bg-red-500" />
              <span className="text-sm text-red-500 font-medium">Disconnected</span>
            </>
          )}
        </div>
      </div>

      {/* Statistics Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="animate-scale-in">
          <Card className="bg-gradient-to-br from-purple-500/10 to-blue-500/10 border-purple-500/30 dark:border-purple-500/50">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">Total Tables</p>
                <p className="text-3xl font-bold text-gray-900 dark:text-white">{TABLES_TO_DISPLAY.length}</p>
              </div>
              <div className="text-4xl">🗄️</div>
            </div>
          </Card>
        </div>

        <div className="animate-scale-in" style={{ animationDelay: '100ms' }}>
          <Card className="bg-gradient-to-br from-green-500/10 to-emerald-500/10 border-green-500/30 dark:border-green-500/50">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">Total Rows</p>
                <p className="text-3xl font-bold text-gray-900 dark:text-white">{totalRows.toLocaleString()}</p>
              </div>
              <div className="text-4xl">📊</div>
            </div>
          </Card>
        </div>

        <div className="animate-scale-in" style={{ animationDelay: '200ms' }}>
          <Card className="bg-gradient-to-br from-orange-500/10 to-red-500/10 border-orange-500/30 dark:border-orange-500/50">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-1">Operations (Session)</p>
                <p className="text-3xl font-bold text-gray-900 dark:text-white">{totalOperations.toLocaleString()}</p>
              </div>
              <div className="text-4xl">⚡</div>
            </div>
          </Card>
        </div>
      </div>

      {/* Category Filters */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-sm text-gray-600 dark:text-gray-400">Filter:</span>
        <button
          onClick={() => setSelectedCategory(null)}
          className={`px-3 py-1 rounded-full text-sm font-medium transition-all ${
            selectedCategory === null
              ? 'bg-purple-500 text-white'
              : 'bg-gray-200 dark:bg-gray-800 text-gray-700 dark:text-gray-400 hover:bg-gray-300 dark:hover:bg-gray-700'
          }`}
        >
          All Tables
        </button>
        {Object.keys(TABLE_CATEGORIES).map((category) => (
          <button
            key={category}
            onClick={() => setSelectedCategory(category)}
            className={`px-3 py-1 rounded-full text-sm font-medium transition-all ${
              selectedCategory === category
                ? 'bg-purple-500 text-white'
                : 'bg-gray-200 dark:bg-gray-800 text-gray-700 dark:text-gray-400 hover:bg-gray-300 dark:hover:bg-gray-700'
            }`}
          >
            {category}
          </button>
        ))}
      </div>

      {/* Table Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {getFilteredTables().map((tableName, index) => {
          const data = tableData[tableName];

          // Show table container even if data is not yet loaded
          return (
            <div
              key={tableName}
              className="animate-fade-in"
              style={{ animationDelay: `${index * 50}ms` }}
            >
              <TableContainer
                tableName={tableName}
                rowCount={data?.rowCount || 0}
                recentRows={data?.recentRows || []}
                lastOperation={data?.lastOperation}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
};
