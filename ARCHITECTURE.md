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
   priority, plus any tips found in the transaction) are extracted from the
   transaction and recorded on every fill.
2. **Never resubmit on ambiguity.** Once a transaction is submitted, its
   signature is already in `pending_transactions`. If confirmation times out,
   the row stays unresolved and is settled later (confirmed / failed / expired
   via `lastValidBlockHeight`) before any new trade may execute. There are no
   blind retries.
3. **Never fabricate a price.** If all price sources fail, the client throws
   `PriceUnavailableError`. There are no hardcoded fallback prices, and a
   thrown error results in no quote row being written (degraded health), never
   a fake one.
4. **At most one order per loop iteration** — structural: the algorithm emits
   at most one order and the runner executes at most one — plus a cooldown
   between executed trades (`execution.cooldown_seconds`) and a
   trades-per-hour cap (`execution.max_trades_per_hour`).
5. **Cost-aware trading.** No algorithm-originated trade executes unless the
   expected edge (price deviation from the EMA) exceeds the estimated
   round-trip cost × `algorithm.edge_gate.min_edge_multiple`.
6. **Sells take profit; losses are explicit.** An algorithm-originated SELL
   may only consume lots whose sale clears cost basis plus fees by at least
   `risk.min_exit_profit_pct`; when nothing is sellable at a profit, there is
   no sell. The only paths allowed to sell at a loss are the per-lot
   stop-loss (`risk.stop_loss_pct`) and operator-initiated flatten mode.
7. **Averaging down is bounded.** A BUY that adds to an existing position
   requires the price to sit at least `risk.entry_spacing_pct` below the
   cheapest open lot's cost, and open lots are capped at
   `risk.max_open_lots`.
8. **All PnL is net of fees — in simulation too.** The simulated path models
   spread, slippage, and per-transaction fees and deducts them from the
   simulated balances.
9. **Single engine.** Exactly one `TradingRunnerService` exists at runtime:
   the one embedded in the API server. The launcher does not spawn a second
   one, and the standalone runner entry point refuses to start unless
   `FORCE_STANDALONE_RUNNER=1` is set explicitly.
10. **Reconcile against reality.** The runner periodically verifies its lot
    accounting against the actual wallet (live, fee-aware) or the
    `simulated_wallet` table (simulation) and latches a halt on divergence
    beyond tolerance.
11. **No secrets in code or logs.** API keys and webhooks come from env/config
    only; key material is never logged.

## Process model

`src/launcher.ts` is the process supervisor. Each service is spawned as a
single directly-tracked node process (`node --import <tsx loader> <script>`),
so the tracked pid *is* the service — there is no CLI wrapper between the
launcher and the process it watches. The launcher restarts crashed services
after a short fixed delay, up to a restart budget, latches a service as failed
when it crash-loops (5 exits within 60 seconds), and logs liveness only on
state transitions, so a down service does not flood the log on every probe. On
SIGINT/SIGTERM it shuts the stack down cleanly — child exits observed during
shutdown are recorded as stops, not crashes — and permanent failure of a
critical service (price-ingestor, api-server) takes the launcher down with
it. Services it manages:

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

The API server also serves the built dashboard (`frontend/dist`) on the API
port, so `npm run launch` brings up the entire system — services, engine,
API, and UI — with one command.

