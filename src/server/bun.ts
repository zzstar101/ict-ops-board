// 本地服务：Bun.serve 原生路由 + HTML import（支持热更新与 WebSocket gzip 推送）
//   bun run dev      → http://127.0.0.1:8792
//   bun run start    → 生产模式
import { Database } from 'bun:sqlite';
import { Hono } from 'hono';
import { compress } from 'hono/compress';
import index from '../web/index.html';
import {
  appendHistoryPoint,
  computeSnapshotDigest,
  extractHistoryPoint,
  mergeHistoryEvents,
} from '../shared/history.ts';
import { diffSnapshots } from '../shared/insights.ts';
import type { HistoryPayload, HistoryPoint, OnlineInfo, OpsHealthStats, PersistedEvent, Snapshot, StreamHeartbeat } from '../shared/types.ts';
import { createApi } from './app.ts';
import { ChangeLedger, type SqlDriver } from './ledger.ts';
import { compactSnapshotForWire, errMsg, getSnapshot, INLINE_MAX_VISIBLE_CASES } from './upstream.ts';
import { VisitStats, type KV } from './visits.ts';

const PORT = Number(process.env.PORT || 8792);
const HOST = process.env.HOST || '127.0.0.1';
const DEV_API_PROXY = (process.env.DEV_API_PROXY || '').trim().replace(/\/+$/, '');
const PUSH_INTERVAL_MS = Math.max(10_000, Number(process.env.PUSH_INTERVAL_MS || 30_000));
const IDLE_POLL_INTERVAL_MS = Math.max(30_000, Number(process.env.IDLE_POLL_INTERVAL_MS || 150_000));
const isDev = process.env.NODE_ENV !== 'production';

async function readStatsKey() {
  if (process.env.STATS_KEY) return process.env.STATS_KEY.trim();
  const f = Bun.file(new URL('../../.stats-key', import.meta.url));
  return (await f.exists()) ? (await f.text()).trim() : '';
}
const statsKey = await readStatsKey();

function sqliteKV(path: string): KV {
  const db = new Database(path, { create: true });
  db.run('PRAGMA journal_mode = WAL');
  db.run('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)');
  const sel = db.query<{ v: string }, [string]>('SELECT v FROM kv WHERE k = ?');
  const ups = db.query('INSERT INTO kv (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = excluded.v');
  return {
    async get<T>(k: string) {
      const row = sel.get(k);
      return row ? (JSON.parse(row.v) as T) : undefined;
    },
    async put(k: string, v: unknown) {
      ups.run(k, JSON.stringify(v));
    },
  };
}

let visits: VisitStats | null = null;
if (statsKey) {
  const dbPath = process.env.STATS_DB || new URL('../../.cache/stats.sqlite', import.meta.url).pathname;
  await Bun.write(new URL('../../.cache/.keep', import.meta.url), '');
  visits = new VisitStats(sqliteKV(dbPath));
}

// ---------------------------------------------------------------- 本地 SQLite 行为账本
function bunSqliteDriver(path: string): SqlDriver {
  const db = new Database(path, { create: true });
  db.run('PRAGMA journal_mode = WAL');
  return {
    exec: (sql, ...params) => {
      db.query(sql).run(...params);
    },
    query: <T extends Record<string, unknown>>(sql: string, ...params: unknown[]) =>
      db.query(sql).all(...(params as any[])) as T[],
  };
}

await Bun.write(new URL('../../.cache/.keep', import.meta.url), '');
const ledgerPath = process.env.LEDGER_DB || new URL('../../.cache/ledger.sqlite', import.meta.url).pathname;
const ledger = new ChangeLedger(bunSqliteDriver(ledgerPath), Math.round(IDLE_POLL_INTERVAL_MS / 1000));

// ---------------------------------------------------------------- WebSocket 推送中枢 & 150s 后台巡检
const TOPIC = 'ict-board';
const clientCount = () => server.subscriberCount(TOPIC);
let lastPush: number | null = null;
let lastRefreshMs: number | null = null;
let latest: Snapshot | null = null;
let latestGz: Uint8Array | null = null;
let latestDigest = '';
let historyPoints: HistoryPoint[] = [];
let historyEvents: PersistedEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;

