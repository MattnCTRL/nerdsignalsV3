/**
 * Database Monitor page — V3 dark design.
 *
 * Data sources (feature-detected):
 * - Newer backends expose GET /api/database/stats with table metadata,
 *   accurate row counts, latest rows, and cumulative operation counters
 *   since server start (plus rolling ops/min).
 * - Older backends only expose GET /api/database/tables (flat name -> count)
 *   and GET /api/database/tables/:table/recent. Against those, the page falls
 *   back to a module-scoped session counter that survives navigation (only a
 *   full page reload resets it) and labels the metric accordingly.
 *
 * Live activity is driven by database_operation WebSocket events and by
 * row-count changes seen while polling; a card shows "Writing" for
 * ACTIVITY_WINDOW_MS after the last observed write, then decays to Idle.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { TableContainer, type TableCategory } from '../components/database/TableContainer';
import { formatEpoch } from '../components/database/format';
import { useWebSocket } from '@/hooks/useWebSocket';
import type { WebSocketMessage } from '@/types/api';
import { CircleStackIcon, TableCellsIcon, BoltIcon } from '@heroicons/react/24/solid';

// ---------------------------------------------------------------------------
// Static table metadata (mirrors the backend's TABLE_METADATA map; used
// directly so the page renders identically against older backends)
// ---------------------------------------------------------------------------

const TABLE_META: Record<string, { label: string; category: TableCategory }> = {
  quotes: { label: 'Price Quotes', category: 'market' },
  ema_history: { label: 'EMA History', category: 'market' },
  volatility_history: { label: 'Volatility History', category: 'market' },
  rsi_history: { label: 'RSI History', category: 'market' },
  px_stats: { label: 'Price Statistics', category: 'market' },
  fills: { label: 'Trade Fills', category: 'trading' },
  lots: { label: 'Position Lots', category: 'trading' },
  realizations: { label: 'P&L Realizations', category: 'trading' },
  algorithm_executions: { label: 'Algorithm Executions', category: 'algorithm' },
  events: { label: 'System Events', category: 'system' },
  config_history: { label: 'Config History', category: 'system' },
  metrics: { label: 'Metrics', category: 'system' },
};

const TABLES = Object.keys(TABLE_META);

const CATEGORY_FILTERS: Array<{ key: TableCategory; label: string }> = [
  { key: 'market', label: 'Market Data' },
  { key: 'trading', label: 'Trading' },
  { key: 'algorithm', label: 'Algorithm' },
  { key: 'system', label: 'System' },
];

/** How long a card stays in the "Writing" state after the last observed write. */
const ACTIVITY_WINDOW_MS = 10_000;
/** Rolling window for the client-side ops/min fallback. */
const ROLLING_WINDOW_MS = 60_000;
/** Row-count / stats poll cadence. */
const POLL_INTERVAL_MS = 5_000;

// ---------------------------------------------------------------------------
// Module-scoped session counter: survives route navigation (component
// unmount); only a full page reload resets it. Used when the running backend
// does not report cumulative server-side counters yet.
// ---------------------------------------------------------------------------

const sessionCounter: { total: number; events: Array<{ ts: number; count: number }> } = {
  total: 0,
  events: [],
};

function sessionOpsPerMinute(nowMs: number): number {
  const cutoff = nowMs - ROLLING_WINDOW_MS;
  sessionCounter.events = sessionCounter.events.filter((e) => e.ts >= cutoff);
  return sessionCounter.events.reduce((sum, e) => sum + e.count, 0);
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type Operation = 'INSERT' | 'UPDATE' | 'DELETE';

interface CardState {
  rowCount: number;
  latestRows: Record<string, unknown>[];
  lastOp: Operation | null;
  lastOpAt: number | null;
  delta: number;
  deltaAt: number | null;
}

interface ServerOps {
  total: number;
  perMinute: number;
  startedAt: number | null;
}

const EMPTY_CARD: CardState = {
  rowCount: 0,
  latestRows: [],
  lastOp: null,
  lastOpAt: null,
  delta: 0,
  deltaAt: null,
};

function maxTimestamp(...values: Array<number | null | undefined>): number | null {
  let max: number | null = null;
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v) && (max === null || v > max)) max = v;
  }
  return max;
}

