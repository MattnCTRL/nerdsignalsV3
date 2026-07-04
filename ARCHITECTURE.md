# Architecture

NerdSignals V3 is a self-hosted SOL/USDC mean-reversion trading system for
Solana. A set of Node.js/TypeScript services ingest prices and compute
indicators, a single trading engine turns those into at most one order per
loop, and an execution layer routes swaps through Jupiter with chain-truth
accounting. Everything is observable through a REST/WebSocket API and a React
dashboard. The system runs in simulation mode by default; live trading is an
explicit opt-in.

This document describes how the system works and, more importantly, the
invariants that keep it safe with real money. When in doubt, the system fails
closed: it skips a loop, pauses, or halts rather than guessing.

## Invariants

These properties are load-bearing. Any change that weakens one of them is a
bug, even if all tests pass.

1. **Chain truth for fills.** A live fill is recorded only from the confirmed
   transaction's actual balance deltas — never from the quote. Fees (base +
   priority + Jito tip) are extracted from the transaction and recorded on
   every fill.
2. **Never resubmit on ambiguity.** Once a transaction is submitted, its
   signature is already in `pending_transactions`. If confirmation times out,
   the row stays unresolved and is settled later (confirmed / failed / expired
   via `lastValidBlockHeight`) before any new trade may execute. There are no
   blind retries.
3. **Never fabricate a price.** If all price sources fail, the client throws
   `PriceUnavailableError`. There are no hardcoded fallback prices, and a
   thrown error results in no quote row being written (degraded health), never
   a fake one.
4. **At most one order per loop iteration** (`execution.max_orders_per_loop`,
   default 1), plus a cooldown between executed trades
   (`execution.cooldown_seconds`) and a trades-per-hour cap
   (`execution.max_trades_per_hour`).
5. **Cost-aware trading.** No algorithm-originated trade executes unless the
   expected edge (price deviation from the EMA) exceeds the estimated
   round-trip cost × `algorithm.edge_gate.min_edge_multiple`.
6. **All PnL is net of fees — in simulation too.** The simulated path models
   spread, slippage, and per-transaction fees and deducts them from the
   simulated balances.
7. **Single engine.** Exactly one `TradingRunnerService` exists at runtime:
   the one embedded in the API server. The launcher does not spawn a second
   one, and the standalone runner entry point refuses to start unless
   `FORCE_STANDALONE_RUNNER=1` is set explicitly.
8. **Reconcile against reality.** The runner periodically verifies its lot
   accounting against the actual wallet (live) or the `simulated_wallet` table
   (simulation) and halts trading on divergence beyond tolerance.
9. **No secrets in code or logs.** API keys and webhooks come from env/config
   only; key material is never logged.

## Process model

`src/launcher.ts` is the process supervisor. It spawns each service as a child
process, restarts crashed services with backoff (up to a max restart count),
runs liveness checks, and shuts everything down on SIGINT/SIGTERM. Services it
manages:

| Service | File | Role |
|---|---|---|
| wallet-balance-tracker | `src/services/wallet-balance-tracker.ts` | Tracks on-chain wallet balances |
| price-ingestor | `src/services/price-ingestor.ts` | Writes SOL/USDC quotes (bid/ask/mid) to the `quotes` table |
| enhanced-price-logger | `src/services/enhanced-price-logger-service.ts` | Secondary price feed with CoinGecko/Binance fallback sources |
| price-analyzer | `src/services/price-analyzer-service.ts` | Rolling price statistics (`px_stats`) |
| ema-calculator | `src/services/ema-calculator.ts` | EMA over the configured window (`ema_history`) |
| volatility-tracker | `src/services/volatility-tracker.ts` | Rolling volatility (`volatility_history`) |
| rsi-calculator | `src/services/rsi-calculator.ts` | RSI (`rsi_history`) |
| api-server | `src/api/server.ts` | REST + WebSocket API, **and the embedded trading engine** |

The trading engine (`TradingRunnerService`) is intentionally **not** a
launcher-managed process. It is constructed inside the API server so that
control endpoints, state, and the engine can never disagree about which
instance is trading. Two engines trading the same wallet concurrently is the
failure mode this design exists to prevent.

Services communicate through SQLite (market data, fills, events) and
`state/state.json` (system status, position targets, flatten mode) — there is
no message bus.

## Module map

