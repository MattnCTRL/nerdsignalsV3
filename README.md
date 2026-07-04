# NerdSignals V3

Self-hosted SOL/USDC mean-reversion trading system for Solana, with a React
dashboard. Node.js + TypeScript backend services compute EMA/volatility/RSI
signals from live Jupiter quotes; a single trading engine sizes and executes
orders through Jupiter with chain-truth accounting; everything is stored in
SQLite and observable over a REST/WebSocket API.

**Simulation-first:** the system paper-trades by default with honest costs
(spread, slippage, per-transaction fees). Live trading is an explicit opt-in.

> This software trades real money when configured to. It is provided as-is,
> with no warranty and no guarantee of profitability. Use a dedicated wallet
> and amounts you can afford to lose.

## Architecture

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full design and the safety
invariants. In short, `src/launcher.ts` supervises the services:

- **price-ingestor** — writes SOL/USDC quotes (bid/ask/mid) to SQLite, with an
  **enhanced-price-logger** providing CoinGecko/Binance fallback feeds and a
  **price-analyzer** computing rolling statistics
- **ema-calculator**, **volatility-tracker**, **rsi-calculator** — indicator
  services over the quote history
- **wallet-balance-tracker** — tracks on-chain balances
- **api-server** — REST + WebSocket API **with the embedded trading engine**
  (`TradingRunnerService`); exactly one engine exists at runtime, by design

State is split between SQLite (`data/trades.db` — quotes, indicators, fills,
lots, realizations, pending transactions, events) and `state/state.json`
(system status, position target, flatten mode). The React dashboard
(`frontend/`) proxies `/api` and `/ws` to the API server.

## Safety model

- **Simulation by default.** `simulation.enabled: true` ships in the example
  config; the sim path models spread, slippage, and per-transaction fees, so
  simulated PnL is net of costs, just like live.
- **Chain-truth fills.** Live fills are recorded only from the confirmed
  transaction's actual balance deltas (quantities, price, base + priority +
  Jito tip fees) — never from the quote.
- **Pending-transaction ledger, no resubmits.** Every submission is recorded
  before it is sent. If confirmation times out, the transaction stays in
  `pending_transactions` and all new trading is blocked until it is resolved
  as confirmed, failed, or expired against the chain. Ambiguity is never
  answered with a retry.
- **Edge gate.** Algorithm orders execute only when the deviation from the EMA
  exceeds the estimated round-trip cost (spread + impact + fees) times a
  configurable multiple.
- **Cooldown and rate caps.** At most one order per loop, a cooldown between
  executed trades, and a trades-per-hour cap.
- **Reconciliation with latched halts.** The engine periodically checks its
  lot accounting against the real wallet (or the simulated wallet in sim
  mode); divergence beyond tolerance pauses trading and stays paused until an
  operator intervenes.
- **Circuit breakers.** Hourly/daily realized-loss limits (net of fees) and
  minimum-balance floors stop trading before losses compound.
- **Fail closed.** Stale market data skips the loop; a failed price fetch
  throws instead of falling back to a fabricated price; a wallet that fails to
  load aborts startup instead of continuing unsigned.

## Quick start

Requires Node.js 20+ and npm 10+.

```bash
git clone <this-repo> && cd nerdsignalsV3
npm install

# Configuration (both files are gitignored)
cp config/config.example.json config/config.json
cp .env.example .env
# Edit config/config.json: set rpc.primary_endpoint to your RPC URL.
# Edit .env: fill in the keys you use (all optional in simulation mode).

# Create the SQLite database from schema/database.sql
npm run db:init

# Build the dashboard once (served by the API server)
cd frontend && npm install && npm run build && cd ..

# Start everything: price ingestion, indicators, API + trading engine + dashboard
npm run launch
```

Open `http://localhost:3000` — the dashboard is served there, and the API is
under `/api` on the same port (`GET /health` for a quick check). The example
config starts in simulation mode with 10 SOL / 10,000 USDC of paper balances.
Trading does not start until you press Start Trading in the dashboard (or
`POST /api/control/start-trading`).

For frontend development with hot reload, run the Vite dev server in a second
terminal instead of building:

```bash
cd frontend && npm run dev   # http://localhost:5173, proxies /api and /ws
```

Use `npm run launch:dev` instead of `npm run launch` for watch-mode restarts
during development.

## Configuration reference

All runtime configuration lives in `config/config.json`, validated against the
Zod schema in `src/types/config.ts` at startup (invalid config refuses to
start). Sections:

