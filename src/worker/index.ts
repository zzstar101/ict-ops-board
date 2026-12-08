// Cloudflare Worker：静态资源（dist/client）+ 同源 API（Hono）+ 推送中枢 / 全局热缓存 / 轻量历史 / 访问统计（Durable Objects）
//
// 缓存与省流链路：
//   1. POP 边缘 Cache API（ict.nerv-base.com）：30 秒新鲜（HIT），300 秒内 SWR 后台刷新（STALE），按 Accept-Encoding 分键
//   2. 全局 Durable Object（BoardHub）：所有 POP 与 workers.dev 共享持久化 gzip 快照 + single-flight + 内容指纹去重：
//      - 榜单无实质变动时跳过 685KB KV 落盘，仅发 ~75B JSON 心跳帧；
//      - 榜单变动时增量记录 crown / tbest / Top30 事件流与轻量历史采样点（/api/history）；
//      - /api/snapshot 支持客户端 gzip 时直接透传 DO 里的预压缩字节，避免 Worker 二次反序列化 + 重序列化 2.75MB JSON。
import { DurableObject } from 'cloudflare:workers';
import { Hono, type MiddlewareHandler } from 'hono';
import { createApi, isForce } from '../server/app.ts';
import { configure, errMsg, getConfig, getSnapshot } from '../server/upstream.ts';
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
  HistoryPayload,
  HistoryPoint,
  HitEvent,
  OnlineInfo,
  PersistedEvent,
  Snapshot,
  StatsSummary,
  StreamHeartbeat,
} from '../shared/types.ts';

export type Env = Cloudflare.Env & {
  STATS_KEY?: string;
  CACHE_TTL_MS?: string;
  CONTEST_SLUG?: string;
  CONTEST_ID?: string;
  MAX_PROBLEM_PAGES?: string;
};

type HonoEnv = { Bindings: Env };

