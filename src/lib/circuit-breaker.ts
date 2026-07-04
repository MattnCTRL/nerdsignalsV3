/**
 * Circuit Breaker Implementation
 *
 * Protects the system from cascading failures by stopping operations
 * when error thresholds are exceeded.
 */

import { getLogger } from './logger.js';

const logger = getLogger('circuit-breaker');

export enum CircuitState {
  CLOSED = 'CLOSED', // Normal operation
  OPEN = 'OPEN', // Blocking requests
  HALF_OPEN = 'HALF_OPEN', // Testing if system recovered
}

export interface CircuitBreakerConfig {
  failureThreshold: number; // Number of failures before opening
  successThreshold: number; // Number of successes to close from half-open
  timeout: number; // Time in ms before trying half-open
  monitoringWindow: number; // Time window for failure counting
}

export interface CircuitBreakerStats {
  state: CircuitState;
  failures: number;
  successes: number;
  totalCalls: number;
  lastFailureTime: number | null;
  lastSuccessTime: number | null;
  lastStateChange: number;
}

export class CircuitBreaker {
  private state: CircuitState = CircuitState.CLOSED;
  private failures: number = 0;
  private successes: number = 0;
  private totalCalls: number = 0;
  private lastFailureTime: number | null = null;
  private lastSuccessTime: number | null = null;
  private lastStateChange: number = Date.now();
  private recentFailures: number[] = [];

  constructor(
    private name: string,
    private config: CircuitBreakerConfig
  ) {
    logger.info({
      msg: 'Circuit breaker initialized',
      name,
      config,
    });
  }

  /**
   * Execute a function with circuit breaker protection
   */
  async execute<T>(fn: () => Promise<T>): Promise<T> {
    this.totalCalls++;

    // Check if circuit is open
    if (this.state === CircuitState.OPEN) {
      const now = Date.now();
      if (now - this.lastStateChange >= this.config.timeout) {
        // Try half-open
        this.setState(CircuitState.HALF_OPEN);
        logger.info({
          msg: 'Circuit breaker transitioning to HALF_OPEN',
          name: this.name,
        });
      } else {
        throw new Error(`Circuit breaker ${this.name} is OPEN`);
      }
    }

    try {
      const result = await fn();
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }

  private onSuccess(): void {
    this.successes++;
    this.lastSuccessTime = Date.now();

    if (this.state === CircuitState.HALF_OPEN) {
      if (this.successes >= this.config.successThreshold) {
        this.setState(CircuitState.CLOSED);
        this.failures = 0;
        this.successes = 0;
        this.recentFailures = [];

        logger.info({
          msg: 'Circuit breaker closed after recovery',
          name: this.name,
        });
      }
    }
  }

  private onFailure(): void {
    this.failures++;
    this.lastFailureTime = Date.now();
    this.recentFailures.push(Date.now());

    // Clean old failures outside monitoring window
    const cutoff = Date.now() - this.config.monitoringWindow;
    this.recentFailures = this.recentFailures.filter((time) => time > cutoff);

    // Check if we should open the circuit
    if (this.state === CircuitState.HALF_OPEN) {
      this.setState(CircuitState.OPEN);
      this.successes = 0;

      logger.warn({
        msg: 'Circuit breaker opened from HALF_OPEN after failure',
        name: this.name,
      });
    } else if (
      this.state === CircuitState.CLOSED &&
      this.recentFailures.length >= this.config.failureThreshold
    ) {
      this.setState(CircuitState.OPEN);

      logger.error({
        msg: 'Circuit breaker opened due to failure threshold',
        name: this.name,
        failures: this.failures,
        threshold: this.config.failureThreshold,
      });
    }
  }

  private setState(newState: CircuitState): void {
    const oldState = this.state;
    this.state = newState;
    this.lastStateChange = Date.now();

    if (oldState !== newState) {
      logger.info({
        msg: 'Circuit breaker state changed',
        name: this.name,
        from: oldState,
        to: newState,
      });
    }
  }

  /**
   * Get current stats
   */
  getStats(): CircuitBreakerStats {
    return {
      state: this.state,
      failures: this.failures,
      successes: this.successes,
      totalCalls: this.totalCalls,
      lastFailureTime: this.lastFailureTime,
      lastSuccessTime: this.lastSuccessTime,
      lastStateChange: this.lastStateChange,
    };
  }

  /**
   * Manually reset the circuit breaker
   */
  reset(): void {
    this.state = CircuitState.CLOSED;
    this.failures = 0;
    this.successes = 0;
    this.recentFailures = [];
    this.lastStateChange = Date.now();

    logger.info({
      msg: 'Circuit breaker manually reset',
      name: this.name,
    });
  }

  /**
   * Check if the circuit is allowing requests
   */
  isOperational(): boolean {
    return this.state !== CircuitState.OPEN;
  }
}

/**
 * Circuit Breaker Manager
 * Manages multiple circuit breakers for different parts of the system
 */
export class CircuitBreakerManager {
  private breakers: Map<string, CircuitBreaker> = new Map();

  /**
   * Get or create a circuit breaker
   */
  getBreaker(name: string, config: CircuitBreakerConfig): CircuitBreaker {
    if (!this.breakers.has(name)) {
      this.breakers.set(name, new CircuitBreaker(name, config));
    }
    return this.breakers.get(name)!;
  }

  /**
   * Get all breaker stats
   */
  getAllStats(): Record<string, CircuitBreakerStats> {
    const stats: Record<string, CircuitBreakerStats> = {};
    this.breakers.forEach((breaker, name) => {
      stats[name] = breaker.getStats();
    });
    return stats;
  }

  /**
   * Reset all breakers
   */
  resetAll(): void {
    this.breakers.forEach((breaker) => breaker.reset());
    logger.info('All circuit breakers reset');
  }

  /**
   * Check if all breakers are operational
   */
  areAllOperational(): boolean {
    return Array.from(this.breakers.values()).every((breaker) => breaker.isOperational());
  }
}

// Singleton instance
export const circuitBreakerManager = new CircuitBreakerManager();
