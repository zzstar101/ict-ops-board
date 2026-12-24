// Cloudflare Worker：静态资源（dist/client）+ 同源 API（Hono）+ 推送中枢 / 全局热缓存 / 150s 全量行为追踪 / 访问统计（Durable Objects）
//
// 采样与推送机制：
//   - 有 WebSocket 客户端在线时：每 30 秒抓取并按内容指纹去重推送（无变动发 ~75B 心跳帧）；
//   - 无客户端在线时：DO Alarm 自动切为每 150 秒持续巡检（外加每 5 分钟 Cron 看门狗保活），7×24 捕捉每队每题的藏分、Probe、亮牌与总榜变动；
//   - 所有真实变动与每队每题历史峰值落盘到 DO 原生 SQLite（ChangeLedger），支持 /api/team/:key/history 与 /api/changes。
import { DurableObject } from 'cloudflare:workers';
import { Hono, type MiddlewareHandler } from 'hono';
import { createApi, isForce } from '../server/app.ts';
import { ChangeLedger, type SqlDriver } from '../server/ledger.ts';
import { compactSnapshotForWire, configure, errMsg, getConfig, getSnapshot, INLINE_MAX_VISIBLE_CASES } from '../server/upstream.ts';
import type { HitContext } from '../server/visits.ts';
import { VisitStats, type KV } from '../server/visits.ts';
import {
  appendHistoryPoint,
  computeSnapshotDigest,
  extractHistoryPoint,
  mergeHistoryEvents,
} from '../shared/history.ts';
import { diffSnapshots } from '../shared/insights.ts';
import type {
  BatchArchivePayload,
  ChangesPayload,
  HistoryPayload,
  HistoryPoint,
  HitEvent,
  OnlineInfo,
  OpsHealthStats,
  PenaltiesPayload,
  PersistedEvent,
  ProblemBoard,
  Snapshot,
  StatsSummary,
  StreamHeartbeat,
  TeamHistoryPayload,
} from '../shared/types.ts';

export type Env = Cloudflare.Env & {
  STATS_KEY?: string;
  CACHE_TTL_MS?: string;
  CONTEST_SLUG?: string;
  CONTEST_ID?: string;
  MAX_PROBLEM_PAGES?: string;
  UPSTREAM_CONCURRENCY?: string;
  UPSTREAM_MIN_INTERVAL_MS?: string;
};

type HonoEnv = { Bindings: Env };

const TTL_SECONDS = 30;
const STALE_SECONDS = 300;
const CACHE_VERSION = '4';
const PUSH_INTERVAL_MS = 30_000;
const IDLE_POLL_INTERVAL_MS = 150_000;
const HUB_FRESH_MS = 30_000;
const HUB_STALE_MS = 300_000;
/** 手动 ?force=1 冷却保护：15 秒内已巡检过直接回热缓存，防止多人点刷新叠加打穿上游限流 */
const FORCE_MIN_INTERVAL_MS = 15_000;
/** 增量巡检单轮最多抓取的单题榜数（每题 ~8-10 页，3 题 ≈ 27 req，30s 节奏下稳压在上游 Express 60 req/min 窗口内） */
const MAX_PROBLEMS_PER_TICK = 3;
const EDGE_REVALIDATE_HEADER = 'x-edge-revalidate';

async function gzip(text: string): Promise<ArrayBuffer> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

async function gunzipJson<T>(buf: ArrayBuffer): Promise<T> {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return (await new Response(stream).json()) as T;
}

const hubOf = (env: Env) => env.BOARD_HUB.get(env.BOARD_HUB.idFromName(`ict:${getConfig().contestSlug}`));
const statsOf = (env: Env) => env.BOARD_STATS.get(env.BOARD_STATS.idFromName(`ict:${getConfig().contestSlug}`));

interface HubCacheEntry {
  gz: ArrayBuffer;
  at: number;
  checkedAt: number;
}

