/**
 * Node Details Panel
 * Shows detailed information about a selected system node
 */

import { Badge } from '@/components/common/Badge';
import type { SystemNode } from '@/types/neural-network';

interface NodeDetailsPanelProps {
  node: SystemNode | null;
  onClose: () => void;
}

const STATUS_VARIANTS = {
  healthy: 'success' as const,
  degraded: 'warning' as const,
  unhealthy: 'danger' as const,
  unknown: 'default' as const,
  inactive: 'default' as const,
};

const TYPE_ICONS = {
  service: '⚙️',
  database: '💾',
  api: '🔌',
  process: '⚡',
  file: '📄',
};

export function NodeDetailsPanel({ node, onClose }: NodeDetailsPanelProps) {
  if (!node) return null;

  return (
    <div className="absolute bottom-4 left-[50%] transform -translate-x-1/2 w-96 max-h-[calc(100%-2rem)] bg-gray-900 border border-gray-700 rounded-lg shadow-2xl overflow-hidden animate-in slide-in-from-bottom z-20">
      {/* Header */}
      <div className="bg-gradient-to-r from-gray-800 to-gray-900 p-3 border-b border-gray-700 flex-shrink-0">
        <div className="flex items-start justify-between">
          <div className="flex-1">
            <div className="flex items-center gap-2 mb-1.5">
              <span className="text-xl">{TYPE_ICONS[node.type]}</span>
              <h3 className="text-base font-semibold text-white">{node.label}</h3>
            </div>
            <Badge variant={STATUS_VARIANTS[node.status]} size="sm">
              {node.status.toUpperCase()}
            </Badge>
          </div>
          <button
            onClick={onClose}
            className="text-gray-400 hover:text-white transition-colors flex-shrink-0"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      </div>

      {/* Content - scrollable */}
      <div className="p-3 space-y-3 overflow-y-auto max-h-[calc(100vh-16rem)]">
        {/* Type */}
        <div>
          <label className="text-xs text-gray-400 uppercase tracking-wider">Type</label>
          <p className="text-sm text-white mt-1 capitalize">{node.type}</p>
        </div>

        {/* Description */}
        {node.metadata?.description && (
          <div>
            <label className="text-xs text-gray-400 uppercase tracking-wider">Description</label>
            <p className="text-sm text-gray-300 mt-1">{node.metadata.description}</p>
          </div>
        )}

        {/* Status Details */}
        <div>
          <label className="text-xs text-gray-400 uppercase tracking-wider">Status Details</label>
          <div className="mt-1.5 space-y-1.5">
            {node.status === 'healthy' && (
              <div className="flex items-center gap-2 text-sm text-green-400">
                <svg className="w-4 h-4 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                </svg>
                <span>Operating normally</span>
              </div>
            )}
            {node.status === 'degraded' && (
              <div className="flex items-center gap-2 text-sm text-yellow-400">
                <svg className="w-4 h-4 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
                </svg>
                <span>Performance degraded</span>
              </div>
            )}
            {node.status === 'unhealthy' && (
              <div className="flex items-center gap-2 text-sm text-red-400">
                <svg className="w-4 h-4 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM8.707 7.293a1 1 0 00-1.414 1.414L8.586 10l-1.293 1.293a1 1 0 101.414 1.414L10 11.414l1.293 1.293a1 1 0 001.414-1.414L11.414 10l1.293-1.293a1 1 0 00-1.414-1.414L10 8.586 8.707 7.293z" clipRule="evenodd" />
                </svg>
                <span>Service error detected</span>
              </div>
            )}
            {node.status === 'unknown' && (
              <div className="flex items-center gap-2 text-sm text-gray-400">
                <svg className="w-4 h-4 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-3a1 1 0 00-.867.5 1 1 0 11-1.731-1A3 3 0 0113 8a3.001 3.001 0 01-2 2.83V11a1 1 0 11-2 0v-1a1 1 0 011-1 1 1 0 100-2zm0 8a1 1 0 100-2 1 1 0 000 2z" clipRule="evenodd" />
                </svg>
                <span>Status unknown</span>
              </div>
            )}
          </div>
        </div>

        {/* Error Count */}
        {node.metadata?.errorCount && node.metadata.errorCount > 0 && (
          <div>
            <label className="text-xs text-gray-400 uppercase tracking-wider">Recent Errors</label>
            <p className="text-sm text-red-400 mt-1 font-semibold">
              {node.metadata.errorCount} error{node.metadata.errorCount !== 1 ? 's' : ''} detected
            </p>
          </div>
        )}

        {/* Last Update — timestamps arrive as epoch ms, sometimes stringified;
            new Date("1783186923310") is Invalid Date, so coerce to number */}
        {node.metadata?.lastUpdate && Number.isFinite(Number(node.metadata.lastUpdate)) && (
          <div>
            <label className="text-xs text-gray-400 uppercase tracking-wider">Last Update</label>
            <p className="text-sm text-gray-300 mt-1">
              {new Date(Number(node.metadata.lastUpdate)).toLocaleString()}
            </p>
          </div>
        )}

        {/* Connections */}
        {node.connections.length > 0 && (
          <div>
            <label className="text-xs text-gray-400 uppercase tracking-wider">
              Connections ({node.connections.length})
            </label>
            <div className="mt-1.5 space-y-1">
              {node.connections.slice(0, 5).map(connId => (
                <div key={connId} className="text-sm text-gray-300 flex items-center gap-2">
                  <svg className="w-3 h-3 text-gray-500 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
                  </svg>
                  <span className="font-mono text-xs truncate">{connId.replace(/_/g, ' ')}</span>
                </div>
              ))}
              {node.connections.length > 5 && (
                <p className="text-xs text-gray-500 mt-1">
                  + {node.connections.length - 5} more
                </p>
              )}
            </div>
          </div>
        )}

        {/* Position (for debugging) */}
        <div className="pt-2 border-t border-gray-700">
          <label className="text-xs text-gray-400 uppercase tracking-wider">Node ID</label>
          <p className="text-xs text-gray-500 mt-1 font-mono break-all">{node.id}</p>
        </div>
      </div>

      {/* Footer */}
      <div className="bg-gray-800 px-3 py-2 border-t border-gray-700 flex-shrink-0">
        <p className="text-xs text-gray-400">
          Click visualization to deselect
        </p>
      </div>
    </div>
  );
}
