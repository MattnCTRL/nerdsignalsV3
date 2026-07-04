/**
 * Launcher Process Tracking Integration Test
 *
 * Spawns a trivial TypeScript service through the launcher's real spawn path
 * and verifies:
 *  - the tracked pid IS the service process (no wrapper chain in between)
 *  - the liveness probe passes while the service runs
 *  - killing the service is observed as an exit transition on the handle
 *
 * Logger / error-handler / operation-logger are mocked to keep the module
 * import side-effect free; the spawn path itself is exercised for real.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

vi.mock('../../src/lib/logger.js', () => {
  const noop = () => {};
  const mkLogger = (): any => ({
    trace: noop,
    debug: noop,
    info: noop,
    warn: noop,
    error: noop,
    fatal: noop,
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
  createErrorHandler: () => ({ handle: () => {} }),
  setupGlobalErrorHandlers: () => {},
  ErrorCategory: {},
  ErrorSeverity: {}
}));

vi.mock('../../src/lib/operation-logger.js', () => ({
  createOperationLogger: () => ({
    start: () => 'op-test',
    success: () => {},
    failure: () => {}
  }),
  OperationType: {}
}));

import { spawnServiceProcess, isProcessAlive, healthTransition } from '../../src/launcher.js';

describe('spawnServiceProcess', () => {
  let dir: string;
  let scriptPath: string;
  let pidFile: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'launcher-spawn-'));
    scriptPath = join(dir, 'trivial-service.ts');
    pidFile = join(dir, 'service.pid');

    // A minimal long-lived service: written in TypeScript so the test also
    // proves the tsx loader is wired into the spawned process.
    writeFileSync(scriptPath, [
      "import { writeFileSync } from 'fs';",
      'const pid: number = process.pid;',
      'writeFileSync(process.env.PID_FILE as string, String(pid));',
      'setInterval(() => {}, 1000);',
      ''
    ].join('\n'));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('tracks the actual service process and observes its exit', async () => {
    const child = spawnServiceProcess(scriptPath, { ...process.env, PID_FILE: pidFile });

    try {
      expect(child.pid).toBeDefined();

      // Wait for the service itself to report its pid.
      const deadline = Date.now() + 10_000;
      while (!existsSync(pidFile) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      expect(existsSync(pidFile)).toBe(true);

      // The tracked pid must BE the service process, not a wrapper.
      const servicePid = Number(readFileSync(pidFile, 'utf8').trim());
      expect(servicePid).toBe(child.pid);

      // Liveness probe passes while the service runs.
      expect(isProcessAlive(child)).toBe(true);
      expect(child.kill(0)).toBe(true);

      // Killing the tracked process is observed as an exit transition.
      const exited = new Promise<{ code: number | null; signal: string | null }>(resolve => {
        child.once('exit', (code, signal) => resolve({ code, signal }));
      });
      child.kill('SIGTERM');
      const { signal } = await exited;

      expect(signal).toBe('SIGTERM');
      expect(isProcessAlive(child)).toBe(false);
      expect(healthTransition(true, isProcessAlive(child))).toBe('went-down');
    } finally {
      if (isProcessAlive(child)) {
        child.kill('SIGKILL');
      }
    }
  }, 15_000);
});