```
src/
  launcher.ts            Process supervisor (spawns the services above)
  index.ts               Entry shim
  algorithm/             Pure math: no I/O, no side effects
    signals.ts             Mean-reversion / RSI / momentum signal terms
    intensity.ts           Pressure -> intensity and direction
    cascading.ts           Order rate and size cascade (lambda, F)
    edge-gate.ts           Deviation-vs-cost gate + round-trip cost estimator
    index.ts               executeAlgorithm(inputs, config, costContext?)
  execution/
    jupiter-client.ts      Jupiter swap API client (quotes, swap tx build) + price fetch
    solana-client.ts       RPC connection, wallet loading (throws if it fails), tx send/confirm
    jito-client.ts         Optional Jito bundle submission (MEV protection)
    trader.ts              Order execution: sim path and live path, pending-tx ledger
    fill-parser.ts         Chain-truth fill extraction from confirmed transactions
    position-manager.ts    Lot accounting, realizations, net-of-fee PnL
  services/
    trading-runner.ts      The trading loop (see below)
    ...                    Market-data services listed above
  api/
    server.ts              Express app; constructs the single TradingRunnerService
    websocket.ts           WebSocket server at /ws
    routes/                /api/* route modules
  lib/
    config-loader.ts       Loads + Zod-validates config/config.json
    state-manager.ts       Atomic read/write of state/state.json
    database.ts            better-sqlite3 handle, schema bootstrap
    logger.ts              pino loggers per service
frontend/                  React + Vite dashboard (proxies /api and /ws to :3000)
schema/                    Canonical SQL schema + migrations
```

The algorithm layer is deliberately pure: given market inputs, position state,
and config it returns a decision object. Everything with side effects (risk
checks, cooldowns, execution, persistence) lives in the runner and execution
layers, which keeps the math unit-testable and the safety checks in one place.

## Data flow

```
Jupiter API ──> price-ingestor ──> quotes ─┬─> ema-calculator ──> ema_history
 (CoinGecko/Binance fallbacks              ├─> volatility-tracker ──> volatility_history
  via enhanced-price-logger)               ├─> rsi-calculator ──> rsi_history
                                           └─> price-analyzer ──> px_stats

quotes + indicators ──> trading-runner loop ──> algorithm ──> 0..1 order
                                                 │
                                                 v
                              trader ──> Jupiter swap ──> Solana chain
                                │                            │
                                │   pending_transactions <───┘ (signature ledger)
                                v
                    fill-parser (chain truth) ──> fills ──> lots / realizations
                                                              │
                              state/state.json <── position & status updates
                                                              │
                     api-server (REST + WebSocket) <──────────┘ ──> React dashboard
```

## The trading loop

`TradingRunnerService.loop()` runs every `execution.loop_interval_seconds`.
Each iteration executes the following gates **in order**; failing any gate
skips the rest of the iteration:

1. **Market state + staleness gate.** Load latest quote, EMA, volatility, RSI,
   momentum. If the newest quote is older than 3× the ingest interval, skip
   the loop and report degraded health — the system never trades on stale
   prices.
2. **Pending-transaction resolution.** Call
   `trader.resolvePendingTransactions()`. If any submitted transaction is
   still unresolved, no new trade may execute this loop (invariant 2).
3. **Status gate.** `state.status` must be `running` and the engine instance
   must not be paused.
4. **Reconciliation** (every `risk.reconciliation.interval_loops` loops).
   Compare lot totals against the wallet (live) or `simulated_wallet` (sim).
   Divergence beyond `tolerance_sol` pauses trading and emits an ERROR event —
   a latched halt that requires operator action to clear.
5. **Flatten mode.** If `state.flatten_mode` is set (by `POST
   /api/control/stop`) and the position is above dust, emit a SELL of
   `min(max_trade_usdc, position × price)`. Flattening bypasses the edge gate
   (getting flat matters more than the round-trip cost) but still respects the
   cooldown and the trades-per-hour cap. The flag clears itself when the
   position reaches zero.
6. **Algorithm.** `executeAlgorithm(inputs, config, costContext)` computes
   signal terms, intensity, direction, and cascaded flow `F`, then applies the
   edge gate using the cost context. It emits at most one order.
7. **Risk checks.** Max position / max exposure limits, plus circuit breakers:
   hourly and daily realized loss (net of fees, from `realizations` and
   `fills`), minimum balances (live wallet or simulated), and the
   trades-per-hour cap.
8. **Cooldown.** No execution within `execution.cooldown_seconds` of the last
   fill.
9. **Execution.** At most one order goes to `trader.executeTrade`, with
   notional clamped to `[min_trade_usdc, max_trade_usdc]` (skipped if below
   min). The execution and resulting position are persisted, and `state.json`
   is updated with the honest position from the `PositionManager`.

## Pending-transaction lifecycle

Live execution order is arranged so a signature can never exist on chain
without a local record of it:

```
quote ──> build swap tx ──> simulateTransaction (abort on error; nothing sent)
      ──> sign, derive signature
      ──> INSERT pending_transactions (signature, side, notional, quote, lastValidBlockHeight)
      ──> send ──> poll confirmation
            ├─ confirmed, meta.err == null ─> parseFillFromChain -> record fill,
            │                                 resolve row 'confirmed', create/reduce lots
            ├─ confirmed, meta.err != null ─> resolve row 'failed' (landed but failed: NO fill)
            └─ timeout ─────────────────────> row stays unresolved; result {success:false, pending:true}
```

Unresolved rows block all new trading (loop gate 2). Resolution on subsequent
loops, for each unresolved row:

- Transaction found on chain → ingest it (fill on success, `failed` on
  `meta.err`).
- Not found and current block height > the row's `last_valid_block_height` →
  the transaction can never land; mark `expired`.
