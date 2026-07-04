/**
 * Wallet settings — single active wallet. You can point at a different keypair
 * file (path only, safest) or paste a new keypair, which is written to
 * secrets/wallet.json at 0600 and never echoed back. The public key is derived
 * and shown so you can confirm which wallet is loaded without exposing the key.
 */

import { useState } from 'react';
import { ConfigCard, ConfigButton, ConfigBadge } from '@/components/config/ConfigUI';
import { infraSettingsAPI } from '@/api/endpoints';
import type { MaskedSettings, ProbeResult, SettingsMutationResponse } from '@/types/settings';
import { CurrentValue, ProbeLine, SaveBanner, inputClasses } from './SettingsShared';

export function WalletSettings({
  wallet,
  onSaved,
}: {
  wallet: MaskedSettings['wallet'];
  onSaved: () => void;
}) {
  const [keypairPath, setKeypairPath] = useState(wallet.keypairPath);
  const [keypairJson, setKeypairJson] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState<'idle' | 'testing' | 'saving'>('idle');
  const [testResult, setTestResult] = useState<ProbeResult | null>(null);
  const [saveResult, setSaveResult] = useState<SettingsMutationResponse | null>(null);

  const pathChanged = keypairPath.trim() && keypairPath.trim() !== wallet.keypairPath;
  const hasPaste = keypairJson.trim().length > 0;

  const handleTest = async () => {
    setBusy('testing');
    setSaveResult(null);
    try {
      setTestResult(await infraSettingsAPI.test('wallet', { keypairJson }));
    } finally {
      setBusy('idle');
    }
  };

  const handleSave = async () => {
    setBusy('saving');
    setTestResult(null);
    try {
      const result = await infraSettingsAPI.updateWallet({
        keypairPath: pathChanged ? keypairPath.trim() : undefined,
        keypairJson: hasPaste ? keypairJson : undefined,
      });
      setSaveResult(result);
      if (result.success) {
        setKeypairJson('');
        setShowPaste(false);
        setAck(false);
        onSaved();
      }
    } finally {
      setBusy('idle');
    }
  };

  const disabled = busy !== 'idle';
  const canSave = !disabled && (pathChanged || hasPaste) && (!hasPaste || ack);

  return (
    <ConfigCard title="Wallet" subtitle="The single keypair the engine signs with">
      <div className="space-y-4">
        <div className="space-y-2">
          <CurrentValue label="Public key" masked={wallet.publicKey} configured={Boolean(wallet.publicKey)} />
          <div className="flex items-center justify-between">
            <span className="text-sm text-gray-300">Keypair file</span>
            <div className="flex items-center gap-2">
              <span className="text-sm font-mono text-gray-200 truncate max-w-[180px]" title={wallet.keypairPath}>
                {wallet.keypairPath}
              </span>
              {wallet.keypairPresent ? (
                <ConfigBadge variant="success">LOADED</ConfigBadge>
              ) : (
                <ConfigBadge variant="danger">MISSING</ConfigBadge>
              )}
            </div>
          </div>
        </div>

        <div className="pt-3 border-t border-blue-500/20 space-y-3">
          <div>
            <label className="block text-sm font-semibold text-gray-300 mb-1">Keypair file path</label>
            <input
              type="text"
              autoComplete="off"
              value={keypairPath}
              onChange={(e) => setKeypairPath(e.target.value)}
              placeholder="./secrets/wallet.json"
              className={inputClasses}
              disabled={disabled}
            />
            <p className="text-xs text-gray-400 mt-1">Which keypair file to load. Point at a file you place yourself.</p>
          </div>

          {!showPaste ? (
            <button
              type="button"
              onClick={() => setShowPaste(true)}
              className="text-xs text-blue-400 hover:text-blue-300"
            >
              + Paste a new keypair instead
            </button>
          ) : (
            <div className="space-y-2">
              <label className="block text-sm font-semibold text-gray-300 mb-1">Paste keypair</label>
              <textarea
                rows={3}
                value={keypairJson}
                onChange={(e) => setKeypairJson(e.target.value)}
                placeholder="[12,34,…]  (64-byte array or { secretKey: [...] })"
                className={inputClasses}
                disabled={disabled}
                spellCheck={false}
              />
              <p className="text-xs text-amber-400/90">
                Writes your private key to <span className="font-mono">{keypairPath || './secrets/wallet.json'}</span> (chmod 0600).
                It is stored locally and never sent back to the browser.
              </p>
              <label className="flex items-start gap-2 text-xs text-gray-300">
                <input
                  type="checkbox"
                  checked={ack}
                  onChange={(e) => setAck(e.target.checked)}
                  className="w-4 h-4 mt-0.5 rounded bg-gray-800 border-gray-600 accent-amber-500"
                  disabled={disabled}
                />
                I understand this overwrites the keypair file with the pasted private key.
              </label>
            </div>
          )}

          <ProbeLine result={testResult} />
          <SaveBanner result={saveResult} />

          <div className="flex justify-end gap-3">
            {hasPaste && (
              <ConfigButton variant="secondary" size="sm" onClick={handleTest} disabled={disabled}>
                {busy === 'testing' ? 'Validating…' : 'Validate keypair'}
              </ConfigButton>
            )}
            <ConfigButton variant="primary" size="sm" onClick={handleSave} disabled={!canSave}>
              {busy === 'saving' ? 'Saving…' : 'Save wallet'}
            </ConfigButton>
          </div>
        </div>
      </div>
    </ConfigCard>
  );
}
