/**
 * Human-Readable Console Logger
 * Color-coded logging with clear system separation
 */

// ANSI color codes
const colors = {
  // System colors
  priceIngestor: '\x1b[36m',    // Cyan
  emaCalculator: '\x1b[35m',    // Magenta
  volatilityTracker: '\x1b[33m', // Yellow
  tradingRunner: '\x1b[32m',    // Green
  apiServer: '\x1b[34m',        // Blue
  database: '\x1b[90m',         // Gray

  // Status colors
  success: '\x1b[32m',          // Green
  error: '\x1b[31m',            // Red
  warning: '\x1b[33m',          // Yellow
  info: '\x1b[36m',             // Cyan

  // Special colors
  bright: '\x1b[1m',            // Bright/Bold
  dim: '\x1b[2m',               // Dim
  reset: '\x1b[0m',             // Reset
};

// System emoji icons
const icons = {
  priceIngestor: '💰',
  emaCalculator: '📊',
  volatilityTracker: '📈',
  tradingRunner: '🤖',
  apiServer: '🌐',
  database: '💾',
  success: '✅',
  error: '❌',
  warning: '⚠️',
  info: 'ℹ️',
  arrow: '→',
  time: '🕐',
};

export type SystemType = 'priceIngestor' | 'emaCalculator' | 'volatilityTracker' | 'tradingRunner' | 'apiServer' | 'database';
export type LogLevel = 'success' | 'error' | 'warning' | 'info';

interface LogOptions {
  showTimestamp?: boolean;
  data?: Record<string, any>;
}

/**
 * Format timestamp for display
 */
