/**
 * Structured Logging with Pino
 */

import pino from 'pino';
import { mkdirSync } from 'fs';
import { resolve as pathResolve } from 'path';
import { type Config } from '../types/config.js';

const PRETTY_TARGET = {
  target: 'pino-pretty',
  options: {
    colorize: true,
    translateTime: 'HH:MM:ss',
    ignore: 'pid,hostname',
    singleLine: true,
    messageFormat: '{service} | {msg}',
  },
};

// The codebase logs errors as `{ error }`; pino only serializes Error
// instances under `err` by default, so both keys need the serializer or
// errors render as empty objects.
const ERROR_SERIALIZERS = {
  err: pino.stdSerializers.err,
  error: pino.stdSerializers.err,
};

let logger: pino.Logger = pino({
  level: 'info',
  serializers: ERROR_SERIALIZERS,
  transport: PRETTY_TARGET,
});

export function initializeLogger(config: Config): pino.Logger {
  // No custom level formatter here: pino forbids them when using
  // transport.targets (multi-sink), and pino-pretty uppercases levels anyway.
  const options: pino.LoggerOptions = {
    level: config.logging.level,
    serializers: ERROR_SERIALIZERS,
  };

  // Console output (pretty or raw JSON) plus, when enabled, a JSON file
  // sink so warnings/errors survive terminal scrollback.
  const targets: pino.TransportTargetOptions[] = [];

  if (config.logging.pretty_print) {
    targets.push({ ...PRETTY_TARGET, level: config.logging.level });
  } else {
    targets.push({
      target: 'pino/file',
      options: { destination: 1 }, // stdout
      level: config.logging.level,
    });
  }

  if (config.logging.log_file.enabled) {
    const dir = pathResolve(process.cwd(), config.logging.log_file.path);
    try {
      mkdirSync(dir, { recursive: true });
      targets.push({
        target: 'pino/file',
        options: {
          destination: pathResolve(dir, 'services.log'),
          mkdir: true,
          append: true,
        },
        level: config.logging.level,
      });
    } catch {
      // Fall back to console-only logging if the directory is unwritable.
    }
  }

  logger = pino({ ...options, transport: { targets } });

  return logger;
}

/**
 * Loggers are created at module import time, usually before initializeLogger
 * runs. A plain logger.child() would snapshot the pre-init console-only root
 * and never gain the file sink or serializers, so getLogger returns a
 * forwarder that always delegates to a child of the CURRENT root logger.
 */
function makeForwardingLogger(bindings?: Record<string, unknown>): pino.Logger {
  let cachedRoot: pino.Logger | null = null;
  let cachedChild: pino.Logger | null = null;

  const resolve = (): pino.Logger => {
    if (cachedRoot !== logger || !cachedChild) {
      cachedRoot = logger;
      cachedChild = bindings ? logger.child(bindings) : logger;
    }
    return cachedChild;
  };

  const fwd: Record<string, unknown> = {};
  for (const m of ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const) {
    fwd[m] = (...args: unknown[]) =>
      (resolve() as unknown as Record<string, (...a: unknown[]) => void>)[m]?.(...args);
  }
  fwd.child = (childBindings: Record<string, unknown>) =>
    makeForwardingLogger({ ...(bindings ?? {}), ...childBindings });
  fwd.isLevelEnabled = (level: string) => resolve().isLevelEnabled(level);
  fwd.bindings = () => resolve().bindings();
  fwd.flush = () => resolve().flush?.();
  Object.defineProperty(fwd, 'level', {
    get: () => resolve().level,
    set: (value: string) => {
      resolve().level = value;
    },
  });

  return fwd as unknown as pino.Logger;
}

export function getLogger(service?: string): pino.Logger {
  return makeForwardingLogger(service ? { service } : undefined);
}

/**
 * Create a new logger instance with optional service name
 * Compatible with new launcher system
 */
export function createLogger(options?: { service?: string }): pino.Logger {
  return makeForwardingLogger(options?.service ? { service: options.service } : undefined);
}

export { logger };