export class BoardHub extends DurableObject<Env> {
  private gz: ArrayBuffer | null = null;
  private at = 0;
  private checkedAt = 0;
  private digest = '';
  private lastPush: number | null = null;
  private lastRefreshMs: number | null = null;
  private lastSnap: Snapshot | null = null;
  private fullProblems = new Map<string, ProblemBoard>();
  private points: HistoryPoint[] = [];
  private events: PersistedEvent[] = [];
  private ledger: ChangeLedger;
  /** 同一时刻全局只跑一次上游抓取，避免多机房并发打爆上游 */
  private inflight: Promise<HubCacheEntry> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    configure({
      contestSlug: env.CONTEST_SLUG,
      contestId: env.CONTEST_ID,
      ttlMs: env.CACHE_TTL_MS,
      maxProblemPages: env.MAX_PROBLEM_PAGES,
      concurrency: env.UPSTREAM_CONCURRENCY,
      minIntervalMs: env.UPSTREAM_MIN_INTERVAL_MS,
    });
    const kv = ctx.storage.kv;
    this.gz = kv.get<ArrayBuffer>('gz') ?? null;
    this.at = kv.get<number>('at') ?? 0;
    this.checkedAt = kv.get<number>('checkedAt') ?? this.at;
    this.digest = kv.get<string>('digest') ?? '';
    this.lastPush = kv.get<number>('lastPush') ?? null;
    this.points = kv.get<HistoryPoint[]>('history') ?? [];
    const rawEvents = kv.get<PersistedEvent[]>('events') ?? [];
    // 清理历史上因上游 429 空榜恢复误记的「0 → 5」伪放点里程碑事件
    this.events = rawEvents.filter(
      (e) => !(e.kind === 'release' && (e.id.includes(':0->') || Boolean(e.detail?.includes('0 →')))),
    );
    if (this.events.length !== rawEvents.length) {
      kv.put('events', this.events);
    }

