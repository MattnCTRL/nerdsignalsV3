/**
 * Centralized Error Handling and Logging Utility
 *
 * Provides comprehensive error tracking, logging, and diagnosis capabilities
 * for all services and layers of the application.
 */

import { Logger } from 'pino';
import { createLogger } from './logger.js';
import { getDatabase } from './database.js';

const logger = createLogger({ service: 'error-handler' });

export enum ErrorSeverity {
  DEBUG = 'DEBUG',
  INFO = 'INFO',
  WARNING = 'WARNING',
  ERROR = 'ERROR',
  CRITICAL = 'CRITICAL',
  FATAL = 'FATAL'
}

export enum ErrorCategory {
  // Network & API Errors
  NETWORK = 'NETWORK',
  API = 'API',
  RPC = 'RPC',
  JUPITER = 'JUPITER',

  // Database Errors
  DATABASE = 'DATABASE',
  DATABASE_CONNECTION = 'DATABASE_CONNECTION',
  DATABASE_QUERY = 'DATABASE_QUERY',
  DATABASE_INTEGRITY = 'DATABASE_INTEGRITY',

  // Service Errors
  SERVICE_START = 'SERVICE_START',
  SERVICE_STOP = 'SERVICE_STOP',
  SERVICE_CRASH = 'SERVICE_CRASH',
  SERVICE_TIMEOUT = 'SERVICE_TIMEOUT',
  SERVICE_HEALTH = 'SERVICE_HEALTH',

  // Trading & Execution Errors
  TRADE_EXECUTION = 'TRADE_EXECUTION',
  POSITION_MANAGEMENT = 'POSITION_MANAGEMENT',
  SWAP = 'SWAP',
  TRANSACTION = 'TRANSACTION',
  WALLET = 'WALLET',

  // Algorithm Errors
  ALGORITHM = 'ALGORITHM',
  SIGNAL_COMPUTATION = 'SIGNAL_COMPUTATION',
  CALCULATION = 'CALCULATION',

  // Configuration & State Errors
  CONFIG = 'CONFIG',
  STATE = 'STATE',
  VALIDATION = 'VALIDATION',

  // General Errors
  UNKNOWN = 'UNKNOWN',
  SYSTEM = 'SYSTEM'
}

export interface ErrorContext {
  service?: string;
  operation?: string;
  timestamp?: number;
  data?: Record<string, any>;
  stack?: string;
  retryable?: boolean;
  userId?: string;
  critical?: boolean;
  restartAttempt?: number;
  restartCount?: number;
  status?: string;
  correlationId?: string;
}

export interface ErrorRecord {
  id?: number;
  timestamp: number;
  severity: ErrorSeverity;
  category: ErrorCategory;
  service: string;
  operation: string;
  message: string;
  error_type: string;
  stack?: string;
  context?: string;
  retryable: boolean;
  resolved: boolean;
  correlation_id?: string;
}

export class AppError extends Error {
  public readonly severity: ErrorSeverity;
  public readonly category: ErrorCategory;
  public readonly context: ErrorContext;
  public readonly retryable: boolean;
  public readonly timestamp: number;
  public readonly correlationId: string;

  constructor(
    message: string,
    category: ErrorCategory,
    severity: ErrorSeverity = ErrorSeverity.ERROR,
    context: ErrorContext = {},
    retryable: boolean = false
  ) {
    super(message);
    this.name = 'AppError';
    this.severity = severity;
    this.category = category;
    this.context = context;
    this.retryable = retryable;
    this.timestamp = Date.now();
    this.correlationId = context.correlationId || generateCorrelationId();

    // Capture stack trace
    Error.captureStackTrace(this, this.constructor);
  }
}

