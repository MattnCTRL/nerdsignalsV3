#!/usr/bin/env node
/**
 * First-Run Setup Wizard  (npm run setup)
 *
 * Walks a fresh clone through creating the three gitignored files a running
 * NerdSignals V3 instance needs — config/config.json, .env, secrets/wallet.json
 * — with the SAME live validation the Settings UI uses. It reuses
 * probeRpcEndpoint / probeJupiter / parseKeypair directly, so "it validated in
 * setup" and "it validates in the dashboard" can never diverge.
 *
 * Safe to re-run: it never deletes a wallet, and it asks before overwriting an
 * existing config.
 */

import {
  readFileSync,
  writeFileSync,
  existsSync,
  mkdirSync,
  copyFileSync,
  chmodSync,
} from 'fs';
import { resolve } from 'path';
import { createInterface, type Interface } from 'readline';
import { spawnSync } from 'child_process';
import { Keypair } from '@solana/web3.js';
import { probeRpcEndpoint, probeJupiter, parseKeypair } from './lib/settings-probes.js';
import { applyEnvUpsert } from './lib/settings-manager.js';

const ROOT = process.cwd();
const P = {
  config: resolve(ROOT, 'config/config.json'),
  configExample: resolve(ROOT, 'config/config.example.json'),
  env: resolve(ROOT, '.env'),
  envExample: resolve(ROOT, '.env.example'),
  secretsDir: resolve(ROOT, 'secrets'),
  stateDir: resolve(ROOT, 'state'),
  dataDir: resolve(ROOT, 'data'),
};

const HELIUS_HOST = 'mainnet.helius-rpc.com';
const PUBLIC_RPC = 'https://api.mainnet-beta.solana.com';

// ── tiny ANSI helpers (disabled when not a TTY or NO_COLOR) ──────────────────
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: string) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const c = {
  bold: paint('1'),
  dim: paint('2'),
  red: paint('31'),
  green: paint('32'),
  yellow: paint('33'),
  cyan: paint('36'),
};
const ok = (s: string) => console.log(`  ${c.green('✓')} ${s}`);
const warn = (s: string) => console.log(`  ${c.yellow('!')} ${s}`);
const info = (s: string) => console.log(`  ${c.dim(s)}`);
const heading = (n: number, total: number, title: string) =>
  console.log(`\n${c.cyan(`[${n}/${total}]`)} ${c.bold(title)}`);

// ── prompt plumbing (one shared readline; hidden = muted echo) ───────────────
// Buffer every line so none is dropped: with piped input, readline's flowing
// mode emits `line` events faster than sequential prompts can attach listeners,
// which silently drops answers. A queue makes it robust for both piped and
// interactive (TTY) input.
const rl: Interface = createInterface({ input: process.stdin, output: process.stdout });
let muted = false;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(rl as any)._writeToOutput = (str: string) => {
  if (!muted) (rl as any).output.write(str);
};

const lineQueue: string[] = [];
const waiters: Array<(line: string) => void> = [];
rl.on('line', (line) => {
  const w = waiters.shift();
  if (w) w(line);
  else lineQueue.push(line);
});
rl.on('close', () => {
  // Unexpected EOF while prompts are pending — release them empty.
  while (waiters.length) waiters.shift()!('');
});

function nextLine(): Promise<string> {
  const queued = lineQueue.shift();
  if (queued !== undefined) return Promise.resolve(queued);
  return new Promise((res) => waiters.push(res));
}
async function ask(q: string): Promise<string> {
  process.stdout.write(q);
  return (await nextLine()).trim();
}
/** Prompt whose typed characters are not echoed (for secrets). */
async function askHidden(q: string): Promise<string> {
  process.stdout.write(q);
  muted = true;
  const line = await nextLine();
  muted = false;
  process.stdout.write('\n');
  return line.trim();
}
async function confirm(q: string, defaultYes = true): Promise<boolean> {
  const suffix = defaultYes ? '[Y/n]' : '[y/N]';
  const a = (await ask(`${q} ${suffix} `)).toLowerCase();
  if (!a) return defaultYes;
  return a === 'y' || a === 'yes';
}

// ── config.json helpers ──────────────────────────────────────────────────────
type Json = Record<string, any>;
function readConfig(): Json {
  return JSON.parse(readFileSync(P.config, 'utf8'));
}
function writeConfig(cfg: Json): void {
  writeFileSync(P.config, JSON.stringify(cfg, null, 2) + '\n');
}
function upsertEnv(key: string, value: string | null): void {
  const existing = existsSync(P.env) ? readFileSync(P.env, 'utf8') : '';
  writeFileSync(P.env, applyEnvUpsert(existing, key, value));
}

// ── steps ────────────────────────────────────────────────────────────────────

