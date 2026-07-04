/**
 * Launcher Health / Restart Logic Tests
 *
 * Covers the pure decision helpers and the launcher-level behavior built on
 * them:
 *  - health transitions are logged once, not on every interval
 *  - restart latch (crash loop, max restarts, restart disabled)
 *  - launcher-initiated stops are not treated as crashes
 *  - the periodic summary derives from live process handles, not stale status
 *
 * Logger / error-handler / operation-logger are mocked so log output can be
 * asserted and no transports or global handlers are created.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

// ─── Shared capture state (hoisted so mock factories can reference it) ──────

const h = vi.hoisted(() => ({
  logs: [] as Array<{ level: string; msg: string; obj?: unknown }>,
  handled: [] as Array<{ message: string; category: string; severity: string }>,
  ops: [] as Array<{ kind: 'start' | 'success' | 'failure' }>,
  reset() {
    this.logs.length = 0;
    this.handled.length = 0;
    this.ops.length = 0;
  }
}));

// ─── Module mocks ────────────────────────────────────────────────────────────

vi.mock('../../src/lib/logger.js', () => {
  const record = (level: string) => (objOrMsg: unknown, maybeMsg?: string) => {
    const msg = typeof objOrMsg === 'string' ? objOrMsg : (maybeMsg ?? '');
    const obj = typeof objOrMsg === 'string' ? undefined : objOrMsg;
    h.logs.push({ level, msg, obj });
  };
  const mkLogger = (): any => ({
    trace: record('trace'),
    debug: record('debug'),
    info: record('info'),
    warn: record('warn'),
    error: record('error'),
    fatal: record('fatal'),
    child: () => mkLogger()
  });
  return {
    getLogger: () => mkLogger(),
    createLogger: () => mkLogger(),
    initializeLogger: () => mkLogger(),
    logger: mkLogger()
  };
});

vi.mock('../../src/lib/error-handler.js', () => ({
  createErrorHandler: () => ({
    handle: (error: Error, category: string, severity: string) => {
      h.handled.push({ message: error.message, category, severity });
    }
  }),
  setupGlobalErrorHandlers: () => {},
  ErrorCategory: {
    SERVICE_START: 'SERVICE_START',
    SERVICE_STOP: 'SERVICE_STOP',
    SERVICE_CRASH: 'SERVICE_CRASH',
    SERVICE_HEALTH: 'SERVICE_HEALTH',
    SYSTEM: 'SYSTEM'
  },
  ErrorSeverity: {
    DEBUG: 'DEBUG',
    INFO: 'INFO',
    WARNING: 'WARNING',
    ERROR: 'ERROR',
    CRITICAL: 'CRITICAL',
    FATAL: 'FATAL'
  }
}));

vi.mock('../../src/lib/operation-logger.js', () => ({
  createOperationLogger: () => ({
    start: () => {
      h.ops.push({ kind: 'start' });
      return 'op-test';
    },
    success: () => h.ops.push({ kind: 'success' }),
    failure: () => h.ops.push({ kind: 'failure' })
  }),
  OperationType: {
    SERVICE_START: 'SERVICE_START',
    SERVICE_STOP: 'SERVICE_STOP',
    SERVICE_HEALTH_CHECK: 'SERVICE_HEALTH_CHECK'
  }
}));

import {
  ServiceLauncher,
  healthTransition,
  isProcessAlive,
  recordExit,
  shouldRestart,
  summarizeHealth,
  CRASH_LOOP_MAX_EXITS,
  CRASH_LOOP_WINDOW_MS
} from '../../src/launcher.js';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fakeProc(overrides: Partial<{
  pid: number | undefined;
  killed: boolean;
  exitCode: number | null;
  signalCode: string | null;
  killResult: boolean;
}> = {}): any {
  return {
    pid: 'pid' in overrides ? overrides.pid : 12345,
    killed: overrides.killed ?? false,
    exitCode: overrides.exitCode ?? null,
    signalCode: overrides.signalCode ?? null,
    kill: () => overrides.killResult ?? true
  };
}

function makeConfig(name: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    script: `src/services/${name}.ts`,
    enabled: true,
    critical: false,
    restartOnFail: true,
    maxRestarts: 10,
    restartDelay: 5000,
    healthCheckInterval: 30000,
    ...overrides
  };
}

const warnsAndErrors = () => h.logs.filter(l => l.level === 'warn' || l.level === 'error');

beforeEach(() => {
  h.reset();
});

// ─── Pure helpers ────────────────────────────────────────────────────────────

describe('isProcessAlive', () => {
  it('is false for a missing handle', () => {
    expect(isProcessAlive(null)).toBe(false);
  });

  it('is false when spawn never produced a pid', () => {
    expect(isProcessAlive(fakeProc({ pid: undefined }))).toBe(false);
  });

  it('is false after the process was killed', () => {
    expect(isProcessAlive(fakeProc({ killed: true }))).toBe(false);
  });

  it('is false after the process exited', () => {
    expect(isProcessAlive(fakeProc({ exitCode: 0 }))).toBe(false);
    expect(isProcessAlive(fakeProc({ exitCode: 1 }))).toBe(false);
  });

  it('is false after the process was terminated by a signal', () => {
    expect(isProcessAlive(fakeProc({ signalCode: 'SIGKILL' }))).toBe(false);
  });

  it('is true for a live handle', () => {
    expect(isProcessAlive(fakeProc())).toBe(true);
  });
});

describe('healthTransition', () => {
  it('reports a state change exactly once across repeated checks', () => {
    let wasUp = true;
    const observed = [false, false, false, true, true].map(up => {
      const t = healthTransition(wasUp, up);
      wasUp = up;
      return t;
    });

    expect(observed).toEqual(['went-down', 'still-down', 'still-down', 'came-up', 'still-up']);
    expect(observed.filter(t => t === 'went-down')).toHaveLength(1);
  });
});

describe('recordExit', () => {
  it('appends the new exit and prunes exits outside the window', () => {
    const now = 1_000_000;
    const old = now - CRASH_LOOP_WINDOW_MS - 1;
    const recent = now - 1000;

    expect(recordExit([old, recent], now)).toEqual([recent, now]);
  });
});

describe('shouldRestart', () => {
  const policy = { restartOnFail: true, maxRestarts: 10 };

  it('fails when restart on failure is disabled', () => {
    expect(shouldRestart(
      { restartCount: 0, recentExits: [0] },
      { restartOnFail: false, maxRestarts: 10 },
      0
    )).toEqual({ action: 'fail', reason: 'restart-disabled' });
  });

  it('restarts a service with a clean recent history', () => {
    expect(shouldRestart(
      { restartCount: 2, recentExits: [1000] },
      policy,
      1000
    )).toEqual({ action: 'restart' });
  });

  it('latches a crash loop: repeated immediate exits within the window', () => {
    let exits: number[] = [];
    let decision;
    for (let i = 0; i < CRASH_LOOP_MAX_EXITS; i++) {
      const now = i * 10_000; // 5 exits within 60s
      exits = recordExit(exits, now);
      decision = shouldRestart({ restartCount: i, recentExits: exits }, policy, now);
    }

    expect(decision).toEqual({ action: 'fail', reason: 'crash-loop' });
  });

  it('keeps restarting when exits are spread beyond the window', () => {
    let exits: number[] = [];
    let decision;
    for (let i = 0; i < CRASH_LOOP_MAX_EXITS; i++) {
      const now = i * (CRASH_LOOP_WINDOW_MS / 2 + 1); // never 5 in one window
      exits = recordExit(exits, now);
      decision = shouldRestart({ restartCount: i, recentExits: exits }, policy, now);
    }

    expect(decision).toEqual({ action: 'restart' });
  });

  it('fails once the restart budget is exhausted', () => {
    expect(shouldRestart(
      { restartCount: 10, recentExits: [0] },
      policy,
      0
    )).toEqual({ action: 'fail', reason: 'max-restarts' });
  });
});

describe('summarizeHealth', () => {
  it('reports all healthy only when every service is up', () => {
    const summary = summarizeHealth([
      { name: 'a', up: true },
      { name: 'b', up: true }
    ]);

    expect(summary.allHealthy).toBe(true);
    expect(summary.running).toBe(2);
    expect(summary.downServices).toEqual([]);
    expect(summary.message).toBe('All services healthy: 2/2 running');
  });

  it('names the down services when degraded', () => {
    const summary = summarizeHealth([
      { name: 'a', up: true },
      { name: 'b', up: false },
      { name: 'c', up: false }
    ]);

    expect(summary.allHealthy).toBe(false);
    expect(summary.running).toBe(1);
    expect(summary.downServices).toEqual(['b', 'c']);
    expect(summary.message).toBe('Services degraded: 1/3 running (down: b, c)');
  });
});

// ─── Launcher behavior ───────────────────────────────────────────────────────

describe('ServiceLauncher health checks', () => {
  it('logs a lost service once, then stays at debug between transitions', () => {
    const launcher = new ServiceLauncher() as any;
    const config = makeConfig('ema-calculator');
    const state = launcher.services.get('ema-calculator');

    state.status = 'running';
    state.healthy = true;
    state.process = fakeProc({ exitCode: 1 }); // dead handle, no exit event seen
    h.reset();

    launcher.checkServiceHealth(config);
    launcher.checkServiceHealth(config);
    launcher.checkServiceHealth(config);

    expect(h.handled).toHaveLength(1);
    expect(h.handled[0].message).toContain('stopped unexpectedly');
    expect(h.ops.filter(o => o.kind === 'failure')).toHaveLength(1);
    expect(warnsAndErrors()).toHaveLength(0);
    expect(h.logs.filter(l => l.level === 'debug' && l.msg.includes('still down'))).toHaveLength(2);
  });

  it('logs recovery once when a service comes back up', () => {
    const launcher = new ServiceLauncher() as any;
    const config = makeConfig('rsi-calculator');
    const state = launcher.services.get('rsi-calculator');

    state.status = 'running';
    state.healthy = false;
    state.process = fakeProc();
    h.reset();

    launcher.checkServiceHealth(config);
    launcher.checkServiceHealth(config);

    const recoveries = h.logs.filter(l => l.level === 'info' && l.msg.includes('running again'));
    expect(recoveries).toHaveLength(1);
    expect(h.handled).toHaveLength(0);
  });

  it('does not warn about a service already known to be down', () => {
    const launcher = new ServiceLauncher() as any;
    const config = makeConfig('volatility-tracker');
    const state = launcher.services.get('volatility-tracker');

    state.status = 'restarting'; // exit handling already observed the exit
    state.healthy = true;
    state.process = null;
    h.reset();

    launcher.checkServiceHealth(config);

    expect(h.handled).toHaveLength(0);
    expect(warnsAndErrors()).toHaveLength(0);
  });
});

describe('ServiceLauncher exit handling', () => {
  it('records launcher-initiated stops without error handling or restarts', () => {
    const launcher = new ServiceLauncher() as any;
    const config = makeConfig('rsi-calculator');
    const state = launcher.services.get('rsi-calculator');

    state.status = 'running';
    state.stopRequested = true;
    h.reset();

    launcher.handleServiceExit(config, state, 0, null);

    expect(state.status).toBe('stopped');
    expect(state.stopRequested).toBe(false);
    expect(state.restartCount).toBe(0);
    expect(h.handled).toHaveLength(0);
    expect(warnsAndErrors()).toHaveLength(0);
  });

  it('records shutdown exits without error handling or restarts', () => {
    const launcher = new ServiceLauncher() as any;
    const config = makeConfig('ema-calculator');
    const state = launcher.services.get('ema-calculator');

    state.status = 'running';
    launcher.isShuttingDown = true;
    h.reset();

    launcher.handleServiceExit(config, state, null, 'SIGTERM');

    expect(state.status).toBe('stopped');
    expect(state.restartCount).toBe(0);
    expect(h.handled).toHaveLength(0);
    expect(warnsAndErrors()).toHaveLength(0);
  });

  it('latches a crash-looping service as failed with a single error log', () => {
    vi.useFakeTimers();
    try {
      const launcher = new ServiceLauncher() as any;
      const config = makeConfig('volatility-tracker');
      const state = launcher.services.get('volatility-tracker');
      h.reset();

      for (let i = 0; i < CRASH_LOOP_MAX_EXITS; i++) {
        state.status = 'running';
        launcher.handleServiceExit(config, state, 1, null);
      }

      expect(state.status).toBe('failed');

      const failureLogs = h.logs.filter(
        l => l.level === 'error' && l.msg.includes('marked failed')
      );
      expect(failureLogs).toHaveLength(1);
      expect(failureLogs[0].msg).toContain('last exit code: 1');
      expect(h.handled.filter(e => e.category === 'SERVICE_CRASH')).toHaveLength(1);
      expect(h.logs.filter(l => l.level === 'fatal')).toHaveLength(0);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it('latches a service as failed once the restart budget is exhausted', () => {
    const launcher = new ServiceLauncher() as any;
    const config = makeConfig('wallet-balance-tracker', { maxRestarts: 3 });
    const state = launcher.services.get('wallet-balance-tracker');

    state.status = 'running';
    state.restartCount = 3;
    h.reset();

    launcher.handleServiceExit(config, state, 2, null);

    expect(state.status).toBe('failed');
    const failureLogs = h.logs.filter(
      l => l.level === 'error' && l.msg.includes('marked failed')
    );
    expect(failureLogs).toHaveLength(1);
    expect(failureLogs[0].msg).toContain('exceeded max restarts (3)');
  });
});

describe('ServiceLauncher status summary', () => {
  it('derives the summary from live process handles, not stale status flags', () => {
    const launcher = new ServiceLauncher() as any;
    const total = launcher.services.size;

    for (const state of launcher.services.values()) {
      state.status = 'running'; // stale flag: claims everything is fine
      state.process = fakeProc();
    }
    const dead = launcher.services.get('price-ingestor');
    dead.process = fakeProc({ exitCode: 1 });
    h.reset();

    launcher.logStatus();

    expect(h.logs.some(l => l.msg.includes('All services healthy'))).toBe(false);
    const warn = h.logs.find(l => l.level === 'warn');
    expect(warn).toBeDefined();
    expect(warn!.msg).toContain(`${total - 1}/${total} running`);
    expect(warn!.msg).toContain('price-ingestor');
  });

  it('reports all healthy when every tracked process is alive', () => {
    const launcher = new ServiceLauncher() as any;
    const total = launcher.services.size;

    for (const state of launcher.services.values()) {
      state.status = 'stopped'; // stale flag must not hide live processes
      state.process = fakeProc();
    }
    h.reset();

    launcher.logStatus();

    const info = h.logs.find(l => l.level === 'info');
    expect(info).toBeDefined();
    expect(info!.msg).toBe(`All services healthy: ${total}/${total} running`);
  });
});