function recordSnapshot(snap: Snapshot, now = Date.now()) {
  ledger.enrichSnapshotDailySubs(snap, now, latest);
  ledger.maybeArchiveBatch1(snap, now);
  const nextDigest = computeSnapshotDigest(snap);
  ledger.recordSubmissionTick(snap.contest.submissionCount, now);
  const snapComplete = snap.total.rows.length > 0 && snap.problems.every((p) => p.rows.length > 0);
  if (snapComplete) {
    const nextPoint = extractHistoryPoint(snap, now);
    const nextPoints = appendHistoryPoint(historyPoints, nextPoint);
    if (nextPoints !== historyPoints) {
      historyPoints = nextPoints;
      ledger.recordHistoryPoint(nextPoint);
    }
  }
  const changed = !latestDigest || nextDigest !== latestDigest;
  if (changed && latest) {
    ledger.recordDiff(latest, snap, now);
    const diffs = diffSnapshots(latest, snap, now);
    if (diffs.length) historyEvents = mergeHistoryEvents(historyEvents, diffs, { now });
  } else {
    if (ledger.hasPendingVanished()) ledger.confirmPendingVanished(snap, now);
    if (ledger.getTrackedSince() == null) ledger.syncPeaks(snap, now);
  }
  latestDigest = nextDigest;
  return changed;
}

function scheduleTick(delayMs?: number) {
  if (timer) clearTimeout(timer);
  const nextDelay = delayMs ?? (clientCount() > 0 ? PUSH_INTERVAL_MS : IDLE_POLL_INTERVAL_MS);
  timer = setTimeout(tick, nextDelay);
}

async function tick() {
  timer = null;
  try {
    const t0 = Date.now();
    const snap = await getSnapshot({
      force: true,
      prevSnapshot: latest,
      maxProblemsPerRefresh: latest ? 3 : undefined,
    });
    const now = Date.now();
    lastRefreshMs = Math.max(1, now - t0);
    const changed = recordSnapshot(snap, now);
    lastPush = now;
    if (!changed && latestGz) {
      if (clientCount() > 0) {
        const hb: StreamHeartbeat = {
          type: 'heartbeat',
          at: now,
          generatedAt: snap.generatedAt,
          clients: clientCount(),
        };
        server.publish(TOPIC, JSON.stringify(hb));
      }
    } else {
      latest = { ...snap, push: { intervalMs: PUSH_INTERVAL_MS, clients: clientCount() } };
      const wire = compactSnapshotForWire(latest, INLINE_MAX_VISIBLE_CASES);
      latestGz = Bun.gzipSync(JSON.stringify(wire));
      if (clientCount() > 0) server.publish(TOPIC, latestGz);
    }
  } catch (err) {
    console.warn('[push] upstream failed:', errMsg(err));
  }
  scheduleTick();
}

