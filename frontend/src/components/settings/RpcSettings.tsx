/**
 * RPC / Helius settings. The common path is pasting a Helius API key (swapped
 * into the existing endpoint URL); an "Advanced" toggle exposes the full
 * endpoint URL and fallbacks for any RPC provider. Every save is probed live
 * (getVersion + getSlot) before it is persisted, unless Force is checked.
 */

import { useState } from 'react';
import { ConfigCard, ConfigButton } from '@/components/config/ConfigUI';
import { infraSettingsAPI } from '@/api/endpoints';
import type { MaskedSettings, ProbeResult, SettingsMutationResponse } from '@/types/settings';
import { CurrentValue, ProbeLine, SaveBanner, inputClasses } from './SettingsShared';

type Commitment = 'processed' | 'confirmed' | 'finalized';

export function RpcSettings({ rpc, onSaved }: { rpc: MaskedSettings['rpc']; onSaved: () => void }) {
  const [heliusKey, setHeliusKey] = useState('');
  const [primaryEndpoint, setPrimaryEndpoint] = useState('');
  const [commitment, setCommitment] = useState<Commitment>((rpc.commitment as Commitment) || 'confirmed');
  // Starts empty — current fallbacks are shown masked (read-only) below; typing
  // here replaces them. This avoids sending masked bullets back on save.
  const [fallbacksText, setFallbacksText] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState<'idle' | 'testing' | 'saving'>('idle');
  const [testResult, setTestResult] = useState<ProbeResult | null>(null);
  const [saveResult, setSaveResult] = useState<SettingsMutationResponse | null>(null);

  const candidate = () => ({
    heliusApiKey: heliusKey.trim() || undefined,
    primaryEndpoint: showAdvanced && primaryEndpoint.trim() ? primaryEndpoint.trim() : undefined,
  });

  const parsedFallbacks = () =>
    fallbacksText
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean);

  const handleTest = async () => {
    setBusy('testing');
    setSaveResult(null);
    try {
      setTestResult(await infraSettingsAPI.test('rpc', candidate()));
    } finally {
      setBusy('idle');
    }
  };

  const handleSave = async () => {
    setBusy('saving');
    setTestResult(null);
    try {
      const result = await infraSettingsAPI.updateRpc({
        ...candidate(),
        commitment,
        // Only replace fallbacks when the user actually entered some; blank
        // leaves the stored list untouched.
        fallbackEndpoints: fallbacksText.trim() ? parsedFallbacks() : undefined,
        force,
      });
      setSaveResult(result);
      if (result.success) {
        setHeliusKey('');
        setPrimaryEndpoint('');
        onSaved();
      }
    } finally {
      setBusy('idle');
    }
  };

  const disabled = busy !== 'idle';

  return (
    <ConfigCard title="RPC / Helius" subtitle="Solana JSON-RPC endpoint used for balances, swaps, and confirmations">
      <div className="space-y-4">
        <div className="space-y-2">
          <CurrentValue label="Endpoint" masked={rpc.primaryEndpointMasked} configured={Boolean(rpc.primaryHost)} />
          <CurrentValue label="Helius key" masked={rpc.heliusKeyMasked} configured={rpc.heliusKeyConfigured} />
          <div className="flex items-center justify-between">
            <span className="text-sm text-gray-300">Commitment</span>
            <span className="text-sm font-mono text-gray-200">{rpc.commitment}</span>
          </div>
        </div>

        <div className="pt-3 border-t border-blue-500/20 space-y-3">
          <div>
            <label className="block text-sm font-semibold text-gray-300 mb-1">Helius API key</label>
            <input
              type="password"
              autoComplete="off"
              value={heliusKey}
              onChange={(e) => setHeliusKey(e.target.value)}
              placeholder="Paste new key — leave blank to keep current"
              className={inputClasses}
              disabled={disabled}
            />
            <p className="text-xs text-gray-400 mt-1">Swapped into the current endpoint URL's api-key parameter.</p>
          </div>

          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="text-xs text-blue-400 hover:text-blue-300"
          >
            {showAdvanced ? '− Hide advanced' : '+ Advanced (full endpoint URL, fallbacks, commitment)'}
          </button>

          {showAdvanced && (
            <div className="space-y-3">
              <div>
                <label className="block text-sm font-semibold text-gray-300 mb-1">Full primary endpoint URL</label>
                <input
                  type="text"
                  autoComplete="off"
                  value={primaryEndpoint}
                  onChange={(e) => setPrimaryEndpoint(e.target.value)}
                  placeholder="https://…  (overrides the Helius key field)"
                  className={inputClasses}
                  disabled={disabled}
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-300 mb-1">Fallback endpoints</label>
                {rpc.fallbackEndpoints.length > 0 && (
                  <ul className="mb-1.5 space-y-0.5">
                    {rpc.fallbackEndpoints.map((ep, i) => (
                      <li key={i} className="text-xs font-mono text-gray-400 truncate" title={ep}>
                        {ep}
                      </li>
                    ))}
                  </ul>
                )}
                <textarea
                  rows={2}
                  value={fallbacksText}
                  onChange={(e) => setFallbacksText(e.target.value)}
                  placeholder="One URL per line — leave blank to keep current"
                  className={inputClasses}
                  disabled={disabled}
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-300 mb-1">Commitment</label>
                <select
                  value={commitment}
                  onChange={(e) => setCommitment(e.target.value as Commitment)}
                  className={inputClasses}
                  disabled={disabled}
                >
                  <option value="processed">processed</option>
                  <option value="confirmed">confirmed</option>
                  <option value="finalized">finalized</option>
                </select>
              </div>
            </div>
          )}

          <ProbeLine result={testResult} />
          <SaveBanner result={saveResult} />

          <label className="flex items-center gap-2 text-xs text-gray-400">
            <input
              type="checkbox"
              checked={force}
              onChange={(e) => setForce(e.target.checked)}
              className="w-4 h-4 rounded bg-gray-800 border-gray-600 accent-amber-500"
              disabled={disabled}
            />
            Save even if the connection test fails (force)
          </label>

          <div className="flex justify-end gap-3">
            <ConfigButton variant="secondary" size="sm" onClick={handleTest} disabled={disabled}>
              {busy === 'testing' ? 'Testing…' : 'Test connection'}
            </ConfigButton>
            <ConfigButton variant="primary" size="sm" onClick={handleSave} disabled={disabled}>
              {busy === 'saving' ? 'Saving…' : 'Save RPC'}
            </ConfigButton>
          </div>
        </div>
      </div>
    </ConfigCard>
  );
}
