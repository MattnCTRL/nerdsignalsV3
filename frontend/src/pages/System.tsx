/**
 * System Page
 * Neural network visualization of system health
 */

import { useState } from 'react';
import { NeuralNetworkCanvas } from '@/components/system/NeuralNetworkCanvas';
import { NodeDetailsPanel } from '@/components/system/NodeDetailsPanel';
import { ErrorMonitorPanel } from '@/components/system/ErrorMonitorPanel';
import { useNeuralNetworkData } from '@/hooks/useNeuralNetworkData';
import { useSystemState, useHealth } from '@/hooks/useSystemState';
import { Badge } from '@/components/common/Badge';
import type { SystemNode } from '@/types/neural-network';

export function System() {
  const [selectedNode, setSelectedNode] = useState<SystemNode | null>(null);
  const { nodes, connections } = useNeuralNetworkData();
  const { data: systemState } = useSystemState();
  const { data: health } = useHealth();

  const handleNodeClick = (node: SystemNode) => {
    setSelectedNode(node);
  };

  const handleClosePanel = () => {
    setSelectedNode(null);
  };

  // Calculate system health stats
  const healthyCount = nodes.filter(n => n.status === 'healthy').length;
  const degradedCount = nodes.filter(n => n.status === 'degraded').length;
  const unhealthyCount = nodes.filter(n => n.status === 'unhealthy').length;
  const totalNodes = nodes.length;

  return (
    <div className="h-full flex flex-col bg-gray-100 dark:bg-gray-950 overflow-hidden">
      {/* Header Bar */}
      <div className="bg-gradient-to-r from-gray-200 to-gray-100 dark:from-gray-900 dark:to-gray-800 border-b border-gray-300 dark:border-gray-700 px-4 py-2 flex-shrink-0">
        <div className="flex items-center justify-between">
          {/* Title */}
          <div>
            <h1 className="text-lg font-bold text-gray-900 dark:text-white mb-0.5">System Neural Network</h1>
            <p className="text-xs text-gray-600 dark:text-gray-400">Real-time visualization of system processes and health</p>
          </div>

          {/* System Status */}
          <div className="flex items-center gap-3">
            {/* Overall Health */}
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-400 uppercase tracking-wider">Overall Status:</span>
              <Badge
                variant={
                  health?.status === 'healthy' ? 'success' :
                  health?.status === 'degraded' ? 'warning' : 'danger'
                }
                size="md"
              >
                {health?.status?.toUpperCase() || 'UNKNOWN'}
              </Badge>
            </div>

            {/* Trading Status */}
            {systemState && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-gray-400 uppercase tracking-wider">Trading:</span>
                <Badge
                  variant={systemState.is_paused ? 'warning' : 'success'}
                  size="md"
                >
                  {systemState.is_paused ? 'PAUSED' : 'ACTIVE'}
                </Badge>
              </div>
            )}
          </div>
        </div>

        {/* Stats Bar */}
        <div className="mt-2 flex items-center gap-4 text-xs">
          <div className="flex items-center gap-1.5">
            <div className="w-2.5 h-2.5 bg-green-500 rounded-full animate-pulse"></div>
            <span className="text-gray-700 dark:text-gray-300">{healthyCount} Healthy</span>
          </div>
          <div className="flex items-center gap-1.5">
            <div className="w-2.5 h-2.5 bg-yellow-500 rounded-full animate-pulse"></div>
            <span className="text-gray-700 dark:text-gray-300">{degradedCount} Degraded</span>
          </div>
          <div className="flex items-center gap-1.5">
            <div className="w-2.5 h-2.5 bg-red-500 rounded-full animate-pulse"></div>
            <span className="text-gray-700 dark:text-gray-300">{unhealthyCount} Unhealthy</span>
          </div>
          <div className="text-gray-600 dark:text-gray-500 ml-auto text-xs">
            {totalNodes} Total Nodes • {connections.length} Connections
          </div>
        </div>
      </div>

      {/* Neural Network Visualization - reduced from flex-1 to fixed 80% height */}
      <div className="relative overflow-hidden" style={{ height: 'calc(80vh - -100px)' }}>
        <NeuralNetworkCanvas
          nodes={nodes}
          connections={connections}
          onNodeClick={handleNodeClick}
        />

        {/* Error Monitor Panel - Left Side Top - 2x wide */}
        <div className="absolute top-3 left-3 w-96 max-h-[calc(50%-1rem)]">
          <ErrorMonitorPanel />
        </div>

        {/* Node Details Panel */}
        <NodeDetailsPanel node={selectedNode} onClose={handleClosePanel} />

        {/* Legend - anchored to bottom-left */}
        <div className="absolute bottom-3 left-3 bg-white/90 dark:bg-gray-900/90 backdrop-blur-sm border border-gray-300 dark:border-gray-700 rounded-lg p-2.5 shadow-xl overflow-y-auto">
          <h3 className="text-xs font-semibold text-gray-900 dark:text-white mb-1.5">Legend</h3>
          <div className="space-y-1 text-xs">
            <div className="flex items-center gap-1.5">
              <div className="w-2.5 h-2.5 bg-green-500 rounded-full flex-shrink-0"></div>
              <span className="text-gray-700 dark:text-gray-300">Healthy</span>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="w-2.5 h-2.5 bg-yellow-500 rounded-full flex-shrink-0"></div>
              <span className="text-gray-700 dark:text-gray-300">Degraded</span>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="w-2.5 h-2.5 bg-red-500 rounded-full flex-shrink-0"></div>
              <span className="text-gray-700 dark:text-gray-300">Unhealthy</span>
            </div>
            <div className="flex items-center gap-1.5">
              <div className="w-2.5 h-2.5 bg-gray-500 rounded-full flex-shrink-0"></div>
              <span className="text-gray-700 dark:text-gray-300">Unknown</span>
            </div>
          </div>

          <div className="mt-2 pt-1.5 border-t border-gray-300 dark:border-gray-700">
            <h4 className="text-xs font-semibold text-gray-900 dark:text-white mb-1">Node Types</h4>
            <div className="space-y-0.5 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-base">⚙️</span>
                <span className="text-gray-700 dark:text-gray-300">Service</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-base">💾</span>
                <span className="text-gray-700 dark:text-gray-300">Database</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-base">🔌</span>
                <span className="text-gray-700 dark:text-gray-300">API</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-base">⚡</span>
                <span className="text-gray-700 dark:text-gray-300">Process</span>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-base">📄</span>
                <span className="text-gray-700 dark:text-gray-300">File</span>
              </div>
            </div>
          </div>

          <div className="mt-1.5 pt-1.5 border-t border-gray-300 dark:border-gray-700 text-xs text-gray-600 dark:text-gray-400">
            💡 Click node for details
          </div>
        </div>

        {/* Animation Indicator */}
        <div className="absolute bottom-3 right-3 flex items-center gap-1.5 bg-white/90 dark:bg-gray-900/90 backdrop-blur-sm border border-gray-300 dark:border-gray-700 rounded-lg px-2.5 py-1 shadow-xl">
          <div className="w-1.5 h-1.5 bg-blue-500 rounded-full animate-pulse"></div>
          <span className="text-xs text-gray-700 dark:text-gray-300">Real-time active</span>
        </div>
      </div>
    </div>
  );
}
