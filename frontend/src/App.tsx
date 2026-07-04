/**
 * App Component
 * Main application with routing
 */

import { useEffect } from 'react';
import { Routes, Route } from 'react-router-dom';
import { Layout } from '@/components/layout/Layout';
import { Dashboard } from '@/pages/Dashboard';
import { Trades } from '@/pages/Trades';
import { Configuration } from '@/pages/Configuration';
import { Settings } from '@/pages/Settings';
import { System } from '@/pages/System';
import { Database } from '@/pages/Database';
import { ErrorBoundary } from '@/components/common/ErrorBoundary';
import { WebSocketManager } from '@/components/WebSocketManager';
import { SimulationBanner } from '@/components/common/SimulationBanner';
import { useUIStore } from '@/stores/uiStore';
import { useSimulationStatus } from '@/hooks/useSimulation';

function AppContent() {
  const theme = useUIStore((state) => state.theme);
  const { data: simulationStatus } = useSimulationStatus();

  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [theme]);

  return (
    <>
      <WebSocketManager />
      {simulationStatus && (
        <SimulationBanner
          isActive={simulationStatus.active}
          solBalance={simulationStatus.balances?.sol}
          usdcBalance={simulationStatus.balances?.usdc}
        />
      )}
      <Layout>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/trades" element={<Trades />} />
          <Route path="/configuration" element={<Configuration />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/system" element={<System />} />
          <Route path="/database" element={<Database />} />
        </Routes>
      </Layout>
    </>
  );
}

export function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  );
}
