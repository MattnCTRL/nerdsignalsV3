#!/usr/bin/env node
/**
 * Price Analyzer Service - Main Entry Point
 *
 * Standalone service that runs the price analyzer for
 * real-time statistical analysis of price data.
 */

import { loadConfig } from '../lib/config-loader.js';
import { initializeDatabase } from '../lib/database.js';
import { createLogger } from '../lib/logger.js';
import { PriceAnalyzer } from './price-analyzer.js';
import { createErrorHandler, setupGlobalErrorHandlers, ErrorCategory, ErrorSeverity } from '../lib/error-handler.js';

const logger = createLogger({ service: 'price-analyzer' });
const errorHandler = createErrorHandler('price-analyzer');

// Setup global error handlers
setupGlobalErrorHandlers('price-analyzer');

async function main() {
  let analyzer: PriceAnalyzer | null = null;

  try {
    logger.info('Price Analyzer Service Starting...');

    // Load configuration
    const config = loadConfig();
    logger.info('Configuration loaded');

    // Initialize database
    initializeDatabase(config);
    logger.info('Database initialized');

    // Get service configuration from environment or use defaults
    const window = process.env.ANALYZER_WINDOW
      ? parseInt(process.env.ANALYZER_WINDOW)
      : 120;

    const alpha = process.env.ANALYZER_ALPHA
      ? parseFloat(process.env.ANALYZER_ALPHA)
      : 0.3;

    const refreshSeconds = process.env.ANALYZER_REFRESH
      ? parseFloat(process.env.ANALYZER_REFRESH)
      : 30;

    const writeToDb = process.env.ANALYZER_WRITE_DB !== 'false';

    // Create and start the analyzer
    analyzer = new PriceAnalyzer(
      window,
      alpha,
      refreshSeconds,
      writeToDb
    );

    await analyzer.start();

    logger.info('Price Analyzer Service started successfully');
    logger.info(`Window: ${window}, Alpha: ${alpha}, Refresh: ${refreshSeconds}s, Write DB: ${writeToDb}`);

    // Handle shutdown signals
    const handleShutdown = async (signal: string) => {
      logger.info(`Received ${signal} signal - shutting down gracefully...`);

      if (analyzer) {
        analyzer.stop();
      }

      logger.info('Price Analyzer Service stopped');
      process.exit(0);
    };

    process.on('SIGTERM', () => handleShutdown('SIGTERM'));
    process.on('SIGINT', () => handleShutdown('SIGINT'));

    // Keep process alive
    await new Promise(() => {});

  } catch (error) {
    logger.fatal({ error }, 'Fatal error in Price Analyzer Service');
    errorHandler.handle(
      error as Error,
      ErrorCategory.SYSTEM,
      ErrorSeverity.FATAL,
      { service: 'price-analyzer' }
    );

    if (analyzer) {
      analyzer.stop();
    }

    process.exit(1);
  }
}

main();
