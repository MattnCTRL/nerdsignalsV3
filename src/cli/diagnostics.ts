#!/usr/bin/env node
/**
 * Diagnostic CLI Tool
 *
 * Comprehensive error and log inspection tool for NerdSignals V3
 * Allows querying, filtering, and analyzing all errors and logs from the database
 *
 * Usage:
 *   npm run diagnostics                      # Interactive mode
 *   npm run diagnostics errors               # List recent errors
 *   npm run diagnostics errors --critical    # List critical errors only
 *   npm run diagnostics errors --service=jupiter-client  # Filter by service
 *   npm run diagnostics errors --category=NETWORK        # Filter by category
 *   npm run diagnostics errors --last=1h     # Errors from last hour
 *   npm run diagnostics stats                # Error statistics
 *   npm run diagnostics audit                # Audit log query
 *   npm run diagnostics health               # Service health check
 */

import { getDatabase, initializeDatabase } from '../lib/database.js';
import { ErrorHandler, ErrorSeverity, ErrorCategory } from '../lib/error-handler.js';
import { AuditLogger, AuditEventType, AuditSeverity } from '../lib/audit-logger.js';
import { loadConfig } from '../lib/config-loader.js';

// Colors for terminal output
const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
};

function colorize(text: string, color: keyof typeof colors): string {
  return `${colors[color]}${text}${colors.reset}`;
}

function parseTimeRange(range: string): number {
  const units: Record<string, number> = {
    'm': 60 * 1000,
    'h': 60 * 60 * 1000,
    'd': 24 * 60 * 60 * 1000,
    'w': 7 * 24 * 60 * 60 * 1000,
  };

  const match = range.match(/^(\d+)([mhdw])$/);
  if (!match) {
    throw new Error('Invalid time range format. Use: 1m, 1h, 1d, 1w');
  }

  const [, amount, unit] = match;
  if (!amount || !unit || !(unit in units)) {
    throw new Error('Invalid time range format. Use: 1m, 1h, 1d, 1w');
  }
  const multiplier = units[unit as keyof typeof units];
  if (multiplier === undefined) {
    throw new Error('Invalid time range format. Use: 1m, 1h, 1d, 1w');
  }
  return Date.now() - parseInt(amount) * multiplier;
}

function formatTimestamp(timestamp: number): string {
  const date = new Date(timestamp);
  return date.toISOString().replace('T', ' ').substring(0, 19);
}

function getSeverityColor(severity: string): keyof typeof colors {
  switch (severity) {
    case 'FATAL':
    case 'CRITICAL':
      return 'red';
    case 'ERROR':
      return 'yellow';
    case 'WARNING':
      return 'magenta';
    case 'INFO':
      return 'cyan';
    case 'DEBUG':
      return 'white';
    default:
      return 'white';
  }
}

async function listErrors(options: {
  severity?: ErrorSeverity;
  category?: ErrorCategory;
  service?: string;
  since?: number;
  limit?: number;
  resolved?: boolean;
}) {
  const config = await loadConfig();
  initializeDatabase(config);

  const errorHandler = new ErrorHandler('diagnostics-cli');
  const errors = errorHandler.queryErrors(options);

  if (errors.length === 0) {
    console.log(colorize('\n✓ No errors found matching criteria', 'green'));
    return;
  }

  console.log(colorize(`\n📋 Found ${errors.length} error(s):\n`, 'bright'));

  for (const error of errors) {
    const severityColor = getSeverityColor(error.severity);
    const resolvedMark = error.resolved ? colorize('✓', 'green') : colorize('✗', 'red');

    console.log(colorize(`${'─'.repeat(80)}`, 'blue'));
    console.log(`${resolvedMark} ${colorize(`[${error.id}]`, 'cyan')} ${colorize(error.severity, severityColor)} | ${colorize(error.category, 'magenta')} | ${error.service}`);
    console.log(`   ${colorize('Time:', 'bright')} ${formatTimestamp(error.timestamp)}`);
    console.log(`   ${colorize('Message:', 'bright')} ${error.message}`);

    if (error.operation) {
      console.log(`   ${colorize('Operation:', 'bright')} ${error.operation}`);
    }

    if (error.correlation_id) {
      console.log(`   ${colorize('Correlation ID:', 'bright')} ${error.correlation_id}`);
    }

    if (error.context) {
      try {
        const context = JSON.parse(error.context);
        if (Object.keys(context).length > 0) {
          console.log(`   ${colorize('Context:', 'bright')} ${JSON.stringify(context, null, 2).split('\n').map((line, i) => i === 0 ? line : '              ' + line).join('\n')}`);
        }
      } catch (e) {
        // Ignore JSON parse errors
      }
    }

    if (error.stack && (options.severity === ErrorSeverity.FATAL || options.severity === ErrorSeverity.CRITICAL)) {
      console.log(`   ${colorize('Stack:', 'bright')}`);
      console.log(colorize(error.stack.split('\n').map(line => '      ' + line).join('\n'), 'white'));
    }

    console.log('');
  }
}