function generateCorrelationId(): string {
  return `${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
}

export class ErrorHandler {
  private logger: Logger;
  private service: string;
  private errorCounts: Map<string, number>;
  private lastErrors: Map<string, number>;

  constructor(service: string, customLogger?: Logger) {
    this.service = service;
    this.logger = customLogger || createLogger({ service: `error-handler:${service}` });
    this.errorCounts = new Map();
    this.lastErrors = new Map();
  }

  /**
   * Handle an error with full logging and persistence
   */
  handle(
    error: Error | AppError,
    category: ErrorCategory = ErrorCategory.UNKNOWN,
    severity: ErrorSeverity = ErrorSeverity.ERROR,
    context: ErrorContext = {}
  ): void {
    const appError = error instanceof AppError
      ? error
      : new AppError(error.message, category, severity, context);

    // Add service to context
    appError.context.service = appError.context.service || this.service;

    // Track error frequency
    const errorKey = `${category}:${appError.message}`;
    this.errorCounts.set(errorKey, (this.errorCounts.get(errorKey) || 0) + 1);
    this.lastErrors.set(errorKey, Date.now());

    // Log to console/file via Pino
    this.logToConsole(appError);

    // Persist to database
    this.persistError(appError).catch(err => {
      this.logger.error({ err }, 'Failed to persist error to database');
    });

    // If fatal, we might want to trigger alerts or shutdown
    if (severity === ErrorSeverity.FATAL) {
      this.handleFatalError(appError);
    }
  }

  /**
   * Log error to console with structured format
   */
  private logToConsole(error: AppError): void {
    const logData = {
      severity: error.severity,
      category: error.category,
      message: error.message,
      service: error.context.service,
      operation: error.context.operation,
      retryable: error.retryable,
      correlationId: error.correlationId,
      stack: error.stack,
      context: error.context.data,
      errorCount: this.errorCounts.get(`${error.category}:${error.message}`) || 1
    };

    switch (error.severity) {
      case ErrorSeverity.FATAL:
        this.logger.fatal(logData, `[FATAL] ${error.message}`);
        break;
      case ErrorSeverity.CRITICAL:
        this.logger.error(logData, `[CRITICAL] ${error.message}`);
        break;
      case ErrorSeverity.ERROR:
        this.logger.error(logData, error.message);
        break;
      case ErrorSeverity.WARNING:
        this.logger.warn(logData, error.message);
        break;
      case ErrorSeverity.INFO:
        this.logger.info(logData, error.message);
        break;
      case ErrorSeverity.DEBUG:
        this.logger.debug(logData, error.message);
        break;
    }
  }

  /**
   * Persist error to database for historical tracking and diagnosis
   */
  private async persistError(error: AppError): Promise<void> {
    try {
      // Try to get database - if not initialized, skip persistence
      let db;
      try {
        db = getDatabase();
      } catch (dbError) {
        // Database not initialized - silently skip persistence
        // This is normal during early startup before database is ready
        return;
      }

      // Ensure errors table exists
      db.exec(`
        CREATE TABLE IF NOT EXISTS errors (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          timestamp INTEGER NOT NULL,
          severity TEXT NOT NULL,
          category TEXT NOT NULL,
          service TEXT NOT NULL,
          operation TEXT,
          message TEXT NOT NULL,
          error_type TEXT,
          stack TEXT,
          context TEXT,
          retryable INTEGER DEFAULT 0,
          resolved INTEGER DEFAULT 0,
          correlation_id TEXT,
          created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
        );

        CREATE INDEX IF NOT EXISTS idx_errors_timestamp ON errors(timestamp DESC);
        CREATE INDEX IF NOT EXISTS idx_errors_severity ON errors(severity);
        CREATE INDEX IF NOT EXISTS idx_errors_category ON errors(category);
        CREATE INDEX IF NOT EXISTS idx_errors_service ON errors(service);
        CREATE INDEX IF NOT EXISTS idx_errors_correlation_id ON errors(correlation_id);
      `);

      const stmt = db.prepare(`
        INSERT INTO errors (
          timestamp, severity, category, service, operation, message,
          error_type, stack, context, retryable, correlation_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const result = stmt.run(
        error.timestamp,
        error.severity,
        error.category,
        error.context.service || this.service,
        error.context.operation || null,
        error.message,
        error.name,
        error.stack || null,
        JSON.stringify(error.context.data || {}),
        error.retryable ? 1 : 0,
        error.correlationId
      ) as any;

      this.logger.debug({ errorId: result.lastInsertRowid }, 'Error persisted to database');
    } catch (err) {
      // Don't throw here, we don't want error logging to crash the app
      // Only log if it's not a database initialization error
      if (err instanceof Error && !err.message.includes('Database not initialized')) {
        this.logger.debug({ err }, 'Could not persist error to database (database may not be ready yet)');
      }
    }
  }

  /**
   * Handle fatal errors - might trigger shutdown or alerts
   */
  private handleFatalError(error: AppError): void {
    this.logger.fatal({ error }, 'FATAL ERROR OCCURRED - Service may need to shut down');

    // Here you could trigger:
    // - Email/SMS alerts
    // - Slack/Discord notifications
    // - Graceful shutdown
    // - Circuit breaker activation

    // For now, just log prominently
    console.error('\n' + '='.repeat(80));
    console.error('FATAL ERROR');
    console.error('='.repeat(80));
    console.error(`Service: ${error.context.service}`);
    console.error(`Category: ${error.category}`);
    console.error(`Message: ${error.message}`);
    console.error(`Correlation ID: ${error.correlationId}`);
    console.error('='.repeat(80) + '\n');
  }

  /**
   * Wrap an async operation with error handling
   */
  async wrap<T>(
    operation: string,
    fn: () => Promise<T>,
    category: ErrorCategory = ErrorCategory.UNKNOWN,
    severity: ErrorSeverity = ErrorSeverity.ERROR
  ): Promise<T> {
    try {
      this.logger.debug({ operation }, 'Starting operation');
      const result = await fn();
      this.logger.debug({ operation }, 'Operation completed successfully');
      return result;
    } catch (error) {
      this.handle(
        error as Error,
        category,
        severity,
        { operation, service: this.service }
      );
      throw error;
    }
  }

  /**
   * Wrap a sync operation with error handling
   */
  wrapSync<T>(
    operation: string,
    fn: () => T,
    category: ErrorCategory = ErrorCategory.UNKNOWN,
    severity: ErrorSeverity = ErrorSeverity.ERROR
  ): T {
    try {
      this.logger.debug({ operation }, 'Starting operation');
      const result = fn();
      this.logger.debug({ operation }, 'Operation completed successfully');
      return result;
    } catch (error) {
      this.handle(
        error as Error,
        category,
        severity,
        { operation, service: this.service }
      );
      throw error;
    }
  }

  /**
   * Get error statistics for diagnosis
   */
  getErrorStats(): {
    totalErrors: number;
    errorsByCategory: Record<string, number>;
    recentErrors: Array<{ key: string; count: number; lastSeen: number }>;
  } {
    const errorsByCategory: Record<string, number> = {};
    const recentErrors: Array<{ key: string; count: number; lastSeen: number }> = [];

    for (const [key, count] of this.errorCounts.entries()) {
      const category = key.split(':')[0] as string;
      errorsByCategory[category] = (errorsByCategory[category] || 0) + count;

      recentErrors.push({
        key,
        count,
        lastSeen: this.lastErrors.get(key) || 0
      });
    }

    recentErrors.sort((a, b) => b.lastSeen - a.lastSeen);

    return {
      totalErrors: Array.from(this.errorCounts.values()).reduce((sum, count) => sum + count, 0),
      errorsByCategory,
      recentErrors: recentErrors.slice(0, 10)
    };
  }

  /**
   * Query errors from database
   */
  queryErrors(options: {
    limit?: number;
    offset?: number;
    severity?: ErrorSeverity;
    category?: ErrorCategory;
    service?: string;
    since?: number;
    resolved?: boolean;
  } = {}): ErrorRecord[] {
    try {
      const db = getDatabase();

      let query = 'SELECT * FROM errors WHERE 1=1';
      const params: any[] = [];

      if (options.severity) {
        query += ' AND severity = ?';
        params.push(options.severity);
      }

      if (options.category) {
        query += ' AND category = ?';
        params.push(options.category);
      }

      if (options.service) {
        query += ' AND service = ?';
        params.push(options.service);
      }

      if (options.since) {
        query += ' AND timestamp >= ?';
        params.push(options.since);
      }

      if (options.resolved !== undefined) {
        query += ' AND resolved = ?';
        params.push(options.resolved ? 1 : 0);
      }

      query += ' ORDER BY timestamp DESC';

      if (options.limit) {
        query += ' LIMIT ?';
        params.push(options.limit);
      }

      if (options.offset) {
        query += ' OFFSET ?';
        params.push(options.offset);
      }

      const stmt = db.prepare(query);
      return stmt.all(...params) as ErrorRecord[];
    } catch (err) {
      this.logger.error({ err }, 'Failed to query errors from database');
      return [];
    }
  }

  /**
   * Mark an error as resolved
   */
  markResolved(errorId: number): void {
    try {
      const db = getDatabase();
      const stmt = db.prepare('UPDATE errors SET resolved = 1 WHERE id = ?');
      stmt.run(errorId);
      this.logger.info({ errorId }, 'Error marked as resolved');
    } catch (err) {
      this.logger.error({ err, errorId }, 'Failed to mark error as resolved');
    }
  }

  /**
   * Clear error statistics
   */
  clearStats(): void {
    this.errorCounts.clear();
    this.lastErrors.clear();
    this.logger.info('Error statistics cleared');
  }
}

