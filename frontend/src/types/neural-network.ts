/**
 * Neural Network Visualization Types
 * Types for the brain-like system visualization
 */

export type NodeStatus = 'healthy' | 'degraded' | 'unhealthy' | 'unknown' | 'inactive';

export interface SystemNode {
  id: string;
  label: string;
  type: 'service' | 'database' | 'api' | 'process' | 'file';
  status: NodeStatus;
  position: { x: number; y: number; z?: number }; // Added z for 3D
  velocity: { x: number; y: number; z?: number }; // Added z for 3D
  connections: string[]; // IDs of connected nodes
  metadata?: {
    lastUpdate?: string;
    errorCount?: number;
    warningCount?: number;
    uptime?: number;
    description?: string;
    filePath?: string;
    fileSize?: number;
    linesOfCode?: number;
    hasErrorLogging?: boolean;
    parents?: string[];
  };
}

export interface NodeConnection {
  from: string;
  to: string;
  strength: number; // 0-1, affects visual weight
  active: boolean; // Whether data is currently flowing
}

export interface Particle {
  id: string;
  fromNodeId: string;
  toNodeId: string;
  progress: number; // 0-1 along the connection
  speed: number;
}

export interface NeuralNetworkData {
  nodes: SystemNode[];
  connections: NodeConnection[];
}
