/**
 * Settings Reload Watcher
 *
 * A tiny cross-process reload primitive. The Settings API (in api-server)
 * bumps state.json's settings_version whenever infrastructure credentials
 * change. Every other long-running service constructs one of these and calls
 * check() at the top of its loop; when the version advances, the watcher
 * re-reads .env and config.json and invokes the service's rebuild callback so
 * it reconnects with the new credentials — no restart, no full-stack bounce.
 *
 * The first check() records the current version WITHOUT firing: services
 * already read fresh config at startup, so only later changes should trigger a
 * rebuild.
 */

import { reloadConfig } from './config-loader.js';
import { reloadEnvFromDisk } from './settings-manager.js';
import { readSettingsVersionFromDisk } from './state-manager.js';
import { getLogger } from './logger.js';

const logger = getLogger('settings-reload');

export class SettingsReloadWatcher {
  private lastVersion: number | null = null;

  constructor(
    private readonly serviceName: string,
    private readonly onReload: () => void | Promise<void>
  ) {}

  /**
   * Call once per service loop. Reloads env+config and runs the rebuild
   * callback if settings_version advanced. Never throws — a failed rebuild is
   * logged and the service keeps running on its previous connection.
   */
  async check(): Promise<boolean> {
    const version = readSettingsVersionFromDisk();

    if (this.lastVersion === null) {
      this.lastVersion = version;
      return false;
    }
    if (version === this.lastVersion) {
      return false;
    }

    const from = this.lastVersion;
    this.lastVersion = version;
    logger.info({ service: this.serviceName, from, to: version }, 'Settings changed — reloading connections');

    try {
      reloadEnvFromDisk();
      reloadConfig();
      await this.onReload();
      logger.info({ service: this.serviceName, version }, 'Connections reloaded from settings');
      return true;
    } catch (error) {
      logger.error(
        { error, service: this.serviceName, version },
        'Failed to reload connections from settings; continuing on previous connection'
      );
      return false;
    }
  }
}
