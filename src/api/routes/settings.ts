/**
 * Settings Routes
 *
 * The operator-facing surface for infrastructure credentials: RPC/Helius,
 * Jupiter, wallet, and Discord notifications. Distinct from /api/config (which
 * covers trading/algorithm knobs) because these are secrets that, if wrong,
 * take the engine offline — so every write is probed live BEFORE it is
 * persisted, and after persisting it is pushed into the running engine
 * immediately (the engine rebuilds its Solana/Jupiter/wallet clients in place).
 * Other services pick the change up on their next loop via settings_version.
 *
 * GET returns only MASKED values; secrets never leave the server in the clear.
 */

import { Router, type Request, type Response } from 'express';
import { getLogger } from '../../lib/logger.js';
import {
  getMaskedSettings,
  resolveRpcEndpoint,
  updateRpcSettings,
  updateJupiterSettings,
  updateWalletSettings,
  updateNotificationSettings,
  readConfigFromDisk,
  type RpcUpdate,
  type JupiterUpdate,
  type NotificationUpdate,
} from '../../lib/settings-manager.js';
import {
  probeRpcEndpoint,
  probeJupiter,
  parseKeypair,
} from '../../lib/settings-probes.js';

const logger = getLogger('api:settings');

// Registered by the API server so credential changes hot-rebuild the running
// engine's connections instead of waiting for a restart (mirrors the
// registration pattern in routes/config.ts and routes/control.ts).
let engineInstance: { reloadConnections: () => void } | null = null;

export function setSettingsTradingServiceInstance(instance: { reloadConnections: () => void }): void {
  engineInstance = instance;
  logger.info('Trading service instance registered with settings router');
}

/**
 * Push freshly-saved settings into the running engine. Returns whether the
 * engine was live and reloaded, so the response can report it honestly.
 */
