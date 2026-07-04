/**
 * Settings Probes Unit Tests
 * Pure-function tests for keypair parsing and public-key validation (no network).
 */

import { describe, it, expect } from 'vitest';
import { Keypair } from '@solana/web3.js';
import { parseKeypair, isValidPublicKey } from '../../src/lib/settings-probes.js';

describe('parseKeypair', () => {
  it('accepts a bare 64-byte array and derives the public key', () => {
    const kp = Keypair.generate();
    const raw = JSON.stringify(Array.from(kp.secretKey));
    const result = parseKeypair(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.publicKey).toBe(kp.publicKey.toBase58());
      expect(result.secret).toHaveLength(64);
    }
  });

  it('accepts the { secretKey: [...] } shape', () => {
    const kp = Keypair.generate();
    const raw = JSON.stringify({ secretKey: Array.from(kp.secretKey) });
    const result = parseKeypair(raw);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.publicKey).toBe(kp.publicKey.toBase58());
  });

  it('rejects non-JSON', () => {
    const result = parseKeypair('not json at all');
    expect(result.ok).toBe(false);
  });

  it('rejects the wrong byte length', () => {
    const result = parseKeypair(JSON.stringify([1, 2, 3]));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/64 bytes/);
  });

  it('rejects out-of-range byte values', () => {
    const bytes = new Array(64).fill(0);
    bytes[0] = 999;
    const result = parseKeypair(JSON.stringify(bytes));
    expect(result.ok).toBe(false);
  });

  it('rejects 64 valid-range bytes that are not a real ed25519 key', () => {
    // All-zero bytes are in range but not a valid keypair seed+pubkey pair.
    const result = parseKeypair(JSON.stringify(new Array(64).fill(0)));
    expect(result.ok).toBe(false);
  });
});

describe('isValidPublicKey', () => {
  it('accepts a real base58 public key', () => {
    expect(isValidPublicKey(Keypair.generate().publicKey.toBase58())).toBe(true);
  });

  it('rejects garbage', () => {
    expect(isValidPublicKey('nope')).toBe(false);
    expect(isValidPublicKey('')).toBe(false);
  });
});
