/**
 * State Manager
 * Manages mutable system state with atomic writes
 */

import {
  readFileSync,
  writeFileSync,
  renameSync,
  openSync,
  closeSync,
  fsyncSync,
  unlinkSync,
  statSync,
} from 'fs';
import { resolve } from 'path';
import { type SystemState } from '../types/state.js';
import { getLogger } from './logger.js';

// Live-execution state additions. Module augmentation keeps the canonical
// interfaces in ../types/state.js intact while adding optional fields, so
// existing state/state.json files on disk remain valid.
declare module '../types/state.js' {
  interface SystemState {
    /** Set by /api/control/stop; cleared by the runner once position is ~0 */
    flatten_mode?: boolean;
    /**
     * Latched halt reason (reconciliation divergence, trade-failure circuit
     * breaker). While set, /start-trading and /resume refuse unless the
     * operator explicitly acknowledges the halt.
     */
    halt_reason?: string | null;
  }
  interface PositionState {
    /** Wallet SOL not attributable to lots; set on first live start as walletSol - lotsTotal */
    wallet_baseline_sol?: number;
    /** Timestamp (ms) when the baseline was recorded; live fee accounting starts here */
    wallet_baseline_ts?: number;
  }
}

const logger = getLogger('state-manager');

let statePath: string = resolve(process.cwd(), 'state/state.json');
let cachedState: SystemState | null = null;

// Advisory lockfile settings for cross-process load-mutate-save sections.
// The lock is best-effort: if it cannot be acquired within LOCK_MAX_WAIT_MS
// the write proceeds anyway (last-writer-wins, as before), so a crashed or
// wedged holder can never block state updates for long.
const LOCK_MAX_WAIT_MS = 200;
const LOCK_STALE_MS = 2000;
const LOCK_RETRY_MS = 5;

function lockPath(): string {
  return `${statePath}.lock`;
}

function sleepSync(ms: number): void {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // busy-wait: mutation helpers are synchronous and contention is rare/brief
  }
}

/**
 * Try to acquire the advisory lockfile (O_EXCL create). Returns true when
 * acquired; false when the wait budget is exhausted. Locks older than
 * LOCK_STALE_MS are treated as abandoned and removed.
 */
function acquireStateLock(): boolean {
  const deadline = Date.now() + LOCK_MAX_WAIT_MS;

  for (;;) {
    try {
      const fd = openSync(lockPath(), 'wx');
      try {
        writeFileSync(fd, String(process.pid), 'utf-8');
      } finally {
        closeSync(fd);
      }
      return true;
    } catch {
      try {
        const ageMs = Date.now() - statSync(lockPath()).mtimeMs;
        if (ageMs > LOCK_STALE_MS) {
          unlinkSync(lockPath());
          continue;
        }
      } catch {
        // Lock disappeared between attempts — retry immediately
        continue;
      }

      if (Date.now() >= deadline) {
        return false;
      }
      sleepSync(LOCK_RETRY_MS);
    }
  }
}

function releaseStateLock(): void {
  try {
    unlinkSync(lockPath());
  } catch (error) {
    logger.warn({ error, path: lockPath() }, 'Failed to release state lock');
  }
}

/**
 * Run a load-mutate-save section under the advisory lock. Falls back to
 * running unlocked (with a warning) when the lock cannot be acquired, so
 * state updates degrade to the previous last-writer-wins behavior instead
 * of failing.
 */
function withStateLock<T>(fn: () => T): T {
  const locked = acquireStateLock();
  if (!locked) {
    logger.warn({ path: lockPath() }, 'State lock not acquired within budget; proceeding unlocked');
  }
  try {
    return fn();
  } finally {
    if (locked) {
      releaseStateLock();
    }
  }
}

/**
 * Set custom state path (useful for testing)
 */
export function setStatePath(path: string): void {
  statePath = resolve(process.cwd(), path);
  cachedState = null; // Invalidate cache
}

/**
 * Load state from JSON file
 */
