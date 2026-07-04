/**
 * Neural Network Data Hook
 * Transforms system health data and filesystem into neural network graph structure
 */

import { useMemo, useEffect, useState } from 'react';
import { useSystemState, useHealth, useSystemEvents } from './useSystemState';
import { apiClient } from '@/api/client';
import type { SystemNode, NodeConnection, NeuralNetworkData, NodeStatus } from '@/types/neural-network';

interface FileNode {
  id: string;
  path: string;
  name: string;
  type: 'file' | 'directory';
  extension?: string;
  size?: number;
  hasErrorLogging: boolean;
  linesOfCode?: number;
  lastModified?: number;
}

interface FileScanResult {
  files: FileNode[];
  totalFiles: number;
  totalDirectories: number;
  scannedAt: number;
}

/**
 * Map service health to node status
 */
function mapHealthToStatus(status: 'healthy' | 'degraded' | 'unhealthy' | 'unknown' | undefined): NodeStatus {
  if (!status) return 'unknown';
  return status;
}

/**
 * Determine which service(s) own a file based on its path and content
 * Returns array of parent service IDs
 */
function getFileParentServices(file: FileNode): string[] {
  const parents: string[] = [];
  const path = file.path.toLowerCase();
  const name = file.name.toLowerCase();

  // API and routing files
  if (path.includes('/api/') || path.includes('/routes/')) {
    parents.push('api_server');
  }

  // Database files
  if (path.includes('/database/') || path.includes('/db/') || path.includes('/models/') ||
      name.includes('schema') || name.includes('migration')) {
    parents.push('database');
  }

  // Price ingestion files
  if (path.includes('/price') || path.includes('/ingest') || path.includes('/quote') ||
      name.includes('price') || name.includes('ingest') || name.includes('quote')) {
    parents.push('price_ingestor');
  }

  // EMA calculation files
  if (path.includes('/ema') || name.includes('ema') || name.includes('moving-average')) {
    parents.push('ema_calculator');
  }

  // Volatility tracking files
  if (path.includes('/volatility') || name.includes('volatility') || name.includes('vol-')) {
    parents.push('volatility_tracker');
  }

  // Trading algorithm files
  if (path.includes('/trading') || path.includes('/algorithm') || path.includes('/strategy') ||
      name.includes('trading') || name.includes('algorithm') || name.includes('strategy')) {
    parents.push('trading_runner');
  }

  // Transaction execution files
  if (path.includes('/transaction') || path.includes('/executor') || path.includes('/trade-executor') ||
      name.includes('transaction') || name.includes('executor')) {
    parents.push('transaction_executor');
  }

  // Service files (may belong to multiple services)
  if (path.includes('/services/')) {
    // Check specific service directories
    if (path.includes('/services/price')) parents.push('price_ingestor');
    if (path.includes('/services/ema')) parents.push('ema_calculator');
    if (path.includes('/services/volatility')) parents.push('volatility_tracker');
    if (path.includes('/services/trading')) parents.push('trading_runner');
    if (path.includes('/services/transaction')) parents.push('transaction_executor');
  }

  // Config and utility files connect to all services
  if (path.includes('/config/') || path.includes('/utils/') || path.includes('/lib/') ||
      path.includes('/types/') || path.includes('/constants/')) {
    // Don't add all services, just api_server as central hub
    if (parents.length === 0) {
      parents.push('api_server');
    }
  }

  // Frontend files
  if (path.includes('/frontend/') || path.includes('/components/') || path.includes('/pages/')) {
    parents.push('api_server'); // Frontend connects to API
  }

  // If no specific parent found, connect to API server as default hub
  if (parents.length === 0) {
    parents.push('api_server');
  }

  return parents;
}

/**
 * Convert Fibonacci sphere point to 3D coordinates
 */
