/**
 * In-memory SQLite database for execution tests, initialized from the
 * canonical schema file (schema/database.sql).
 */

import Database from 'better-sqlite3';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';

const schemaPath = fileURLToPath(new URL('../../schema/database.sql', import.meta.url));

export function createTestDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(readFileSync(schemaPath, 'utf-8'));
  return db;
}
