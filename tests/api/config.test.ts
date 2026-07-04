/**
 * Config route tests: PUT /api/config and PUT /api/config/:section must push
 * the reloaded config into the registered trading service immediately, and
 * the simulation section must only accept its operational knobs —
 * simulation.enabled is reserved for /api/control/simulation/toggle.
 *
 * fs.writeFileSync is mocked so the repo's real config/config.json is never
 * touched; reads pass through to the actual file.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import { createTestDb } from '../execution/test-db.js';

const dbHolder = vi.hoisted(() => ({ db: null as any }));
const configHolder = vi.hoisted(() => ({ config: null as any }));
const fsMocks = vi.hoisted(() => ({ writeFileSync: vi.fn() }));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    default: { ...(actual as any).default, writeFileSync: fsMocks.writeFileSync },
    writeFileSync: fsMocks.writeFileSync,
  };
});

vi.mock('../../src/lib/database.js', () => ({
  getDatabase: () => {
    if (!dbHolder.db) throw new Error('Test database not initialized');
    return dbHolder.db;
  },
}));

vi.mock('../../src/lib/config-loader.js', () => ({
  loadConfig: () => {
    if (!configHolder.config) throw new Error('Test config not initialized');
    return configHolder.config;
  },
  reloadConfig: () => {
    if (!configHolder.config) throw new Error('Test config not initialized');
    return configHolder.config;
  },
}));

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createConfigRouter, setTradingServiceInstance } from '../../src/api/routes/config.js';

const realConfigPath = fileURLToPath(new URL('../../config/config.json', import.meta.url));

let server: Server;
let baseUrl: string;
let applyConfig: ReturnType<typeof vi.fn>;

async function put(path: string, body: unknown): Promise<{ status: number; body: any }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

beforeEach(async () => {
  dbHolder.db = createTestDb();
  configHolder.config = JSON.parse(readFileSync(realConfigPath, 'utf-8'));
  fsMocks.writeFileSync.mockReset();

  applyConfig = vi.fn();
  setTradingServiceInstance({ applyConfig });

  const app = express();
  app.use(express.json());
  app.use('/api/config', createConfigRouter());
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No server address');
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  dbHolder.db?.close();
  dbHolder.db = null;
});

describe('PUT /api/config (body section)', () => {
  it('writes, reloads, and applies the config to the trading service', async () => {
    const { status, body } = await put('/api/config', {
      section: 'execution',
      updates: { min_trade_usdc: 25 },
    });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(fsMocks.writeFileSync).toHaveBeenCalled();
    expect(applyConfig).toHaveBeenCalledTimes(1);
    expect(applyConfig).toHaveBeenCalledWith(configHolder.config);
  });

  it('returns 500 when the running service rejects the new config', async () => {
    applyConfig.mockImplementation(() => {
      throw new Error('engine refused');
    });

    const { status, body } = await put('/api/config', {
      section: 'execution',
      updates: { min_trade_usdc: 25 },
    });

    expect(status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toContain('engine refused');
  });

  it('rejects invalid values without applying anything', async () => {
    const { status, body } = await put('/api/config', {
      section: 'execution',
      updates: { min_trade_usdc: -5 },
    });

    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(applyConfig).not.toHaveBeenCalled();
  });
});

describe('PUT /api/config/:section', () => {
  it('applies a section update to the trading service', async () => {
    const { status, body } = await put('/api/config/risk', {
      max_position_sol: 3,
    });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(applyConfig).toHaveBeenCalledTimes(1);
    expect(applyConfig).toHaveBeenCalledWith(configHolder.config);
  });

  it('rejects unknown sections', async () => {
    const { status, body } = await put('/api/config/wallet', { public_key: 'x' });
    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(applyConfig).not.toHaveBeenCalled();
  });

  it('accepts operational simulation fields', async () => {
    const { status, body } = await put('/api/config/simulation', {
      initial_sol_balance: 5,
      trade_delay_ms: 250,
      simulate_transaction_failures: true,
      failure_rate_pct: 10,
    });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(applyConfig).toHaveBeenCalledTimes(1);
  });

  it('rejects simulation.enabled with a pointer to the toggle endpoint', async () => {
    const { status, body } = await put('/api/config/simulation', { enabled: false });

    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toContain('/api/control/simulation/toggle');
    expect(fsMocks.writeFileSync).not.toHaveBeenCalled();
    expect(applyConfig).not.toHaveBeenCalled();
  });

  it('rejects simulation fields outside the editable whitelist', async () => {
    const { status, body } = await put('/api/config/simulation', { use_real_slippage: false });

    expect(status).toBe(400);
    expect(body.success).toBe(false);
    expect(fsMocks.writeFileSync).not.toHaveBeenCalled();
    expect(applyConfig).not.toHaveBeenCalled();
  });
});