    const sqlDriver: SqlDriver = {
      exec: (sql, ...params) => {
        ctx.storage.sql.exec(sql, ...params);
      },
      query: <T extends Record<string, unknown>>(sql: string, ...params: unknown[]) =>
        ctx.storage.sql.exec(sql, ...params).toArray() as unknown as T[],
    };
    this.ledger = new ChangeLedger(sqlDriver, IDLE_POLL_INTERVAL_MS / 1000);
    // 多用例完整单题榜缓存表（当主快照裁剪 >10 用例明细时，/api/board/:slug 从这里零上游开销返回全量明细）
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS problem_board_cache (
        slug TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        gz BLOB NOT NULL
      )
    `);
    if (this.points.length) {
      this.ledger.seedSubmissionTicks(this.points);
      this.ledger.seedHistoryPoints(this.points);
    }
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') return Response.json({ error: 'expected websocket' }, { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    if (this.gz) server.send(this.gz);
    const freshAge = Date.now() - Math.max(this.at, this.checkedAt);
    // 有 WS 在线后立即把巡检节奏拉快到 30s（若当前数据已过 30s 则 300ms 后立抓）
    await this.setNextAlarm(freshAge < PUSH_INTERVAL_MS ? PUSH_INTERVAL_MS : 300, true);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** RPC：读取 DO 里最近一次持久化快照（毫秒级返回，并确保后台 150s 巡检闹钟已挂起） */
  async latest(): Promise<HubCacheEntry | null> {
    await this.ensureAlarmArmed();
    return this.gz ? { gz: this.gz, at: this.at, checkedAt: this.checkedAt } : null;
  }

  /** RPC：Cron 看门狗保活——若闹钟丢失则立即补挂 150s 巡检，超期时顺便触发一次刷新 */
  async ensurePolling(): Promise<{ armed: boolean; nextAlarm: number | null; lastCheckedAt: number }> {
    const now = Date.now();
    const staleMs = now - Math.max(this.at, this.checkedAt);
    if (!this.gz || staleMs >= IDLE_POLL_INTERVAL_MS - 5_000) {
      await this.refresh(true).catch((err) => console.warn('[hub] cron refresh failed:', errMsg(err)));
    }
    await this.ensureAlarmArmed();
    const nextAlarm = await this.ctx.storage.getAlarm();
    return { armed: nextAlarm != null, nextAlarm, lastCheckedAt: this.checkedAt };
  }

  /** RPC：读取持久化的历史分数线 / tbest 趋势（多分辨率全赛季归档）、全站异动事件与 24h 提交频率画像 */
  async history(): Promise<HistoryPayload> {
    const now = Date.now();
    const archive = this.ledger.getMultiResHistoryPoints(now);
    const points = archive.points.length ? archive.points : this.points;
    return {
      ok: true,
      points,
      totalPoints: archive.totalPoints || points.length,
      events: this.events,
      cadence: this.ledger.getSubmissionCadence(points, this.lastSnap, now),
    };
  }

  /** RPC：读取未裁剪的完整单题榜（供 /api/board/:id 与 CSV 导出在多用例延迟模式下使用） */
  async problemBoard(slug: string): Promise<ProblemBoard | null> {
    const clean = slug.trim().toLowerCase();
    const mem = this.fullProblems.get(clean);
    if (mem) return mem;
    const row = this.ctx.storage.sql
      .exec('SELECT gz FROM problem_board_cache WHERE slug = ?', clean)
      .toArray()[0] as { gz?: ArrayBuffer | Uint8Array } | undefined;
    if (!row?.gz) return null;
    try {
      const buf = row.gz instanceof Uint8Array ? row.gz.buffer.slice(row.gz.byteOffset, row.gz.byteOffset + row.gz.byteLength) : row.gz;
      const pb = await gunzipJson<ProblemBoard>(buf as ArrayBuffer);
      this.fullProblems.set(clean, pb);
      return pb;
    } catch {
      return null;
    }
  }

  /** RPC：读取批次封榜归档（例如 batch1） */
  async batchArchive(batchId: string): Promise<BatchArchivePayload | null> {
    return this.ledger.getBatchArchive(batchId);
  }

  /** RPC：读取单支队伍的全量变动历史、行为标签、历史峰值与撤分/离榜摘要 */
  async teamHistory(
    teamKey: string,
    opts?: { slug?: string; limit?: number; beforeId?: number },
  ): Promise<TeamHistoryPayload> {
    const snap = this.lastSnap ?? (this.gz ? await gunzipJson<Snapshot>(this.gz).catch(() => null) : null);
    return this.ledger.getTeamHistory(teamKey, opts, snap);
  }

  /** RPC：读取全量队伍变动流水 + 当前藏分/异常回撤告警 */
  async recentChanges(opts?: {
    slug?: string;
    teamKey?: string;
    signal?: string;
    limit?: number;
    sinceMs?: number;
    beforeId?: number;
  }): Promise<ChangesPayload> {
    const snap = this.lastSnap ?? (this.gz ? await gunzipJson<Snapshot>(this.gz).catch(() => null) : null);
    return this.ledger.getRecentChanges(snap, opts);
  }

  /** RPC：读取撤分 / 离榜观察总榜与近期事件流 */
  async penalties(opts?: { limit?: number; eventLimit?: number }): Promise<PenaltiesPayload> {
    const snap = this.lastSnap ?? (this.gz ? await gunzipJson<Snapshot>(this.gz).catch(() => null) : null);
    return this.ledger.getPenalties(snap, opts);
  }

  /** RPC：后台运维监控指标（150s 巡检状态、SQLite 账本行数与大小） */
  async opsStats(): Promise<OpsHealthStats> {
    const summary = this.ledger.getOpsSummary(Date.now());
    const nextAlarmAt = await this.ctx.storage.getAlarm();
    return {
      pollIntervalSec: IDLE_POLL_INTERVAL_MS / 1000,
      pushIntervalSec: PUSH_INTERVAL_MS / 1000,
      lastCheckedAt: this.checkedAt || null,
      lastSnapshotAt: this.at || null,
      lastRefreshMs: this.lastRefreshMs,
      nextAlarmAt: nextAlarmAt ?? null,
      historyPointCount: Math.max(this.points.length, this.ledger.getHistoryPointCount()),
      dbSizeBytes: this.ctx.storage.sql.databaseSize,
      ...summary,
    };
  }

  /** RPC：全局 single-flight 刷新并广播；尊重新鲜期与手动强刷冷却保护，避免并发/多 PoP 打爆上游 */
  async refresh(force = false): Promise<HubCacheEntry> {
    await this.ensureAlarmArmed();
    if (this.gz) {
      const ageMs = Date.now() - Math.max(this.at, this.checkedAt);
      const minGap = force ? FORCE_MIN_INTERVAL_MS : HUB_FRESH_MS;
      if (ageMs < minGap) {
        return { gz: this.gz, at: this.at, checkedAt: this.checkedAt };
      }
    }
    if (!this.inflight) {
      this.inflight = this.doRefresh().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  /** 从内存或 DO KV + SQLite 完整恢复上一版快照（含第二批未裁剪单题明细），保证重启后也能增量抓取与兜底 */
  private async hydratePrevSnap(): Promise<Snapshot | null> {
    if (this.lastSnap) return this.lastSnap;
    if (!this.gz) return null;
    const decoded = await gunzipJson<Snapshot>(this.gz).catch(() => null);
    if (!decoded) return null;
    if (decoded.problems.some((p) => p.casesDeferred)) {
      const restoredProblems = await Promise.all(
        decoded.problems.map(async (pb) => {
          if (!pb.casesDeferred) return pb;
          const full = await this.problemBoard(pb.meta.slug).catch(() => null);
          return full ?? pb;
        }),
      );
      this.lastSnap = { ...decoded, problems: restoredProblems };
    } else {
      this.lastSnap = decoded;
    }
    return this.lastSnap;
  }

  private async doRefresh(): Promise<HubCacheEntry> {
    const t0 = Date.now();
    const sockets = this.ctx.getWebSockets();
    const prevSnap = await this.hydratePrevSnap();
    const snap = await getSnapshot({
      force: true,
      prevSnapshot: prevSnap,
      maxProblemsPerRefresh: prevSnap ? MAX_PROBLEMS_PER_TICK : undefined,
    });
    const now = Date.now();
    this.lastRefreshMs = Math.max(1, now - t0);
    const nextDigest = computeSnapshotDigest(snap);
    const kv = this.ctx.storage.kv;

    // 同步今日提交基线（给总榜注入 todaySubs）与自动封存 12-28 第一批终榜
    this.ledger.enrichSnapshotDailySubs(snap, now, prevSnap);
    this.ledger.maybeArchiveBatch1(snap, now);

    // 定期追加轻量全局历史点与 2 分钟提交频率心跳（仅当全部单题非空时落盘，避免上游异常写入 top1: null）
    this.ledger.recordSubmissionTick(snap.contest.submissionCount, now);
    const snapComplete = snap.total.rows.length > 0 && snap.problems.every((p) => p.rows.length > 0);
    if (snapComplete) {
      const nextPoint = extractHistoryPoint(snap, now);
      const nextPoints = appendHistoryPoint(this.points, nextPoint);
      if (nextPoints !== this.points) {
        this.points = nextPoints;
        kv.put('history', this.points);
        this.ledger.recordHistoryPoint(nextPoint);
      }
    }

    // 首次升级或空账本时，先初始化当前峰值基线（仅一次）
    if (this.ledger.getTrackedSince() == null) {
      this.ledger.syncPeaks(snap, now);
    }

    // 始终保留多用例完整单题榜于内存（方便 /api/board/:slug 即时返回）
    for (const pb of snap.problems) {
      if (pb.meta.visibleTestcases.length > INLINE_MAX_VISIBLE_CASES && pb.rows.length > 0 && !pb.casesDeferred) {
        this.fullProblems.set(pb.meta.slug, pb);
      }
    }

    const prevHadError = Boolean(prevSnap && (prevSnap.total.error || prevSnap.problems.some((p) => p.error || p.stale)));
    const nextHasError = Boolean(snap.total.error || snap.problems.some((p) => p.error || p.stale));

    // 内容无实质变动且错误状态未恢复/变化：免 DO 写入、免 WS 大包广播，仅发轻量心跳帧
    if (this.gz && this.digest && nextDigest === this.digest && prevHadError === nextHasError) {
      if (this.ledger.hasPendingVanished()) {
        this.ledger.confirmPendingVanished(snap, now);
      }
      this.checkedAt = now;
      this.lastPush = now;
      this.lastSnap = snap;
      const hb: StreamHeartbeat = {
        type: 'heartbeat',
        at: now,
        generatedAt: snap.generatedAt,
        clients: sockets.length,
      };
      const hbText = JSON.stringify(hb);
      for (const ws of sockets) {
        try {
          ws.send(hbText);
        } catch {
          /* ignore */
        }
      }
      return { gz: this.gz, at: this.at, checkedAt: this.checkedAt };
    }

    // 有变化：计算全量变动落 SQLite 账本 + 更新峰值表 + 沉淀全站异动流
    if (prevSnap) {
      this.ledger.recordDiff(prevSnap, snap, now);
      const diffs = diffSnapshots(prevSnap, snap, now);
      if (diffs.length) {
        this.events = mergeHistoryEvents(this.events, diffs, { now });
        kv.put('events', this.events);
      }
    } else {
      this.ledger.syncPeaks(snap, now);
    }

    // 若存在公开用例 >10 的第二批题目，将完整单题榜单独压缩落 SQLite，再对全局广播快照瘦身以严控 KV/WS 体积
    for (const pb of snap.problems) {
      if (pb.meta.visibleTestcases.length > INLINE_MAX_VISIBLE_CASES && pb.rows.length > 0 && !pb.casesDeferred) {
        const pbGz = await gzip(JSON.stringify(pb));
        this.ctx.storage.sql.exec(
          'INSERT OR REPLACE INTO problem_board_cache (slug, at, gz) VALUES (?, ?, ?)',
          pb.meta.slug,
          now,
          new Uint8Array(pbGz),
        );
      }
    }
    const wireSnap = compactSnapshotForWire(snap, INLINE_MAX_VISIBLE_CASES);
    const payload = sockets.length > 0 ? { ...wireSnap, push: { intervalMs: PUSH_INTERVAL_MS, clients: sockets.length } } : wireSnap;
    const gz = await gzip(JSON.stringify(payload));
    const at = Date.parse(snap.generatedAt) || now;
    this.gz = gz;
    this.at = at;
    this.checkedAt = now;
    this.digest = nextDigest;
    this.lastPush = now;
    this.lastSnap = snap;
    kv.put('gz', gz);
    kv.put('at', at);
    kv.put('checkedAt', now);
    kv.put('digest', nextDigest);
    kv.put('lastPush', this.lastPush);

    for (const ws of sockets) {
      try {
        ws.send(gz);
      } catch {
        /* ignore */
      }
    }
    return { gz, at, checkedAt: now };
  }

  async online(): Promise<OnlineInfo> {
    return { sockets: this.ctx.getWebSockets().length, lastPush: this.lastPush, intervalMs: PUSH_INTERVAL_MS };
  }

  private async setNextAlarm(delayMs: number, shortenOnly = false) {
    const target = Date.now() + delayMs;
    if (shortenOnly) {
      const cur = await this.ctx.storage.getAlarm();
      if (cur != null && cur <= target + 1_000) return;
    }
    await this.ctx.storage.setAlarm(target);
  }

  private async ensureAlarmArmed() {
    const cur = await this.ctx.storage.getAlarm();
    const desired = this.ctx.getWebSockets().length > 0 ? PUSH_INTERVAL_MS : IDLE_POLL_INTERVAL_MS;
    if (cur == null || cur > Date.now() + desired + 15_000) {
      await this.ctx.storage.setAlarm(Date.now() + desired);
    }
  }

  override async alarm() {
    try {
      await this.refresh(true);
    } catch (err) {
      console.warn('[hub] upstream failed:', errMsg(err));
    }
    // 无论有无在线 WS，始终持续排下一次巡检：有人在线 30s，无人在线 150s
    const nextDelay = this.ctx.getWebSockets().length > 0 ? PUSH_INTERVAL_MS : IDLE_POLL_INTERVAL_MS;
    await this.ctx.storage.setAlarm(Date.now() + nextDelay);
  }

  override async webSocketMessage() {}

  override async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 ? 1000 : code, 'bye');
    } catch {
      /* ignore */
    }
  }
}

export class BoardStats extends DurableObject<Env> {
  private visits: VisitStats;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const kv: KV = {
      get: async <T>(k: string) => ctx.storage.kv.get<T>(k),
      put: async (k, v) => ctx.storage.kv.put(k, v),
    };
    this.visits = new VisitStats(kv);
  }

  async hit(evt: HitEvent, hc: HitContext): Promise<void> {
    await this.visits.hit(evt, hc);
  }

  async summary(days: number, online: number): Promise<StatsSummary> {
    return this.visits.summary(days, online);
  }
}

/** 从 BoardHub 获取预压缩 gzip 字节（支持 SWR 后台刷新 + 失败回退旧快照） */
async function readGlobalGzip(
  env: Env,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  force: boolean,
): Promise<{ gz: ArrayBuffer; via: string }> {
  const hub = hubOf(env);
  if (!force) {
    const cached = await hub.latest().catch(() => null);
    if (cached) {
      const ageMs = Date.now() - Math.max(cached.at, cached.checkedAt);
      if (ageMs < HUB_FRESH_MS) {
        return { gz: cached.gz, via: 'hub' };
      }
      if (ageMs < HUB_STALE_MS) {
        ctx.waitUntil(hub.refresh(false).then(() => undefined, () => undefined));
        return { gz: cached.gz, via: 'hub-stale' };
      }
    }
  }
  try {
    const fresh = await hub.refresh(force);
    return { gz: fresh.gz, via: force ? 'hub-bypass' : 'hub-fresh' };
  } catch (err) {
    const fallback = await hub.latest().catch(() => null);
    if (fallback) {
      return { gz: fallback.gz, via: 'hub-fallback' };
    }
    throw err;
  }
}

async function readGlobalSnapshot(
  env: Env,
  ctx: { waitUntil(promise: Promise<unknown>): void },
  force: boolean,
): Promise<{ snap: Snapshot; via: string }> {
  const { gz, via } = await readGlobalGzip(env, ctx, force);
  return { snap: await gunzipJson<Snapshot>(gz), via };
}

const edgeCache =
  (ttlSeconds = TTL_SECONDS, staleSeconds = STALE_SECONDS): MiddlewareHandler<HonoEnv> =>
  async (c, next) => {
    if (c.req.method !== 'GET') return next();
    const u = new URL(c.req.url);
    u.searchParams.delete('force');
    u.searchParams.delete('refresh');
    u.searchParams.set('_v', CACHE_VERSION);
    if (/\bgzip\b/i.test(c.req.header('accept-encoding') || '')) {
      u.searchParams.set('_enc', 'gz');
    }
    u.searchParams.sort();
    const key = new Request(u.toString(), { method: 'GET' });
    const cache = caches.default;

    const bypassEdge = isForce(c) || c.req.header(EDGE_REVALIDATE_HEADER) === '1';

    if (!bypassEdge) {
      const hit = await cache.match(key);
      if (hit) {
        const age = Math.round((Date.now() - Number(hit.headers.get('x-data-at') || 0)) / 1000);
        if (age < staleSeconds) {
          if (age >= ttlSeconds) {
            // 仅通知边缘缓存回源更新 PoP 副本，绝不携带 force=1 绕过 BoardHub 的防重屏障
            const revalHeaders = new Headers(c.req.raw.headers);
            revalHeaders.set(EDGE_REVALIDATE_HEADER, '1');
            c.executionCtx.waitUntil(
              Promise.resolve(app.fetch(new Request(u, { headers: revalHeaders }), c.env, c.executionCtx)).then(
                () => undefined,
                () => undefined,
              ),
            );
          }
          const res = new Response(hit.body, hit);
          res.headers.set('X-Cache', age < ttlSeconds ? 'HIT' : 'STALE');
          res.headers.set('X-Data-Age', String(age));
          res.headers.set('Cache-Control', 'no-store');
          res.headers.delete('x-data-at');
          return res;
        }
      }
    }

    await next();
    if (c.res.status === 200) {
      const copy = new Response(c.res.clone().body, c.res);
      copy.headers.set('x-data-at', String(Date.now()));
      copy.headers.set('Cache-Control', `public, max-age=${staleSeconds}`);
      c.executionCtx.waitUntil(cache.put(key, copy));
      c.res.headers.set('X-Cache', isForce(c) ? 'BYPASS' : 'MISS');
    }
  };

const api = createApi<HonoEnv>({
  runtime: 'cloudflare-worker',
  pushIntervalMs: PUSH_INTERVAL_MS,
  snapshot: (c, force) => readGlobalSnapshot(c.env, c.executionCtx, force),
  snapshotGzip: (c, force) => readGlobalGzip(c.env, c.executionCtx, force),
  problemBoard: (c, slug) => hubOf(c.env).problemBoard(slug),
  batchArchive: (c, batchId) => hubOf(c.env).batchArchive(batchId),
  history: (c) => hubOf(c.env).history(),
  teamHistory: (c, teamKey, opts) => hubOf(c.env).teamHistory(teamKey, opts),
  recentChanges: async (c, opts) => {
    const res = await hubOf(c.env).recentChanges(opts);
    return {
      ...res,
      changes:
        opts.signal === 'sandbag'
          ? res.changes.filter((x) => x.score > 0 && x.status === 'Pass')
          : res.changes,
      sandbagAlerts: res.sandbagAlerts.filter((a) => a.currentScore > 0 && a.currentStatus === 'Pass'),
    };
  },
  penalties: (c, opts) => hubOf(c.env).penalties(opts),
  online: (c) => hubOf(c.env).online(),
  opsStats: (c) => hubOf(c.env).opsStats(),
  mcpSource: (c) => ({
    getSnapshot: async () => (await readGlobalSnapshot(c.env, c.executionCtx, false)).snap,
    getProblemBoard: (slug) => hubOf(c.env).problemBoard(slug),
    getHistory: () => hubOf(c.env).history(),
    getTeamHistory: (teamKey, opts) => hubOf(c.env).teamHistory(teamKey, opts),
    getRecentChanges: (opts) => hubOf(c.env).recentChanges(opts),
    getPenalties: (opts) => hubOf(c.env).penalties(opts),
    now: () => Date.now(),
  }),
  stats: (c) => {
    if (!c.env.STATS_KEY) return null;
    const stub = statsOf(c.env);
    const cf = (c.req.raw as Request & { cf?: { country?: string } }).cf;
    return {
      key: c.env.STATS_KEY,
      backend: { hit: (e, h) => stub.hit(e, h), summary: (d, o) => stub.summary(d, o) },
      ctx: {
        ua: c.req.header('user-agent') || '',
        ip: c.req.header('cf-connecting-ip') || '',
        geo: cf?.country || '未知',
      },
    };
  },
});

const app = new Hono<HonoEnv>();

app.use('*', async (c, next) => {
  configure({
    contestSlug: c.env.CONTEST_SLUG,
    contestId: c.env.CONTEST_ID,
    ttlMs: c.env.CACHE_TTL_MS,
    maxProblemPages: c.env.MAX_PROBLEM_PAGES,
    concurrency: c.env.UPSTREAM_CONCURRENCY,
    minIntervalMs: c.env.UPSTREAM_MIN_INTERVAL_MS,
  });
  await next();
});

app.get('/api/stream', (c) => hubOf(c.env).fetch(c.req.raw));
app.get('/api/snapshot', edgeCache());
app.get('/api/board/:id', edgeCache());
app.get('/api/archive/:batchId', edgeCache(300, 3600));
app.get('/api/history', edgeCache());
app.get('/api/changes', edgeCache(15, 60));
app.get('/api/penalties', edgeCache(15, 60));
app.route('/', api);
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default {
  fetch: app.fetch,
  async scheduled(_controller, env, ctx) {
    configure({
      contestSlug: env.CONTEST_SLUG,
      contestId: env.CONTEST_ID,
      ttlMs: env.CACHE_TTL_MS,
      maxProblemPages: env.MAX_PROBLEM_PAGES,
      concurrency: env.UPSTREAM_CONCURRENCY,
      minIntervalMs: env.UPSTREAM_MIN_INTERVAL_MS,
    });
    ctx.waitUntil(hubOf(env).ensurePolling());
  },
} satisfies ExportedHandler<Env>;
