#!/usr/bin/env tsx
/**
 * Database Optimization Script
 * Performs periodic database maintenance:
 * - ANALYZE: Updates query planner statistics
 * - VACUUM: Rebuilds database file and reclaims space
 * - PRAGMA optimize: Runs automatic optimizations
 * - Index validation
 * - Performance reporting
 *
 * Usage:
 *   tsx src/scripts/optimize-db.ts [--vacuum] [--analyze] [--report]
 *
 * Examples:
 *   tsx src/scripts/optimize-db.ts --analyze      # Update statistics
 *   tsx src/scripts/optimize-db.ts --vacuum       # Rebuild database
 *   tsx src/scripts/optimize-db.ts --report       # Show performance report
 *   tsx src/scripts/optimize-db.ts --all          # Run all optimizations
 */

import { fileURLToPath } from 'url';
import { getDatabase, closeDatabase } from '../lib/database.js';
import { getLogger } from '../lib/logger.js';
import fs from 'fs';
import path from 'path';

const __filename = fileURLToPath(import.meta.url);

const logger = getLogger('optimize-db');

interface IndexInfo {
  name: string;
  table: string;
  unique: number;
  partial: number;
}

interface TableInfo {
  name: string;
  rowCount: number;
  sizeKB: number;
}

/**
 * Parse command line arguments
 */
function parseArgs() {
  const args = process.argv.slice(2);
  return {
    vacuum: args.includes('--vacuum') || args.includes('--all'),
    analyze: args.includes('--analyze') || args.includes('--all'),
    report: args.includes('--report') || args.includes('--all'),
    optimize: args.includes('--optimize') || args.includes('--all'),
    help: args.includes('--help') || args.includes('-h'),
  };
}

/**
 * Show help message
 */
function showHelp() {
  console.log(`
Database Optimization Script

Usage:
  tsx src/scripts/optimize-db.ts [options]

Options:
  --analyze     Update query planner statistics (recommended weekly)
  --vacuum      Rebuild database file and reclaim space (recommended monthly)
  --optimize    Run PRAGMA optimize (recommended daily)
  --report      Show performance and size report
  --all         Run all optimizations
  --help, -h    Show this help message

Examples:
  tsx src/scripts/optimize-db.ts --analyze
  tsx src/scripts/optimize-db.ts --vacuum
  tsx src/scripts/optimize-db.ts --all

Notes:
  - ANALYZE is fast and safe to run frequently
  - VACUUM can take time and requires exclusive access
  - Run optimizations during low-traffic periods
  `);
}

/**
 * Get all indexes in database
 */
function getIndexes(db: any): IndexInfo[] {
  const indexes = db
    .prepare(`
      SELECT name, tbl_name as table, "unique", partial
      FROM sqlite_master
      WHERE type = 'index'
      AND name NOT LIKE 'sqlite_%'
      ORDER BY tbl_name, name
    `)
    .all() as IndexInfo[];

  return indexes;
}

/**
 * Get table statistics
 */
function getTableStats(db: any): TableInfo[] {
  const tables = db
    .prepare(`
      SELECT name
      FROM sqlite_master
      WHERE type = 'table'
      AND name NOT LIKE 'sqlite_%'
      ORDER BY name
    `)
    .all() as { name: string }[];

  return tables.map((table) => {
    const countResult = db.prepare(`SELECT COUNT(*) as count FROM ${table.name}`).get() as { count: number };
    const rowCount = countResult.count;

    // Get page count and calculate approximate size
    const pageSize = 4096; // Default SQLite page size
    const estimatedPages = Math.ceil(rowCount / 10); // Rough estimate
    const sizeKB = Math.round((estimatedPages * pageSize) / 1024);

    return {
      name: table.name,
      rowCount,
      sizeKB,
    };
  });
}

/**
 * Run ANALYZE
 */
function runAnalyze(db: any) {
  console.log('Running ANALYZE...');
  const start = Date.now();

  db.prepare('ANALYZE').run();

  const duration = Date.now() - start;
  console.log(`✓ ANALYZE completed in ${duration}ms`);
  logger.info({ duration }, 'ANALYZE completed');
}

