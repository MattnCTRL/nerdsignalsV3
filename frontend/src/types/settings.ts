/**
 * Settings types — mirror of the backend's masked settings view. Secrets are
 * NEVER present in the clear; only masked strings (`••••abcd`) and
 * `*Configured` booleans cross the wire.
 */

export interface MaskedSettings {
  rpc: {
    primaryEndpointMasked: string;
    primaryHost: string | null;
    heliusKeyMasked: string | null;
    heliusKeyConfigured: boolean;
    fallbackEndpoints: string[];
    commitment: string;
  };
  jupiter: {
    apiUrl: string;
    apiKeyMasked: string | null;
    apiKeyConfigured: boolean;
    usingProHost: boolean;
  };
  wallet: {
    keypairPath: string;
    publicKey: string | null;
    keypairPresent: boolean;
  };
  notifications: {
    discordEnabled: boolean;
    discordWebhookMasked: string | null;
    discordWebhookConfigured: boolean;
  };
  settingsVersion: number;
}

export interface ProbeResult {
  ok: boolean;
  message: string;
  detail?: Record<string, unknown>;
}

/** Shape returned by every settings mutation (validateStatus lets 4xx bodies through). */
export interface SettingsMutationResponse {
  success: boolean;
  data?: MaskedSettings;
  version?: number;
  engineReloaded?: boolean;
  /** Present when the engine was not live / failed to reload — informational. */
  error?: string;
  /** Present on a 400 when a live probe rejected the credential. */
  probe?: ProbeResult;
  publicKey?: string | null;
}

export type SettingsTestSection = 'rpc' | 'jupiter' | 'wallet';
