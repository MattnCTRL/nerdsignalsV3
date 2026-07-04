/**
 * Neural Network Canvas Component
 * 3D rotating sphere visualization of system health
 */

import { useEffect, useRef, useState, useCallback } from 'react';
import type { SystemNode, NodeConnection, Particle } from '@/types/neural-network';

interface NeuralNetworkCanvasProps {
  nodes: SystemNode[];
  connections: NodeConnection[];
  onNodeClick?: (node: SystemNode) => void;
}

// Visual constants
const COLORS = {
  healthy: { main: '#10b981', glow: '#34d399', pulse: '#6ee7b7' },
  degraded: { main: '#f59e0b', glow: '#fbbf24', pulse: '#fcd34d' },
  unhealthy: { main: '#ef4444', glow: '#f87171', pulse: '#fca5a5' },
  unknown: { main: '#6b7280', glow: '#9ca3af', pulse: '#d1d5db' },
  inactive: { main: '#374151', glow: '#4b5563', pulse: '#6b7280' },
} as const;

const NODE_RADIUS = {
  service: 12,
  database: 14,
  api: 10,
  process: 8,
  file: 4,
} as const;

export function NeuralNetworkCanvas({
  nodes,
  connections,
  onNodeClick,
}: NeuralNetworkCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationFrameRef = useRef<number>();
  const particlesRef = useRef<Particle[]>([]);
  const nodesRef = useRef<SystemNode[]>(nodes);
  const [hoveredNode, setHoveredNode] = useState<string | null>(null);
  const [isRotating, setIsRotating] = useState(true);
  const mousePos = useRef({ x: 0, y: 0 });
  const timeRef = useRef(0);
  const rotationRef = useRef({ x: 0, y: 0 });

  // Update nodes reference when prop changes
  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);

  // Get node radius based on type
  const getNodeRadius = (type: SystemNode['type']) => {
    return NODE_RADIUS[type];
  };

  /**
   * Project 3D point to 2D screen coordinates
   */
  const project3D = (
    x: number,
    y: number,
    z: number,
    canvas: HTMLCanvasElement,
    rotX: number,
    rotY: number
  ): { x: number; y: number; scale: number } => {
    // Apply Y-axis rotation
    let x1 = x * Math.cos(rotY) - z * Math.sin(rotY);
    let z1 = x * Math.sin(rotY) + z * Math.cos(rotY);

    // Apply X-axis rotation
    let y1 = y * Math.cos(rotX) - z1 * Math.sin(rotX);
    let z2 = y * Math.sin(rotX) + z1 * Math.cos(rotX);

    // Perspective projection
    const perspective = 1000;
    const scale = perspective / (perspective + z2);

    const centerX = canvas.width / 2;
    const centerY = canvas.height / 2;

    return {
      x: centerX + x1 * scale,
      y: centerY + y1 * scale,
      scale,
    };
  };

  /**
   * Get the projected 2D position of a node
   */
  const getNodePosition = (
    node: SystemNode,
    canvas: HTMLCanvasElement,
    rotX: number,
    rotY: number
  ): { x: number; y: number; scale: number } => {
    const x = node.position.x || 0;
    const y = node.position.y || 0;
    const z = node.position.z || 0;
    return project3D(x, y, z, canvas, rotX, rotY);
  };

  // Manage particles flowing along connections
  const updateParticles = useCallback((deltaTime: number) => {
    const particles = particlesRef.current;
    const nodes = nodesRef.current;

    // Update existing particles
    for (let i = particles.length - 1; i >= 0; i--) {
      const particle = particles[i];
      particle.progress += particle.speed * deltaTime;

      // Remove completed particles
      if (particle.progress >= 1) {
        particles.splice(i, 1);
      }
    }

    // Spawn new particles on active connections
    connections.forEach(conn => {
      if (conn.active && Math.random() < 0.02) {
        const fromNode = nodes.find(n => n.id === conn.from);
        const toNode = nodes.find(n => n.id === conn.to);
        if (fromNode?.status === 'healthy' && toNode) {
          particles.push({
            id: `${conn.from}-${conn.to}-${Date.now()}-${Math.random()}`,
            fromNodeId: conn.from,
            toNodeId: conn.to,
            progress: 0,
            speed: 0.3 + Math.random() * 0.3,
          });
        }
      }
    });
  }, [connections]);

  // Draw connection line in 3D
  const drawConnection = (
    ctx: CanvasRenderingContext2D,
    from: SystemNode,
    to: SystemNode,
    conn: NodeConnection,
    time: number,
    canvas: HTMLCanvasElement,
    rotX: number,
    rotY: number
  ) => {
    const fromPos = getNodePosition(from, canvas, rotX, rotY);
    const toPos = getNodePosition(to, canvas, rotX, rotY);

    // Only draw connections that are mostly in front
    if (fromPos.scale < 0.3 || toPos.scale < 0.3) return;

    // Base connection line
    ctx.beginPath();
    ctx.moveTo(fromPos.x, fromPos.y);
    ctx.lineTo(toPos.x, toPos.y);

    const avgScale = (fromPos.scale + toPos.scale) / 2;
    const baseAlpha = conn.active ? 0.15 * avgScale : 0.05 * avgScale;
    const lineWidth = (conn.active ? 2 : 1) * avgScale;

    // Determine connection color based on node health
    const isErrorConnection = from.status === 'unhealthy' || to.status === 'unhealthy';
    const isWarningConnection = from.status === 'degraded' || to.status === 'degraded';

    let connectionColor = conn.active
      ? `rgba(100, 200, 255, ${baseAlpha})`
      : `rgba(100, 100, 100, ${baseAlpha})`;

    if (isErrorConnection) {
      connectionColor = `rgba(239, 68, 68, ${baseAlpha * 2})`; // Red for errors
    } else if (isWarningConnection) {
      connectionColor = `rgba(245, 158, 11, ${baseAlpha * 1.5})`; // Orange for warnings
    }

    ctx.strokeStyle = connectionColor;
    ctx.lineWidth = lineWidth;
    ctx.stroke();

    // Flowing energy effect for active connections
    if (conn.active) {
      const flowOffset = (time * 0.5) % 1;
      const gradient = ctx.createLinearGradient(fromPos.x, fromPos.y, toPos.x, toPos.y);

      if (isErrorConnection) {
        // Red flowing effect for error connections
        gradient.addColorStop(Math.max(0, flowOffset - 0.1), 'rgba(239, 68, 68, 0)');
        gradient.addColorStop(flowOffset, `rgba(239, 68, 68, ${0.6 * avgScale})`);
        gradient.addColorStop(Math.min(1, flowOffset + 0.1), 'rgba(239, 68, 68, 0)');
      } else if (isWarningConnection) {
        // Orange flowing effect for warning connections
        gradient.addColorStop(Math.max(0, flowOffset - 0.1), 'rgba(245, 158, 11, 0)');
        gradient.addColorStop(flowOffset, `rgba(245, 158, 11, ${0.5 * avgScale})`);
        gradient.addColorStop(Math.min(1, flowOffset + 0.1), 'rgba(245, 158, 11, 0)');
      } else if (from.status === 'healthy') {
        // Blue flowing effect for healthy connections
        gradient.addColorStop(Math.max(0, flowOffset - 0.1), 'rgba(100, 200, 255, 0)');
        gradient.addColorStop(flowOffset, `rgba(100, 200, 255, ${0.4 * avgScale})`);
        gradient.addColorStop(Math.min(1, flowOffset + 0.1), 'rgba(100, 200, 255, 0)');
      }

      ctx.strokeStyle = gradient;
      ctx.lineWidth = isErrorConnection ? 4 * avgScale : 3 * avgScale;
      ctx.stroke();
    }
  };

  // Draw particle in 3D
  const drawParticle = (
    ctx: CanvasRenderingContext2D,
    particle: Particle,
    nodes: SystemNode[],
    canvas: HTMLCanvasElement,
    rotX: number,
    rotY: number
  ) => {
    const fromNode = nodes.find(n => n.id === particle.fromNodeId);
    const toNode = nodes.find(n => n.id === particle.toNodeId);
    if (!fromNode || !toNode) return;

    // Interpolate 3D position
    const x3d = (fromNode.position.x || 0) + ((toNode.position.x || 0) - (fromNode.position.x || 0)) * particle.progress;
    const y3d = (fromNode.position.y || 0) + ((toNode.position.y || 0) - (fromNode.position.y || 0)) * particle.progress;
    const z3d = (fromNode.position.z || 0) + ((toNode.position.z || 0) - (fromNode.position.z || 0)) * particle.progress;

    const pos = project3D(x3d, y3d, z3d, canvas, rotX, rotY);

    if (pos.scale < 0.3) return;

    // Particle glow
    const glowSize = 4 * pos.scale;
    const gradient = ctx.createRadialGradient(pos.x, pos.y, 0, pos.x, pos.y, glowSize);
    gradient.addColorStop(0, `rgba(100, 200, 255, ${0.8 * pos.scale})`);
    gradient.addColorStop(0.5, `rgba(100, 200, 255, ${0.4 * pos.scale})`);
    gradient.addColorStop(1, 'rgba(100, 200, 255, 0)');

    ctx.fillStyle = gradient;
    ctx.fillRect(pos.x - glowSize, pos.y - glowSize, glowSize * 2, glowSize * 2);

    // Particle core
    ctx.fillStyle = '#60d0ff';
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, 2 * pos.scale, 0, Math.PI * 2);
    ctx.fill();
  };

  // Draw node in 3D
  const drawNode = (
    ctx: CanvasRenderingContext2D,
    node: SystemNode,
    time: number,
    isHovered: boolean,
    canvas: HTMLCanvasElement,
    rotX: number,
    rotY: number
  ) => {
    const pos = getNodePosition(node, canvas, rotX, rotY);

    // Don't draw nodes that are too far back
    if (pos.scale < 0.2) return;

    const radius = getNodeRadius(node.type) * pos.scale;
    const colors = COLORS[node.status];

    // Pulsating animation (faster for unhealthy nodes)
    const pulseSpeed = node.status === 'unhealthy' ? 3 : 2;
    const pulsePhase = (time * pulseSpeed + (node.position.x || 0) * 0.01) % (Math.PI * 2);
    const pulseAmount = Math.sin(pulsePhase) * 0.5 + 0.5;
    const pulseScale = node.status === 'unhealthy' ? 0.4 : 0.2;
    const currentRadius = radius * (1 + pulseAmount * pulseScale);

    // Outer glow (much stronger for unhealthy nodes)
    const glowRadius = currentRadius * (node.status === 'unhealthy' ? 4.5 : 2.5);
    const glowIntensity = (node.status === 'unhealthy' ? 0.5 : 0.15) * pos.scale;

    const outerGlow = ctx.createRadialGradient(pos.x, pos.y, currentRadius, pos.x, pos.y, glowRadius);
    outerGlow.addColorStop(0, `${colors.glow}${Math.floor(glowIntensity * 255).toString(16).padStart(2, '0')}`);
    outerGlow.addColorStop(0.5, `${colors.glow}${Math.floor(glowIntensity * 0.5 * 255).toString(16).padStart(2, '0')}`);
    outerGlow.addColorStop(1, `${colors.glow}00`);

    ctx.fillStyle = outerGlow;
    ctx.fillRect(pos.x - glowRadius, pos.y - glowRadius, glowRadius * 2, glowRadius * 2);

    // Pulse ring for unhealthy nodes (multiple rings for emphasis)
    if (node.status === 'unhealthy') {
      // Outer pulse ring
      const outerRingRadius = currentRadius + pulseAmount * 15 * pos.scale;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, outerRingRadius, 0, Math.PI * 2);
      ctx.strokeStyle = `${colors.main}${Math.floor((1 - pulseAmount) * 120).toString(16).padStart(2, '0')}`;
      ctx.lineWidth = 3 * pos.scale;
      ctx.stroke();

      // Inner pulse ring
      const innerRingRadius = currentRadius + pulseAmount * 8 * pos.scale;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, innerRingRadius, 0, Math.PI * 2);
      ctx.strokeStyle = `${colors.main}${Math.floor((1 - pulseAmount) * 180).toString(16).padStart(2, '0')}`;
      ctx.lineWidth = 2 * pos.scale;
      ctx.stroke();
    } else if (node.status === 'degraded') {
      const ringRadius = currentRadius + pulseAmount * 10 * pos.scale;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, ringRadius, 0, Math.PI * 2);
      ctx.strokeStyle = `${colors.main}${Math.floor((1 - pulseAmount) * 100).toString(16).padStart(2, '0')}`;
      ctx.lineWidth = 2 * pos.scale;
      ctx.stroke();
    }

    // Node core
    const coreGradient = ctx.createRadialGradient(pos.x, pos.y, 0, pos.x, pos.y, currentRadius);
    coreGradient.addColorStop(0, colors.pulse);
    coreGradient.addColorStop(0.7, colors.main);
    coreGradient.addColorStop(1, colors.main);

    ctx.fillStyle = coreGradient;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, currentRadius, 0, Math.PI * 2);
    ctx.fill();

    // Hover effect
    if (isHovered) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2 * pos.scale;
      ctx.stroke();
    }

    // Inner highlight
    const highlightGradient = ctx.createRadialGradient(
      pos.x - currentRadius * 0.3,
      pos.y - currentRadius * 0.3,
      0,
      pos.x,
      pos.y,
      currentRadius
    );
    highlightGradient.addColorStop(0, `rgba(255, 255, 255, ${0.3 * pos.scale})`);
    highlightGradient.addColorStop(1, 'rgba(255, 255, 255, 0)');

    ctx.fillStyle = highlightGradient;
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, currentRadius, 0, Math.PI * 2);
    ctx.fill();
  };

  // Draw label
  const drawLabel = (
    ctx: CanvasRenderingContext2D,
    node: SystemNode,
    isHovered: boolean,
    canvas: HTMLCanvasElement,
    rotX: number,
    rotY: number
  ) => {
    if (!isHovered) return;

    const pos = getNodePosition(node, canvas, rotX, rotY);
    if (pos.scale < 0.3) return;

    const y = pos.y + getNodeRadius(node.type) * pos.scale + 20;

    // Background
    ctx.font = `${12 * pos.scale}px system-ui, -apple-system, sans-serif`;
    const metrics = ctx.measureText(node.label);
    const padding = 8 * pos.scale;
    const bgWidth = metrics.width + padding * 2;
    const bgHeight = 20 * pos.scale;

    ctx.fillStyle = `rgba(0, 0, 0, ${0.8 * pos.scale})`;
    ctx.fillRect(pos.x - bgWidth / 2, y - bgHeight / 2, bgWidth, bgHeight);

    // Border
    ctx.strokeStyle = COLORS[node.status].main;
    ctx.lineWidth = 1 * pos.scale;
    ctx.strokeRect(pos.x - bgWidth / 2, y - bgHeight / 2, bgWidth, bgHeight);

    // Text
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(node.label, pos.x, y);
  };

  // Main render loop
  const render = useCallback(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    // Clear canvas
    ctx.fillStyle = '#0a0a0a';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Update time
    timeRef.current += 0.016;
    const time = timeRef.current;

    // Update rotation (continuous Y rotation) only if rotating is enabled
    if (isRotating) {
      rotationRef.current.y += 0.003; // Rotate around Y axis
      rotationRef.current.x = Math.sin(time * 0.2) * 0.2; // Gentle X wobble
    }

    const rotX = rotationRef.current.x;
    const rotY = rotationRef.current.y;

    // Update particles
    updateParticles(0.016);

    // Sort nodes by depth (Z-position after rotation) for proper rendering order
    const nodes = nodesRef.current;
    const nodesWithDepth = nodes.map(node => {
      const x = node.position.x || 0;
      const y = node.position.y || 0;
      const z = node.position.z || 0;

      // Calculate Z-depth after rotation
      const z1 = x * Math.sin(rotY) + z * Math.cos(rotY);
      const z2 = y * Math.sin(rotX) + z1 * Math.cos(rotX);

      return { node, depth: z2 };
    });

    // Sort back to front
    nodesWithDepth.sort((a, b) => a.depth - b.depth);

    // Draw connections
    connections.forEach(conn => {
      const fromNode = nodes.find(n => n.id === conn.from);
      const toNode = nodes.find(n => n.id === conn.to);
      if (fromNode && toNode) {
        drawConnection(ctx, fromNode, toNode, conn, time, canvas, rotX, rotY);
      }
    });

    // Draw particles
    particlesRef.current.forEach(particle => {
      drawParticle(ctx, particle, nodes, canvas, rotX, rotY);
    });

    // Draw nodes (back to front)
    nodesWithDepth.forEach(({ node }) => {
      const isHovered = node.id === hoveredNode;
      drawNode(ctx, node, time, isHovered, canvas, rotX, rotY);
      drawLabel(ctx, node, isHovered, canvas, rotX, rotY);
    });

    animationFrameRef.current = requestAnimationFrame(render);
  }, [connections, hoveredNode, updateParticles, isRotating]);

  // Handle mouse move
  const handleMouseMove = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    mousePos.current = { x, y };

    // Check if hovering over a node
    const nodes = nodesRef.current;
    const rotX = rotationRef.current.x;
    const rotY = rotationRef.current.y;

    let found = false;
    for (const node of nodes) {
      const pos = getNodePosition(node, canvas, rotX, rotY);
      if (pos.scale < 0.2) continue;

      const dx = x - pos.x;
      const dy = y - pos.y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const radius = getNodeRadius(node.type) * pos.scale;

      if (dist < radius + 5) {
        setHoveredNode(node.id);
        canvas.style.cursor = 'pointer';
        found = true;
        break;
      }
    }
    if (!found) {
      setHoveredNode(null);
      canvas.style.cursor = 'default';
    }
  }, []);

  // Handle click
  const handleClick = useCallback(() => {
    if (hoveredNode && onNodeClick) {
      const node = nodesRef.current.find(n => n.id === hoveredNode);
      if (node) onNodeClick(node);
    } else {
      // Toggle rotation when clicking on empty space
      setIsRotating(prev => !prev);
    }
  }, [hoveredNode, onNodeClick]);

  // Initialize canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const parent = canvas.parentElement;
    if (!parent) return;

    const updateSize = () => {
      canvas.width = parent.clientWidth;
      canvas.height = parent.clientHeight;
    };

    updateSize();
    window.addEventListener('resize', updateSize);

    // Start animation loop
    render();

    return () => {
      window.removeEventListener('resize', updateSize);
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
      }
    };
  }, [render]);

  return (
    <canvas
      ref={canvasRef}
      onMouseMove={handleMouseMove}
      onClick={handleClick}
      className="w-full h-full"
    />
  );
}