/**
 * Run VACUUM
 */
function runVacuum(db: any) {
  console.log('Running VACUUM...');
  console.log('Note: This may take several minutes and requires exclusive access.');
  const start = Date.now();

  db.prepare('VACUUM').run();

  const duration = Date.now() - start;
  console.log(`✓ VACUUM completed in ${(duration / 1000).toFixed(1)}s`);
  logger.info({ duration }, 'VACUUM completed');
}

/**
 * Run PRAGMA optimize
 */
function runOptimize(db: any) {
  console.log('Running PRAGMA optimize...');
  const start = Date.now();

  db.prepare('PRAGMA optimize').run();

  const duration = Date.now() - start;
  console.log(`✓ PRAGMA optimize completed in ${duration}ms`);
  logger.info({ duration }, 'PRAGMA optimize completed');
}

/**
 * Show database report
 */
function showReport(db: any) {
  console.log('\n=== Database Performance Report ===\n');

  // Get database file size
  const dbPath = path.join(process.cwd(), 'data', 'trades.db');
  const stats = fs.statSync(dbPath);
  const dbSizeMB = (stats.size / (1024 * 1024)).toFixed(2);

  console.log(`Database File: ${dbPath}`);
  console.log(`Database Size: ${dbSizeMB} MB`);
  console.log('');

  // Show table statistics
  console.log('=== Table Statistics ===\n');
  const tables = getTableStats(db);
  console.table(
    tables.map((t) => ({
      Table: t.name,
      Rows: t.rowCount.toLocaleString(),
      'Est. Size (KB)': t.sizeKB.toLocaleString(),
    }))
  );

  // Show index information
  console.log('\n=== Index Information ===\n');
  const indexes = getIndexes(db);
  console.log(`Total Indexes: ${indexes.length}`);
  console.log('');

  const indexesByTable = indexes.reduce((acc, idx) => {
    if (!acc[idx.table]) acc[idx.table] = [];
    acc[idx.table]!.push(idx);
    return acc;
  }, {} as Record<string, IndexInfo[]>);

  for (const [table, idxs] of Object.entries(indexesByTable)) {
    console.log(`${table}: ${idxs.length} indexes`);
    idxs.forEach((idx) => {
      const flags = [];
      if (idx.unique) flags.push('UNIQUE');
      if (idx.partial) flags.push('PARTIAL');
      const flagStr = flags.length > 0 ? ` (${flags.join(', ')})` : '';
      console.log(`  - ${idx.name}${flagStr}`);
    });
  }

  console.log('');
}

/**
 * Main execution
 */
async function main() {
  const options = parseArgs();

  if (options.help) {
    showHelp();
    process.exit(0);
  }

  console.log('NerdSignals V3 - Database Optimization\n');

  try {
    const db = getDatabase();

    // Show report first if requested
    if (options.report) {
      showReport(db);
    }

    // Run optimizations
    if (options.analyze) {
      runAnalyze(db);
    }

    if (options.optimize) {
      runOptimize(db);
    }

    if (options.vacuum) {
      runVacuum(db);
    }

    // If no options specified, show help
    if (!options.analyze && !options.vacuum && !options.optimize && !options.report) {
      console.log('No options specified. Use --help for usage information.\n');
      console.log('Quick start: tsx src/scripts/optimize-db.ts --analyze\n');
    }

    console.log('\n✓ Database optimization complete\n');

    closeDatabase();
    process.exit(0);
  } catch (error) {
    console.error('✗ Database optimization failed:', error);
    logger.error({ error }, 'Database optimization failed');
    process.exit(1);
  }
}

// Run ONLY when executed directly. The old check compared import.meta.url
// against itself and was always true, so importing this module would have
// run the optimization as a side effect.
const isRunDirectly =
  typeof process.argv[1] === 'string' && path.resolve(process.argv[1]) === __filename;

if (isRunDirectly) {
  main();
}
