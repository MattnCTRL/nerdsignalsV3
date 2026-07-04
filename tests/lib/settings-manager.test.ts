/**
 * Settings Manager Unit Tests
 * Pure-function tests for .env upserting and secret masking (no filesystem).
 */

import { describe, it, expect } from 'vitest';
import {
  applyEnvUpsert,
  maskEndpoint,
  extractApiKeyFromUrl,
} from '../../src/lib/settings-manager.js';

describe('applyEnvUpsert', () => {
  it('updates an existing key in place, preserving other lines and comments', () => {
    const env = ['# comment', 'JUPITER_API_KEY=old', 'OTHER=keep'].join('\n');
    const out = applyEnvUpsert(env, 'JUPITER_API_KEY', 'new');
    expect(out).toBe(['# comment', 'JUPITER_API_KEY=new', 'OTHER=keep'].join('\n'));
  });

  it('appends a new key when absent', () => {
    const env = 'EXISTING=1';
    const out = applyEnvUpsert(env, 'JUPITER_API_KEY', 'abc');
    expect(out.split('\n')).toContain('JUPITER_API_KEY=abc');
    expect(out.startsWith('EXISTING=1')).toBe(true);
  });

  it('removes a key when value is null', () => {
    const env = ['A=1', 'JUPITER_API_KEY=abc', 'B=2'].join('\n');
    const out = applyEnvUpsert(env, 'JUPITER_API_KEY', null);
    expect(out).toBe(['A=1', 'B=2'].join('\n'));
  });

  it('is a no-op remove when the key is absent', () => {
    const env = 'A=1\nB=2';
    expect(applyEnvUpsert(env, 'MISSING', null)).toBe(env);
  });

  it('handles an export-prefixed key', () => {
    const env = 'export JUPITER_API_KEY=old';
    const out = applyEnvUpsert(env, 'JUPITER_API_KEY', 'new');
    expect(out).toBe('JUPITER_API_KEY=new');
  });

  it('writes into empty content', () => {
    expect(applyEnvUpsert('', 'K', 'v')).toBe('K=v');
  });

  it('round-trips: upsert then remove returns to original set', () => {
    const base = 'A=1\nB=2';
    const added = applyEnvUpsert(base, 'K', 'v');
    const removed = applyEnvUpsert(added, 'K', null);
    // Ordering/newlines may differ by a trailing blank; compare the key set.
    const keys = (s: string) =>
      s.split('\n').filter(Boolean).map((l) => l.split('=')[0]).sort();
    expect(keys(removed)).toEqual(keys(base));
  });
});

describe('extractApiKeyFromUrl', () => {
  it('pulls the api-key query value from a Helius URL', () => {
    expect(extractApiKeyFromUrl('https://mainnet.helius-rpc.com/?api-key=SECRET123')).toBe('SECRET123');
  });

  it('supports the api_key spelling', () => {
    expect(extractApiKeyFromUrl('https://x.example/?api_key=abc')).toBe('abc');
  });

  it('returns null when there is no key', () => {
    expect(extractApiKeyFromUrl('https://api.mainnet-beta.solana.com')).toBeNull();
  });
});

describe('maskEndpoint', () => {
  it('masks the api-key while keeping the host visible', () => {
    const masked = maskEndpoint('https://mainnet.helius-rpc.com/?api-key=abcdef123456');
    expect(masked).toContain('mainnet.helius-rpc.com');
    expect(masked).not.toContain('abcdef123456');
    expect(masked).toContain('3456'); // last 4 shown
  });

  it('leaves a keyless endpoint recognizable', () => {
    const url = 'https://api.mainnet-beta.solana.com/';
    expect(maskEndpoint(url)).toContain('api.mainnet-beta.solana.com');
  });
});
