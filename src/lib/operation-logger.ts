/**
 * Operation Logger - Comprehensive logging for all operations
 *
 * Provides detailed, structured logging for every operation in the system
 * to enable complete visibility and diagnosis capabilities.
 */

import { Logger } from 'pino';
import { createLogger } from './logger.js';

export enum OperationType {
  // Service Operations
  SERVICE_START = 'SERVICE_START',
  SERVICE_STOP = 'SERVICE_STOP',
  SERVICE_LOOP = 'SERVICE_LOOP',
  SERVICE_HEALTH_CHECK = 'SERVICE_HEALTH_CHECK',

  // Data Operations
  DATA_FETCH = 'DATA_FETCH',
  DATA_WRITE = 'DATA_WRITE',
  DATA_READ = 'DATA_READ',
  DATA_UPDATE = 'DATA_UPDATE',
  DATA_DELETE = 'DATA_DELETE',

  // API Operations
  API_REQUEST = 'API_REQUEST',
  API_RESPONSE = 'API_RESPONSE',
  HTTP_REQUEST = 'HTTP_REQUEST',
  HTTP_RESPONSE = 'HTTP_RESPONSE',

  // Algorithm Operations
  ALGORITHM_EXECUTION = 'ALGORITHM_EXECUTION',
  SIGNAL_CALCULATION = 'SIGNAL_CALCULATION',
  INTENSITY_CALCULATION = 'INTENSITY_CALCULATION',
  CASCADING_CALCULATION = 'CASCADING_CALCULATION',

  // Trading Operations
  TRADE_EVALUATION = 'TRADE_EVALUATION',
  TRADE_EXECUTION = 'TRADE_EXECUTION',
  SWAP_QUOTE = 'SWAP_QUOTE',
  SWAP_EXECUTION = 'SWAP_EXECUTION',
  TRANSACTION_SUBMIT = 'TRANSACTION_SUBMIT',
  TRANSACTION_CONFIRM = 'TRANSACTION_CONFIRM',

  // Position Operations
  POSITION_OPEN = 'POSITION_OPEN',
  POSITION_CLOSE = 'POSITION_CLOSE',
  POSITION_UPDATE = 'POSITION_UPDATE',
  POSITION_CALCULATION = 'POSITION_CALCULATION',

  // Database Operations
  DB_QUERY = 'DB_QUERY',
  DB_INSERT = 'DB_INSERT',
  DB_UPDATE = 'DB_UPDATE',
  DB_DELETE = 'DB_DELETE',
  DB_TRANSACTION = 'DB_TRANSACTION',

  // Configuration Operations
  CONFIG_LOAD = 'CONFIG_LOAD',
  CONFIG_UPDATE = 'CONFIG_UPDATE',
  CONFIG_VALIDATE = 'CONFIG_VALIDATE',

  // State Operations
  STATE_LOAD = 'STATE_LOAD',
  STATE_SAVE = 'STATE_SAVE',
  STATE_UPDATE = 'STATE_UPDATE',

  // Calculation Operations
  CALCULATION = 'CALCULATION',
  VALIDATION = 'VALIDATION',

  // General
  OPERATION = 'OPERATION'
}

export enum OperationStatus {
  STARTED = 'STARTED',
  IN_PROGRESS = 'IN_PROGRESS',
  SUCCESS = 'SUCCESS',
  FAILURE = 'FAILURE',
  SKIPPED = 'SKIPPED',
  TIMEOUT = 'TIMEOUT'
}

export interface OperationMetadata {
  [key: string]: any;
}

export interface OperationLog {
  operationId: string;
  type: OperationType;
  status: OperationStatus;
  service: string;
  startTime: number;
  endTime?: number;
  duration?: number;
  metadata?: OperationMetadata;
  error?: any;
}

export class OperationLogger {
  private logger: Logger;
  private service: string;
  private activeOperations: Map<string, OperationLog>;
  private operationCount: number;

  constructor(service: string, customLogger?: Logger) {
    this.service = service;
    this.logger = customLogger || createLogger({ service: `ops:${service}` });
    this.activeOperations = new Map();
    this.operationCount = 0;
  }

  /**
   * Start logging an operation
   */
  start(
    type: OperationType,
    metadata?: OperationMetadata
  ): string {
    const operationId = this.generateOperationId();
    const startTime = Date.now();

    const log: OperationLog = {
      operationId,
      type,
      status: OperationStatus.STARTED,
      service: this.service,
      startTime,
      metadata
    };

    this.activeOperations.set(operationId, log);

    this.logger.debug({
      operationId,
      type,
      metadata,
      status: OperationStatus.STARTED
    }, `[${type}] Operation started`);

    return operationId;
  }

  /**
   * Update operation with in-progress information
   */
  progress(
    operationId: string,
    metadata?: OperationMetadata
  ): void {
    const log = this.activeOperations.get(operationId);
    if (!log) {
      this.logger.warn({ operationId }, 'Cannot update progress: operation not found');
      return;
    }

    log.status = OperationStatus.IN_PROGRESS;
    if (metadata) {
      log.metadata = { ...log.metadata, ...metadata };
    }

    this.logger.debug({
      operationId,
      type: log.type,
      metadata: log.metadata,
      status: OperationStatus.IN_PROGRESS
    }, `[${log.type}] Operation in progress`);
  }

  /**
   * Complete an operation successfully
   */
  success(
    operationId: string,
    metadata?: OperationMetadata
  ): void {
    const log = this.activeOperations.get(operationId);
    if (!log) {
      this.logger.warn({ operationId }, 'Cannot complete: operation not found');
      return;
    }

    const endTime = Date.now();
    const duration = endTime - log.startTime;

    log.status = OperationStatus.SUCCESS;
    log.endTime = endTime;
    log.duration = duration;
    if (metadata) {
      log.metadata = { ...log.metadata, ...metadata };
    }

    this.logger.info({
      operationId,
      type: log.type,
      duration,
      metadata: log.metadata,
      status: OperationStatus.SUCCESS
    }, `[${log.type}] Operation completed successfully (${duration}ms)`);

    this.activeOperations.delete(operationId);
  }

