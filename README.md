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
  (`TradingRunnerService`); exactly one engine exists at runtime, by design.
  It also serves the built dashboard, so one `npm run launch` brings up the
  whole system on one port.

State is split between SQLite (`data/trades.db` — quotes, indicators, fills,
lots, realizations, pending transactions, events) and `state/state.json`
(system status, position target, flatten mode, latched halts). The React
dashboard (`frontend/`) proxies `/api` and `/ws` to the API server.

## Safety model

- **Simulation by default.** `simulation.enabled: true` ships in the example
  config; the sim path models spread, slippage, and per-transaction fees, so
  simulated PnL is net of costs, just like live.
- **Chain-truth fills.** Live fills are recorded only from the confirmed
  transaction's actual balance deltas (quantities, price, base + priority
  fees) — never from the quote.
- **Pending-transaction ledger, no resubmits.** Every submission is recorded
  before it is sent. If confirmation times out, the transaction stays in
  `pending_transactions` and all new trading is blocked until it is resolved
  as confirmed, failed, or expired against the chain. Ambiguity is never
  answered with a retry.
- **Profit-gated exits.** Algorithm SELLs only consume lots whose sale clears
  cost basis plus fees by at least `risk.min_exit_profit_pct`, most expensive
  lot first. When no lot is sellable at a profit, the engine does not sell —
  a falling moving average can never trigger loss-locking sells.
- **Crash-only stop-loss.** `risk.stop_loss_pct` is sized as disaster
  insurance (default 4%), deliberately OUTSIDE the pair's ordinary
  mean-reversion band — a tight stop on a mean-reversion book sells exactly
  when expected value is highest and bleeds wins away. When it fires, the
  deepest-loss lot is cut first, logged as `STOP_LOSS_EXIT`. Loss-selling is
  allowed only here, in flatten mode, and in the crash backstop below.
- **Regime gate on entries.** New BUYs are blocked while the long (4800s)
  shadow EMA is below its value 30 minutes ago (`risk.entry_regime_gate`).
  This prevents the ratchet failure mode: spaced dip-buys laddering
  correlated lots into one down-drift that later stop out together. Exits
  are never blocked; with open inventory the gate fails closed when trend
  data is missing.
- **Book-level crash backstop.** When total mark-to-market P&L breaches
  `-risk.circuit_breakers.max_mtm_flatten_usdc`, the engine force-flattens
  the entire book — the only automatic whole-book seller. It runs before the
  stop-loss step so a stop cascade cannot starve it.
- **Bounded averaging down.** A BUY that adds to an existing position
  requires the price to sit at least `risk.entry_spacing_pct` below the
  cheapest open lot's cost, and open lots are capped at `risk.max_open_lots`.
- **Edge gate.** Algorithm orders execute only when the deviation from the EMA
  exceeds the estimated round-trip cost (spread + impact + fees) times a
  configurable multiple.
- **Cooldown and rate caps.** At most one order per loop, a cooldown between
  executed trades, and a trades-per-hour cap.
- **Reconciliation with latched halts.** The engine periodically checks its
  lot accounting against the real wallet (or the simulated wallet in sim
  mode); divergence beyond tolerance pauses trading and stays paused until an
  operator explicitly acknowledges the halt.
- **Circuit breakers.** Hourly/daily realized-loss limits (net of fees) and
  minimum-balance floors stop new BUYs before losses compound
  (exposure-reducing sells are never blocked — a distressed book can always
  drain). An optional
  mark-to-market breaker (`risk.circuit_breakers.max_mtm_drawdown_usdc`)
  additionally blocks new BUYs when realized + unrealized P&L falls below
  the limit — realized-only breakers cannot see losses warehoused as
  underwater open lots; this one can. Position-reducing sells, the stop-loss
  step, and flatten mode keep running so the book can always be cut.
- **Honest accounting.** The headline P&L is mark-to-market: realized net of
  fees PLUS the unrealized mark on open lots. A realized-only number can read
  positive while the open inventory is under water, which is exactly the
  failure mode a tiny-take / wide-stop lot strategy produces.