Services communicate through SQLite (market data, fills, events) and
`state/state.json` (system status, position targets, flatten mode, latched
halts) — there is no message bus.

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
    jito-client.ts         Jito bundle client (gated off on the live path; see below)
    trader.ts              Order execution: sim path and live path, pending-tx ledger
    fill-parser.ts         Chain-truth fill extraction from confirmed transactions
    position-manager.ts    Lot accounting, realizations, profit-gate / stop-loss lot queries
  services/
    trading-runner.ts      The trading loop (see below)
    ...                    Market-data services listed above
  api/
    server.ts              Express app; constructs the single TradingRunnerService,
                           serves frontend/dist
    websocket.ts           WebSocket server at /ws
    routes/                /api/* route modules
  lib/
    config-loader.ts       Loads + Zod-validates config/config.json
    state-manager.ts       Atomic read/write of state/state.json
    database.ts            better-sqlite3 handle, schema bootstrap
    logger.ts              pino loggers per service (pretty console + JSON file
                           sink at data/logs/services.log)
frontend/                  React + Vite dashboard (proxies /api and /ws to :3000)
schema/                    Canonical SQL schema + migrations
```

The algorithm layer is deliberately pure: given market inputs, position state,
and config it returns a decision object. Everything with side effects (risk
checks, entry/exit gates, cooldowns, execution, persistence) lives in the
runner and execution layers, which keeps the math unit-testable and the
safety checks in one place.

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

`TradingRunnerService.executeTradingLoop()` runs every
`execution.loop_interval_seconds`; iterations never overlap (a tick that
arrives while the previous iteration is still in flight is skipped). Each
iteration executes the following gates **in order**; failing any gate skips
the rest of the iteration:

1. **Market state + staleness gates.** Load the latest quote, EMA,
   volatility, RSI, momentum. If the newest quote, EMA, or volatility row is
   older than 3× its producer's interval, skip the loop and report degraded
   health — the system never trades on stale data.
2. **Pending-transaction resolution.** Call
   `trader.resolvePendingTransactions()`. If any submitted transaction is
   still unresolved, no new trade may execute this loop (invariant 2).
3. **Status gate.** `state.status` must be `running` and the engine instance
   must not be paused.
4. **Reconciliation** (every `risk.reconciliation.interval_loops` loops).
   Live: wallet SOL must equal `wallet_baseline_sol` + lots total − the
   recorded live fee burn, within `tolerance_sol`. Simulation: open lots must
   not claim more SOL than the `simulated_wallet` holds. Divergence pauses
   trading and latches a halt (see below).
5. **Flatten mode.** If `state.flatten_mode` is set (by `POST
   /api/control/stop`) and the position is above dust, emit a SELL of
   `min(max_trade_usdc, position × price)`. Flattening bypasses the edge gate
   and the profit gate, is exempt from `min_trade_usdc` (the final residual
   sells in one below-min order so flatten always completes) and from the
   trades-per-hour cap (an emergency unwind must not be throttled), but
   respects the cooldown. The flag clears itself once the position falls to
   dust, and an interrupted unwind resumes automatically on the next boot.
6. **Stop-loss.** When any non-dust lot sits `risk.stop_loss_pct` or more
   below its cost basis, sell the deepest-loss lot first with notional
   `min(lot value, max_trade_usdc)`, bypassing the edge gate and the profit
   gate but respecting the cooldown; residuals below `min_trade_usdc` still
   sell. The exit is logged as a `STOP_LOSS_EXIT` event, and the iteration is
   dedicated to stop-loss handling — the algorithm never adds exposure while
   lots are being cut.
7. **Algorithm.** `executeAlgorithm(inputs, config, costContext)` computes
   signal terms, intensity, direction, and cascaded flow `F`, then applies
   the edge gate using the cost context. It emits at most one order.
8. **Entry gates (BUY) / profit gate (SELL).** A BUY is skipped unless the
   non-dust open-lot count is below `risk.max_open_lots` **and** the price
   sits at least `risk.entry_spacing_pct` below the cheapest open lot's cost
   (the first lot on a flat book is always allowed). A SELL is sized against
   the profit-gated sellable inventory in step 11 and skipped entirely when
   nothing is sellable at a profit.
9. **Risk checks.** Max position / max exposure limits — these block only
   BUYs, because a SELL must always be able to bring an over-cap position
   back under the limit — plus circuit breakers: hourly and daily realized
   loss (net of fees, from `realizations` and `fills`), minimum balances
   (live wallet or simulated), and the trades-per-hour cap.
10. **Cooldown.** No execution within `execution.cooldown_seconds` of the
    last fill. After 3 consecutive failed trade attempts, failures also start
    the cooldown clock (retry backoff); 10 consecutive failures latch a halt.
11. **Execution.** At most one order goes to `trader.executeTrade`, with
    notional clamped to `[min_trade_usdc, max_trade_usdc]` (skipped if below
    min). SELL notional is additionally capped to the sellable inventory and
    may extend by a bounded dust overshoot to consume a lot fully (see
    below).
12. **State update.** `state.json` gets the honest position from the
    `PositionManager` (lots), never from the algorithm's own bookkeeping.

## Profit gate, stop-loss, and entry gates

The entry/exit discipline lives in the runner and `position-manager.ts`:

- **Profit gate (algorithm SELLs).** A lot is sellable at price `P` when
  `P ≥ avg_cost × (1 + (min_exit_profit_pct + fee_allowance) / 100)`. The fee
  allowance is two transactions' worth of per-tx fees expressed as a percent
  of `min_trade_usdc` — the smallest executable trade carries the highest
  per-unit fixed fees, so the gate is always at least as strict as the trade
  it approves. Sellable lots are consumed **most expensive first**: selling
  the priciest lot that is still profitable minimizes the cost basis left at
  risk. The fill's lot reduction uses the same selection, so accounting
  matches sizing.
- **Stop-loss.** A lot triggers when
  `P ≤ avg_cost × (1 − stop_loss_pct / 100)`. Lots are cut deepest-loss
  first, one per iteration. Together with flatten mode this is the only
  automatic path that realizes a loss.
- **Entry gates (BUYs).** `max_open_lots` bounds how many lots can stack up,
  and `entry_spacing_pct` forces each additional lot to be bought
  meaningfully below the cheapest one already held — unbounded averaging
  down is what stacks up underwater lots.
- **Dust.** Lots with less than 0.01 SOL remaining are dust: the residue of
  a value-capped sell against an appreciated lot. Dust does not anchor the
  entry-spacing gate, count toward `max_open_lots`, or trigger stop-loss
  sells — but it stays sellable, so later profitable exits sweep it up. On
  the sell side, when a capped order would strand a dust remainder, the order
  extends by a bounded overshoot (clamped by the trader to 2 USDC above
  `max_trade_usdc`) so the lot is consumed fully instead.

## Latched halts

Two conditions latch a halt into `state.halt_reason` and pause trading:
reconciliation divergence beyond tolerance (when `halt_on_divergence` is
set), and 10 consecutive failed trade attempts. A latched halt — and an
active flatten unwind — blocks `POST /api/control/start-trading` and
`/resume` with 409 until the operator explicitly passes
`acknowledge_halt: true` (or `clear_flatten: true`). Halts are never cleared
silently.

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
from these chain-derived numbers.

The API layer derives **net** realized P&L by allocating fill fees to
realizations: each realization is charged its share of the sell fill's fee
(prorated by quantity sold) plus its share of the opening buy fill's fee
(prorated by the fraction of the lot consumed — lots map 1:1 to their opening
BUY fill, so this attribution is exact). `/api/trades/summary` reports gross,
fees, and net, plus today's net, the 24-hour trade count, a win rate computed
on net P&L, and unrealized P&L on the open lots at the latest mid price. SELL
fills in `/api/trades` carry the same per-fill gross/net numbers.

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
  from live quote data and the configured fee settings, using
  `min_trade_usdc` as the notional — the smallest executable trade carries
  the highest per-unit fixed fees, so the gate can only be stricter than the
  trade it ends up approving, never weaker.

The gate's evaluation (deviation, required threshold, reason) is recorded on
each algorithm execution for observability.

## Simulation vs live

`simulation.enabled` selects the execution path inside the same engine — the
loop, algorithm, gates, risk checks, and accounting are identical in both
modes, and every fill, lot, and realization is scoped by its `simulated` flag
so paper and live records never mix.

**Simulation** (`simulation.enabled: true`, the default):

- Trades settle instantly against the current quote with honest costs: half
  the quoted spread per side, optional extra slippage via
  `slippage_bps_override` (no depth-based impact is modeled), and a
  per-transaction fee of `(priority_fee_lamports + 5000) / 1e9` SOL deducted
  from the simulated SOL balance and recorded on the fill as `feeUsd`.
- A trade that would drive the simulated wallet negative is rejected before
  any state is mutated.
- Balances live in the `simulated_wallet` table, which the trader
  debits/credits on every simulated fill; `/api/state` exposes them as
  `effective_balances` so the dashboard shows mode-correct numbers. Optional
  failure injection (`simulate_transaction_failures`/`failure_rate_pct`)
  exercises the error paths.
- Reconciliation checks that lots never claim more SOL than
  `simulated_wallet` holds (the sim baseline is operator-resettable, so only
  this one-sided invariant is verifiable).
- `POST /api/control/simulation/reset-balances` resets the paper balances
  and, by default, purges the entire simulated ledger — fills, lots,
  realizations, pending rows — so P&L and win-rate statistics restart from a
  true zero; `purge_history: false` keeps history and only closes lots.

**Live** (`simulation.enabled: false`):

- Requires a loaded wallet keypair (`wallet.keypair_path`; wallet loading
  throws rather than continuing unsigned) and a mainnet RPC endpoint; a live
  start — or a config change that switches into live mode — re-verifies both
  and refuses otherwise.
- Every order follows the pending-transaction lifecycle above; fills come only
  from the chain.
- On first live start, `position.wallet_baseline_sol` is captured as
  `walletSol − lotsTotal` (with a timestamp from which live fee burn is
  counted), so pre-existing wallet funds are not mistaken for strategy
  position, and reconciliation compares against this fee-adjusted baseline.
- Jito bundle submission is **not** supported on the live path: the Jito
  client signs and submits in a single step, so the submitted signature
  cannot be recorded in `pending_transactions` before send — a violation of
  invariant 2. Live trading refuses to start while `jito.enabled` is true.

## Configuration

Configuration lives in `config/config.json`, loaded and validated by
`src/lib/config-loader.ts` against the Zod schema in `src/types/config.ts`.
Validation is strict: an invalid config refuses to start rather than running
with guesses. Newer keys carry Zod defaults so older config files keep
parsing (`risk.min_exit_profit_pct` 0.15, `risk.stop_loss_pct` 2.0,
`risk.entry_spacing_pct` 0.25). See `config/config.example.json` for a
complete, safe starting point and the README for a section-by-section
reference.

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
- `position` — current position `x`, target `x_target`, open-lot count and
  exposure, and (live mode) `wallet_baseline_sol` / `wallet_baseline_ts`, the
  baseline for fee-aware reconciliation.
- `flatten_mode` — set by `POST /api/control/stop`; drives the flatten step
  until the position is flat and resumes on boot if a restart interrupts the
  unwind.
- `halt_reason` — the latched halt message (reconciliation divergence or the
  trade-failure breaker); cleared only by an explicit operator
  acknowledgement.
- `simulation` — the engine's current mode and last-known paper balances.
- `balances`, `market`, `health` — last-known live wallet balances, market
  snapshot, and per-service health (surfaced by `GET /health`).

Everything historical or high-volume (quotes, indicators, fills, lots,
realizations, executions, events, metrics) lives in SQLite
(`data/trades.db`, WAL mode), created from `schema/database.sql` at
initialization; `schema/migrations/` holds incremental migrations.

Key tables: `quotes`, `ema_history`, `volatility_history`, `rsi_history`,
`px_stats` (market data); `fills`, `lots`, `realizations`,
`pending_transactions`, `algorithm_executions`, `simulated_wallet` (trading);
`events`, `metrics`, `config_history`, `settings_profiles` (operational).
