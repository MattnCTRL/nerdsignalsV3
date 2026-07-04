/**
 * TradingConfigEditor Component
 * Main configuration editor with tabs for different config sections
 */

import { useState, useEffect } from 'react';
import { AlgorithmConfig } from './sections/AlgorithmConfig';
import { StrategyConfig } from './sections/StrategyConfig';
import { ExecutionConfig } from './sections/ExecutionConfig';
import { RiskConfig } from './sections/RiskConfig';
import { SimulationConfig } from './sections/SimulationConfig';
import { CodeViewer } from './CodeViewer';
import { TradingControls } from './TradingControls';

interface Config {
  version: string;
  environment: string;
  algorithm: any;
  strategy: any;
  execution: any;
  risk: any;
  services: any;
  [key: string]: any;
}

type ConfigSection = 'algorithm' | 'strategy' | 'execution' | 'risk' | 'simulation' | 'code' | 'controls';

export function TradingConfigEditor() {
  const [config, setConfig] = useState<Config | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ConfigSection>('controls');
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);

  // Fetch configuration
  useEffect(() => {
    fetchConfig();
  }, []);

  const fetchConfig = async () => {
    try {
      setIsLoading(true);
      setError(null);

      const response = await fetch('/api/config');
      if (!response.ok) {
        throw new Error(`Failed to fetch config: ${response.statusText}`);
      }

      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error || 'Failed to load configuration');
      }

      setConfig(result.data);
      console.info('[TradingConfigEditor] Configuration loaded successfully', result.data);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to load configuration';
      setError(errorMessage);
      console.error('[TradingConfigEditor] Failed to load config:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleSectionUpdate = (section: string, updates: any) => {
    if (!config) return;

    setConfig({
      ...config,
      [section]: {
        ...config[section],
        ...updates,
      },
    });
    setIsDirty(true);
    setSaveSuccess(false);
  };

  const handleSave = async () => {
    if (!config || !isDirty) return;

    try {
      setIsSaving(true);
      setError(null);

      // Get the active section
      const section = activeTab === 'code' ? 'algorithm' : activeTab;
      if (section === 'controls') {
        setError('Cannot save from controls tab');
        return;
      }

      const response = await fetch('/api/config', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          section,
          updates: config[section],
        }),
      });

      if (!response.ok) {
        throw new Error(`Failed to save config: ${response.statusText}`);
      }

      const result = await response.json();
      if (!result.success) {
        throw new Error(result.error || 'Failed to save configuration');
      }

      setIsDirty(false);
      setSaveSuccess(true);
      console.info('[TradingConfigEditor] Configuration saved successfully', result);

      // Auto-hide success message after 3 seconds
      setTimeout(() => setSaveSuccess(false), 3000);

      // Reload config to get latest from server
      await fetchConfig();
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to save configuration';
      setError(errorMessage);
      console.error('[TradingConfigEditor] Failed to save config:', err);
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = () => {
    fetchConfig();
    setIsDirty(false);
    setSaveSuccess(false);
  };

  if (isLoading) {
    return (
      <div className="rounded-xl bg-gray-900/60 backdrop-blur-xl border-2 border-blue-500/30 p-8 shadow-[0_0_40px_rgba(59,130,246,0.3)]">
        <div className="flex items-center justify-center">
          <div className="w-12 h-12 border-4 border-blue-500 border-t-transparent rounded-full animate-spin"></div>
          <span className="ml-4 text-blue-400 font-semibold">Loading Configuration...</span>
        </div>
      </div>
    );
  }

  if (error && !config) {
    return (
      <div className="rounded-xl bg-gray-900/60 backdrop-blur-xl border-2 border-red-500/30 p-8 shadow-[0_0_40px_rgba(239,68,68,0.3)]">
        <div className="text-red-400">
          <p className="font-semibold text-lg mb-2">Error Loading Configuration</p>
          <p className="text-red-300 mb-4">{error}</p>
          <button
            onClick={fetchConfig}
            className="px-4 py-2 rounded-lg bg-blue-500/20 border border-blue-500/50 text-blue-400 hover:bg-blue-500/30 transition-all font-semibold"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (!config) {
    return (
      <div className="rounded-xl bg-gray-900/60 backdrop-blur-xl border-2 border-blue-500/30 p-8 shadow-[0_0_40px_rgba(59,130,246,0.3)]">
        <div className="text-gray-400 text-center">No configuration available</div>
      </div>
    );
  }

  const tabs: { id: ConfigSection; label: string }[] = [
    { id: 'controls', label: 'Trading Controls' },
    { id: 'simulation', label: 'Simulation' },
    { id: 'algorithm', label: 'Algorithm' },
    { id: 'strategy', label: 'Strategy' },
    { id: 'execution', label: 'Execution' },
    { id: 'risk', label: 'Risk' },
    { id: 'code', label: 'View Code' },
  ];

  return (
    <div className="space-y-4">
      {/* Header with save controls */}
      <div className="rounded-xl bg-gray-900/60 backdrop-blur-xl border-2 border-blue-500/30 p-6 shadow-[0_0_40px_rgba(59,130,246,0.3)]">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xl font-bold text-blue-400">System Configuration</h2>
            <p className="text-sm text-gray-400 mt-1">
              Version {config.version} • <span className="text-purple-400">{config.environment}</span>
            </p>
          </div>
          <div className="flex items-center gap-3">
            {isDirty && (
              <>
                <span className="px-3 py-1 rounded-lg bg-yellow-500/20 border border-yellow-500/50 text-yellow-400 text-xs font-bold">
                  UNSAVED CHANGES
                </span>
                <button
                  onClick={handleReset}
                  disabled={isSaving}
                  className="px-4 py-2 rounded-lg bg-gray-500/20 border border-gray-500/50 text-gray-300 hover:bg-gray-500/30 transition-all font-semibold text-sm disabled:opacity-50"
                >
                  Reset
                </button>
                <button
                  onClick={handleSave}
                  disabled={isSaving}
                  className="px-4 py-2 rounded-lg bg-gradient-to-r from-green-500/20 to-emerald-500/20 border border-green-500/50 text-green-400 hover:from-green-500/30 hover:to-emerald-500/30 transition-all font-semibold text-sm shadow-[0_0_15px_rgba(34,197,94,0.3)] disabled:opacity-50"
                >
                  {isSaving ? 'Saving...' : 'Save Changes'}
                </button>
              </>
            )}
            {saveSuccess && (
              <span className="px-3 py-1 rounded-lg bg-green-500/20 border border-green-500/50 text-green-400 text-xs font-bold shadow-[0_0_15px_rgba(34,197,94,0.3)]">
                ✓ SAVED
              </span>
            )}
            {!isDirty && !saveSuccess && (
              <span className="px-3 py-1 rounded-lg bg-blue-500/20 border border-blue-500/50 text-blue-400 text-xs font-bold">
                UP TO DATE
              </span>
            )}
          </div>
        </div>

        {/* Error banner */}
        {error && (
          <div className="mt-4 p-4 rounded-lg bg-red-500/10 border border-red-500/30 text-red-400 shadow-[0_0_20px_rgba(239,68,68,0.2)]">
            <p className="font-semibold mb-1">Error:</p>
            <p className="text-sm text-red-300">{error}</p>
          </div>
        )}
      </div>

      {/* Tab navigation and content */}
      <div className="rounded-xl bg-gray-900/60 backdrop-blur-xl border-2 border-blue-500/30 shadow-[0_0_40px_rgba(59,130,246,0.3)] overflow-hidden">
        {/* Tab buttons */}
        <div className="border-b border-blue-500/20 bg-gray-900/40 px-4">
          <nav className="flex gap-2 overflow-x-auto" aria-label="Config tabs">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                onClick={() => {
                  setActiveTab(tab.id);
                  setError(null);
                }}
                className={`
                  px-6 py-3 text-sm font-bold transition-all whitespace-nowrap
                  ${
                    activeTab === tab.id
                      ? 'text-blue-400 border-b-2 border-blue-500 bg-blue-500/10 shadow-[0_0_15px_rgba(59,130,246,0.3)]'
                      : 'text-gray-400 hover:text-gray-300 hover:bg-gray-800/50'
                  }
                `}
              >
                {tab.label}
              </button>
            ))}
          </nav>
        </div>

        {/* Tab content */}
        <div className="p-6">
          {activeTab === 'controls' && <TradingControls />}

          {activeTab === 'simulation' && <SimulationConfig />}

          {activeTab === 'algorithm' && (
            <AlgorithmConfig
              config={config.algorithm}
              onUpdate={(updates) => handleSectionUpdate('algorithm', updates)}
            />
          )}

          {activeTab === 'strategy' && (
            <StrategyConfig
              config={config.strategy}
              onUpdate={(updates) => handleSectionUpdate('strategy', updates)}
            />
          )}

          {activeTab === 'execution' && (
            <ExecutionConfig
              config={config.execution}
              onUpdate={(updates) => handleSectionUpdate('execution', updates)}
            />
          )}

          {activeTab === 'risk' && (
            <RiskConfig
              config={config.risk}
              onUpdate={(updates) => handleSectionUpdate('risk', updates)}
            />
          )}

          {activeTab === 'code' && <CodeViewer />}
        </div>
      </div>
    </div>
  );
}