const api = createApi({
  runtime: 'bun',
  pushIntervalMs: PUSH_INTERVAL_MS,
  snapshot: async (_c, force) => {
    if (!force && latest && Date.now() - Date.parse(latest.generatedAt) < PUSH_INTERVAL_MS + 5_000) {
      return { snap: compactSnapshotForWire(latest, INLINE_MAX_VISIBLE_CASES), via: 'push' };
    }
    const snap = await getSnapshot({
      force,
      prevSnapshot: latest,
      maxProblemsPerRefresh: latest ? 3 : undefined,
    });
    recordSnapshot(snap);
    latest = snap;
    return { snap: compactSnapshotForWire(snap, INLINE_MAX_VISIBLE_CASES), via: 'upstream' };
  },
  problemBoard: async (_c, slug) => latest?.problems.find((p) => p.meta.slug === slug) ?? null,
  batchArchive: async (_c, batchId) => ledger.getBatchArchive(batchId),
  history: async (): Promise<HistoryPayload> => {
    const now = Date.now();
    const archive = ledger.getMultiResHistoryPoints(now);
    const points = archive.points.length ? archive.points : historyPoints;
    return {
      ok: true,
      points,
      totalPoints: archive.totalPoints || points.length,
      events: historyEvents,
      cadence: ledger.getSubmissionCadence(points, latest, now),
    };
  },
  teamHistory: async (_c, teamKey, opts) => ledger.getTeamHistory(teamKey, opts, latest),
  recentChanges: async (_c, opts) => ledger.getRecentChanges(latest, opts),
  penalties: async (_c, opts) => ledger.getPenalties(latest, opts),
  mcpSource: {
    getSnapshot: async () => {
      if (latest && Date.now() - Date.parse(latest.generatedAt) < PUSH_INTERVAL_MS + 5_000) return latest;
      const snap = await getSnapshot();
      recordSnapshot(snap);
      latest = snap;
      return snap;
    },
    getProblemBoard: async (slug) => latest?.problems.find((p) => p.meta.slug === slug) ?? null,
    getHistory: async (): Promise<HistoryPayload> => {
      const now = Date.now();
      const archive = ledger.getMultiResHistoryPoints(now);
      const points = archive.points.length ? archive.points : historyPoints;
      return {
        ok: true,
        points,
        totalPoints: archive.totalPoints || points.length,
        events: historyEvents,
        cadence: ledger.getSubmissionCadence(points, latest, now),
      };
    },
    getTeamHistory: async (teamKey, opts) => ledger.getTeamHistory(teamKey, opts, latest),
    getRecentChanges: async (opts) => ledger.getRecentChanges(latest, opts),
    getPenalties: async (opts) => ledger.getPenalties(latest, opts),
    now: () => Date.now(),
  },
  stats: visits
    ? (c) => ({
        backend: visits!,
        key: statsKey,
        ctx: {
          ua: c.req.header('user-agent') || '',
          ip: c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || server.requestIP(c.req.raw)?.address || '',
          geo: '本地',
        },
      })
    : undefined,
  online: async (): Promise<OnlineInfo> => ({ sockets: clientCount(), lastPush, intervalMs: PUSH_INTERVAL_MS }),
  opsStats: async (): Promise<OpsHealthStats> => ({
    pollIntervalSec: Math.round(IDLE_POLL_INTERVAL_MS / 1000),
    pushIntervalSec: Math.round(PUSH_INTERVAL_MS / 1000),
    lastCheckedAt: lastPush,
    lastSnapshotAt: latest ? Date.parse(latest.generatedAt) || null : null,
    lastRefreshMs,
    nextAlarmAt: null,
    historyPointCount: Math.max(historyPoints.length, ledger.getHistoryPointCount()),
    dbSizeBytes: null,
    ...ledger.getOpsSummary(Date.now()),
  }),
});

const app = new Hono().use('/api/*', compress()).route('/', api);

type WsData = { connectedAt: number };

const server: Bun.Server<WsData> = Bun.serve({
  port: PORT,
  hostname: HOST,
  idleTimeout: 60,
  development: isDev ? { hmr: process.env.HMR === '1', console: true } : false,
  routes: {
    '/': index,
    '/stats': index,
    '/mcp': index,
    '/api/stream': (req, srv) => {
      if (srv.upgrade(req, { data: { connectedAt: Date.now() } })) return undefined;
      return Response.json({ error: 'expected websocket' }, { status: 426 });
    },
    '/api/*': async (req) => {
      if (DEV_API_PROXY) {
        const u = new URL(req.url);
        const upstreamUrl = `${DEV_API_PROXY}${u.pathname}${u.search}`;
        const res = await fetch(upstreamUrl, {
          method: req.method,
          headers: { accept: req.headers.get('accept') || '*/*' },
          body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.body,
        });
        const headers = new Headers(res.headers);
        headers.delete('content-encoding');
        headers.delete('content-length');
        return new Response(res.body, { status: res.status, headers });
      }
      return app.fetch(req);
    },
  },
  fetch: () => new Response('Not found', { status: 404 }),
  websocket: {
    data: {} as WsData,
    perMessageDeflate: false,
    open(ws) {
      if (DEV_API_PROXY) {
        ws.send(JSON.stringify({ type: 'heartbeat', at: Date.now(), generatedAt: new Date().toISOString(), clients: 1 }));
        return;
      }
      ws.subscribe(TOPIC);
      const fresh = latestGz && latest && Date.now() - Date.parse(latest.generatedAt) < PUSH_INTERVAL_MS + 5_000;
      if (latestGz) ws.send(latestGz);
      scheduleTick(fresh ? PUSH_INTERVAL_MS : 0);
    },
    close(ws) {
      ws.unsubscribe(TOPIC);
    },
    message() {
      /* 单向推送 */
    },
  },
});

if (!DEV_API_PROXY) scheduleTick(5_000);

console.log(
  `▶ ICT 算子赛实时看板  ${server.url}  (${isDev ? 'dev' : 'production'}${
    DEV_API_PROXY ? `, api proxy → ${DEV_API_PROXY}` : `, push ${PUSH_INTERVAL_MS / 1000}s / idle ${IDLE_POLL_INTERVAL_MS / 1000}s`
  }, stats ${visits ? 'on' : 'off'})`,
);
