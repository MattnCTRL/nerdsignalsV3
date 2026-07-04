/**
 * Settings Probes
 *
 * Live validation of infrastructure credentials BEFORE they are persisted.
 * Every probe is read-only and side-effect free: it opens a throwaway
 * connection / issues a single request and reports whether the credential
 * actually works. The Settings API runs the relevant probe on every write so
 * a bad Helius key, a dead RPC, or a malformed wallet is rejected before it
 * can knock the running engine offline.
 *
 * Secrets are never logged here. Callers pass raw values in; results carry
 * only human-readable status text.
 */

import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import axios from 'axios';
import { getLogger } from './logger.js';

const logger = getLogger('settings-probes');

const SOL_MINT = 'So11111111111111111111111111111111111111112';
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

const PRO_SWAP_API_URL = 'https://api.jup.ag/swap/v1';

export interface ProbeResult {
  ok: boolean;
  /** Human-readable status suitable for display in the UI. Never contains secrets. */
  message: string;
  /** Optional non-secret diagnostic detail. */
  detail?: Record<string, unknown>;
}

/** Reject a promise if it does not settle within ms. */
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Probe an RPC endpoint by asking for its version and current slot. Works for
 * Helius, the public Solana RPC, or any other JSON-RPC endpoint. The endpoint
 * string may embed an api key (Helius) — it is never logged.
 */
export async function probeRpcEndpoint(endpoint: string, timeoutMs = 8000): Promise<ProbeResult> {
  const trimmed = (endpoint || '').trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    return { ok: false, message: 'Endpoint must be an http(s):// URL' };
  }

  try {
    const conn = new Connection(trimmed, {
      commitment: 'confirmed',
      confirmTransactionInitialTimeout: timeoutMs,
    });
    const version = await withTimeout(conn.getVersion(), timeoutMs, 'getVersion');
    const slot = await withTimeout(conn.getSlot(), timeoutMs, 'getSlot');
    const core = (version as Record<string, unknown>)['solana-core'] ?? 'unknown';
    return {
      ok: true,
      message: `Connected — Solana core ${core}, slot ${slot.toLocaleString()}`,
      detail: { solanaCore: core, slot },
    };
  } catch (err) {
    return { ok: false, message: describeRpcError(err) };
  }
}

/**
 * Probe Jupiter by requesting a small SOL->USDC quote. When an api key is
 * supplied the request targets the pro host and authenticates with it, so the
 * probe validates the exact host+auth combination the engine will use.
 */
export async function probeJupiter(
  apiUrl: string,
  apiKey?: string,
  timeoutMs = 10000
): Promise<ProbeResult> {
  const key = apiKey?.trim() || undefined;
  const baseURL = key ? PRO_SWAP_API_URL : (apiUrl || '').trim();
  if (!/^https?:\/\//i.test(baseURL)) {
    return { ok: false, message: 'Jupiter API URL must be an http(s):// URL' };
  }

  try {
    const res = await axios.get(`${baseURL}/quote`, {
      params: {
        inputMint: SOL_MINT,
        outputMint: USDC_MINT,
        amount: 100_000_000, // 0.1 SOL, in lamports
        slippageBps: 50,
      },
      headers: key ? { 'x-api-key': key } : {},
      timeout: timeoutMs,
    });

    const outAmount = res.data?.outAmount;
    if (!outAmount) {
      return { ok: false, message: 'Reached Jupiter but no route was returned' };
    }
    const usdc = Number(outAmount) / 1e6;
    return {
      ok: true,
      message: `Quote OK — 0.1 SOL ≈ ${usdc.toFixed(2)} USDC (${key ? 'pro host' : 'lite host'})`,
      detail: { outAmount, host: key ? 'pro' : 'lite' },
    };
  } catch (err) {
    return { ok: false, message: describeJupiterError(err) };
  }
}

export interface KeypairParseSuccess {
  ok: true;
  publicKey: string;
  /** The 64-byte secret. Callers persist it to disk; it is NEVER returned over the API. */
  secret: number[];
}
export interface KeypairParseFailure {
  ok: false;
  message: string;
}

/**
 * Parse a wallet keypair from raw text. Accepts the two on-disk shapes used in
 * this repo: a bare JSON array of 64 bytes, or `{ "secretKey": [...] }`.
 * Returns the derived public key so the UI can confirm which wallet was loaded
 * without ever handling the secret.
 */
export function parseKeypair(raw: string): KeypairParseSuccess | KeypairParseFailure {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, message: 'Keypair is not valid JSON' };
  }

  const arr: unknown = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { secretKey?: unknown }).secretKey)
      ? (parsed as { secretKey: unknown[] }).secretKey
      : null;

  if (!Array.isArray(arr)) {
    return { ok: false, message: 'Expected a JSON array of bytes or { "secretKey": [...] }' };
  }
  if (arr.length !== 64) {
    return { ok: false, message: `Keypair must be 64 bytes (got ${arr.length})` };
  }
  if (!arr.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 255)) {
    return { ok: false, message: 'Keypair bytes must be integers in the range 0–255' };
  }

  try {
    const kp = Keypair.fromSecretKey(Uint8Array.from(arr as number[]));
    return { ok: true, publicKey: kp.publicKey.toBase58(), secret: arr as number[] };
  } catch (err) {
    logger.warn({ error: err }, 'Keypair bytes rejected by web3.js');
    return { ok: false, message: 'Bytes are not a valid ed25519 keypair' };
  }
}

/** True when value is a valid base58 Solana public key. */
export function isValidPublicKey(value: string): boolean {
  try {
    // eslint-disable-next-line no-new
    new PublicKey(value.trim());
    return true;
  } catch {
    return false;
  }
}

function describeRpcError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (/401|unauthor/i.test(msg)) return 'Rejected (401) — the api key is invalid or expired';
  if (/403|forbidden/i.test(msg)) return 'Forbidden (403) — key lacks access to this endpoint';
  if (/429|rate/i.test(msg)) return 'Rate limited (429) — endpoint reachable but throttled';
  if (/timed out|ETIMEDOUT/i.test(msg)) return 'Timed out — endpoint did not respond';
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(msg)) return 'DNS lookup failed — host not found';
  if (/ECONNREFUSED/i.test(msg)) return 'Connection refused — nothing listening at that host';
  return `Failed: ${msg}`;
}

function describeJupiterError(err: unknown): string {
  if (axios.isAxiosError(err)) {
    const status = err.response?.status;
    if (status === 401) return 'Rejected (401) — Jupiter api key is invalid';
    if (status === 403) return 'Forbidden (403) — key lacks access to this host';
    if (status === 429) return 'Rate limited (429) — reachable but throttled';
    if (status) return `Jupiter returned ${status}`;
    if (err.code === 'ECONNABORTED') return 'Timed out — Jupiter did not respond';
    if (err.code === 'ENOTFOUND') return 'DNS lookup failed — Jupiter host not found';
    return `Network error: ${err.message}`;
  }
  return err instanceof Error ? `Failed: ${err.message}` : 'Failed: unknown error';
}
