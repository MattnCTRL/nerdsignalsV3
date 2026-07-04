/**
 * Discord notification settings. The webhook is a secret-ish value (masked on
 * read); saving mirrors it into .env for the standalone monitor script.
 */

import { useState } from 'react';
import { ConfigCard, ConfigButton } from '@/components/config/ConfigUI';
import { infraSettingsAPI } from '@/api/endpoints';
import type { MaskedSettings, SettingsMutationResponse } from '@/types/settings';
import { CurrentValue, SaveBanner, inputClasses } from './SettingsShared';

export function NotificationSettings({
  notifications,
  onSaved,
}: {
  notifications: MaskedSettings['notifications'];
  onSaved: () => void;
}) {
  const [enabled, setEnabled] = useState(notifications.discordEnabled);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [clearWebhook, setClearWebhook] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveResult, setSaveResult] = useState<SettingsMutationResponse | null>(null);

  const handleSave = async () => {
    setBusy(true);
    try {
      const discordWebhookUrl = clearWebhook ? '' : webhookUrl.trim() || undefined;
      const result = await infraSettingsAPI.updateNotifications({
        discordEnabled: enabled,
        discordWebhookUrl,
      });
      setSaveResult(result);
      if (result.success) {
        setWebhookUrl('');
        setClearWebhook(false);
        onSaved();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfigCard title="Notifications" subtitle="Discord webhook for trade & error alerts">
      <div className="space-y-4">
        <div className="space-y-2">
          <CurrentValue
            label="Webhook"
            masked={notifications.discordWebhookMasked}
            configured={notifications.discordWebhookConfigured}
          />
        </div>

        <div className="pt-3 border-t border-blue-500/20 space-y-3">
          <label className="flex items-center gap-3 text-sm font-semibold text-gray-300">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="w-4 h-4 rounded bg-gray-800 border-gray-600 accent-blue-500"
              disabled={busy}
            />
            Discord notifications enabled
          </label>

          <div>
            <label className="block text-sm font-semibold text-gray-300 mb-1">Webhook URL</label>
            <input
              type="password"
              autoComplete="off"
              value={webhookUrl}
              onChange={(e) => {
                setWebhookUrl(e.target.value);
                if (e.target.value) setClearWebhook(false);
              }}
              placeholder="https://discord.com/api/webhooks/… — leave blank to keep"
              className={inputClasses}
              disabled={busy || clearWebhook}
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-gray-400">
            <input
              type="checkbox"
              checked={clearWebhook}
              onChange={(e) => setClearWebhook(e.target.checked)}
              className="w-4 h-4 rounded bg-gray-800 border-gray-600 accent-amber-500"
              disabled={busy}
            />
            Remove the saved webhook
          </label>

          <SaveBanner result={saveResult} />

          <div className="flex justify-end">
            <ConfigButton variant="primary" size="sm" onClick={handleSave} disabled={busy}>
              {busy ? 'Saving…' : 'Save notifications'}
            </ConfigButton>
          </div>
        </div>
      </div>
    </ConfigCard>
  );
}
