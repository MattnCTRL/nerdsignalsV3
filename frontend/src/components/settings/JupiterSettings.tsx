/**
 * Jupiter settings. A key switches the swap/price client to the pro host; with
 * no key it uses the free lite host. Saves are probed with a live SOL→USDC
 * quote against the exact host+auth that will be used.
 */

import { useState } from 'react';
import { ConfigCard, ConfigButton } from '@/components/config/ConfigUI';
import { infraSettingsAPI } from '@/api/endpoints';
import type { MaskedSettings, ProbeResult, SettingsMutationResponse } from '@/types/settings';
import { CurrentValue, ProbeLine, SaveBanner, inputClasses } from './SettingsShared';

export function JupiterSettings({
  jupiter,
  onSaved,
}: {
  jupiter: MaskedSettings['jupiter'];
  onSaved: () => void;
}) {
  const [apiKey, setApiKey] = useState('');
  const [apiUrl, setApiUrl] = useState(jupiter.apiUrl);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [clearKey, setClearKey] = useState(false);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState<'idle' | 'testing' | 'saving'>('idle');
  const [testResult, setTestResult] = useState<ProbeResult | null>(null);
  const [saveResult, setSaveResult] = useState<SettingsMutationResponse | null>(null);

  const keyValue = () => (clearKey ? '' : apiKey.trim() || undefined);
  const urlValue = () => (showAdvanced && apiUrl.trim() && apiUrl.trim() !== jupiter.apiUrl ? apiUrl.trim() : undefined);

  const handleTest = async () => {
    setBusy('testing');
    setSaveResult(null);
    try {
      setTestResult(await infraSettingsAPI.test('jupiter', { apiKey: keyValue(), apiUrl: urlValue() }));
    } finally {
      setBusy('idle');
    }
  };

  const handleSave = async () => {
    setBusy('saving');
    setTestResult(null);
    try {
      const result = await infraSettingsAPI.updateJupiter({ apiKey: keyValue(), apiUrl: urlValue(), force });
      setSaveResult(result);
      if (result.success) {
        setApiKey('');
        setClearKey(false);
        onSaved();
      }
    } finally {
      setBusy('idle');
    }
  };

  const disabled = busy !== 'idle';

  return (
    <ConfigCard title="Jupiter" subtitle="Swap routing & quotes — a key unlocks the higher-rate pro host">
      <div className="space-y-4">
        <div className="space-y-2">
          <CurrentValue label="API key" masked={jupiter.apiKeyMasked} configured={jupiter.apiKeyConfigured} />
          <div className="flex items-center justify-between">
            <span className="text-sm text-gray-300">Host</span>
            <span className="text-sm font-mono text-gray-200">{jupiter.usingProHost ? 'pro (api.jup.ag)' : 'lite (free)'}</span>
          </div>
          <CurrentValue label="API URL" masked={jupiter.apiUrl} configured={Boolean(jupiter.apiUrl)} />
        </div>

        <div className="pt-3 border-t border-blue-500/20 space-y-3">
          <div>
            <label className="block text-sm font-semibold text-gray-300 mb-1">Jupiter API key</label>
            <input
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                if (e.target.value) setClearKey(false);
              }}
              placeholder="Paste new key — leave blank to keep current"
              className={inputClasses}
              disabled={disabled || clearKey}
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-gray-400">
            <input
              type="checkbox"
              checked={clearKey}
              onChange={(e) => setClearKey(e.target.checked)}
              className="w-4 h-4 rounded bg-gray-800 border-gray-600 accent-amber-500"
              disabled={disabled}
            />
            Remove key and use the free lite host
          </label>

          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="text-xs text-blue-400 hover:text-blue-300"
          >
            {showAdvanced ? '− Hide advanced' : '+ Advanced (lite-host API URL)'}
          </button>

          {showAdvanced && (
            <div>
              <label className="block text-sm font-semibold text-gray-300 mb-1">Lite-host API URL</label>
              <input
                type="text"
                autoComplete="off"
                value={apiUrl}
                onChange={(e) => setApiUrl(e.target.value)}
                placeholder="https://lite-api.jup.ag/swap/v1"
                className={inputClasses}
                disabled={disabled}
              />
              <p className="text-xs text-gray-400 mt-1">Only used when no key is set; the pro host is fixed.</p>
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
            Save even if the quote test fails (force)
          </label>

          <div className="flex justify-end gap-3">
            <ConfigButton variant="secondary" size="sm" onClick={handleTest} disabled={disabled}>
              {busy === 'testing' ? 'Testing…' : 'Test connection'}
            </ConfigButton>
            <ConfigButton variant="primary" size="sm" onClick={handleSave} disabled={disabled}>
              {busy === 'saving' ? 'Saving…' : 'Save Jupiter'}
            </ConfigButton>
          </div>
        </div>
      </div>
    </ConfigCard>
  );
}
