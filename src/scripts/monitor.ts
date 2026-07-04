/**
 * System Monitoring Script
 *
 * Checks system health and sends alerts if issues are detected.
 * Can be run as a cron job or standalone service.
 */

import { getDatabase } from '../lib/database.js';
import { loadState } from '../lib/state-manager.js';
import { getLogger } from '../lib/logger.js';
import { config } from 'dotenv';
import axios from 'axios';

config();

const logger = getLogger('monitor');

interface HealthStatus {
  timestamp: number;
  overall: 'healthy' | 'degraded' | 'critical';
  services: {
    priceIngestor: boolean;
    emaCalculator: boolean;
    volatilityTracker: boolean;
    apiServer: boolean;
    tradingRunner: boolean;
  };
  metrics: {
    lastQuoteAge: number;
    lastEMAAge: number;
    lastVolatilityAge: number;
    openLotsCount: number;
    totalTrades: number;
    unrealizedPnL: number;
  };
  issues: string[];
}

async function checkSystemHealth(): Promise<HealthStatus> {
  const db = getDatabase();
  const now = Date.now();
  const issues: string[] = [];

  // Check last quote
  const lastQuote = db
    .prepare('SELECT timestamp FROM quotes ORDER BY timestamp DESC LIMIT 1')
    .get() as { timestamp: number } | undefined;

  const lastQuoteAge = lastQuote ? now - lastQuote.timestamp : Infinity;

  if (lastQuoteAge > 60000) {
    issues.push(`No quotes in last ${Math.floor(lastQuoteAge / 1000)}s`);
  }

  // Check last EMA
  const lastEMA = db
    .prepare('SELECT timestamp FROM ema_history ORDER BY timestamp DESC LIMIT 1')
    .get() as { timestamp: number } | undefined;

  const lastEMAAge = lastEMA ? now - lastEMA.timestamp : Infinity;

  if (lastEMAAge > 120000) {
    issues.push(`No EMA updates in last ${Math.floor(lastEMAAge / 1000)}s`);
  }

  // Check last volatility
  const lastVol = db
    .prepare('SELECT timestamp FROM volatility_history ORDER BY timestamp DESC LIMIT 1')
    .get() as { timestamp: number } | undefined;

  const lastVolatilityAge = lastVol ? now - lastVol.timestamp : Infinity;

  if (lastVolatilityAge > 180000) {
    issues.push(`No volatility updates in last ${Math.floor(lastVolatilityAge / 1000)}s`);
  }

  // Check open lots
  const openLots = db
    .prepare("SELECT COUNT(*) as count FROM lots WHERE status IN ('OPEN', 'PARTIAL')")
    .get() as { count: number };

  // Check total trades
  const totalTrades = db
    .prepare('SELECT COUNT(*) as count FROM fills')
    .get() as { count: number };

  // Calculate unrealized P&L
  const latestQuote = db
    .prepare('SELECT mid_price as midPrice FROM quotes ORDER BY timestamp DESC LIMIT 1')
    .get() as { midPrice: number } | undefined;

  let unrealizedPnL = 0;
  if (latestQuote) {
    const lots = db
      .prepare("SELECT qty_remaining as qtyRemaining, avg_cost_per_base as avgCostPerBase FROM lots WHERE status IN ('OPEN', 'PARTIAL')")
      .all() as Array<{ qtyRemaining: number; avgCostPerBase: number }>;

    unrealizedPnL = lots.reduce((sum, lot) => {
      return sum + lot.qtyRemaining * (latestQuote.midPrice - lot.avgCostPerBase);
    }, 0);
  }

  // Check API server
  let apiServerHealthy = false;
  try {
    const response = await axios.get('http://localhost:3000/health', { timeout: 5000 });
    apiServerHealthy = response.status === 200;
  } catch (error) {
    issues.push('API server not responding');
  }

  // Load state to check trading runner
  const state = loadState();
  const lastAlgoExecutionAge = state.last_execution?.timestamp
    ? now - state.last_execution.timestamp
    : Infinity;

  if (lastAlgoExecutionAge > 180000 && state.status === 'running') {
    issues.push(`No algorithm execution in last ${Math.floor(lastAlgoExecutionAge / 1000)}s`);
  }

  // Determine overall health
  let overall: 'healthy' | 'degraded' | 'critical';
  if (issues.length === 0) {
    overall = 'healthy';
  } else if (issues.length <= 2) {
    overall = 'degraded';
  } else {
    overall = 'critical';
  }

  return {
    timestamp: now,
    overall,
    services: {
      priceIngestor: lastQuoteAge < 60000,
      emaCalculator: lastEMAAge < 120000,
      volatilityTracker: lastVolatilityAge < 180000,
      apiServer: apiServerHealthy,
      tradingRunner: lastAlgoExecutionAge < 180000 || state.status !== 'running',
    },
    metrics: {
      lastQuoteAge: lastQuoteAge / 1000,
      lastEMAAge: lastEMAAge / 1000,
      lastVolatilityAge: lastVolatilityAge / 1000,
      openLotsCount: openLots.count,
      totalTrades: totalTrades.count,
      unrealizedPnL,
    },
    issues,
  };
}

async function sendAlert(health: HealthStatus) {
  // This is a placeholder for alert logic
  // In production, you would integrate with services like:
  // - Discord webhook
  // - Telegram bot
  // - Email service (SendGrid, AWS SES)
  // - PagerDuty
  // - Slack webhook

  logger.warn({
    msg: 'System health alert',
    health,
  });

  console.error('\n🚨 SYSTEM HEALTH ALERT 🚨');
  console.error(`Overall Status: ${health.overall.toUpperCase()}`);
  console.error(`Issues:`);
  health.issues.forEach((issue) => console.error(`  - ${issue}`));
  console.error('');

  // Example: Send Discord webhook
  const discordWebhook = process.env.DISCORD_WEBHOOK_URL;
  if (discordWebhook) {
    try {
      await axios.post(discordWebhook, {
        content: `🚨 **NerdSignals V3 Alert**\n\n**Status:** ${health.overall.toUpperCase()}\n**Issues:**\n${health.issues
          .map((i) => `• ${i}`)
          .join('\n')}`,
      });
    } catch (error) {
      logger.error({ msg: 'Failed to send Discord alert', error });
    }
  }
}

async function main() {
  logger.info('Starting system health check...');

  try {
    const health = await checkSystemHealth();

    logger.info({
      msg: 'Health check complete',
      overall: health.overall,
      services: health.services,
      metrics: health.metrics,
    });

    if (health.overall !== 'healthy') {
      await sendAlert(health);
    } else {
      console.log('✅ System is healthy');
      console.log('Services:', health.services);
      console.log('Metrics:', health.metrics);
    }

    // Write health status to file for external monitoring
    const fs = await import('fs/promises');
    await fs.writeFile(
      'data/health.json',
      JSON.stringify(health, null, 2)
    );
  } catch (error) {
    logger.error({ msg: 'Health check failed', error });
    process.exit(1);
  }
}

// Run if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    logger.error({ msg: 'Fatal error in monitor', error });
    process.exit(1);
  });
}

export { checkSystemHealth, sendAlert };