function preflight(): void {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) {
    console.log(c.red(`\nNode ${process.versions.node} detected — this project needs Node >= 20.`));
    process.exit(1);
  }
  if (!existsSync(P.configExample) || !existsSync(P.envExample)) {
    console.log(
      c.red('\nCould not find config/config.example.json or .env.example.') +
        '\nRun this from the repository root (where you cloned it): npm run setup'
    );
    process.exit(1);
  }
}

/** Copy templates into place (never clobber; ensure runtime dirs exist). */
function bootstrapFiles(): void {
  for (const dir of [P.secretsDir, P.stateDir, P.dataDir]) {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  }
  if (!existsSync(P.config)) {
    copyFileSync(P.configExample, P.config);
    ok('Created config/config.json from the template');
  }
  if (!existsSync(P.env)) {
    copyFileSync(P.envExample, P.env);
    ok('Created .env from the template');
  }
}

async function stepRpc(step: number, total: number): Promise<void> {
  heading(step, total, 'Solana RPC (Helius)');
  info('The bot reads balances, sends swaps, and confirms them through an RPC endpoint.');
  info('A free Helius key (https://helius.dev) works well; blank uses the public RPC.');

  for (;;) {
    const input = await ask('  Helius API key or full RPC URL (blank = public RPC): ');
    let endpoint: string;
    if (!input) {
      endpoint = PUBLIC_RPC;
      warn('Using the public RPC — fine to start, but rate-limited. Add a Helius key later in Settings.');
    } else if (/^https?:\/\//i.test(input)) {
      endpoint = input;
    } else {
      endpoint = `https://${HELIUS_HOST}/?api-key=${encodeURIComponent(input)}`;
    }

    if (input) {
      process.stdout.write('  Testing endpoint… ');
      const result = await probeRpcEndpoint(endpoint);
      console.log(result.ok ? c.green('OK') : c.red('FAILED'));
      info(`    ${result.message}`);
      if (!result.ok && !(await confirm('  Save it anyway?', false))) {
        continue; // retry
      }
    }

    const cfg = readConfig();
    cfg.rpc.primary_endpoint = endpoint;
    writeConfig(cfg);
    ok('RPC endpoint saved to config/config.json');
    return;
  }
}

async function stepWallet(step: number, total: number): Promise<void> {
  heading(step, total, 'Trading wallet');
  info('The single keypair the bot signs transactions with. Stored at secrets/wallet.json (chmod 0600).');
  console.log('    1) Generate a brand-new wallet for me');
  console.log('    2) Paste an existing keypair');
  console.log('    3) Point at an existing keypair file');

  const walletPath = './secrets/wallet.json';
  const fullWalletPath = resolve(ROOT, walletPath);
  let publicKey: string;
  let keypairPathForConfig = walletPath;

  for (;;) {
    const choice = await ask('  Choose 1, 2, or 3: ');

    if (choice === '1') {
      const kp = Keypair.generate();
      writeFileSync(fullWalletPath, JSON.stringify(Array.from(kp.secretKey)));
      chmodSync(fullWalletPath, 0o600);
      publicKey = kp.publicKey.toBase58();
      ok(`New wallet created: ${c.bold(publicKey)}`);
      warn('Fund this address with SOL (and USDC) before you ever switch off simulation mode.');
      break;
    }

    if (choice === '2') {
      const raw = await askHidden('  Paste keypair (64-byte JSON array or { "secretKey": [...] }): ');
      const parsed = parseKeypair(raw);
      if (!parsed.ok) {
        warn(`Rejected: ${parsed.message}`);
        continue;
      }
      writeFileSync(fullWalletPath, JSON.stringify(parsed.secret));
      chmodSync(fullWalletPath, 0o600);
      publicKey = parsed.publicKey;
      ok(`Wallet imported: ${c.bold(publicKey)}`);
      break;
    }

    if (choice === '3') {
      const p = await ask('  Path to keypair file: ');
      const abs = resolve(ROOT, p);
      if (!existsSync(abs)) {
        warn('No file at that path.');
        continue;
      }
      const parsed = parseKeypair(readFileSync(abs, 'utf8'));
      if (!parsed.ok) {
        warn(`That file is not a valid keypair: ${parsed.message}`);
        continue;
      }
      publicKey = parsed.publicKey;
      keypairPathForConfig = p;
      ok(`Using wallet: ${c.bold(publicKey)}`);
      break;
    }

    warn('Please enter 1, 2, or 3.');
  }

  const cfg = readConfig();
  cfg.wallet.keypair_path = keypairPathForConfig;
  cfg.wallet.public_key = publicKey;
  writeConfig(cfg);
  upsertEnv('WALLET_PUBLIC_KEY', publicKey);
  ok('Wallet saved to config/config.json');
}