- **Data hygiene.** The price ingestor flags quotes whose mid deviates more
  than 0.4% from both neighboring ticks (`quotes.suspect = 1`) — the
  signature of a bad tick from a disagreeing source rather than a real move.
  Live trading is never delayed or filtered by this; parameter fitting and
  backtests must exclude suspect rows.
- **Gate observability.** Every algorithm loop records why it did not trade in
  `algorithm_executions.blocked_by` (edge gate reason, entry spacing, profit
  gate, cooldown, risk caps, breakers), and the dashboard surfaces the latest
  verdict — no more guessing why the engine is idle.
- **Shadow signals.** Candidate EMA windows (3600s/4800s) are logged to a
  separate `ema_shadow` table alongside the live EMA, so signal-horizon
  decisions can be made on logged forward returns instead of in-sample
  backtests. Nothing reads them for trading.
- **Fail closed.** Stale market data skips the loop; a failed price fetch
  throws instead of falling back to a fabricated price; a wallet that fails to
  load aborts startup instead of continuing unsigned.

## Quick start

Requires Node.js 20+ and npm 10+.

```bash
git clone <this-repo> && cd nerdsignalsV3
npm install
cd frontend && npm install && cd ..

# Guided first-run setup — walks you through the RPC endpoint, the trading
# wallet (generate a fresh one or paste your own), optional Jupiter/Discord
# keys, and builds the dashboard. Every key is validated live before it is
# saved, and it defaults to simulation mode.
npm run setup

# Start everything: price ingestion, indicators, API + trading engine +
# dashboard. The SQLite database is created from schema/ on first launch.
npm run launch
```

<details>
<summary>Prefer to configure by hand?</summary>

```bash
# Both files are gitignored — real keys stay local.
cp config/config.example.json config/config.json
cp .env.example .env
# Edit config/config.json: set rpc.primary_endpoint to your RPC URL.
# Edit .env: fill in the keys you use (all optional in simulation mode).
# Place your wallet keypair at secrets/wallet.json.

npm run db:init                          # create the SQLite database
cd frontend && npm run build && cd ..    # build the dashboard
```

You can also change any of this later from the dashboard's **Settings** page,
which edits the same files (with live validation) without a restart.
</details>

Open `http://localhost:3000` — the dashboard is served there, and the API is
under `/api` on the same port (`GET /health` for a quick check). The example
config starts in simulation mode with 10 SOL / 10,000 USDC of paper balances.
Trading does not start until you press Start Trading in the dashboard (or
`POST /api/control/start-trading`). Logs stream to the console and to a JSON
file at `data/logs/services.log`.

For frontend development with hot reload, run the Vite dev server in a second
terminal instead of building:

```bash
cd frontend && npm run dev   # http://localhost:5173, proxies /api and /ws
```

Use `npm run launch:dev` instead of `npm run launch` for watch-mode restarts
during development.

## Dashboard

The dashboard is a single operations screen: a live market header, a control
sidebar (start/pause, flatten, simulation settings and reset), a performance
strip led by total mark-to-market P&L (realized net of fees + unrealized on
open lots, with the split shown), an engine-gate card explaining why the
last loop did or didn't trade, fees paid, and trades in the last 24 hours, a full-width price chart whose y-axis hugs the observed
range so small moves stay visible, and side-by-side recent-transactions and
open-lots panels. The Trades page lists every fill with per-trade realized
P&L (gross and net of fees) under a matching summary strip. All numbers are
mode-aware: in simulation, balances and P&L come from the simulated ledger.

## Configuration reference

All runtime configuration lives in `config/config.json`, validated against the
Zod schema in `src/types/config.ts` at startup (invalid config refuses to
start). Sections:

| Section | What it controls |
|---|---|
| `algorithm` | Signal weights, transformation and intensity parameters, cascading rate/size (`F_max` caps notional flow), and the `edge_gate` (min edge multiple, fallback cost in bps) |
| `strategy` | Indicator windows: EMA, volatility, RSI, momentum |
| `execution` | Loop interval, `min_trade_usdc`/`max_trade_usdc`, slippage cap, priority fee, confirmation settings, `cooldown_seconds`, `max_orders_per_loop`, `max_trades_per_hour` |
| `risk` | `max_position_sol`, `max_exposure_usdc`, `max_open_lots`, exit/entry discipline (`min_exit_profit_pct`, `stop_loss_pct`, `entry_spacing_pct`), `circuit_breakers` (hourly/daily loss, min balances), `reconciliation` (interval, tolerance, halt on divergence) |
| `rpc` | Solana RPC endpoints (primary + fallbacks), commitment, timeouts, rate limits |
| `jupiter` | Swap API URL, timeouts, quote settings (set `JUPITER_API_KEY` in `.env` to use the authenticated host) |
| `jito` | Jito bundle settings; must stay `enabled: false` for live trading — the live path refuses to start with it enabled |
| `wallet` | Keypair path (default `./secrets/wallet.json`) and optional public key |
| `database` | SQLite path, WAL mode, retention windows |
| `logging` | pino log levels globally and per service; pretty console output plus a JSON file sink at `data/logs/services.log` |
| `monitoring` | Metrics and health-check intervals |
| `api` | Host/port, CORS origins, rate limiting, WebSocket ping |
| `services` | Enable/disable and pace the market-data services; `trading_runner.enabled` gates the trading loop (`auto_start` applies only to the standalone runner entry point) |
| `simulation` | Simulation on/off, starting balances, slippage model, failure injection |
| `notifications` | Discord webhook for trade/error/daily-summary notifications |

The risk defaults worth knowing: `min_exit_profit_pct` 0.15 (algorithm sells
must clear cost basis + fees by 0.15%), `stop_loss_pct` 2.0 (a lot 2% under
water is cut), `entry_spacing_pct` 0.25 (each additional lot must be bought
at least 0.25% below the cheapest open lot). The shipped example values are
sized for a small paper account — 10 SOL / 10,000 USDC simulated balances and
20–100 USDC trades — scale them deliberately.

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
   (trades of 20–100 USDC, max 20 SOL position, 2,000 USDC exposure, 2%
   per-lot stop-loss) are intentionally small-scale. Start there or lower.
5. **Set `simulation.enabled: false`** in `config/config.json` and restart.
   Startup fails closed if the wallet cannot be loaded, if the RPC endpoint
   is not mainnet, or if `jito.enabled` is true (Jito submission is not
   supported on the live path).
6. **Watch the first trades.** Check `pending_transactions` resolution, fills
   vs. chain reality, and reconciliation events in the dashboard. The engine
   halts itself on divergence; investigate before resuming.

## API overview

REST under `/api/*` on port 3000, WebSocket at `/ws`:

- `/api/market` — quotes, indicators, market snapshots
- `/api/positions` — open lots, position summary, performance metrics
- `/api/trades` — fills and trade history; SELL fills carry per-fill realized
  P&L, gross and net of allocated fees. `/api/trades/summary` reports gross
  and net realized P&L, total fees, today's net, the 24-hour trade count, win
  rate (on net P&L), and unrealized P&L on the open position
- `/api/state` — system state, health, algorithm executions, events. The
  state includes `effective_balances`: the simulated wallet in simulation
  mode, the live wallet otherwise, honestly labeled with its source
- `/api/control` — pause/resume/start-trading, `stop` (flatten position),
  set-target, simulation controls, settings profiles.
  `POST /api/control/simulation/reset-balances` resets the paper balances and
  by default purges the entire simulated trade history so statistics restart
  from zero (`purge_history: false` keeps history and only closes lots).
  While a halt is latched or a flatten unwind is active, `start-trading` and
  `resume` respond 409 until the request explicitly passes
  `acknowledge_halt: true` / `clear_flatten: true`
- `/api/config` — read/update runtime configuration
- `/api/wallet` — balances and wallet info
- `/api/errors`, `/api/audit`, `/api/supervisor`, `/api/database` —
  diagnostics, audit log, service supervision, database browsing

The WebSocket broadcasts market data and database change events to the
dashboard.

## Development

```bash
npm test               # vitest suites (tests/algorithm, tests/api, tests/execution, tests/launcher, tests/services)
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
