/**
 * Database Backup Script
 *
 * Creates timestamped backups of the database and state files.
 * Can be run manually or as a cron job.
 */

import { existsSync } from 'fs';
import { mkdir, copyFile, readdir, stat, unlink } from 'fs/promises';
import { join } from 'path';
import { getLogger } from '../lib/logger.js';
import { config } from 'dotenv';

const logger = getLogger('backup');

config();

const DATA_DIR = process.env.DATA_DIR || './data';
const STATE_DIR = process.env.STATE_DIR || './state';
const BACKUP_DIR = process.env.BACKUP_DIR || './backups';
const MAX_BACKUPS = parseInt(process.env.MAX_BACKUPS || '30', 10);

interface BackupResult {
  timestamp: number;
  files: string[];
  size: number;
}

async function ensureBackupDir(): Promise<void> {
  if (!existsSync(BACKUP_DIR)) {
    await mkdir(BACKUP_DIR, { recursive: true });
    logger.info({ msg: 'Created backup directory', path: BACKUP_DIR });
  }
}

async function getFileSize(filePath: string): Promise<number> {
  try {
    const stats = await stat(filePath);
    return stats.size;
  } catch {
    return 0;
  }
}

async function createBackup(): Promise<BackupResult> {
  await ensureBackupDir();

  const timestamp = Date.now();
  const dateStr = new Date(timestamp).toISOString().replace(/[:.]/g, '-');
  const backupSubDir = join(BACKUP_DIR, dateStr);

  await mkdir(backupSubDir, { recursive: true });

  const backedUpFiles: string[] = [];
  let totalSize = 0;

  // Backup database
  const dbPath = join(DATA_DIR, 'trades.db');
  if (existsSync(dbPath)) {
    const backupDbPath = join(backupSubDir, 'trades.db');
    await copyFile(dbPath, backupDbPath);
    const size = await getFileSize(backupDbPath);
    backedUpFiles.push('trades.db');
    totalSize += size;
    logger.info({ msg: 'Backed up database', size, path: backupDbPath });
  }

  // Backup database WAL file
  const walPath = join(DATA_DIR, 'trades.db-wal');
  if (existsSync(walPath)) {
    const backupWalPath = join(backupSubDir, 'trades.db-wal');
    await copyFile(walPath, backupWalPath);
    const size = await getFileSize(backupWalPath);
    backedUpFiles.push('trades.db-wal');
    totalSize += size;
  }

  // Backup database SHM file
  const shmPath = join(DATA_DIR, 'trades.db-shm');
  if (existsSync(shmPath)) {
    const backupShmPath = join(backupSubDir, 'trades.db-shm');
    await copyFile(shmPath, backupShmPath);
    const size = await getFileSize(backupShmPath);
    backedUpFiles.push('trades.db-shm');
    totalSize += size;
  }

  // Backup state file
  const statePath = join(STATE_DIR, 'state.json');
  if (existsSync(statePath)) {
    const backupStatePath = join(backupSubDir, 'state.json');
    await copyFile(statePath, backupStatePath);
    const size = await getFileSize(backupStatePath);
    backedUpFiles.push('state.json');
    totalSize += size;
    logger.info({ msg: 'Backed up state', size, path: backupStatePath });
  }

  // Backup config file
  const configPath = join(process.cwd(), 'config/config.json');
  if (existsSync(configPath)) {
    const backupConfigPath = join(backupSubDir, 'config.json');
    await copyFile(configPath, backupConfigPath);
    const size = await getFileSize(backupConfigPath);
    backedUpFiles.push('config.json');
    totalSize += size;
    logger.info({ msg: 'Backed up config', size, path: backupConfigPath });
  }

  return {
    timestamp,
    files: backedUpFiles,
    size: totalSize,
  };
}

async function cleanOldBackups(): Promise<number> {
  await ensureBackupDir();

  const entries = await readdir(BACKUP_DIR);
  const backupDirs = await Promise.all(
    entries.map(async (entry) => {
      const fullPath = join(BACKUP_DIR, entry);
      const stats = await stat(fullPath);
      return {
        name: entry,
        path: fullPath,
        isDirectory: stats.isDirectory(),
        mtime: stats.mtime.getTime(),
      };
    })
  );

  // Filter for directories only and sort by modification time (oldest first)
  const sortedBackups = backupDirs
    .filter((b) => b.isDirectory)
    .sort((a, b) => a.mtime - b.mtime);

  const toDelete = sortedBackups.slice(0, Math.max(0, sortedBackups.length - MAX_BACKUPS));

  for (const backup of toDelete) {
    try {
      // Delete all files in the backup directory
      const files = await readdir(backup.path);
      for (const file of files) {
        await unlink(join(backup.path, file));
      }
      // Remove the directory
      await import('fs/promises').then((fs) => fs.rmdir(backup.path));
      logger.info({ msg: 'Deleted old backup', path: backup.path });
    } catch (error) {
      logger.error({ msg: 'Failed to delete old backup', path: backup.path, error });
    }
  }

  return toDelete.length;
}

async function listBackups(): Promise<Array<{ name: string; size: number; date: Date }>> {
  await ensureBackupDir();

  const entries = await readdir(BACKUP_DIR);
  const backups = await Promise.all(
    entries.map(async (entry) => {
      const fullPath = join(BACKUP_DIR, entry);
      const stats = await stat(fullPath);

      if (!stats.isDirectory()) {
        return null;
      }

      // Calculate total size of backup
      const files = await readdir(fullPath);
      let totalSize = 0;
      for (const file of files) {
        const fileStats = await stat(join(fullPath, file));
        totalSize += fileStats.size;
      }

      return {
        name: entry,
        size: totalSize,
        date: stats.mtime,
      };
    })
  );

  return backups.filter((b) => b !== null) as Array<{ name: string; size: number; date: Date }>;
}

async function main() {
  const command = process.argv[2] || 'create';

  try {
    if (command === 'create') {
      logger.info('Creating backup...');
      const result = await createBackup();
      console.log('✅ Backup created successfully');
      console.log(`Files: ${result.files.join(', ')}`);
      console.log(`Size: ${(result.size / 1024 / 1024).toFixed(2)} MB`);
      console.log(`Time: ${new Date(result.timestamp).toISOString()}`);

      // Clean old backups
      const deleted = await cleanOldBackups();
      if (deleted > 0) {
        console.log(`🗑️  Deleted ${deleted} old backup(s)`);
      }
    } else if (command === 'list') {
      const backups = await listBackups();
      console.log(`Found ${backups.length} backup(s):\n`);
      backups
        .sort((a, b) => b.date.getTime() - a.date.getTime())
        .forEach((backup) => {
          console.log(`  ${backup.name}`);
          console.log(`    Size: ${(backup.size / 1024 / 1024).toFixed(2)} MB`);
          console.log(`    Date: ${backup.date.toISOString()}`);
          console.log('');
        });
    } else if (command === 'clean') {
      logger.info('Cleaning old backups...');
      const deleted = await cleanOldBackups();
      console.log(`✅ Deleted ${deleted} old backup(s)`);
    } else {
      console.error('Unknown command. Use: create, list, or clean');
      process.exit(1);
    }
  } catch (error) {
    logger.error({ msg: 'Backup operation failed', error });
    console.error('❌ Error:', error);
    process.exit(1);
  }
}

// Run if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    logger.error({ msg: 'Fatal error in backup script', error });
    process.exit(1);
  });
}

export { createBackup, cleanOldBackups, listBackups };