/**
 * Create an error handler for a specific service
 */
export function createErrorHandler(service: string, customLogger?: Logger): ErrorHandler {
  return new ErrorHandler(service, customLogger);
}

/**
 * Global error handler for uncaught exceptions and rejections
 */
export function setupGlobalErrorHandlers(service: string): void {
  const handler = createErrorHandler(`global:${service}`);

  process.on('uncaughtException', (error: Error) => {
    handler.handle(
      error,
      ErrorCategory.SYSTEM,
      ErrorSeverity.FATAL,
      { operation: 'uncaughtException' }
    );

    // Give time for error to be logged before exit
    setTimeout(() => {
      process.exit(1);
    }, 1000);
  });

  process.on('unhandledRejection', (reason: any) => {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    handler.handle(
      error,
      ErrorCategory.SYSTEM,
      ErrorSeverity.CRITICAL,
      { operation: 'unhandledRejection' }
    );
  });

  process.on('SIGTERM', () => {
    logger.info('SIGTERM received, shutting down gracefully...');
    process.exit(0);
  });

  process.on('SIGINT', () => {
    logger.info('SIGINT received, shutting down gracefully...');
    process.exit(0);
  });
}

/**
 * Convenience function for simple error logging
 * Creates a temporary error handler and logs the error
 */
export function logError(
  error: Error,
  category: ErrorCategory = ErrorCategory.UNKNOWN,
  context: ErrorContext = {}
): void {
  const service = context.service || 'unknown';
  const handler = createErrorHandler(service);
  handler.handle(error, category, ErrorSeverity.ERROR, context);
}