- Not found and still within its validity window → leave unresolved and keep
  blocking.

This is what makes "never resubmit on ambiguity" concrete: the money question
("did my swap land?") is always answered by the chain before the system is
allowed to act again.

## Fill accounting (chain truth)

`fill-parser.ts` derives what actually happened from the confirmed
transaction, never from the quote:

- Native SOL delta from `preBalances`/`postBalances` at the wallet's account
  index, plus wSOL token-account deltas owned by the wallet.
- USDC delta from `preTokenBalances`/`postTokenBalances` rows owned by the
  wallet for the USDC mint.
- `feeLamports` from `meta.fee` (base + priority); `tipLamports` from
  transfers to the well-known Jito tip accounts inside the same transaction.
- The swap-leg quantity and pure execution price are reconstructed by adding
  fees back to the SOL delta, and the total fee is converted to USD at that
  price (`feeUsd`).
- `meta.err != null` means the transaction landed but the swap failed — that
  is a `failed` resolution, not a fill.

Fills feed the `PositionManager`, which maintains cost-basis lots and writes
`realizations` rows on reductions. All realized and unrealized PnL is computed
from these chain-derived numbers, net of fees.

## Cost-aware gating (edge gate)

`algorithm/edge-gate.ts` prevents the strategy from paying more in costs than
the expected edge:

- `deviationPct = |EMA − P| / EMA × 100`. A BUY requires `P < EMA`; a SELL
  requires `P > EMA`; a direction mismatch blocks the order.
- The order is allowed only if `deviationPct ≥ min_edge_multiple ×
  estRoundTripCostPct`.
- `estimateRoundTripCostPct` estimates the round trip as spread + 2× price
  impact + 2× (per-tx fee + tip, in USD) / notional, floored at
  `base_cost_bps`. The runner supplies this as the algorithm's cost context
  from live quote data and the configured fee settings.

The gate's evaluation (deviation, required threshold, reason) is recorded on
each algorithm execution for observability.

## Simulation vs live

`simulation.enabled` selects the execution path inside the same engine — the
loop, algorithm, risk checks, and accounting are identical in both modes.

**Simulation** (`simulation.enabled: true`, the default):

- Trades settle instantly against the current quote with honest costs: spread,
  slippage from the quote's price impact (or `slippage_bps_override`), and a
  per-transaction fee of `(priority_fee_lamports + 5000) / 1e9` SOL deducted
  from the simulated SOL balance and recorded on the fill as `feeUsd`.
- Balances live in the `simulated_wallet` table; fills are flagged
  `simulated`. Optional failure injection
  (`simulate_transaction_failures`/`failure_rate_pct`) exercises the error
  paths.
- Reconciliation checks lots against `simulated_wallet`.

**Live** (`simulation.enabled: false`):

- Requires a loaded wallet keypair (`wallet.keypair_path`; wallet loading
  throws rather than continuing unsigned) and a mainnet RPC.
- Every order follows the pending-transaction lifecycle above; fills come only
  from the chain.
- On first live start, `position.wallet_baseline_sol` is captured as
  `walletSol − lotsTotal`, so pre-existing wallet funds are not mistaken for
  strategy position, and reconciliation compares against this baseline.
- Jito bundle submission (`jito.*`) can be enabled for MEV protection; tips
  are accounted as fees on the fill.

## Configuration

Configuration lives in `config/config.json`, loaded and validated by
`src/lib/config-loader.ts` against the Zod schema in `src/types/config.ts`.
Validation is strict: an invalid config refuses to start rather than running
with guesses. Newer keys carry Zod defaults so older config files keep
parsing. See `config/config.example.json` for a complete, safe starting point
and the README for a section-by-section reference.

A small set of environment variables (API keys, optional service tuning)
supplement the config file; they are enumerated in `.env.example`. Secrets
never live in the repo: `config/config.json`, `.env`, and `secrets/` are all
gitignored.

## State

`state/state.json` (managed by `src/lib/state-manager.ts`, written atomically
via a temp file) holds the small amount of mutable system state that must
survive restarts:

- `status` — `running` / `paused` / `stopped`; the loop's status gate reads
  this, and the control API writes it *and* calls the engine instance, so the
  file and the process can't drift apart.
- `position` — current position `x`, target `x_target`, and
  `wallet_baseline_sol` (live mode baseline).
- `flatten_mode` — set by `POST /api/control/stop`; drives the flatten step
  until the position is flat.

Everything historical or high-volume (quotes, indicators, fills, lots,
realizations, executions, events, metrics) lives in SQLite
(`data/trades.db`, WAL mode), created from `schema/database.sql` at
initialization; `schema/migrations/` holds incremental migrations.

Key tables: `quotes`, `ema_history`, `volatility_history`, `rsi_history`,
`px_stats` (market data); `fills`, `lots`, `realizations`,
`pending_transactions`, `algorithm_executions`, `simulated_wallet` (trading);
`events`, `metrics`, `config_history`, `settings_profiles` (operational).
