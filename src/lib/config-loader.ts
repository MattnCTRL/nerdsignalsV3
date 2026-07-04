/**
 * Configuration Loader
 * Loads and validates configuration from JSON file
 */

import { readFileSync } from 'fs';
import { resolve } from 'path';
import { type Config, ConfigSchema } from '../types/config.js';
import { getLogger } from './logger.js';

const logger = getLogger('config-loader');

let cachedConfig: Config | null = null;
let configPath: string = resolve(process.cwd(), 'config/config.json');

/**
 * Set custom config path (useful for testing)
 */
export function setConfigPath(path: string): void {
  configPath = resolve(process.cwd(), path);
  cachedConfig = null; // Invalidate cache
}

/**
 * Load configuration from JSON file
 */
export function loadConfig(): Config {
  if (cachedConfig) {
    return cachedConfig;
  }

  try {
    logger.info({ path: configPath }, 'Loading configuration');

    const buf = readFileSync(configPath);
    // Normalize to a clean UTF-8 string and remove common invisible breakers.
    // - Strip UTF-8 BOM (can confuse some tooling)
    // - Strip NUL bytes (0x00), which will always break JSON.parse
    // Note: we do NOT blanket-strip other control characters; instead we surface context if parsing fails.
    const configText = buf
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .replace(/\u0000/g, '');

    let configData: unknown;
    try {
      configData = JSON.parse(configText);
    } catch (e) {
      // Provide actionable diagnostics when JSON.parse reports an offset.
      const msg = e instanceof Error ? e.message : String(e);
      const m = msg.match(/position\s+(\d+)/i);
      const pos = m ? Number(m[1]) : null;
      const start = pos !== null ? Math.max(0, pos - 80) : 0;
      const end = pos !== null ? Math.min(configText.length, pos + 80) : Math.min(configText.length, 160);
      const snippet = configText.slice(start, end);

      // Detect any disallowed control chars (except TAB=9, LF=10, CR=13) in the loaded text.
      const badIdx = (() => {
        for (let i = 0; i < configText.length; i++) {
          const c = configText.charCodeAt(i);
          if (c < 32 && c !== 9 && c !== 10 && c !== 13) return i;
        }
        return -1;
      })();

      logger.fatal(
        {
          path: configPath,
          parse_error: msg,
          parse_position: pos,
          debug_len: configText.length,
          debug_slice_range: { start, end },
          // JSON.stringify shows invisible characters as escapes (e.g. \n, \r, \u000b)
          debug_slice: JSON.stringify(snippet),
          first_bad_control_index: badIdx >= 0 ? badIdx : null,
          first_bad_control_code: badIdx >= 0 ? configText.charCodeAt(badIdx) : null,
        },
        'Failed to parse configuration JSON'
      );
      throw e;
    }

    // Validate with Zod
    const result = ConfigSchema.safeParse(configData);

    if (!result.success) {
      logger.error({ errors: result.error.errors }, 'Configuration validation failed');
      throw new Error(`Configuration validation failed: ${result.error.message}`);
    }

    cachedConfig = result.data;
    logger.info('Configuration loaded and validated successfully');

    return cachedConfig;
  } catch (error) {
    if (error instanceof Error) {
      logger.fatal({ error: error.message, path: configPath }, 'Failed to load configuration');
    }
    throw error;
  }
}

/**
 * Reload configuration from disk
 */
export function reloadConfig(): Config {
  cachedConfig = null;
  return loadConfig();
}

/**
 * Get cached configuration (throws if not loaded)
 */
export function getConfig(): Config {
  if (!cachedConfig) {
    throw new Error('Configuration not loaded. Call loadConfig() first.');
  }
  return cachedConfig;
}

/**
 * Get algorithm configuration
 */
export function getAlgorithmConfig() {
  return getConfig().algorithm;
}

/**
 * Get strategy configuration
 */
export function getStrategyConfig() {
  return getConfig().strategy;
}

/**
 * Get execution configuration
 */
export function getExecutionConfig() {
  return getConfig().execution;
}

/**
 * Get risk configuration
 */
export function getRiskConfig() {
  return getConfig().risk;
}

/**
 * Get RPC configuration
 */
export function getRPCConfig() {
  return getConfig().rpc;
}

/**
 * Get Jupiter configuration
 */
export function getJupiterConfig() {
  return getConfig().jupiter;
}