| Section | What it controls |
|---|---|
| `algorithm` | Signal weights, transformation and intensity parameters, cascading rate/size (`F_max` caps notional flow), and the `edge_gate` (min edge multiple, fallback cost in bps) |
| `strategy` | Indicator windows: EMA, volatility, RSI, momentum |
| `execution` | Loop interval, `min_trade_usdc`/`max_trade_usdc`, slippage cap, priority fee, confirmation settings, `cooldown_seconds`, `max_orders_per_loop`, `max_trades_per_hour` |
| `risk` | `max_position_sol`, `max_exposure_usdc`, emergency stop-loss, max open lots, `circuit_breakers` (hourly/daily loss, min balances), `reconciliation` (interval, tolerance, halt on divergence) |
| `rpc` | Solana RPC endpoints (primary + fallbacks), commitment, timeouts, rate limits |
| `jupiter` | Swap API URL, timeouts, quote settings (set `JUPITER_API_KEY` in `.env` to use the authenticated host) |
| `jito` | Optional Jito bundle submission for MEV protection (tips, endpoints, fallback to RPC) |
| `wallet` | Keypair path (default `./secrets/wallet.json`) and optional public key |
| `database` | SQLite path, WAL mode, retention windows |
| `logging` | pino log levels globally and per service, file logging |
| `monitoring` | Metrics and health-check intervals |
| `api` | Host/port, CORS origins, rate limiting, WebSocket ping |
| `services` | Enable/disable and pace the market-data services; trading runner auto-start |
| `simulation` | Simulation on/off, starting balances, slippage model, failure injection |
| `notifications` | Discord webhook for trade/error/daily-summary notifications |

Environment variables (API keys and optional service tuning) are documented
inline in [.env.example](.env.example).

## Going live

Live trading is deliberately a multi-step opt-in. Before flipping the switch:

1. **Run in simulation first.** Let the system paper-trade against live market
   data until you trust its behavior and the numbers in the dashboard.
2. **Fund a fresh wallet.** Use a dedicated keypair that holds only what the
   bot is allowed to trade — never your main wallet. Save it as
   `secrets/wallet.json` (the `secrets/` directory is gitignored) and make
   sure `wallet.keypair_path` points at it.
3. **Use a paid RPC endpoint** (e.g. Helius) in `rpc.primary_endpoint`; public
   RPCs are too rate-limited for transaction polling.
4. **Review the limits** in `execution` and `risk` — the shipped values
   (trades of 20–100 USDC, max 20 SOL position, 2,000 USDC exposure) are
   intentionally small-scale. Start there or lower.
5. **Set `simulation.enabled: false`** in `config/config.json` and restart.
   Startup fails if the wallet cannot be loaded.
6. **Watch the first trades.** Check `pending_transactions` resolution, fills
   vs. chain reality, and reconciliation events in the dashboard. The engine
   halts itself on divergence; investigate before resuming.

## API overview

REST under `/api/*` on port 3000, WebSocket at `/ws`:

- `/api/market` — quotes, indicators, market snapshots
- `/api/positions` — open lots, position summary, realized/unrealized PnL
- `/api/trades` — fills and trade history
- `/api/state` — system state, health, algorithm executions, events
- `/api/control` — pause/resume/start-trading, `stop` (flatten position),
  set-target, simulation controls, settings profiles
- `/api/config` — read/update runtime configuration
- `/api/wallet` — balances and wallet info
- `/api/errors`, `/api/audit`, `/api/supervisor`, `/api/database` —
  diagnostics, audit log, service supervision, database browsing

The WebSocket broadcasts market data and database change events to the
dashboard.

## Development

```bash
npm test               # vitest suites (tests/algorithm, tests/execution, tests/services)
npm run test:watch     # watch mode
npm run test:coverage  # with coverage
npm run typecheck      # tsc --noEmit
npm run lint           # eslint over src/
npm run build          # compile to dist/
```

Useful operational scripts:

```bash
npm run diagnostics    # error/health CLI (src/cli/diagnostics.ts)
npm run health         # health summary
npm run monitor        # standalone monitor with optional Discord alerts
```

The backend is TypeScript ESM (relative imports use `.js` suffixes), zod for
config, pino for logging, better-sqlite3 for storage, vitest for tests. The
frontend is React 18 + Vite + Tailwind and has its own package under
`frontend/`.

## License

[MIT](LICENSE)
