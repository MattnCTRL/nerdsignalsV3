/**
 * Database Migration: Add Settings Profiles Table
 *
 * Run this script to add the settings_profiles table to your database:
 * npx tsx schema/migrate-settings-profiles.ts
 */

import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const DB_PATH = join(__dirname, '..', 'data', 'nerdsignals.db');

function main() {
  console.log('Running settings_profiles table migration...');
  console.log(`Database: ${DB_PATH}`);

  const db = new Database(DB_PATH);

  try {
    // Check if table already exists
    const tableExists = db.prepare(`
      SELECT name FROM sqlite_master WHERE type='table' AND name='settings_profiles'
    `).get();

    if (tableExists) {
      console.log('✓ settings_profiles table already exists, skipping migration');
      db.close();
      return;
    }

    // Create the settings_profiles table
    db.exec(`
      -- Settings profiles for testing and backtesting
      CREATE TABLE IF NOT EXISTS settings_profiles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        profile_name TEXT UNIQUE NOT NULL,        -- User-defined profile name
        description TEXT,                         -- Optional description
        config_snapshot TEXT NOT NULL,            -- JSON: Full config snapshot
        is_active INTEGER DEFAULT 0 CHECK(is_active IN (0, 1)),  -- Currently active profile
        created_at INTEGER DEFAULT (strftime('%s', 'now') * 1000),
        updated_at INTEGER DEFAULT (strftime('%s', 'now') * 1000)
      );

      CREATE INDEX IF NOT EXISTS idx_settings_profiles_name ON settings_profiles(profile_name);
      CREATE INDEX IF NOT EXISTS idx_settings_profiles_active ON settings_profiles(is_active);
      CREATE INDEX IF NOT EXISTS idx_settings_profiles_created_at ON settings_profiles(created_at DESC);
    `);

    console.log('✓ Successfully created settings_profiles table');
    console.log('✓ Migration complete!');

    db.close();
  } catch (error) {
    console.error('✗ Migration failed:', error);
    db.close();
    process.exit(1);
  }
}

main();
