/**
 * Shared building blocks for the Settings page: the dark input style, a masked
 * "current value" row, live probe result lines, and the save-result banner.
 * These reuse the Configuration page's dark primitives so the two pages match.
 */

import clsx from 'clsx';
import { ConfigBadge } from '@/components/config/ConfigUI';
import type { ProbeResult, SettingsMutationResponse } from '@/types/settings';

export const inputClasses =
  'w-full px-3 py-2 bg-gray-800/60 border border-blue-500/30 rounded-lg text-sm font-mono text-gray-200 placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500/50 focus:border-blue-500 disabled:opacity-50 disabled:cursor-not-allowed';

/** A labeled row showing the current (masked) value + a SET / NOT SET badge. */
export function CurrentValue({
  label,
  masked,
  configured,
  mono = true,
}: {
  label: string;
  masked: string | null | undefined;
  configured: boolean;
  mono?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm text-gray-300">{label}</span>
      <div className="flex items-center gap-2 min-w-0">
        <span
          className={clsx(
            'text-sm text-gray-200 truncate',
            mono && 'font-mono'
          )}
          title={masked ?? undefined}
        >
          {masked ?? '—'}
        </span>
        {configured ? (
          <ConfigBadge variant="success">SET</ConfigBadge>
        ) : (
          <ConfigBadge variant="warning">NOT SET</ConfigBadge>
        )}
      </div>
    </div>
  );
}

/** Renders a live probe (test-connection) result inline. */
export function ProbeLine({ result }: { result: ProbeResult | null }) {
  if (!result) return null;
  return (
    <div
      className={clsx(
        'flex items-start gap-2 text-xs rounded-lg px-3 py-2 border',
        result.ok
          ? 'bg-green-500/10 border-green-500/30 text-green-300'
          : 'bg-red-500/10 border-red-500/30 text-red-300'
      )}
    >
      <span className="font-bold">{result.ok ? '✓' : '✕'}</span>
      <span className="font-mono break-words">{result.message}</span>
    </div>
  );
}

/**
 * Result of a save: green with the new version + how far it has propagated, or
 * red with the rejected-probe / error message. Honest about propagation — the
 * engine reloads synchronously; other services converge on their next loop.
 */
export function SaveBanner({ result }: { result: SettingsMutationResponse | null }) {
  if (!result) return null;

  if (!result.success) {
    const message = result.probe?.message || result.error || 'Save failed';
    return (
      <div className="p-3 bg-red-500/10 border border-red-500/30 rounded-lg text-red-300 text-sm">
        <span className="font-bold">Not saved: </span>
        {message}
      </div>
    );
  }

  const engineNote = result.engineReloaded
    ? 'Trading engine reloaded now; other services pick it up within ~60s.'
    : result.error
      ? `Saved, but the engine did not reload: ${result.error}`
      : 'Other services pick it up within ~60s.';

  return (
    <div className="p-3 bg-green-500/10 border border-green-500/30 rounded-lg text-green-300 text-sm">
      <span className="font-bold">Saved</span>
      {typeof result.version === 'number' ? ` (settings v${result.version}). ` : '. '}
      {engineNote}
    </div>
  );
}