function applyToEngine(): { engineReloaded: boolean; error?: string } {
  if (!engineInstance) {
    return { engineReloaded: false, error: 'engine not registered (change applies on restart)' };
  }
  try {
    engineInstance.reloadConnections();
    return { engineReloaded: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.error({ err }, 'Engine failed to reload connections after settings change');
    return { engineReloaded: false, error: message };
  }
}

function ok(res: Response, body: Record<string, unknown>): void {
  res.json({ success: true, ...body, timestamp: Date.now() });
}
function fail(res: Response, status: number, error: string, extra?: Record<string, unknown>): void {
  res.status(status).json({ success: false, error, ...extra, timestamp: Date.now() });
}

export function createSettingsRouter(): Router {
  const router = Router();

  /** GET /api/settings — masked snapshot of all infrastructure settings. */
  router.get('/', (_req: Request, res: Response) => {
    try {
      ok(res, { data: getMaskedSettings() });
    } catch (error) {
      logger.error({ error }, 'Failed to read settings');
      fail(res, 500, error instanceof Error ? error.message : 'Failed to read settings');
    }
  });

  /**
   * POST /api/settings/test — dry-run a credential without saving it.
   * body: { section: 'rpc'|'jupiter'|'wallet', ...candidate }
   */
  router.post('/test', async (req: Request, res: Response) => {
    const section = req.body?.section;
    try {
      if (section === 'rpc') {
        const endpoint = resolveRpcEndpoint({
          primaryEndpoint: req.body.primaryEndpoint,
          heliusApiKey: req.body.heliusApiKey,
        });
        const result = await probeRpcEndpoint(endpoint);
        ok(res, { section, result });
        return;
      }
      if (section === 'jupiter') {
        const cfg = readConfigFromDisk();
        const apiUrl = req.body.apiUrl ?? cfg.jupiter.api_url;
        const apiKey =
          req.body.apiKey !== undefined ? req.body.apiKey : process.env.JUPITER_API_KEY;
        const result = await probeJupiter(apiUrl, apiKey);
        ok(res, { section, result });
        return;
      }
      if (section === 'wallet') {
        if (typeof req.body.keypairJson !== 'string') {
          fail(res, 400, 'Provide keypairJson to test a wallet');
          return;
        }
        const parsed = parseKeypair(req.body.keypairJson);
        if (!parsed.ok) {
          ok(res, { section, result: { ok: false, message: parsed.message } });
          return;
        }
        ok(res, {
          section,
          result: { ok: true, message: `Valid keypair — ${parsed.publicKey}`, detail: { publicKey: parsed.publicKey } },
        });
        return;
      }
      fail(res, 400, "section must be one of 'rpc', 'jupiter', 'wallet'");
    } catch (error) {
      logger.error({ error, section }, 'Settings test failed');
      fail(res, 500, error instanceof Error ? error.message : 'Test failed');
    }
  });

  /**
   * PUT /api/settings/rpc — { primaryEndpoint?, heliusApiKey?, fallbackEndpoints?, commitment?, force? }
   * Probed live before persisting unless force:true.
   */
  router.put('/rpc', async (req: Request, res: Response) => {
    try {
      const update: RpcUpdate = {
        primaryEndpoint: req.body.primaryEndpoint,
        heliusApiKey: req.body.heliusApiKey,
        fallbackEndpoints: Array.isArray(req.body.fallbackEndpoints)
          ? req.body.fallbackEndpoints
          : undefined,
        commitment: req.body.commitment,
      };

      if (!req.body.force) {
        const endpoint = resolveRpcEndpoint(update);
        const probe = await probeRpcEndpoint(endpoint);
        if (!probe.ok) {
          fail(res, 400, `RPC endpoint rejected: ${probe.message}`, { probe });
          return;
        }
      }

      const { version, settings } = updateRpcSettings(update);
      const applied = applyToEngine();
      ok(res, { data: settings, version, ...applied });
    } catch (error) {
      logger.error({ error }, 'Failed to update RPC settings');
      fail(res, 500, error instanceof Error ? error.message : 'Failed to update RPC settings');
    }
  });

  /**
   * PUT /api/settings/jupiter — { apiUrl?, apiKey?, force? }
   * apiKey === '' clears the key (revert to lite host).
   */
  router.put('/jupiter', async (req: Request, res: Response) => {
    try {
      const update: JupiterUpdate = {
        apiUrl: req.body.apiUrl,
        apiKey: req.body.apiKey,
      };

      if (!req.body.force) {
        const cfg = readConfigFromDisk();
        const apiUrl = update.apiUrl ?? cfg.jupiter.api_url;
        const apiKey = update.apiKey !== undefined ? update.apiKey : process.env.JUPITER_API_KEY;
        const probe = await probeJupiter(apiUrl, apiKey);
        if (!probe.ok) {
          fail(res, 400, `Jupiter rejected: ${probe.message}`, { probe });
          return;
        }
      }

      const { version, settings } = updateJupiterSettings(update);
      const applied = applyToEngine();
      ok(res, { data: settings, version, ...applied });
    } catch (error) {
      logger.error({ error }, 'Failed to update Jupiter settings');
      fail(res, 500, error instanceof Error ? error.message : 'Failed to update Jupiter settings');
    }
  });

  /**
   * PUT /api/settings/wallet — { keypairPath?, keypairJson?, force? }
   * A pasted keypair is parsed and validated (never persisted if malformed);
   * the derived public key is stored and returned.
   */
  router.put('/wallet', async (req: Request, res: Response) => {
    try {
      const keypairPath: string | undefined = req.body.keypairPath?.trim() || undefined;
      let keypairSecret: number[] | undefined;
      let publicKey: string | undefined;

      if (typeof req.body.keypairJson === 'string' && req.body.keypairJson.trim()) {
        const parsed = parseKeypair(req.body.keypairJson);
        if (!parsed.ok) {
          fail(res, 400, `Keypair rejected: ${parsed.message}`);
          return;
        }
        keypairSecret = parsed.secret;
        publicKey = parsed.publicKey;
      }

      if (!keypairPath && !keypairSecret) {
        fail(res, 400, 'Provide keypairPath and/or keypairJson');
        return;
      }

      const { version, settings } = updateWalletSettings({ keypairPath, keypairSecret, publicKey });
      const applied = applyToEngine();
      ok(res, { data: settings, version, publicKey: settings.wallet.publicKey, ...applied });
    } catch (error) {
      logger.error({ error }, 'Failed to update wallet settings');
      fail(res, 500, error instanceof Error ? error.message : 'Failed to update wallet settings');
    }
  });

  /** PUT /api/settings/notifications — { discordEnabled?, discordWebhookUrl? } */
  router.put('/notifications', (req: Request, res: Response) => {
    try {
      const update: NotificationUpdate = {
        discordEnabled: typeof req.body.discordEnabled === 'boolean' ? req.body.discordEnabled : undefined,
        discordWebhookUrl: req.body.discordWebhookUrl,
      };
      const { version, settings } = updateNotificationSettings(update);
      // Notifications don't touch the engine's connections, but bumping the
      // version keeps every reader consistent; no engine reload needed.
      ok(res, { data: settings, version, engineReloaded: false });
    } catch (error) {
      logger.error({ error }, 'Failed to update notification settings');
      fail(res, 500, error instanceof Error ? error.message : 'Failed to update notification settings');
    }
  });

  return router;
}