async function showStats(since?: number) {
  const config = await loadConfig();
  initializeDatabase(config);
  const db = getDatabase();

  console.log(colorize('\n📊 Error Statistics\n', 'bright'));

  // Build WHERE clause
  const whereClause = since ? `WHERE timestamp >= ${since}` : '';

  // Total errors
  const totalResult = db.prepare(`SELECT COUNT(*) as count FROM errors ${whereClause}`).get() as { count: number };
  console.log(`${colorize('Total Errors:', 'bright')} ${totalResult.count}`);

  // Errors by severity
  console.log(colorize('\nBy Severity:', 'bright'));
  const bySeverity = db.prepare(`
    SELECT severity, COUNT(*) as count
    FROM errors ${whereClause}
    GROUP BY severity
    ORDER BY
      CASE severity
        WHEN 'FATAL' THEN 1
        WHEN 'CRITICAL' THEN 2
        WHEN 'ERROR' THEN 3
        WHEN 'WARNING' THEN 4
        WHEN 'INFO' THEN 5
        WHEN 'DEBUG' THEN 6
      END
  `).all() as Array<{ severity: string; count: number }>;

  for (const row of bySeverity) {
    const color = getSeverityColor(row.severity);
    console.log(`  ${colorize(row.severity.padEnd(10), color)} ${row.count}`);
  }

  // Errors by category
  console.log(colorize('\nBy Category:', 'bright'));
  const byCategory = db.prepare(`
    SELECT category, COUNT(*) as count
    FROM errors ${whereClause}
    GROUP BY category
    ORDER BY count DESC
    LIMIT 10
  `).all() as Array<{ category: string; count: number }>;

  for (const row of byCategory) {
    console.log(`  ${colorize(row.category.padEnd(25), 'cyan')} ${row.count}`);
  }

  // Errors by service
  console.log(colorize('\nBy Service:', 'bright'));
  const byService = db.prepare(`
    SELECT service, COUNT(*) as count
    FROM errors ${whereClause}
    GROUP BY service
    ORDER BY count DESC
    LIMIT 10
  `).all() as Array<{ service: string; count: number }>;

  for (const row of byService) {
    console.log(`  ${colorize(row.service.padEnd(25), 'magenta')} ${row.count}`);
  }

  // Unresolved errors
  const unresolvedResult = db.prepare(`
    SELECT COUNT(*) as count FROM errors ${whereClause}${whereClause ? ' AND' : 'WHERE'} resolved = 0
  `).get() as { count: number };
  console.log(colorize(`\n⚠️  Unresolved Errors: ${unresolvedResult.count}`, unresolvedResult.count > 0 ? 'yellow' : 'green'));

  // Recent critical/fatal errors
  const criticalErrors = db.prepare(`
    SELECT * FROM errors
    ${whereClause}${whereClause ? ' AND' : 'WHERE'} severity IN ('FATAL', 'CRITICAL')
    ORDER BY timestamp DESC
    LIMIT 5
  `).all() as Array<{ id: number; timestamp: number; severity: string; category: string; service: string; message: string }>;

  if (criticalErrors.length > 0) {
    console.log(colorize('\n🚨 Recent Critical/Fatal Errors:', 'red'));
    for (const error of criticalErrors) {
      console.log(`  [${error.id}] ${formatTimestamp(error.timestamp)} | ${error.service} | ${error.message.substring(0, 60)}${error.message.length > 60 ? '...' : ''}`);
    }
  }

  console.log('');
}