export function loadState(): SystemState {
  try {
    const stateFile = readFileSync(statePath, 'utf-8');
    const state = JSON.parse(stateFile) as SystemState;

    // Ensure is_paused is always set based on status
    if (state.is_paused === undefined || state.is_paused === null) {
      state.is_paused = state.status === 'paused';
    }

    cachedState = state;
    return state;
  } catch (error) {
    logger.warn({ error, path: statePath }, 'Failed to load state, using defaults');

    // Return default state
    const defaultState: SystemState = {
      version: '3.0.0',
      status: 'stopped',
      is_paused: false,
      position: {
        x: 0.0,
        x_target: 0.0,
        open_lots: 0,
        total_exposure_usdc: 0.0,
      },
      market: {
        last_price: null,
        last_ema: null,
        last_volatility: null,
        last_spread_pct: null,
        last_rsi: null,
        last_momentum: null,
      },
      last_execution: {
        timestamp: null,
        u_adj: null,
        intensity: null,
        rate: null,
        flow: null,
        direction: null,
        orders_executed: 0,
      },
      balances: {
        sol: null,
        usdc: null,
        last_updated: null,
      },
      health: {
        price_ingestor: 'unknown',
        ema_calculator: 'unknown',
        volatility_tracker: 'unknown',
        trading_runner: 'unknown',
        api_server: 'unknown',
      },
      updated_at: null,
    };

    cachedState = defaultState;
    return defaultState;
  }
}

/**
 * Save state to JSON file (atomic write: temp file + fsync + rename, so a
 * crash mid-write can never leave a truncated state.json)
 */
export function saveState(state: SystemState): void {
  try {
    // Update timestamp
    state.updated_at = Date.now();

    const tempPath = `${statePath}.tmp.${process.pid}`;
    const fd = openSync(tempPath, 'w');
    try {
      writeFileSync(fd, JSON.stringify(state, null, 2), 'utf-8');
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }

    renameSync(tempPath, statePath);

    cachedState = state;
  } catch (error) {
    logger.error({ error, path: statePath }, 'Failed to save state');
    throw error;
  }
}

/** Partial updates for updateState: nested sections merge field-by-field */
export interface SystemStateUpdates
  extends Partial<
    Omit<SystemState, 'position' | 'market' | 'last_execution' | 'balances' | 'health'>
  > {
  position?: Partial<SystemState['position']>;
  market?: Partial<SystemState['market']>;
  last_execution?: Partial<SystemState['last_execution']>;
  balances?: Partial<SystemState['balances']>;
  health?: Partial<SystemState['health']>;
}

/**
 * Update state with partial updates (merge-on-write)
 */
export function updateState(updates: SystemStateUpdates): SystemState {
  return withStateLock(() => {
    // Re-read latest state to avoid clobbering concurrent updates
    const currentState = loadState();

    // Deep merge updates
    const newState: SystemState = {
      ...currentState,
      ...updates,
      position: { ...currentState.position, ...updates.position },
      market: { ...currentState.market, ...updates.market },
      last_execution: { ...currentState.last_execution, ...updates.last_execution },
      balances: { ...currentState.balances, ...updates.balances },
      simulation: updates.simulation ? { ...currentState.simulation, ...updates.simulation } : currentState.simulation,
      health: { ...currentState.health, ...updates.health },
    };

    saveState(newState);
    return newState;
  });
}

/**
 * Get cached state (or load if not cached)
 */
export function getState(): SystemState {
  if (!cachedState) {
    return loadState();
  }
  return cachedState;
}

/**
 * Update position state
 */
export function updatePosition(updates: Partial<SystemState['position']>): void {
  withStateLock(() => {
    const state = loadState();
    state.position = { ...state.position, ...updates };
    saveState(state);
  });
}

/**
 * Update market state
 */
export function updateMarket(updates: Partial<SystemState['market']>): void {
  withStateLock(() => {
    const state = loadState();
    state.market = { ...state.market, ...updates };
    saveState(state);
  });
}

/**
 * Update last execution
 */
export function updateLastExecution(updates: Partial<SystemState['last_execution']>): void {
  withStateLock(() => {
    const state = loadState();
    state.last_execution = { ...state.last_execution, ...updates };
    saveState(state);
  });
}

/**
 * Update balances
 */
export function updateBalances(sol: number, usdc: number): void {
  withStateLock(() => {
    const state = loadState();
    state.balances = {
      sol,
      usdc,
      last_updated: Date.now(),
    };
    saveState(state);
  });
}

/**
 * Update service health
 */
export function updateServiceHealth(
  service: keyof SystemState['health'],
  health: SystemState['health'][keyof SystemState['health']]
): void {
  withStateLock(() => {
    const state = loadState();
    state.health[service] = health;
    saveState(state);
  });
}

