/**
 * Settings Page
 *
 * Operator-facing editor for infrastructure credentials — RPC/Helius, Jupiter,
 * wallet, and Discord — with live connection tests and hot reload. Distinct
 * from the Configuration page (trading/algorithm knobs); these are the secrets
 * that, if wrong, take the engine offline, so each is probed before it is saved
 * and pushed into the running stack without a restart.
 */

import { ConfigLoading } from '@/components/config/ConfigUI';
import { useInfraSettings } from '@/hooks/useSettings';
import { RpcSettings } from '@/components/settings/RpcSettings';
import { JupiterSettings } from '@/components/settings/JupiterSettings';
import { WalletSettings } from '@/components/settings/WalletSettings';
import { NotificationSettings } from '@/components/settings/NotificationSettings';

export function Settings() {
  const { data: settings, isLoading, isError, error, refetch } = useInfraSettings();
  const onSaved = () => {
    refetch();
  };

  return (
    <div className="h-full overflow-y-auto bg-gradient-to-br from-gray-950 via-blue-950 to-gray-900 text-white relative">
      <div className="absolute inset-0 bg-[linear-gradient(rgba(59,130,246,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(59,130,246,0.03)_1px,transparent_1px)] bg-[size:50px_50px] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,black,transparent)] pointer-events-none" />

      <div className="relative p-6 space-y-6 max-w-4xl">
        {/* Page title */}
        <div className="rounded-xl bg-gray-900/60 backdrop-blur-xl border-2 border-blue-500/30 p-6 shadow-[0_0_40px_rgba(59,130,246,0.3)]">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h1 className="text-3xl font-bold bg-gradient-to-r from-blue-400 to-purple-400 bg-clip-text text-transparent mb-2">
                Settings
              </h1>
              <p className="text-gray-300 text-sm">
                Connection credentials and keys. Each change is tested live, then hot-reloaded into the
                running stack — no restart needed.
              </p>
            </div>
            {settings && (
              <div className="text-right flex-shrink-0">
                <div className="text-xs text-gray-400 uppercase tracking-wider">Settings version</div>
                <div className="text-2xl font-bold font-mono text-blue-400">v{settings.settingsVersion}</div>
              </div>
            )}
          </div>
        </div>

        {/* How reload works / where secrets live */}
        <div className="rounded-xl bg-blue-500/5 border border-blue-500/20 p-4 text-xs text-gray-300 space-y-1.5">
          <p>
            <span className="font-semibold text-gray-200">Where secrets live:</span> RPC endpoint in{' '}
            <span className="font-mono">config/config.json</span>, Jupiter key in{' '}
            <span className="font-mono">.env</span>, wallet in{' '}
            <span className="font-mono">secrets/wallet.json</span> (chmod 0600). All are gitignored and stay
            on this machine.
          </p>
          <p>
            <span className="font-semibold text-gray-200">How reload works:</span> the trading engine rebuilds
            its RPC / Jupiter / wallet connections the instant you save; the balance tracker and price feeds
            pick up the change on their next cycle (≤60s). Saved values are masked and never sent back to the
            browser.
          </p>
        </div>

        {isLoading && <ConfigLoading text="Loading settings…" />}

        {isError && (
          <div className="p-4 bg-red-500/10 border border-red-500/30 rounded-lg text-red-300 text-sm">
            <p className="font-bold mb-1">Failed to load settings</p>
            <p>{error instanceof Error ? error.message : 'Is the API server running?'}</p>
          </div>
        )}

        {settings && (
          <div className="space-y-6">
            <RpcSettings rpc={settings.rpc} onSaved={onSaved} />
            <JupiterSettings jupiter={settings.jupiter} onSaved={onSaved} />
            <WalletSettings wallet={settings.wallet} onSaved={onSaved} />
            <NotificationSettings notifications={settings.notifications} onSaved={onSaved} />
          </div>
        )}
      </div>
    </div>
  );
}