  /**
   * Mark an operation as failed
   */
  failure(
    operationId: string,
    error: any,
    metadata?: OperationMetadata
  ): void {
    const log = this.activeOperations.get(operationId);
    if (!log) {
      this.logger.warn({ operationId }, 'Cannot mark as failed: operation not found');
      return;
    }

    const endTime = Date.now();
    const duration = endTime - log.startTime;

    log.status = OperationStatus.FAILURE;
    log.endTime = endTime;
    log.duration = duration;
    log.error = error;
    if (metadata) {
      log.metadata = { ...log.metadata, ...metadata };
    }

    this.logger.error({
      operationId,
      type: log.type,
      duration,
      error: error?.message || error,
      stack: error?.stack,
      metadata: log.metadata,
      status: OperationStatus.FAILURE
    }, `[${log.type}] Operation failed (${duration}ms): ${error?.message || error}`);

    this.activeOperations.delete(operationId);
  }

  /**
   * Mark an operation as skipped
   */
  skip(
    operationId: string,
    reason: string,
    metadata?: OperationMetadata
  ): void {
    const log = this.activeOperations.get(operationId);
    if (!log) {
      this.logger.warn({ operationId }, 'Cannot mark as skipped: operation not found');
      return;
    }

    const endTime = Date.now();
    const duration = endTime - log.startTime;

    log.status = OperationStatus.SKIPPED;
    log.endTime = endTime;
    log.duration = duration;
    if (metadata) {
      log.metadata = { ...log.metadata, ...metadata };
    }

    this.logger.info({
      operationId,
      type: log.type,
      duration,
      reason,
      metadata: log.metadata,
      status: OperationStatus.SKIPPED
    }, `[${log.type}] Operation skipped: ${reason}`);

    this.activeOperations.delete(operationId);
  }

  /**
   * Wrap an async operation with automatic logging
   */
  async wrapAsync<T>(
    type: OperationType,
    fn: () => Promise<T>,
    metadata?: OperationMetadata
  ): Promise<T> {
    const operationId = this.start(type, metadata);

    try {
      const result = await fn();
      this.success(operationId, metadata);
      return result;
    } catch (error) {
      this.failure(operationId, error, metadata);
      throw error;
    }
  }

  /**
   * Wrap a sync operation with automatic logging
   */
  wrapSync<T>(
    type: OperationType,
    fn: () => T,
    metadata?: OperationMetadata
  ): T {
    const operationId = this.start(type, metadata);

    try {
      const result = fn();
      this.success(operationId, metadata);
      return result;
    } catch (error) {
      this.failure(operationId, error, metadata);
      throw error;
    }
  }

  /**
   * Log a simple event (no start/end tracking)
   */
  event(
    type: OperationType,
    message: string,
    metadata?: OperationMetadata
  ): void {
    this.logger.info({
      type,
      service: this.service,
      metadata
    }, `[${type}] ${message}`);
  }

  /**
   * Log detailed metrics
   */
  metrics(
    name: string,
    value: number | Record<string, number>,
    metadata?: OperationMetadata
  ): void {
    this.logger.info({
      metric: name,
      value,
      service: this.service,
      metadata,
      timestamp: Date.now()
    }, `Metric: ${name}`);
  }

  /**
   * Log data operation details
   */
  logDataOperation(
    operation: 'fetch' | 'read' | 'write' | 'update' | 'delete',
    source: string,
    details: OperationMetadata
  ): void {
    const typeMap = {
      fetch: OperationType.DATA_FETCH,
      read: OperationType.DATA_READ,
      write: OperationType.DATA_WRITE,
      update: OperationType.DATA_UPDATE,
      delete: OperationType.DATA_DELETE
    };

    this.event(typeMap[operation], `${operation} from ${source}`, details);
  }

  /**
   * Log algorithm execution details
   */
  logAlgorithmExecution(
    step: string,
    inputs: Record<string, any>,
    outputs: Record<string, any>
  ): void {
    this.logger.info({
      algorithm_step: step,
      inputs,
      outputs,
      service: this.service,
      timestamp: Date.now()
    }, `Algorithm: ${step}`);
  }

  /**
   * Log trade execution details
   */
  logTradeExecution(
    direction: 'BUY' | 'SELL',
    amount: number,
    price: number,
    details: OperationMetadata
  ): void {
    this.logger.info({
      trade_direction: direction,
      amount,
      price,
      value: amount * price,
      service: this.service,
      ...details,
      timestamp: Date.now()
    }, `Trade: ${direction} ${amount} @ ${price}`);
  }

  /**
   * Get active operations (for health monitoring)
   */
  getActiveOperations(): OperationLog[] {
    return Array.from(this.activeOperations.values());
  }

  /**
   * Get operation statistics
   */
  getStats(): {
    activeOperations: number;
    totalOperations: number;
  } {
    return {
      activeOperations: this.activeOperations.size,
      totalOperations: this.operationCount
    };
  }

  /**
   * Generate unique operation ID
   */
  private generateOperationId(): string {
    this.operationCount++;
    return `${this.service}-${Date.now()}-${this.operationCount}`;
  }
}

/**
 * Create an operation logger for a specific service
 */
export function createOperationLogger(service: string, customLogger?: Logger): OperationLogger {
  return new OperationLogger(service, customLogger);
}

export default OperationLogger;
