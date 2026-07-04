/**
 * ConnectionStatus Component
 * Shows data freshness and connection status for containers
 */

import { Badge } from './Badge';

export interface ConnectionStatusProps {
  /** Age of data in milliseconds */
  dataAge?: number | null;
  /** Is data currently loading */
  isLoading?: boolean;
  /** Is there an error */
  hasError?: boolean;
  /** Is using cached/stale data */
  isStale?: boolean;
  /** Threshold for considering data stale (ms) */
  staleThreshold?: number;
}

export function ConnectionStatus({
  dataAge,
  isLoading = false,
  hasError = false,
  isStale = false,
  staleThreshold = 30000, // 30 seconds default
}: ConnectionStatusProps) {
  // Determine status
  let status: 'live' | 'stale' | 'cached' | 'error' | 'loading';
  let variant: 'success' | 'warning' | 'danger' | 'info' | 'default';
  let label: string;

  if (isLoading) {
    status = 'loading';
    variant = 'info';
    label = 'Loading...';
  } else if (hasError) {
    if (isStale) {
      status = 'cached';
      variant = 'warning';
      label = 'Cached';
    } else {
      status = 'error';
      variant = 'danger';
      label = 'Error';
    }
  } else if (dataAge !== null && dataAge !== undefined) {
    if (dataAge > staleThreshold) {
      status = 'stale';
      variant = 'warning';
      label = 'Stale';
    } else {
      status = 'live';
      variant = 'success';
      label = 'Live';
    }
  } else {
    status = 'loading';
    variant = 'default';
    label = 'Unknown';
  }

  // Format age for tooltip
  const formatAge = (ms: number): string => {
    if (ms < 1000) return `${ms}ms`;
    if (ms < 60000) return `${Math.floor(ms / 1000)}s`;
    if (ms < 3600000) return `${Math.floor(ms / 60000)}m`;
    return `${Math.floor(ms / 3600000)}h`;
  };

  const ageText = dataAge !== null && dataAge !== undefined ? formatAge(dataAge) : '';
  const title = dataAge !== null && dataAge !== undefined ? `Data age: ${ageText}` : label;

  return (
    <div className="flex items-center gap-2" title={title}>
      {/* Status indicator dot */}
      <div
        className={`w-2 h-2 rounded-full ${
          status === 'live'
            ? 'bg-green-500 animate-pulse'
            : status === 'stale'
            ? 'bg-yellow-500'
            : status === 'cached'
            ? 'bg-orange-500'
            : status === 'error'
            ? 'bg-red-500 animate-pulse'
            : 'bg-gray-400'
        }`}
      />
      {/* Status badge */}
      <Badge variant={variant} size="sm">
        {label}
      </Badge>
      {/* Age display for stale/cached data */}
      {(status === 'stale' || status === 'cached') && ageText && (
        <span className="text-xs text-gray-500">{ageText} ago</span>
      )}
    </div>
  );
}
