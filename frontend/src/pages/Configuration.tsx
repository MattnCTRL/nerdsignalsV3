/**
 * Configuration Page
 * Comprehensive trading configuration editor with controls - Futuristic Design
 */

import { TradingConfigEditor } from '@/components/config/TradingConfigEditor';

export function Configuration() {
  return (
    <div className="h-full overflow-y-auto bg-gradient-to-br from-gray-950 via-blue-950 to-gray-900 text-white relative">
      {/* Cyberpunk grid background */}
      <div className="absolute inset-0 bg-[linear-gradient(rgba(59,130,246,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(59,130,246,0.03)_1px,transparent_1px)] bg-[size:50px_50px] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,black,transparent)] pointer-events-none" />

      <div className="relative p-6 space-y-6">
        {/* Page Title */}
        <div className="rounded-xl bg-gray-900/60 backdrop-blur-xl border-2 border-blue-500/30 p-6 shadow-[0_0_40px_rgba(59,130,246,0.3)]">
          <h1 className="text-3xl font-bold bg-gradient-to-r from-blue-400 to-purple-400 bg-clip-text text-transparent mb-2">
            Trading Configuration
          </h1>
          <p className="text-gray-300 text-sm">
            Manage trading controls, algorithm parameters, strategy settings, execution, and risk limits
          </p>
        </div>

        {/* Main Configuration Editor */}
        <TradingConfigEditor />
      </div>
    </div>
  );
}