async function queryAudit(options: {
  eventType?: AuditEventType;
  severity?: AuditSeverity;
  userId?: string;
  from?: number;
  to?: number;
  limit?: number;
}) {
  const config = await loadConfig();
  initializeDatabase(config);

  const logs = AuditLogger.query(options);

  if (logs.length === 0) {
    console.log(colorize('\n✓ No audit logs found matching criteria', 'green'));
    return;
  }

  console.log(colorize(`\n📜 Found ${logs.length} audit log(s):\n`, 'bright'));

  for (const log of logs) {
    const severityColor = getSeverityColor(log.severity);
    const successMark = log.success ? colorize('✓', 'green') : colorize('✗', 'red');

    console.log(colorize(`${'─'.repeat(80)}`, 'blue'));
    console.log(`${successMark} ${colorize(log.eventType, 'cyan')} | ${colorize(log.severity, severityColor)}`);
    console.log(`   ${colorize('Time:', 'bright')} ${formatTimestamp(log.timestamp)}`);
    console.log(`   ${colorize('Action:', 'bright')} ${log.action}`);

    if (log.userId) {
      console.log(`   ${colorize('User ID:', 'bright')} ${log.userId}`);
    }

    if (log.ipAddress) {
      console.log(`   ${colorize('IP Address:', 'bright')} ${log.ipAddress}`);
    }

    if (log.resource) {
      console.log(`   ${colorize('Resource:', 'bright')} ${log.resource}`);
    }

    if (log.oldValue && log.newValue) {
      console.log(`   ${colorize('Change:', 'bright')} ${log.oldValue} → ${log.newValue}`);
    }

    if (!log.success && log.errorMessage) {
      console.log(`   ${colorize('Error:', 'bright')} ${log.errorMessage}`);
    }

    console.log('');
  }
}

async function checkHealth() {
  const config = await loadConfig();
  initializeDatabase(config);
  const db = getDatabase();

  console.log(colorize('\n🏥 System Health Check\n', 'bright'));

  // Recent errors (last hour)
  const oneHourAgo = Date.now() - 60 * 60 * 1000;
  const recentErrors = db.prepare(`
    SELECT severity, COUNT(*) as count
    FROM errors
    WHERE timestamp >= ?
    GROUP BY severity
  `).all(oneHourAgo) as Array<{ severity: string; count: number }>;

  console.log(colorize('Errors (Last Hour):', 'bright'));
  if (recentErrors.length === 0) {
    console.log(colorize('  ✓ No errors in the last hour', 'green'));
  } else {
    for (const row of recentErrors) {
      const color = getSeverityColor(row.severity);
      console.log(`  ${colorize(row.severity, color)}: ${row.count}`);
    }
  }

  // Critical unresolved errors
  const criticalUnresolved = db.prepare(`
    SELECT COUNT(*) as count FROM errors
    WHERE severity IN ('FATAL', 'CRITICAL') AND resolved = 0
  `).get() as { count: number };

  console.log(colorize('\nCritical Unresolved:', 'bright'));
  if (criticalUnresolved.count === 0) {
    console.log(colorize('  ✓ No critical unresolved errors', 'green'));
  } else {
    console.log(colorize(`  ⚠️  ${criticalUnresolved.count} critical unresolved error(s)`, 'red'));
  }

  // Database stats
  const dbStats = db.prepare('SELECT COUNT(*) as count FROM errors').get() as { count: number };
  const auditStats = db.prepare('SELECT COUNT(*) as count FROM audit_logs').get() as { count: number };

  console.log(colorize('\nDatabase:', 'bright'));
  console.log(`  Total Errors: ${dbStats.count}`);
  console.log(`  Audit Logs: ${auditStats.count}`);

  // Recent audit events
  const recentAudit = AuditLogger.query({ limit: 5 });
  if (recentAudit.length > 0) {
    console.log(colorize('\nRecent Activity:', 'bright'));
    for (const log of recentAudit) {
      console.log(`  ${formatTimestamp(log.timestamp)} | ${log.eventType} | ${log.action}`);
    }
  }

  console.log('');
}

