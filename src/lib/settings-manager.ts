/**
 * Settings Manager
 *
 * Reads and persists the infrastructure credentials that used to require a
 * hand-edit of config.json / .env / secrets and a full restart:
 *   - RPC / Helius endpoint (config.json: rpc.primary_endpoint, fallbacks)
 *   - Jupiter API URL + key   (config.json: jupiter.api_url, .env: JUPITER_API_KEY)
 *   - Wallet keypair + pubkey  (config.json: wallet.*, secrets/wallet.json)
 *   - Discord webhook          (config.json: notifications.discord, .env mirror)
 *
 * Reads are MASKED — secrets never leave this process in the clear. Writes are
 * atomic (temp + rename), take a timestamped backup of config.json, re-validate
 * the whole config against the Zod schema, and bump the shared settings_version
 * so every service reloads its connections on its next loop.
 *
 * All target files (.env, secrets/, config/config.json) are gitignored, so real
 * credentials stay local.
 */

import {
  readFileSync,
  writeFileSync,
  renameSync,
  openSync,
  closeSync,
  fsyncSync,
  existsSync,
  chmodSync,
} from 'fs';
import { resolve, dirname } from 'path';
import { config as parseDotenv } from 'dotenv';
import { Keypair } from '@solana/web3.js';
import { ConfigSchema, type Config } from '../types/config.js';
import { reloadConfig } from './config-loader.js';
import { bumpSettingsVersion, readSettingsVersionFromDisk } from './state-manager.js';
import { getLogger } from './logger.js';

const logger = getLogger('settings-manager');

const HELIUS_PRO_HOST = 'mainnet.helius-rpc.com';

function configPath(): string {
  return resolve(process.cwd(), 'config/config.json');
}
function envPath(): string {
  return resolve(process.cwd(), '.env');
}

// ============================================================================
// Masking
// ============================================================================

/** `••••abcd` — last `visible` chars, or a bare mask for very short secrets. */
function maskTail(secret: string | null | undefined, visible = 4): string | null {
  if (!secret) return null;
  const s = secret.trim();
  if (!s) return null;
  if (s.length <= visible) return '••••';
  return '••••' + s.slice(-visible);
}

/** Pull the api-key query value out of an RPC URL (Helius embeds it there). */
export function extractApiKeyFromUrl(url: string): string | null {
  try {
    const u = new URL(url);
    return u.searchParams.get('api-key') || u.searchParams.get('api_key') || null;
  } catch {
    return null;
  }
}

/**
 * Host + path with the api-key value masked, so the endpoint is recognizable
 * but the key is hidden. Replaces the raw key substring directly (rather than
 * round-tripping through URL().toString(), which would percent-encode the mask
 * bullets into unreadable %E2%80%A2 sequences).
 */
export function maskEndpoint(url: string): string {
  const key = extractApiKeyFromUrl(url);
  if (!key) return url;
  const masked = maskTail(key) ?? '••••';
  return url.split(key).join(masked);
}

// ============================================================================
// Masked read
// ============================================================================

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