/** Accumulate a rows-added delta, restarting the chip once the window expired. */
function nextDelta(
  current: Pick<CardState, 'delta' | 'deltaAt'>,
  added: number,
  nowMs: number
): Pick<CardState, 'delta' | 'deltaAt'> {
  const expired = current.deltaAt == null || nowMs - current.deltaAt > ACTIVITY_WINDOW_MS;
  if (added > 0) {
    return { delta: expired ? added : current.delta + added, deltaAt: nowMs };
  }
  return expired ? { delta: 0, deltaAt: null } : { delta: current.delta, deltaAt: current.deltaAt };
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export const Database: React.FC = () => {
  const [cards, setCards] = useState<Record<string, CardState>>({});
  const [serverOps, setServerOps] = useState<ServerOps | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<TableCategory | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const modeRef = useRef<'unknown' | 'v2' | 'legacy'>('unknown');
  const wasConnectedRef = useRef(false);

  // 1s tick drives the activity decay and the delta chips
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // ---- Enhanced stats (newer backend) -------------------------------------

  const applyServerStats = useCallback((data: any) => {
    const totals = data?.totals;
    setServerOps({
      total: Number(totals?.operationsSinceStart ?? 0),
      perMinute: Number(totals?.opsPerMinute ?? 0),
      startedAt: typeof data?.startedAt === 'number' ? data.startedAt : null,
    });

    const tables: any[] = Array.isArray(data?.tables) ? data.tables : [];
    const operations = data?.operations ?? {};
    const nowMs = Date.now();

    setCards((prev) => {
      const next = { ...prev };
      for (const t of tables) {
        if (!t || typeof t.name !== 'string') continue;
        const current = prev[t.name] ?? EMPTY_CARD;
        const rowCount = Number(t.rowCount ?? 0);
        const known = prev[t.name] !== undefined;
        const added = known && rowCount > current.rowCount ? rowCount - current.rowCount : 0;
        const serverLastOpAt = operations?.[t.name]?.lastOperationAt ?? null;

        next[t.name] = {
          rowCount,
          latestRows: Array.isArray(t.latestRows) && t.latestRows.length > 0
            ? t.latestRows.slice(0, 2)
            : current.latestRows,
          lastOp: added > 0 ? 'INSERT' : current.lastOp,
          lastOpAt: maxTimestamp(current.lastOpAt, serverLastOpAt, added > 0 ? nowMs : null),
          ...nextDelta(current, added, nowMs),
        };
      }
      return next;
    });
  }, []);

  const tryFetchStats = useCallback(async (): Promise<boolean> => {
    try {
      const response = await fetch('/api/database/stats');
      if (!response.ok) return false;
      const result = await response.json().catch(() => null);
      if (!result?.success || !Array.isArray(result?.data?.tables)) return false;
      applyServerStats(result.data);
      return true;
    } catch {
      return false;
    }
  }, [applyServerStats]);

  // ---- Legacy endpoints (older backend) ------------------------------------

  const fetchLegacyCounts = useCallback(async () => {
    try {
      const response = await fetch('/api/database/tables');
      if (!response.ok) return;
      const result = await response.json().catch(() => null);
      const stats = result?.success ? result?.data : null;
      if (!stats || typeof stats !== 'object') return;

      const nowMs = Date.now();
      setCards((prev) => {
        const next = { ...prev };
        for (const [table, value] of Object.entries(stats)) {
          const rowCount = Number(value ?? 0);
          if (!Number.isFinite(rowCount)) continue;
          const current = prev[table] ?? EMPTY_CARD;
          const known = prev[table] !== undefined;
          const added = known && rowCount > current.rowCount ? rowCount - current.rowCount : 0;

          next[table] = {
            ...current,
            rowCount,
            lastOp: added > 0 ? 'INSERT' : current.lastOp,
            lastOpAt: added > 0 ? nowMs : current.lastOpAt,
            ...nextDelta(current, added, nowMs),
          };
        }
        return next;
      });
    } catch {
      // network hiccup; next poll retries
    }
  }, []);

  const fetchLegacyRecentRows = useCallback(async () => {
    const results = await Promise.all(
      TABLES.map(async (table) => {
        try {
          const response = await fetch(`/api/database/tables/${table}/recent?limit=2`);
          if (!response.ok) return { table, rows: [] as Record<string, unknown>[] };
          const result = await response.json().catch(() => null);
          const rows = result?.data?.rows;
          return { table, rows: Array.isArray(rows) ? rows : [] };
        } catch {
          return { table, rows: [] as Record<string, unknown>[] };
        }
      })
    );

    setCards((prev) => {
      const next = { ...prev };
      for (const { table, rows } of results) {
        if (rows.length === 0) continue;
        const current = prev[table] ?? EMPTY_CARD;
        next[table] = { ...current, latestRows: rows.slice(0, 2) };
      }
      return next;
    });
  }, []);

  // ---- Polling with feature detection --------------------------------------
  //
  // /stats is probed once per page load. In legacy mode the probe is NOT
  // repeated on a timer (a 404 per probe would spam the console); instead the
  // page re-probes on the two signals that can indicate a backend upgrade:
  // a WebSocket reconnect (a restarted backend always drops the socket) and a
  // database_operation event carrying the new backend's cumulative counters.

  const poll = useCallback(async () => {
    if (modeRef.current !== 'legacy') {
      const supported = await tryFetchStats();
      if (supported) {
        modeRef.current = 'v2';
        return;
      }
      modeRef.current = 'legacy';
      // Latest rows are only fetched once in legacy mode; WebSocket inserts
      // keep them fresh afterwards.
      void fetchLegacyRecentRows();
    }

    await fetchLegacyCounts();
  }, [tryFetchStats, fetchLegacyCounts, fetchLegacyRecentRows]);

  useEffect(() => {
    void poll();
    const interval = setInterval(() => void poll(), POLL_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [poll]);

  // ---- WebSocket: live database_operation events ---------------------------

  const handleMessage = useCallback((message: WebSocketMessage) => {
    if (message.type !== 'database_operation') return;
    const data = message.data ?? {};
    const table = data.table;
    if (typeof table !== 'string') return;

    const operation: Operation =
      data.operation === 'DELETE' || data.operation === 'UPDATE' ? data.operation : 'INSERT';
    const n = typeof data.rowCount === 'number' && data.rowCount > 0 ? data.rowCount : 1;
    const nowMs = Date.now();

    // Session fallback counter (module scope: survives navigation)
    sessionCounter.total += n;
    sessionCounter.events.push({ ts: nowMs, count: n });

    // Newer backends attach authoritative cumulative counters to the event
    if (typeof data.totalOpsSinceStart === 'number') {
      // The running backend evidently supports /stats — upgrade on next poll.
      if (modeRef.current === 'legacy') modeRef.current = 'unknown';
      setServerOps((prev) => ({
        total: data.totalOpsSinceStart,
        perMinute:
          typeof data.opsPerMinute === 'number' ? data.opsPerMinute : prev?.perMinute ?? 0,
        startedAt: prev?.startedAt ?? null,
      }));
    }

    setCards((prev) => {
      const current = prev[table] ?? EMPTY_CARD;
      const rowCount =
        typeof data.tableRowCount === 'number'
          ? data.tableRowCount
          : operation === 'INSERT'
            ? current.rowCount + n
            : operation === 'DELETE'
              ? Math.max(0, current.rowCount - n)
              : current.rowCount;

      const rowData = data.rowData;
      const latestRows =
        operation === 'INSERT' && rowData && typeof rowData === 'object'
          ? [rowData as Record<string, unknown>, ...current.latestRows].slice(0, 2)
          : current.latestRows;

      return {
        ...prev,
        [table]: {
          rowCount,
          latestRows,
          lastOp: operation,
          lastOpAt: nowMs,
          ...nextDelta(current, operation === 'INSERT' ? n : 0, nowMs),
        },
      };
    });
  }, []);

  const { isConnected, send } = useWebSocket({
    url: '/ws',
    onMessage: handleMessage,
  });

  useEffect(() => {
    if (!isConnected) return;
    send({ type: 'subscribe', topics: ['database_operation'] });

    // A reconnect (as opposed to the initial connect) means the backend was
    // restarted — it may have been upgraded, so probe /stats again.
    if (wasConnectedRef.current && modeRef.current === 'legacy') {
      modeRef.current = 'unknown';
      void poll();
    }
    wasConnectedRef.current = true;
  }, [isConnected, send, poll]);

  // ---- Derived values -------------------------------------------------------

  const totalRows = TABLES.reduce((sum, table) => sum + (cards[table]?.rowCount ?? 0), 0);
  const opsValue = serverOps ? serverOps.total : sessionCounter.total;
  const opsPerMinute = serverOps ? serverOps.perMinute : sessionOpsPerMinute(now);
  const opsLabel = serverOps ? 'Operations since start' : 'Operations (session)';
  const opsSubline = serverOps
    ? serverOps.startedAt != null
      ? `${opsPerMinute.toLocaleString()}/min · server up since ${formatEpoch(serverOps.startedAt)}`
      : `${opsPerMinute.toLocaleString()}/min`
    : `${opsPerMinute.toLocaleString()}/min · resets on page reload`;

  const visibleTables = selectedCategory
    ? TABLES.filter((t) => TABLE_META[t]?.category === selectedCategory)
    : TABLES;

  const statCards = [
    {
      label: 'Total Tables',
      value: TABLES.length.toLocaleString(),
      subline: 'monitored tables',
      icon: TableCellsIcon,
      accent: 'text-blue-400',
      border: 'border-blue-500/40',
      gradient: 'from-blue-500/20 via-blue-600/10 to-blue-500/20',
      glow: 'shadow-[0_0_20px_rgba(59,130,246,0.15)]',
    },
    {
      label: 'Total Rows',
      value: totalRows.toLocaleString(),
      subline: 'across all tables',
      icon: CircleStackIcon,
      accent: 'text-cyan-400',
      border: 'border-cyan-500/40',
      gradient: 'from-cyan-500/20 via-cyan-600/10 to-cyan-500/20',
      glow: 'shadow-[0_0_20px_rgba(6,182,212,0.15)]',
    },
    {
      label: opsLabel,
      value: opsValue.toLocaleString(),
      subline: opsSubline,
      icon: BoltIcon,
      accent: 'text-green-400',
      border: 'border-green-500/40',
      gradient: 'from-green-500/20 via-green-600/10 to-green-500/20',
      glow: 'shadow-[0_0_20px_rgba(34,197,94,0.15)]',
    },
  ];

  const pillClass = (active: boolean) =>
    `px-3 py-1 rounded-full text-xs font-medium border transition-all ${
      active
        ? 'bg-blue-500/30 text-blue-200 border-blue-400/50 shadow-[0_0_12px_rgba(59,130,246,0.25)]'
        : 'bg-gray-900/60 text-gray-400 border-blue-500/20 hover:text-gray-200 hover:border-blue-500/40'
    }`;

  return (
    <div className="min-h-full bg-gradient-to-br from-gray-950 via-blue-950 to-gray-900 text-white relative">
      {/* Grid background, matching the Dashboard */}
      <div className="absolute inset-0 bg-[linear-gradient(rgba(59,130,246,0.03)_1px,transparent_1px),linear-gradient(90deg,rgba(59,130,246,0.03)_1px,transparent_1px)] bg-[size:50px_50px] [mask-image:radial-gradient(ellipse_80%_50%_at_50%_50%,black,transparent)] pointer-events-none" />

      <div className="relative p-6 space-y-6">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-100">Database Monitor</h1>
            <p className="text-sm text-gray-400 mt-1">
              Live table statistics and write activity
            </p>
          </div>

          <div className="flex items-center gap-2 px-3 py-1.5 rounded-full border border-blue-500/20 bg-gray-900/60">
            {isConnected ? (
              <>
                <span className="relative flex w-2 h-2">
                  <span className="absolute inline-flex w-full h-full rounded-full bg-green-500 opacity-60 animate-ping" />
                  <span className="relative inline-flex w-2 h-2 rounded-full bg-green-500" />
                </span>
                <span className="text-xs font-medium text-green-400">Live</span>
              </>
            ) : (
              <>
                <span className="w-2 h-2 rounded-full bg-red-500" />
                <span className="text-xs font-medium text-red-400">Disconnected</span>
              </>
            )}
          </div>
        </div>

        {/* Stat cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {statCards.map((stat) => (
            <div
              key={stat.label}
              className={`rounded-xl bg-gradient-to-br ${stat.gradient} backdrop-blur-xl border-2 ${stat.border} p-4 ${stat.glow} relative overflow-hidden`}
            >
              <div className="flex items-center justify-between">
                <div className="min-w-0">
                  <div className="text-[10px] text-gray-400 uppercase tracking-widest mb-1 font-semibold">
                    {stat.label}
                  </div>
                  <div className={`font-mono text-2xl font-bold tabular-nums ${stat.accent}`}>
                    {stat.value}
                  </div>
                  <div className="text-[10px] text-gray-400 mt-1 truncate" title={stat.subline}>
                    {stat.subline}
                  </div>
                </div>
                <stat.icon className={`w-7 h-7 flex-none ${stat.accent} opacity-60`} />
              </div>
            </div>
          ))}
        </div>

        {/* Category filter pills */}
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-xs text-gray-500 uppercase tracking-widest">Filter</span>
          <button onClick={() => setSelectedCategory(null)} className={pillClass(selectedCategory === null)}>
            All Tables ({TABLES.length})
          </button>
          {CATEGORY_FILTERS.map(({ key, label }) => {
            const count = TABLES.filter((t) => TABLE_META[t]?.category === key).length;
            return (
              <button
                key={key}
                onClick={() => setSelectedCategory(key)}
                className={pillClass(selectedCategory === key)}
              >
                {label} ({count})
              </button>
            );
          })}
        </div>

        {/* Table cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {visibleTables.map((tableName) => {
            const meta = TABLE_META[tableName] ?? { label: tableName, category: 'system' as const };
            const card = cards[tableName] ?? EMPTY_CARD;
            const isWriting = card.lastOpAt != null && now - card.lastOpAt < ACTIVITY_WINDOW_MS;
            const deltaVisible =
              card.deltaAt != null && now - card.deltaAt < ACTIVITY_WINDOW_MS ? card.delta : 0;

            return (
              <TableContainer
                key={tableName}
                name={tableName}
                label={meta.label}
                category={meta.category}
                rowCount={card.rowCount}
                latestRows={card.latestRows}
                isWriting={isWriting}
                lastOp={card.lastOp}
                lastOpAt={card.lastOpAt}
                delta={deltaVisible}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
};