function fibonacciSphere(i: number, total: number, radius: number = 400): { x: number; y: number; z: number } {
  const phi = Math.PI * (3 - Math.sqrt(5)); // Golden angle
  const y = 1 - (i / (total - 1)) * 2; // y goes from 1 to -1
  const radiusAtY = Math.sqrt(1 - y * y);

  const theta = phi * i;

  const x = Math.cos(theta) * radiusAtY;
  const z = Math.sin(theta) * radiusAtY;

  return {
    x: x * radius,
    y: y * radius,
    z: z * radius,
  };
}

/**
 * Build neural network graph from system data and filesystem
 */
export function useNeuralNetworkData(): NeuralNetworkData {
  const { data: systemState } = useSystemState();
  const { data: health } = useHealth();
  const { data: events } = useSystemEvents(50);
  const [filesystemData, setFilesystemData] = useState<FileScanResult | null>(null);

  // Fetch filesystem data on mount
  useEffect(() => {
    const fetchFilesystem = async () => {
      try {
        const response = await apiClient.get<FileScanResult>('/filesystem/scan');
        setFilesystemData(response.data);
      } catch (error) {
        console.error('Failed to fetch filesystem data:', error);
      }
    };

    fetchFilesystem();

    // Refresh filesystem data every 10 seconds
    const interval = setInterval(fetchFilesystem, 10000);
    return () => clearInterval(interval);
  }, []);

  return useMemo(() => {
    const nodes: SystemNode[] = [];
    const connections: NodeConnection[] = [];

    // Add core system service nodes (these will be at the center)
    const coreServices: SystemNode[] = [
      {
        id: 'price_ingestor',
        label: 'Price Ingestor',
        type: 'service',
        status: mapHealthToStatus(health?.services.price_ingestor?.status),
        position: { x: 0, y: -100, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        connections: ['database', 'ema_calculator', 'volatility_tracker'],
        metadata: {
          lastUpdate: health?.services.price_ingestor?.lastUpdate?.toString(),
          errorCount: health?.services.price_ingestor?.errors,
          warningCount: health?.services.price_ingestor?.warnings,
          description: 'Ingests real-time price data',
        },
      },
      {
        id: 'ema_calculator',
        label: 'EMA Calculator',
        type: 'service',
        status: mapHealthToStatus(health?.services.ema_calculator?.status),
        position: { x: -100, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        connections: ['database', 'trading_runner'],
        metadata: {
          lastUpdate: health?.services.ema_calculator?.lastUpdate?.toString(),
          errorCount: health?.services.ema_calculator?.errors,
          warningCount: health?.services.ema_calculator?.warnings,
          description: 'Calculates moving averages',
        },
      },
      {
        id: 'volatility_tracker',
        label: 'Volatility Tracker',
        type: 'service',
        status: mapHealthToStatus(health?.services.volatility_tracker?.status),
        position: { x: 100, y: 0, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        connections: ['database', 'trading_runner'],
        metadata: {
          lastUpdate: health?.services.volatility_tracker?.lastUpdate?.toString(),
          errorCount: health?.services.volatility_tracker?.errors,
          warningCount: health?.services.volatility_tracker?.warnings,
          description: 'Tracks market volatility',
        },
      },
      {
        id: 'trading_runner',
        label: 'Trading Algorithm',
        type: 'service',
        status: mapHealthToStatus(health?.services.trading_runner?.status),
        position: { x: 0, y: 100, z: 0 },
        velocity: { x: 0, y: 0, z: 0 },
        connections: ['transaction_executor'],
        metadata: {
          lastUpdate: health?.services.trading_runner?.lastUpdate?.toString(),
          errorCount: health?.services.trading_runner?.errors,
          warningCount: health?.services.trading_runner?.warnings,
          description: 'Executes trading algorithm',
        },
      },
      {
        id: 'database',
        label: 'Database',
        type: 'database',
        status: 'healthy',
        position: { x: 0, y: 0, z: 100 },
        velocity: { x: 0, y: 0, z: 0 },
        connections: ['api_server'],
        metadata: {
          description: 'SQLite database',
        },
      },
      {
        id: 'api_server',
        label: 'API Server',
        type: 'api',
        status: 'healthy',
        position: { x: 0, y: 0, z: -100 },
        velocity: { x: 0, y: 0, z: 0 },
        connections: [],
        metadata: {
          description: 'REST API and WebSocket',
        },
      },
      {
        id: 'transaction_executor',
        label: 'Transaction Executor',
        type: 'service',
        status: 'healthy',
        position: { x: 0, y: -50, z: 50 },
        velocity: { x: 0, y: 0, z: 0 },
        connections: [],
        metadata: {
          description: 'Executes trades',
        },
      },
    ];

    nodes.push(...coreServices);

    // Add filesystem nodes in a sphere around the core services
    if (filesystemData) {
      const files = filesystemData.files.filter(f => f.type === 'file');

      files.forEach((file, index) => {
        // Position files in a Fibonacci sphere
        const pos = fibonacciSphere(index, files.length, 500);

        // Get parent services for this file
        const parentServices = getFileParentServices(file);

        // Determine status with refined logic
        let status: NodeStatus = 'healthy';
        let errorCount = 0;
        let warningCount = 0;

        // Check if file is mentioned in recent errors/warnings
        if (events && events.length > 0) {
          events.forEach(e => {
            if (e.message?.includes(file.name) || e.message?.includes(file.path)) {
              if (e.level === 'ERROR') errorCount++;
              if (e.level === 'WARN') warningCount++;
            }
          });

          // Determine status based on error/warning counts
          if (errorCount > 0) {
            status = 'unhealthy'; // Red: Has errors
          } else if (warningCount > 0) {
            status = 'degraded'; // Yellow: Has warnings
          } else if (!file.hasErrorLogging) {
            status = 'unknown'; // Grey: No error logging
          } else {
            status = 'healthy'; // Green: Has error logging, no recent issues
          }
        } else if (!file.hasErrorLogging) {
          status = 'unknown'; // Grey: No error logging
        }

        // Inherit status from parent services if they're unhealthy
        const parentNodes = coreServices.filter(s => parentServices.includes(s.id));
        const hasUnhealthyParent = parentNodes.some(p => p.status === 'unhealthy');
        const hasDegradedParent = parentNodes.some(p => p.status === 'degraded');

        if (hasUnhealthyParent && status === 'healthy') {
          status = 'degraded'; // Cascade unhealthy parent to degraded child
        } else if (hasDegradedParent && status === 'healthy') {
          status = 'degraded'; // Cascade degraded status
        }

        nodes.push({
          id: `file:${file.path}`,
          label: file.name,
          type: 'file',
          status,
          position: pos,
          velocity: { x: 0, y: 0, z: 0 },
          connections: parentServices, // Connect to parent services!
          metadata: {
            filePath: file.path,
            fileSize: file.size,
            linesOfCode: file.linesOfCode,
            hasErrorLogging: file.hasErrorLogging,
            errorCount,
            warningCount,
            parents: parentServices,
            description: `${file.extension} file - ${file.linesOfCode || 0} lines`,
          },
        });
      });
    }

    // Mark nodes as degraded if system is paused
    if (systemState?.is_paused) {
      const tradingNodes = ['trading_runner', 'transaction_executor'];
      nodes.forEach(node => {
        if (tradingNodes.includes(node.id)) {
          node.status = 'degraded';
        }
      });
    }

    // Build connections from core services
    nodes.forEach(node => {
      if (node.connections) {
        node.connections.forEach(targetId => {
          // Connection is active if either node has a known status (not unknown)
          const isActive = node.status !== 'unknown';
          connections.push({
            from: node.id,
            to: targetId,
            strength: node.status === 'healthy' ? 1 : 0.5,
            active: isActive,
          });
        });
      }
    });

    return { nodes, connections };
  }, [systemState, health, events, filesystemData]);
}
