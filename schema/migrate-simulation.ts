#!/usr/bin/env tsx
/**
 * Database Migration Script for Simulated Trading Feature
 *
 * This script adds:
 * - simulated column to fills table
 * - simulated_wallet table for paper trading balances
 *
 * Usage: npx tsx schema/migrate-simulation.ts
 */

import Database from 'better-sqlite3';
import { readFileSync, existsSync } from 'fs';
import { resolve } from 'path';

// Load config to get database path
const configPath = resolve(process.cwd(), 'config/config.json');
if (!existsSync(configPath)) {
  console.error('❌ Config file not found at:', configPath);
  process.exit(1);
}

const config = JSON.parse(readFileSync(configPath, 'utf-8'));
const dbPath = resolve(process.cwd(), config.database.path);

if (!existsSync(dbPath)) {
  console.error('❌ Database file not found at:', dbPath);
  console.error('Please run the system first to initialize the database.');
  process.exit(1);
}

console.log('🔧 Starting database migration for simulated trading...');
console.log('📁 Database path:', dbPath);

const db = new Database(dbPath);

try {
  // Check if migration is already applied
  const tableInfo = db.pragma('table_info(fills)');
  const hasSimulatedColumn = tableInfo.some((col: any) => col.name === 'simulated');

  if (hasSimulatedColumn) {
    console.log('⚠️  Migration already applied - simulated column exists in fills table');
  } else {
    // Add simulated column to fills
    console.log('➕ Adding simulated column to fills table...');
    db.exec(`
      ALTER TABLE fills ADD COLUMN simulated INTEGER DEFAULT 0 CHECK(simulated IN (0, 1));
    `);
    console.log('✅ Added simulated column to fills table');

    // Create index
    console.log('➕ Creating index on simulated column...');
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_fills_simulated ON fills(simulated);
    `);
    console.log('✅ Created index on simulated column');
  }

  // Check if simulated_wallet table exists
  const tables = db.prepare(`
    SELECT name FROM sqlite_master WHERE type='table' AND name='simulated_wallet'
  `).all();

  if (tables.length > 0) {
    console.log('⚠️  simulated_wallet table already exists');
  } else {
    // Create simulated_wallet table
    console.log('➕ Creating simulated_wallet table...');
    db.exec(`
      CREATE TABLE IF NOT EXISTS simulated_wallet (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        sol_balance REAL NOT NULL DEFAULT 10.0,
        usdc_balance REAL NOT NULL DEFAULT 10000.0,
        last_updated INTEGER NOT NULL,
        created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
      );
    `);
    console.log('✅ Created simulated_wallet table');

    // Seed initial balances
    console.log('➕ Seeding initial simulated balances...');
    const initialSol = config.simulation?.initial_sol_balance || 10.0;
    const initialUsdc = config.simulation?.initial_usdc_balance || 10000.0;

    db.prepare(`
      INSERT OR IGNORE INTO simulated_wallet (id, sol_balance, usdc_balance, last_updated)
      VALUES (1, ?, ?, ?)
    `).run(initialSol, initialUsdc, Date.now());
    console.log(`✅ Seeded initial balances: ${initialSol} SOL, ${initialUsdc} USDC`);
  }

  // Verify migration
  console.log('\n🔍 Verifying migration...');
  const fillsTableInfo = db.pragma('table_info(fills)');
  const simulatedCol = fillsTableInfo.find((col: any) => col.name === 'simulated');

  if (!simulatedCol) {
    throw new Error('Migration verification failed: simulated column not found');
  }

  const walletRow = db.prepare('SELECT * FROM simulated_wallet WHERE id = 1').get();
  if (!walletRow) {
    throw new Error('Migration verification failed: simulated_wallet row not found');
  }

  console.log('✅ Migration verification passed');
  console.log('\n📊 Current simulated wallet balances:');
  console.log(`   SOL:  ${(walletRow as any).sol_balance}`);
  console.log(`   USDC: ${(walletRow as any).usdc_balance}`);

  console.log('\n✨ Migration completed successfully!');
  console.log('\n📝 Next steps:');
  console.log('   1. Update config/config.json to add simulation configuration');
  console.log('   2. Restart trading-runner service');
  console.log('   3. Use API endpoints to enable/disable simulation mode');

} catch (error) {
  console.error('\n❌ Migration failed:', error);
  process.exit(1);
} finally {
  db.close();
}
