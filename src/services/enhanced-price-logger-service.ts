#!/usr/bin/env node
/**
 * Enhanced Price Logger Service - Main Entry Point
 *
 * Standalone service that runs the enhanced price logger with
 * circuit breaker, fallback APIs, and outlier filtering.
 */

import { loadConfig } from '../lib/config-loader.js';
import { initializeDatabase } from '../lib/database.js';
import { createLogger } from '../lib/logger.js';
import { EnhancedPriceLogger } from './enhanced-price-logger.js';
import { createErrorHandler, setupGlobalErrorHandlers, ErrorCategory, ErrorSeverity } from '../lib/error-handler.js';

const logger = createLogger({ service: 'enhanced-price-logger' });
const errorHandler = createErrorHandler('enhanced-price-logger');

// Setup global error handlers
setupGlobalErrorHandlers('enhanced-price-logger');

async function main() {
  let priceLogger: EnhancedPriceLogger | null = null;

  try {
    logger.info('Enhanced Price Logger Service Starting...');

    // Load configuration
    const config = loadConfig();
    logger.info('Configuration loaded');

    // Initialize database
    initializeDatabase(config);
    logger.info('Database initialized');

    // Get service configuration
    const cacheTtlSeconds = process.env.PRICE_CACHE_TTL
      ? parseFloat(process.env.PRICE_CACHE_TTL)
      : 2.0;

    const useOutlierFilter = process.env.USE_OUTLIER_FILTER === 'true';

    // Create and start the price logger
    priceLogger = new EnhancedPriceLogger(
      config,
      cacheTtlSeconds,
      useOutlierFilter
    );

    await priceLogger.start();

    logger.info('Enhanced Price Logger Service started successfully');
    logger.info(`Cache TTL: ${cacheTtlSeconds}s, Outlier Filter: ${useOutlierFilter}`);

    // Handle shutdown signals
    const handleShutdown = async (signal: string) => {
      logger.info(`Received ${signal} signal - shutting down gracefully...`);

      if (priceLogger) {
        priceLogger.stop();
      }

      logger.info('Enhanced Price Logger Service stopped');
      process.exit(0);
    };

    process.on('SIGTERM', () => handleShutdown('SIGTERM'));
    process.on('SIGINT', () => handleShutdown('SIGINT'));

    // Keep process alive
    await new Promise(() => {});

  } catch (error) {
    logger.fatal({ error }, 'Fatal error in Enhanced Price Logger Service');
    errorHandler.handle(
      error as Error,
      ErrorCategory.SYSTEM,
      ErrorSeverity.FATAL,
      { service: 'enhanced-price-logger' }
    );

    if (priceLogger) {
      priceLogger.stop();
    }

    process.exit(1);
  }
}

main();