const TTL_SECONDS = 30;
const STALE_SECONDS = 300;
const CACHE_VERSION = '3';
const PUSH_INTERVAL_MS = 30_000;
const HUB_FRESH_MS = 30_000;
const HUB_STALE_MS = 300_000;
const HUB_WS_MAX_AGE_MS = PUSH_INTERVAL_MS * 3;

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
  private lastSnap: Snapshot | null = null;
  private points: HistoryPoint[] = [];
  private events: PersistedEvent[] = [];
  /** 同一时刻全局只跑一次上游抓取，避免多机房并发打爆上游 */
  private inflight: Promise<HubCacheEntry> | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    configure({
      contestSlug: env.CONTEST_SLUG,
      contestId: env.CONTEST_ID,
      ttlMs: env.CACHE_TTL_MS,
      maxProblemPages: env.MAX_PROBLEM_PAGES,
    });
    const kv = ctx.storage.kv;
    this.gz = kv.get<ArrayBuffer>('gz') ?? null;
    this.at = kv.get<number>('at') ?? 0;
    this.checkedAt = kv.get<number>('checkedAt') ?? this.at;
    this.digest = kv.get<string>('digest') ?? '';
    this.lastPush = kv.get<number>('lastPush') ?? null;
    this.points = kv.get<HistoryPoint[]>('history') ?? [];
    this.events = kv.get<PersistedEvent[]>('events') ?? [];
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') return Response.json({ error: 'expected websocket' }, { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    const freshAge = Date.now() - Math.max(this.at, this.checkedAt);
    const fresh = Boolean(this.gz && freshAge < HUB_WS_MAX_AGE_MS);
    if (fresh) server.send(this.gz!);
    await this.arm(fresh && freshAge < PUSH_INTERVAL_MS ? PUSH_INTERVAL_MS : 300);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** RPC：读取 DO 里最近一次持久化快照（毫秒级返回，不触发上游抓取） */
  async latest(): Promise<HubCacheEntry | null> {
    return this.gz ? { gz: this.gz, at: this.at, checkedAt: this.checkedAt } : null;
  }

  /** RPC：读取持久化的历史分数线 / tbest 趋势与全站异动事件 */
  async history(): Promise<HistoryPayload> {
    return { ok: true, points: this.points, events: this.events };
  }

  /** RPC：全局 single-flight 刷新并广播；非强制且仍在新鲜期内直接返回热缓存 */
  async refresh(force = false): Promise<HubCacheEntry> {
    if (!force && this.gz && Date.now() - Math.max(this.at, this.checkedAt) < HUB_FRESH_MS) {
      return { gz: this.gz, at: this.at, checkedAt: this.checkedAt };
    }
    if (!this.inflight) {
      this.inflight = this.doRefresh().finally(() => {
        this.inflight = null;
      });
    }
    return this.inflight;
  }

  private async doRefresh(): Promise<HubCacheEntry> {
    const sockets = this.ctx.getWebSockets();
    const snap = await getSnapshot({ force: true });
    const now = Date.now();
    const nextDigest = computeSnapshotDigest(snap);
    const kv = this.ctx.storage.kv;

    // 定期追加轻量历史点（即便榜单无变化，跨天或满 30 分钟也补录一次平滑曲线）
    const nextPoint = extractHistoryPoint(snap, now);
    const nextPoints = appendHistoryPoint(this.points, nextPoint);
    if (nextPoints !== this.points) {
      this.points = nextPoints;
      kv.put('history', this.points);
    }

    // 内容无实质变动：免 685KB DO 写入、免 685KB WS 广播，仅发轻量心跳帧
    if (this.gz && this.digest && nextDigest === this.digest) {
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

    // 有变化：计算 diff 并沉淀 crown / tbest / 高排名刷分事件
    const prevSnap = this.lastSnap ?? (this.gz ? await gunzipJson<Snapshot>(this.gz).catch(() => null) : null);
    if (prevSnap) {
      const diffs = diffSnapshots(prevSnap, snap, now);
      if (diffs.length) {
        this.events = mergeHistoryEvents(this.events, diffs, { now });
        kv.put('events', this.events);
      }
    }

    const payload = sockets.length > 0 ? { ...snap, push: { intervalMs: PUSH_INTERVAL_MS, clients: sockets.length } } : snap;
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

  private async arm(delay: number) {
    const cur = await this.ctx.storage.getAlarm();
    if (cur == null) await this.ctx.storage.setAlarm(Date.now() + delay);
  }

  override async alarm() {
    const sockets = this.ctx.getWebSockets();
    if (sockets.length === 0) return;
    try {
      await this.refresh(true);
    } catch (err) {
      console.warn('[hub] upstream failed:', errMsg(err));
    }
    if (this.ctx.getWebSockets().length > 0) await this.ctx.storage.setAlarm(Date.now() + PUSH_INTERVAL_MS);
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
        ctx.waitUntil(hub.refresh(true).then(() => undefined, () => undefined));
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

    if (!isForce(c)) {
      const hit = await cache.match(key);
      if (hit) {
        const age = Math.round((Date.now() - Number(hit.headers.get('x-data-at') || 0)) / 1000);
        if (age < staleSeconds) {
          if (age >= ttlSeconds) {
            const refreshUrl = new URL(u);
            refreshUrl.searchParams.set('force', '1');
            c.executionCtx.waitUntil(
              Promise.resolve(app.fetch(new Request(refreshUrl, { headers: c.req.raw.headers }), c.env, c.executionCtx)).then(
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
  history: (c) => hubOf(c.env).history(),
  online: (c) => hubOf(c.env).online(),
  mcpSource: (c) => ({
    getSnapshot: async () => (await readGlobalSnapshot(c.env, c.executionCtx, false)).snap,
    getHistory: () => hubOf(c.env).history(),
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
  });
  await next();
});

app.get('/api/stream', (c) => hubOf(c.env).fetch(c.req.raw));
app.get('/api/snapshot', edgeCache());
app.get('/api/board/:id', edgeCache());
app.get('/api/history', edgeCache());
app.route('/', api);
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default app satisfies ExportedHandler<Env>;