/** Read the current config fresh from disk (bypassing the loader cache). */
export function readConfigFromDisk(): Config {
  const raw = readFileSync(configPath(), 'utf-8')
    .replace(/^\uFEFF/, '')
    .replace(/\u0000/g, '');
  const parsed = ConfigSchema.parse(JSON.parse(raw));
  return parsed;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

export function getMaskedSettings(): MaskedSettings {
  const cfg = readConfigFromDisk();
  const heliusKey = extractApiKeyFromUrl(cfg.rpc.primary_endpoint);
  const jupiterKey = process.env.JUPITER_API_KEY?.trim() || null;
  const discordWebhook =
    cfg.notifications.discord.webhook_url || process.env.DISCORD_WEBHOOK_URL || null;

  return {
    rpc: {
      primaryEndpointMasked: maskEndpoint(cfg.rpc.primary_endpoint),
      primaryHost: hostOf(cfg.rpc.primary_endpoint),
      heliusKeyMasked: maskTail(heliusKey),
      heliusKeyConfigured: Boolean(heliusKey && !heliusKey.startsWith('YOUR_')),
      // Fallback endpoints can themselves embed an api-key (e.g. a second
      // Helius URL) — mask each one so no secret leaves the server in the clear.
      fallbackEndpoints: cfg.rpc.fallback_endpoints.map(maskEndpoint),
      commitment: cfg.rpc.commitment,
    },
    jupiter: {
      apiUrl: cfg.jupiter.api_url,
      apiKeyMasked: maskTail(jupiterKey),
      apiKeyConfigured: Boolean(jupiterKey && !jupiterKey.startsWith('YOUR_')),
      usingProHost: Boolean(jupiterKey && !jupiterKey.startsWith('YOUR_')),
    },
    wallet: {
      keypairPath: cfg.wallet.keypair_path,
      publicKey: readWalletPublicKey(cfg),
      keypairPresent: walletKeypairPresent(cfg.wallet.keypair_path),
    },
    notifications: {
      discordEnabled: cfg.notifications.discord.enabled,
      discordWebhookMasked: maskTail(discordWebhook, 6),
      discordWebhookConfigured: Boolean(discordWebhook),
    },
    // settings_version lives in state.json (the cross-process channel), not
    // config.json — surfaced here so the UI shows which version is live.
    settingsVersion: (() => {
      try {
        return readSettingsVersionFromDisk();
      } catch {
        return 0;
      }
    })(),
  };
}

// ============================================================================
// Wallet helpers
// ============================================================================

function walletKeypairPresent(keypairPath: string): boolean {
  try {
    const full = resolve(process.cwd(), keypairPath);
    if (!existsSync(full)) return false;
    const raw = JSON.parse(readFileSync(full, 'utf-8'));
    const arr = Array.isArray(raw) ? raw : Array.isArray(raw?.secretKey) ? raw.secretKey : null;
    return Array.isArray(arr) && arr.length === 64;
  } catch {
    return false;
  }
}

/**
 * Public key to display: the stored config.wallet.public_key if present,
 * otherwise derived from the keypair file. Never touches the secret beyond
 * deriving the (public) address.
 */
function readWalletPublicKey(cfg: Config): string | null {
  if (cfg.wallet.public_key) return cfg.wallet.public_key;
  try {
    const full = resolve(process.cwd(), cfg.wallet.keypair_path);
    if (!existsSync(full)) return null;
    const raw = JSON.parse(readFileSync(full, 'utf-8'));
    const arr = Array.isArray(raw) ? raw : raw?.secretKey;
    if (!Array.isArray(arr) || arr.length !== 64) return null;
    return Keypair.fromSecretKey(Uint8Array.from(arr)).publicKey.toBase58();
  } catch {
    return null;
  }
}

// ============================================================================
// Atomic file writers
// ============================================================================

function atomicWrite(targetPath: string, contents: string, mode?: number): void {
  const tempPath = `${targetPath}.tmp.${process.pid}`;
  const fd = openSync(tempPath, 'w', mode ?? 0o644);
  try {
    writeFileSync(fd, contents, 'utf-8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  if (mode !== undefined) {
    try {
      chmodSync(tempPath, mode);
    } catch (err) {
      logger.warn({ err, targetPath }, 'Failed to set file mode');
    }
  }
  renameSync(tempPath, targetPath);
}

/**
 * Persist a full config object: back up the current file, validate the new
 * object against the schema, atomically write it, then refresh the loader
 * cache. Throws (leaving the original file intact) if validation fails.
 */
function writeConfig(updated: Config): void {
  const validated = ConfigSchema.parse(updated);
  const path = configPath();

  if (existsSync(path)) {
    const backupPath = resolve(process.cwd(), `config/config.backup.${Date.now()}.json`);
    try {
      atomicWrite(backupPath, readFileSync(path, 'utf-8'));
    } catch (err) {
      logger.warn({ err }, 'Failed to write config backup; proceeding with write');
    }
  }

  atomicWrite(path, JSON.stringify(validated, null, 2));
  reloadConfig();
}

/**
 * Pure transform behind upsertEnvVar: given the current .env text, return the
 * text with KEY upserted (value !== null) or removed (value === null), keeping
 * every other line, comment, and the original ordering. Extracted so it can be
 * unit-tested without touching the filesystem.
 */
export function applyEnvUpsert(existing: string, key: string, value: string | null): string {
  const lines = existing.length ? existing.split('\n') : [];
  const matcher = new RegExp(`^\\s*(export\\s+)?${key}\\s*=`);
  let found = false;

  const nextLines = lines.filter((line) => {
    if (matcher.test(line)) {
      found = true;
      return value !== null; // drop the line when removing
    }
    return true;
  });

  if (value !== null) {
    const rendered = `${key}=${value}`;
    if (found) {
      const idx = nextLines.findIndex((line) => matcher.test(line));
      if (idx >= 0) nextLines[idx] = rendered;
    } else {
      if (nextLines.length && nextLines[nextLines.length - 1] !== '') nextLines.push('');
      nextLines.push(rendered);
    }
  }

  return nextLines.join('\n');
}

/**
 * Upsert (value !== null) or remove (value === null) a single KEY in .env,
 * preserving all other lines, comments, and ordering. Also mutates
 * process.env in THIS process so the change is immediately live here.
 */
export function upsertEnvVar(key: string, value: string | null): void {
  const path = envPath();
  const existing = existsSync(path) ? readFileSync(path, 'utf-8') : '';
  atomicWrite(path, applyEnvUpsert(existing, key, value));

  if (value === null) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
}

/** Re-parse .env from disk into process.env (override). Used by service reload hooks. */
export function reloadEnvFromDisk(): void {
  const path = envPath();
  if (!existsSync(path)) return;
  parseDotenv({ path, override: true });
}

// ============================================================================
// Section writers  (each returns the new masked view)
// ============================================================================

export interface RpcUpdate {
  primaryEndpoint?: string;
  heliusApiKey?: string;
  fallbackEndpoints?: string[];
  commitment?: 'processed' | 'confirmed' | 'finalized';
}

/**
 * Build the endpoint that WOULD be saved from an RpcUpdate, without persisting.
 * The route probes this before committing.
 */
export function resolveRpcEndpoint(update: RpcUpdate): string {
  const current = readConfigFromDisk();
  if (update.primaryEndpoint) return update.primaryEndpoint.trim();
  if (update.heliusApiKey) {
    // Swap the api-key into the existing Helius URL (or build a fresh one).
    let base = current.rpc.primary_endpoint;
    try {
      const u = new URL(base);
      u.searchParams.set('api-key', update.heliusApiKey.trim());
      return u.toString();
    } catch {
      return `https://${HELIUS_PRO_HOST}/?api-key=${encodeURIComponent(update.heliusApiKey.trim())}`;
    }
  }
  return current.rpc.primary_endpoint;
}

/** Guard against a masked display value being saved back verbatim (••••…). */
function assertUnmasked(value: string | undefined): void {
  if (value && value.includes('•')) {
    throw new Error('Refusing to save a masked value — re-enter the full endpoint URL');
  }
}

export function updateRpcSettings(update: RpcUpdate): { version: number; settings: MaskedSettings } {
  assertUnmasked(update.primaryEndpoint);
  update.fallbackEndpoints?.forEach(assertUnmasked);

  const current = readConfigFromDisk();
  const primary = resolveRpcEndpoint(update);
  const updated: Config = {
    ...current,
    rpc: {
      ...current.rpc,
      primary_endpoint: primary,
      fallback_endpoints: update.fallbackEndpoints ?? current.rpc.fallback_endpoints,
      commitment: update.commitment ?? current.rpc.commitment,
    },
  };
  writeConfig(updated);
  const version = bumpSettingsVersion();
  logger.info({ host: hostOf(primary), version }, 'RPC settings updated');
  return { version, settings: getMaskedSettings() };
}

export interface JupiterUpdate {
  apiUrl?: string;
  /** '' clears the key (revert to lite host); undefined leaves it unchanged. */
  apiKey?: string;
}

export function updateJupiterSettings(update: JupiterUpdate): {
  version: number;
  settings: MaskedSettings;
} {
  const current = readConfigFromDisk();

  if (update.apiUrl !== undefined) {
    const updated: Config = {
      ...current,
      jupiter: { ...current.jupiter, api_url: update.apiUrl.trim() },
    };
    writeConfig(updated);
  }

  if (update.apiKey !== undefined) {
    const trimmed = update.apiKey.trim();
    upsertEnvVar('JUPITER_API_KEY', trimmed === '' ? null : trimmed);
  }

  const version = bumpSettingsVersion();
  logger.info(
    { apiUrlChanged: update.apiUrl !== undefined, keyChanged: update.apiKey !== undefined, version },
    'Jupiter settings updated'
  );
  return { version, settings: getMaskedSettings() };
}

export interface WalletUpdate {
  keypairPath?: string;
  /** Raw keypair secret (64-byte array) parsed by the route; written to the target path at 0600. */
  keypairSecret?: number[];
  /** Public key derived by the route from keypairSecret (or set explicitly). */
  publicKey?: string;
}

export function updateWalletSettings(update: WalletUpdate): {
  version: number;
  settings: MaskedSettings;
} {
  const current = readConfigFromDisk();
  const targetPath = (update.keypairPath ?? current.wallet.keypair_path).trim();

  // Write the secret first so the config never points at a missing/old key.
  if (update.keypairSecret) {
    const full = resolve(process.cwd(), targetPath);
    const dir = dirname(full);
    if (!existsSync(dir)) {
      throw new Error(`Keypair directory does not exist: ${dir}`);
    }
    atomicWrite(full, JSON.stringify(update.keypairSecret), 0o600);
    logger.info({ path: targetPath }, 'Wallet keypair written (0600)');
  }

  const updated: Config = {
    ...current,
    wallet: {
      keypair_path: targetPath,
      public_key: update.publicKey ?? current.wallet.public_key,
    },
  };
  writeConfig(updated);

  // Keep the display-only WALLET_PUBLIC_KEY env in sync for /api/wallet/info.
  if (update.publicKey) {
    upsertEnvVar('WALLET_PUBLIC_KEY', update.publicKey);
  }

  const version = bumpSettingsVersion();
  logger.info({ path: targetPath, version }, 'Wallet settings updated');
  return { version, settings: getMaskedSettings() };
}

export interface NotificationUpdate {
  discordEnabled?: boolean;
  /** '' clears the webhook; undefined leaves it unchanged. */
  discordWebhookUrl?: string;
}

export function updateNotificationSettings(update: NotificationUpdate): {
  version: number;
  settings: MaskedSettings;
} {
  const current = readConfigFromDisk();
  const webhook =
    update.discordWebhookUrl === undefined
      ? current.notifications.discord.webhook_url
      : update.discordWebhookUrl.trim() === ''
        ? null
        : update.discordWebhookUrl.trim();

  const updated: Config = {
    ...current,
    notifications: {
      ...current.notifications,
      discord: {
        ...current.notifications.discord,
        enabled: update.discordEnabled ?? current.notifications.discord.enabled,
        webhook_url: webhook,
      },
    },
  };
  writeConfig(updated);

  // Mirror into .env for scripts/monitor.ts, which reads DISCORD_WEBHOOK_URL.
  if (update.discordWebhookUrl !== undefined) {
    upsertEnvVar('DISCORD_WEBHOOK_URL', webhook);
  }

  const version = bumpSettingsVersion();
  logger.info({ version }, 'Notification settings updated');
  return { version, settings: getMaskedSettings() };
}