async function stepJupiter(step: number, total: number): Promise<void> {
  heading(step, total, 'Jupiter (optional)');
  info('Swap routing & quotes. A key unlocks the higher-rate pro host; blank uses the free lite host.');

  const key = await askHidden('  Jupiter API key (blank = free lite host): ');
  if (!key) {
    ok('Using the free Jupiter lite host.');
    return;
  }
  process.stdout.write('  Testing key… ');
  const result = await probeJupiter(readConfig().jupiter.api_url, key);
  console.log(result.ok ? c.green('OK') : c.red('FAILED'));
  info(`    ${result.message}`);
  if (!result.ok && !(await confirm('  Save it anyway?', false))) {
    warn('Skipped — staying on the free lite host.');
    return;
  }
  upsertEnv('JUPITER_API_KEY', key);
  ok('Jupiter key saved to .env');
}

async function stepDiscord(step: number, total: number): Promise<void> {
  heading(step, total, 'Discord notifications (optional)');
  const url = await ask('  Discord webhook URL (blank = skip): ');
  if (!url) {
    ok('Skipped Discord notifications.');
    return;
  }
  const cfg = readConfig();
  cfg.notifications.discord.enabled = true;
  cfg.notifications.discord.webhook_url = url;
  writeConfig(cfg);
  upsertEnv('DISCORD_WEBHOOK_URL', url);
  ok('Discord webhook saved.');
}

async function stepMode(step: number, total: number): Promise<void> {
  heading(step, total, 'Trading mode');
  const sim = await confirm('  Start in SIMULATION mode (recommended — no real funds at risk)?', true);
  const cfg = readConfig();
  cfg.simulation.enabled = sim;
  writeConfig(cfg);
  if (sim) {
    ok('Simulation mode ON — the bot paper-trades until you turn it off in the dashboard.');
  } else {
    warn('LIVE mode selected — the bot will trade REAL funds once started. Make sure the wallet is funded.');
  }
}

async function maybeBuildFrontend(step: number, total: number): Promise<void> {
  heading(step, total, 'Dashboard');
  info('The web dashboard must be built once before the launcher can serve it.');
  if (!(await confirm('  Build the dashboard now? (runs `npm run build` in frontend/)', true))) {
    warn('Skipped — build it later with:  cd frontend && npm run build');
    return;
  }
  console.log(c.dim('  Building… this can take a minute.'));
  const res = spawnSync('npm', ['run', 'build'], {
    cwd: resolve(ROOT, 'frontend'),
    stdio: 'inherit',
  });
  if (res.status === 0) ok('Dashboard built.');
  else warn('Build did not complete — run `cd frontend && npm run build` manually and check the output.');
}

function summary(): void {
  const cfg = readConfig();
  const jupKey = readFileSync(P.env, 'utf8').match(/^JUPITER_API_KEY=(.+)$/m)?.[1];
  console.log(`\n${c.green(c.bold('Setup complete.'))}\n`);
  console.log(`  ${c.bold('Wallet')}      ${cfg.wallet.public_key ?? '—'}`);
  console.log(`  ${c.bold('RPC')}         ${new URL(cfg.rpc.primary_endpoint).host}`);
  console.log(`  ${c.bold('Jupiter')}     ${jupKey && !jupKey.startsWith('YOUR_') ? 'pro host (key set)' : 'free lite host'}`);
  console.log(`  ${c.bold('Mode')}        ${cfg.simulation.enabled ? c.green('SIMULATION (paper)') : c.red('LIVE — real funds')}`);
  console.log(`\n  ${c.bold('Next:')}`);
  console.log(`    npm run launch          ${c.dim('# start everything')}`);
  console.log(`    open http://localhost:3000`);
  console.log(`\n  ${c.dim('Change any of this later from the dashboard’s Settings page.')}`);
  console.log(`  ${c.dim('config.json, .env and secrets/ are gitignored — your keys stay on this machine.')}\n`);
}

async function main(): Promise<void> {
  console.log(`\n${c.bold(c.cyan('NerdSignals V3 — First-Run Setup'))}`);

  preflight();

  if (existsSync(P.config)) {
    warn('config/config.json already exists.');
    if (!(await confirm('  Reconfigure it? (your wallet file is left untouched)', false))) {
      console.log(c.dim('\nNothing changed. Run `npm run launch` to start.'));
      rl.close();
      return;
    }
  }

  bootstrapFiles();

  const total = 6;
  await stepRpc(1, total);
  await stepWallet(2, total);
  await stepJupiter(3, total);
  await stepDiscord(4, total);
  await stepMode(5, total);
  await maybeBuildFrontend(6, total);

  summary();
  rl.close();
}

main().catch((err) => {
  console.error(c.red('\nSetup failed:'), err instanceof Error ? err.message : err);
  rl.close();
  process.exit(1);
});