/**
 * Update system status
 */
export function updateSystemStatus(status: SystemState['status']): void {
  withStateLock(() => {
    const state = loadState();
    state.status = status;
    state.is_paused = status === 'paused';
    saveState(state);
  });
}

/**
 * Read the settings version directly from disk, bypassing the per-process
 * cache. Long-running services in OTHER processes call this each loop to see
 * whether the api-server has changed infrastructure settings — getState()
 * would return their own stale cache and never observe the bump.
 */
export function readSettingsVersionFromDisk(): number {
  try {
    const raw = readFileSync(statePath, 'utf-8');
    const parsed = JSON.parse(raw) as { settings_version?: number };
    return typeof parsed.settings_version === 'number' ? parsed.settings_version : 0;
  } catch {
    return 0;
  }
}

/**
 * Advance the settings version (fresh-read + 1) and persist it. Called by the
 * Settings API after any credential change so every service reloads on its
 * next loop. Returns the new version.
 */
export function bumpSettingsVersion(): number {
  const next = readSettingsVersionFromDisk() + 1;
  updateState({ settings_version: next });
  return next;
}

/**
 * Get flatten mode (true = runner should unwind position, bypassing edge gate)
 */
export function getFlattenMode(): boolean {
  const state = loadState();
  return state.flatten_mode === true;
}

/**
 * Set or clear flatten mode (set by /api/control/stop; cleared when flat)
 */
export function setFlattenMode(enabled: boolean): void {
  withStateLock(() => {
    const state = loadState();
    state.flatten_mode = enabled;
    saveState(state);
  });
}

/**
 * Get the latched halt reason, if any
 */
export function getHaltReason(): string | null {
  const state = loadState();
  return state.halt_reason ?? null;
}

/**
 * Set (or clear with null) the latched halt reason. Set by reconciliation
 * divergence and the trade-failure circuit breaker; cleared only by an
 * explicit operator acknowledgement.
 */
export function setHaltReason(reason: string | null): void {
  withStateLock(() => {
    const state = loadState();
    state.halt_reason = reason;
    saveState(state);
  });
}

/**
 * Get wallet baseline SOL (wallet SOL not attributable to lots), if recorded
 */
export function getWalletBaselineSol(): number | null {
  const state = loadState();
  return state.position.wallet_baseline_sol ?? null;
}

/**
 * Get the timestamp (ms) the wallet baseline was recorded, if any
 */
export function getWalletBaselineTs(): number | null {
  const state = loadState();
  return state.position.wallet_baseline_ts ?? null;
}

/**
 * Set wallet baseline SOL (recorded on first live start as walletSol - lotsTotal).
 * The timestamp marks where live fee accounting starts for reconciliation.
 */
export function setWalletBaselineSol(baselineSol: number, baselineTs: number = Date.now()): void {
  withStateLock(() => {
    const state = loadState();
    state.position = {
      ...state.position,
      wallet_baseline_sol: baselineSol,
      wallet_baseline_ts: baselineTs,
    };
    saveState(state);
  });
}

/**
 * Get simulation mode status
 */
export function getSimulationMode(): boolean {
  const state = loadState();
  return state.simulation?.mode || false;
}

/**
 * Update simulation mode
 */
export function updateSimulationMode(enabled: boolean): void {
  withStateLock(() => {
    const state = loadState();
    if (!state.simulation) {
      state.simulation = {
        mode: enabled,
        balances: {
          sol: 10.0,
          usdc: 10000.0,
          last_updated: Date.now(),
        },
      };
    } else {
      state.simulation.mode = enabled;
    }
    saveState(state);
  });
}

/**
 * Update simulated balances
 */
export function updateSimulatedBalances(sol: number, usdc: number): void {
  withStateLock(() => {
    const state = loadState();
    if (!state.simulation) {
      state.simulation = {
        mode: false,
        balances: {
          sol,
          usdc,
          last_updated: Date.now(),
        },
      };
    } else {
      state.simulation.balances = {
        sol,
        usdc,
        last_updated: Date.now(),
      };
    }
    saveState(state);
  });
}

/**
 * Get simulated balances from database
 */
export function getSimulatedBalances(): { sol: number; usdc: number } | null {
  const state = loadState();
  if (!state.simulation) {
    return null;
  }
  return {
    sol: state.simulation.balances.sol,
    usdc: state.simulation.balances.usdc,
  };
}
