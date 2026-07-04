/**
 * Initialize Database
 * Creates database and runs schema
 */

import { resolve } from 'path';
import { mkdirSync, existsSync } from 'fs';
import { dirname } from 'path';
import { loadConfig } from '../lib/config-loader.js';
import { initializeDatabase, runSchema, closeDatabase } from '../lib/database.js';
import { getLogger } from '../lib/logger.js';

const logger = getLogger('init-db');

async function main() {
  logger.info('Starting database initialization');

  try {
    // Load configuration
    const config = loadConfig();
    const dbPath = resolve(process.cwd(), config.database.path);

    // Ensure data directory exists
    const dataDir = dirname(dbPath);
    if (!existsSync(dataDir)) {
      logger.info({ dir: dataDir }, 'Creating data directory');
      mkdirSync(dataDir, { recursive: true });
    }

    // Initialize database
    initializeDatabase(config);

    // Run schema
    runSchema();

    logger.info('Database initialized successfully');
    logger.info(`Database location: ${dbPath}`);

    // Close connection
    closeDatabase();

    process.exit(0);
  } catch (error) {
    logger.fatal({ error }, 'Database initialization failed');
    process.exit(1);
  }
}

main();
