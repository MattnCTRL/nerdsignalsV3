/**
 * Filesystem Routes
 * API endpoints for scanning and analyzing project files
 */

import { Router, type Request, type Response } from 'express';
import { promises as fs } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getLogger } from '../../lib/logger.js';

const logger = getLogger('filesystem-routes');
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Get project root (go up from src/api/routes to root)
const PROJECT_ROOT = path.resolve(__dirname, '../../..');

interface FileNode {
  id: string;
  path: string;
  name: string;
  type: 'file' | 'directory';
  extension?: string;
  size?: number;
  hasErrorLogging: boolean;
  linesOfCode?: number;
  lastModified?: number;
}

interface FileScanResult {
  files: FileNode[];
  totalFiles: number;
  totalDirectories: number;
  scannedAt: number;
}

// Directories to exclude from scanning
const EXCLUDED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  'coverage',
  '.cache',
  '.vscode',
  '.idea',
  'tmp',
  'temp',
]);

// File extensions to scan
const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.json',
  '.sql',
  '.md',
  '.yml',
  '.yaml',
  '.sh',
  '.html',
  '.css',
  '.scss',
  '.graphql',
  '.prisma',
  '.toml',
  '.xml',
  '.env',
]);

/**
 * Check if file has error logging
 */
async function hasErrorLogging(filePath: string): Promise<boolean> {
  try {
    const content = await fs.readFile(filePath, 'utf-8');

    // Check for common error logging patterns
    const patterns = [
      /console\.error/i,
      /logger\.error/i,
      /\.error\(/i,
      /throw new Error/i,
      /catch\s*\(/i,
      /\.catch\(/i,
      /try\s*{/i,
    ];

    return patterns.some(pattern => pattern.test(content));
  } catch (error) {
    logger.error({ error, filePath }, 'Error checking file for error logging');
    return false;
  }
}

/**
 * Get lines of code in a file
 */
async function getLinesOfCode(filePath: string): Promise<number> {
  try {
    const content = await fs.readFile(filePath, 'utf-8');
    return content.split('\n').length;
  } catch (error) {
    logger.error({ error, filePath }, 'Error counting lines of code');
    return 0;
  }
}

/**
 * Recursively scan directory
 */
async function scanDirectory(
  dirPath: string,
  relativeTo: string = PROJECT_ROOT
): Promise<FileNode[]> {
  const results: FileNode[] = [];

  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      const relativePath = path.relative(relativeTo, fullPath);

      // Skip excluded directories
      if (entry.isDirectory() && EXCLUDED_DIRS.has(entry.name)) {
        continue;
      }

      if (entry.isDirectory()) {
        // Add directory node
        results.push({
          id: relativePath,
          path: relativePath,
          name: entry.name,
          type: 'directory',
          hasErrorLogging: false,
        });

        // Recursively scan subdirectory
        const subFiles = await scanDirectory(fullPath, relativeTo);
        results.push(...subFiles);
      } else {
        // Check if it's a code file
        const ext = path.extname(entry.name);
        if (!CODE_EXTENSIONS.has(ext)) {
          continue;
        }

        // Get file stats
        const stats = await fs.stat(fullPath);

        // Check for error logging (only for code files)
        const hasErrors = await hasErrorLogging(fullPath);
        const loc = await getLinesOfCode(fullPath);

        results.push({
          id: relativePath,
          path: relativePath,
          name: entry.name,
          type: 'file',
          extension: ext,
          size: stats.size,
          hasErrorLogging: hasErrors,
          linesOfCode: loc,
          lastModified: stats.mtimeMs,
        });
      }
    }
  } catch (error) {
    logger.error({ error, dirPath }, 'Error scanning directory');
  }

  return results;
}

/**
 * Create filesystem router
 */
export function createFilesystemRouter(): Router {
  const router = Router();

  /**
   * GET /api/filesystem/scan
   * Scan all project files
   */
  router.get('/scan', async (_req: Request, res: Response) => {
    try {
      logger.info({ projectRoot: PROJECT_ROOT }, 'Starting filesystem scan...');
      const startTime = Date.now();

      const files = await scanDirectory(PROJECT_ROOT);

      const totalFiles = files.filter(f => f.type === 'file').length;
      const totalDirectories = files.filter(f => f.type === 'directory').length;

      const result: FileScanResult = {
        files,
        totalFiles,
        totalDirectories,
        scannedAt: Date.now(),
      };

      logger.info(
        {
          totalFiles,
          totalDirectories,
          duration: Date.now() - startTime,
          sampleFiles: files.slice(0, 5).map(f => f.path),
        },
        'Filesystem scan completed'
      );

      res.json(result);
    } catch (error) {
      logger.error({ error }, 'Error scanning filesystem');
      res.status(500).json({
        error: 'Failed to scan filesystem',
        code: 'SCAN_ERROR',
        timestamp: Date.now(),
      });
    }
  });

  /**
   * GET /api/filesystem/files-without-logging
   * Get all files that lack error logging
   */
  router.get('/files-without-logging', async (_req: Request, res: Response) => {
    try {
      const files = await scanDirectory(PROJECT_ROOT);

      const filesWithoutLogging = files.filter(
        f => f.type === 'file' && !f.hasErrorLogging && f.extension !== '.json'
      );

      res.json({
        files: filesWithoutLogging,
        count: filesWithoutLogging.length,
        timestamp: Date.now(),
      });
    } catch (error) {
      logger.error({ error }, 'Error finding files without logging');
      res.status(500).json({
        error: 'Failed to scan for files without logging',
        code: 'SCAN_ERROR',
        timestamp: Date.now(),
      });
    }
  });

  return router;
}