async function resolveError(errorId: number) {
  const config = await loadConfig();
  initializeDatabase(config);

  const errorHandler = new ErrorHandler('diagnostics-cli');
  errorHandler.markResolved(errorId);

  console.log(colorize(`\n✓ Error ${errorId} marked as resolved\n`, 'green'));
}

function printHelp() {
  console.log(colorize('\n🔍 NerdSignals V3 Diagnostic Tool\n', 'bright'));
  console.log('Usage:');
  console.log('  npm run diagnostics <command> [options]\n');
  console.log(colorize('Commands:', 'bright'));
  console.log('  errors                    List recent errors');
  console.log('  stats                     Show error statistics');
  console.log('  audit                     Query audit logs');
  console.log('  health                    Check system health');
  console.log('  resolve <id>              Mark error as resolved\n');
  console.log(colorize('Error Options:', 'bright'));
  console.log('  --severity=<level>        Filter by severity (FATAL, CRITICAL, ERROR, WARNING, INFO, DEBUG)');
  console.log('  --category=<category>     Filter by category (NETWORK, API, DATABASE, etc.)');
  console.log('  --service=<service>       Filter by service name');
  console.log('  --last=<range>            Time range (1m, 1h, 1d, 1w)');
  console.log('  --limit=<n>               Limit number of results');
  console.log('  --resolved                Show only resolved errors');
  console.log('  --unresolved              Show only unresolved errors\n');
  console.log(colorize('Audit Options:', 'bright'));
  console.log('  --event-type=<type>       Filter by event type');
  console.log('  --severity=<level>        Filter by severity');
  console.log('  --user=<userId>           Filter by user ID');
  console.log('  --last=<range>            Time range (1m, 1h, 1d, 1w)');
  console.log('  --limit=<n>               Limit number of results\n');
  console.log(colorize('Examples:', 'bright'));
  console.log('  npm run diagnostics errors --severity=CRITICAL');
  console.log('  npm run diagnostics errors --service=jupiter-client --last=1h');
  console.log('  npm run diagnostics stats --last=24h');
  console.log('  npm run diagnostics audit --event-type=TRADE_EXECUTED');
  console.log('  npm run diagnostics resolve 123\n');
}

// Main CLI logic
async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0 || args[0] === 'help' || args[0] === '--help') {
    printHelp();
    return;
  }

  const command = args[0];
  const options: any = {};

  // Parse options
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (!arg) continue;

    if (arg.startsWith('--')) {
      const [key, value] = arg.substring(2).split('=');
      if (!key) continue;

      if (value) {
        options[key] = value;
      } else {
        options[key] = true;
      }
    } else {
      // Positional argument
      if (command === 'resolve') {
        options.id = parseInt(arg);
      }
    }
  }

  // Process time range if specified
  if (options.last) {
    options.since = parseTimeRange(options.last);
  }

  // Execute command
  try {
    switch (command) {
      case 'errors':
        await listErrors({
          severity: options.severity as ErrorSeverity,
          category: options.category as ErrorCategory,
          service: options.service,
          since: options.since,
          limit: options.limit ? parseInt(options.limit) : 50,
          resolved: options.resolved ? true : options.unresolved ? false : undefined,
        });
        break;

      case 'stats':
        await showStats(options.since);
        break;

      case 'audit':
        await queryAudit({
          eventType: options['event-type'] as AuditEventType,
          severity: options.severity as AuditSeverity,
          userId: options.user,
          from: options.since,
          limit: options.limit ? parseInt(options.limit) : 50,
        });
        break;

      case 'health':
        await checkHealth();
        break;

      case 'resolve':
        if (!options.id) {
          console.error(colorize('\n✗ Error: Missing error ID\n', 'red'));
          console.log('Usage: npm run diagnostics resolve <error-id>\n');
          process.exit(1);
        }
        await resolveError(options.id);
        break;

      default:
        console.error(colorize(`\n✗ Unknown command: ${command}\n`, 'red'));
        printHelp();
        process.exit(1);
    }
  } catch (error) {
    console.error(colorize('\n✗ Error executing command:', 'red'), error);
    process.exit(1);
  }
}

main().catch(error => {
  console.error(colorize('\n✗ Fatal error:', 'red'), error);
  process.exit(1);
});