function formatTimestamp(): string {
  const now = new Date();
  return now.toLocaleTimeString('en-US', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}

/**
 * Format data object for display
 */
function formatData(data: Record<string, any>): string {
  const parts: string[] = [];

  for (const [key, value] of Object.entries(data)) {
    if (value !== null && value !== undefined) {
      let formattedValue: string;

      if (typeof value === 'number') {
        // Format numbers with appropriate precision
        if (key.includes('Price') || key.includes('price')) {
          formattedValue = `$${value.toFixed(4)}`;
        } else if (key.includes('Pct') || key.includes('percent')) {
          formattedValue = `${(value * 100).toFixed(2)}%`;
        } else if (key.includes('Bps') || key.includes('bps')) {
          formattedValue = `${value.toFixed(2)} bps`;
        } else {
          formattedValue = value.toFixed(2);
        }
      } else if (typeof value === 'boolean') {
        formattedValue = value ? '✓' : '✗';
      } else {
        formattedValue = String(value);
      }

      parts.push(`${colors.dim}${key}:${colors.reset} ${formattedValue}`);
    }
  }

  return parts.join(' | ');
}

/**
 * Get human-readable message for common operations
 */
function getHumanMessage(system: SystemType, message: string, _data?: Record<string, any>): string {
  // Price Ingestor messages
  if (system === 'priceIngestor') {
    if (message.includes('Price ingested successfully')) {
      return `Fetched SOL/USDC price from Jupiter`;
    }
    if (message.includes('Fetching current price')) {
      return `Requesting price quote from Jupiter API...`;
    }
    if (message.includes('Starting price ingestion')) {
      return `Starting to poll Jupiter for price updates`;
    }
  }

  // EMA Calculator messages
  if (system === 'emaCalculator') {
    if (message.includes('EMA calculated')) {
      return `Calculated exponential moving average`;
    }
    if (message.includes('Calculating EMA')) {
      return `Computing EMA from recent price data...`;
    }
    if (message.includes('Starting EMA calculation')) {
      return `Starting EMA calculation service`;
    }
  }

  // Volatility Tracker messages
  if (system === 'volatilityTracker') {
    if (message.includes('Volatility calculated')) {
      return `Calculated market volatility`;
    }
    if (message.includes('Calculating volatility')) {
      return `Computing volatility from price returns...`;
    }
    if (message.includes('Starting volatility tracking')) {
      return `Starting volatility tracking service`;
    }
  }

  // Trading Runner messages
  if (system === 'tradingRunner') {
    if (message.includes('Trade executed')) {
      return `Executed trade on Solana`;
    }
    if (message.includes('Algorithm execution')) {
      return `Running trading algorithm`;
    }
    if (message.includes('Starting trading runner')) {
      return `Starting automated trading system`;
    }
  }

  // API Server messages
  if (system === 'apiServer') {
    if (message.includes('API server started')) {
      return `API server is now accepting requests`;
    }
    if (message.includes('WebSocket client connected')) {
      return `Frontend connected via WebSocket`;
    }
    if (message.includes('API request')) {
      return `Handled API request`;
    }
  }

  // Database messages
  if (system === 'database') {
    if (message.includes('Database initialized')) {
      return `Database connection established`;
    }
    if (message.includes('stored in database') || message.includes('inserted')) {
      return `Saved data to database`;
    }
  }

  // Return original message if no match
  return message;
}

/**
 * Main logging function
 */
export function consoleLog(
  system: SystemType,
  level: LogLevel,
  message: string,
  options: LogOptions = {}
): void {
  const { showTimestamp = true, data } = options;

  // Get colors and icons
  const systemColor = colors[system];
  const levelColor = colors[level];
  const systemIcon = icons[system];
  const levelIcon = icons[level];

  // Build log parts
  const parts: string[] = [];

  // Timestamp
  if (showTimestamp) {
    parts.push(`${colors.dim}[${formatTimestamp()}]${colors.reset}`);
  }

  // System name with icon
  const systemName = system.replace(/([A-Z])/g, ' $1').trim();
  parts.push(`${systemColor}${colors.bright}${systemIcon} ${systemName}${colors.reset}`);

  // Level indicator
  parts.push(`${levelIcon}`);

  // Human-readable message
  const humanMessage = getHumanMessage(system, message, data);
  parts.push(`${levelColor}${humanMessage}${colors.reset}`);

  // Data
  if (data && Object.keys(data).length > 0) {
    parts.push(`${icons.arrow} ${formatData(data)}`);
  }

  // Output
  console.log(parts.join(' '));
}

/**
 * Convenience methods for each system
 */
export const priceIngestorLog = {
  success: (msg: string, data?: Record<string, any>) => consoleLog('priceIngestor', 'success', msg, { data }),
  error: (msg: string, data?: Record<string, any>) => consoleLog('priceIngestor', 'error', msg, { data }),
  warning: (msg: string, data?: Record<string, any>) => consoleLog('priceIngestor', 'warning', msg, { data }),
  info: (msg: string, data?: Record<string, any>) => consoleLog('priceIngestor', 'info', msg, { data }),
};

export const emaCalculatorLog = {
  success: (msg: string, data?: Record<string, any>) => consoleLog('emaCalculator', 'success', msg, { data }),
  error: (msg: string, data?: Record<string, any>) => consoleLog('emaCalculator', 'error', msg, { data }),
  warning: (msg: string, data?: Record<string, any>) => consoleLog('emaCalculator', 'warning', msg, { data }),
  info: (msg: string, data?: Record<string, any>) => consoleLog('emaCalculator', 'info', msg, { data }),
};

export const volatilityTrackerLog = {
  success: (msg: string, data?: Record<string, any>) => consoleLog('volatilityTracker', 'success', msg, { data }),
  error: (msg: string, data?: Record<string, any>) => consoleLog('volatilityTracker', 'error', msg, { data }),
  warning: (msg: string, data?: Record<string, any>) => consoleLog('volatilityTracker', 'warning', msg, { data }),
  info: (msg: string, data?: Record<string, any>) => consoleLog('volatilityTracker', 'info', msg, { data }),
};

export const tradingRunnerLog = {
  success: (msg: string, data?: Record<string, any>) => consoleLog('tradingRunner', 'success', msg, { data }),
  error: (msg: string, data?: Record<string, any>) => consoleLog('tradingRunner', 'error', msg, { data }),
  warning: (msg: string, data?: Record<string, any>) => consoleLog('tradingRunner', 'warning', msg, { data }),
  info: (msg: string, data?: Record<string, any>) => consoleLog('tradingRunner', 'info', msg, { data }),
};

export const apiServerLog = {
  success: (msg: string, data?: Record<string, any>) => consoleLog('apiServer', 'success', msg, { data }),
  error: (msg: string, data?: Record<string, any>) => consoleLog('apiServer', 'error', msg, { data }),
  warning: (msg: string, data?: Record<string, any>) => consoleLog('apiServer', 'warning', msg, { data }),
  info: (msg: string, data?: Record<string, any>) => consoleLog('apiServer', 'info', msg, { data }),
};

export const databaseLog = {
  success: (msg: string, data?: Record<string, any>) => consoleLog('database', 'success', msg, { data }),
  error: (msg: string, data?: Record<string, any>) => consoleLog('database', 'error', msg, { data }),
  warning: (msg: string, data?: Record<string, any>) => consoleLog('database', 'warning', msg, { data }),
  info: (msg: string, data?: Record<string, any>) => consoleLog('database', 'info', msg, { data }),
};

/**
 * Log a separator line
 */
export function logSeparator(): void {
  console.log(`${colors.dim}${'─'.repeat(80)}${colors.reset}`);
}

/**
 * Log a header
 */
export function logHeader(text: string): void {
  console.log(`\n${colors.bright}${colors.info}╔${'═'.repeat(text.length + 2)}╗${colors.reset}`);
  console.log(`${colors.bright}${colors.info}║ ${text} ║${colors.reset}`);
  console.log(`${colors.bright}${colors.info}╚${'═'.repeat(text.length + 2)}╝${colors.reset}\n`);
}
