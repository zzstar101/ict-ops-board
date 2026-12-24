// Hono API（Bun 本地服务与 Cloudflare Worker 共用）
import { Hono, type Context, type Env } from 'hono';
import { cors } from 'hono/cors';
import type {
  BatchArchivePayload,
  ChangesPayload,
  HealthInfo,
  HistoryPayload,
  HitEvent,
  OnlineInfo,
  OpsHealthStats,
  PenaltiesPayload,
  ProblemBoard,
  Snapshot,
  StatsSummary,
  TeamHistoryPayload,
} from '../shared/types.ts';
import { contentDisposition, csvFilename, problemRowsToCsv, totalRowsToCsv } from './csv.ts';
import { handleMcpRequest } from './mcp.ts';
import { defaultMcpDataSource, type McpDataSource } from './mcp-tools.ts';
import { errMsg, getConfig, getSingleBoard, getSnapshot } from './upstream.ts';
import { clampDays, parseHit, type HitContext } from './visits.ts';

export interface StatsBackend {
  hit(evt: HitEvent, ctx: HitContext): Promise<void>;
  summary(days: number, online: number): Promise<StatsSummary>;
}

export interface ApiOptions<E extends Env> {
  runtime: HealthInfo['runtime'];
  pushIntervalMs: number | null;
  snapshot?: (c: Context<E>, force: boolean) => Promise<{ snap: Snapshot; via: string }>;
  /** 可选：直接透传预压缩 gzip 快照（免 Worker 二次反序列化 + JSON.stringify） */
  snapshotGzip?: (c: Context<E>, force: boolean) => Promise<{ gz: ArrayBuffer; via: string } | null>;
  /** 可选：按 slug 读取未裁剪的完整单题榜（用于多用例 casesDeferred 模式的按需详情与 CSV 导出） */
  problemBoard?: (c: Context<E>, slug: string, force: boolean) => Promise<ProblemBoard | null>;
  /** 可选：读取封榜批次终榜归档（例如 batch1） */
  batchArchive?: (c: Context<E>, batchId: string) => Promise<BatchArchivePayload | null>;
  history?: (c: Context<E>) => Promise<HistoryPayload>;
  teamHistory?: (
    c: Context<E>,
    teamKey: string,
    opts: { slug: string; limit: number; beforeId: number },
  ) => Promise<TeamHistoryPayload>;
  recentChanges?: (
    c: Context<E>,
    opts: { slug: string; teamKey: string; signal: string; limit: number; sinceMs: number; beforeId: number },
  ) => Promise<ChangesPayload>;
  penalties?: (c: Context<E>, opts: { limit: number; eventLimit: number }) => Promise<PenaltiesPayload>;
  stats?: (c: Context<E>) => { backend: StatsBackend; key: string; ctx: HitContext } | null;
  online?: (c: Context<E>) => Promise<OnlineInfo>;
  opsStats?: (c: Context<E>) => Promise<OpsHealthStats>;
  mcpSource?: McpDataSource | ((c: Context<E>) => McpDataSource);
}

export const isForce = (c: Context) => c.req.query('force') === '1' || c.req.query('refresh') === '1';

function safeEqual(a: string, b: string) {
  if (!a || !b) return false;
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

export function statsKeyOf(c: Context) {
  const auth = c.req.header('authorization') || '';
  return auth.startsWith('Bearer ') ? auth.slice(7).trim() : c.req.query('key') || '';
}

export function createApi<E extends Env = Env>(opts: ApiOptions<E>) {
  const api = new Hono<E>().basePath('/api');

  api.use(
    '*',
    cors({
      origin: '*',
      allowMethods: ['GET', 'POST', 'OPTIONS'],
      allowHeaders: ['content-type', 'authorization', 'mcp-protocol-version', 'mcp-session-id', 'mcp-method', 'mcp-name', 'last-event-id'],
      exposeHeaders: ['mcp-session-id', 'mcp-protocol-version'],
      maxAge: 86400,
    }),
  );
  api.use('*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-store');
  });

  api.all('/mcp', async (c) => {
    const s = opts.stats?.(c);
    if (s && c.req.method === 'POST') {
      try {
        const peek = (await c.req.raw.clone().json().catch(() => null)) as
          | { method?: string; params?: { name?: string } }
          | null;
        const label =
          peek?.method === 'tools/call' && typeof peek.params?.name === 'string'
            ? peek.params.name.slice(0, 48)
            : typeof peek?.method === 'string'
              ? peek.method.slice(0, 48)
              : 'rpc';
        const hitPromise = s.backend.hit({ k: 'mcp', t: label }, s.ctx).catch(() => undefined);
        const execCtx = (c as unknown as { executionCtx?: { waitUntil(p: Promise<unknown>): void } }).executionCtx;
        if (execCtx?.waitUntil) execCtx.waitUntil(hitPromise);
        else void hitPromise;
      } catch {
        /* ignore */
      }
    }
    const src = typeof opts.mcpSource === 'function' ? opts.mcpSource(c) : (opts.mcpSource ?? defaultMcpDataSource);
    return handleMcpRequest(c.req.raw, src);
  });

  api.get('/health', (c) => {
    const cfg = getConfig();
    return c.json<HealthInfo>({
      ok: true,
      contestSlug: cfg.contestSlug,
      contestId: cfg.contestId,
      cacheTtlMs: cfg.ttlMs,
      at: new Date().toISOString(),
      runtime: opts.runtime,
      push: opts.pushIntervalMs ? { intervalMs: opts.pushIntervalMs } : null,
      stats: Boolean(opts.stats?.(c)),
    });
  });

  api.get('/snapshot', async (c) => {
    const force = isForce(c);
    const wantsGzip = /\bgzip\b/i.test(c.req.header('accept-encoding') || '');
    if (wantsGzip && opts.snapshotGzip) {
      const hit = await opts.snapshotGzip(c, force).catch(() => null);
      if (hit && hit.gz.byteLength > 0) {
        return new Response(hit.gz, {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Encoding': 'gzip',
            Vary: 'Accept-Encoding',
            'X-Source': hit.via,
            'Cache-Control': 'no-store',
          },
          encodeBody: 'manual',
        } as ResponseInit);
      }
    }
    const { snap, via } = opts.snapshot ? await opts.snapshot(c, force) : { snap: await getSnapshot({ force }), via: 'upstream' };
    if (!snap.total.rows.length && snap.problems.every((p) => !p.rows.length)) {
      return c.json({ error: 'upstream failure', detail: snap.total.error || snap.problems.map((p) => p.error).find(Boolean) || 'empty' }, 502);
    }
    c.header('X-Source', via);
    return c.json(snap);
  });

  api.get('/history', async (c) => {
    if (!opts.history) return c.json<HistoryPayload>({ ok: true, points: [], events: [] });
    return c.json(await opts.history(c));
  });

  api.get('/team/:key/history', async (c) => {
    const teamKey = c.req.param('key').trim();
    if (!teamKey) return c.json({ error: 'missing team key' }, 400);
    const slug = (c.req.query('slug') || '').trim().toLowerCase();
    const limit = Math.max(1, Math.min(300, Number(c.req.query('limit') || 120) || 120));
    const beforeRaw = Number(c.req.query('beforeId') || 0);
    const beforeId = Number.isFinite(beforeRaw) && beforeRaw > 0 ? Math.floor(beforeRaw) : 0;
    if (!opts.teamHistory) {
      return c.json<TeamHistoryPayload>({
        ok: true,
        teamKey,
        pollIntervalSec: 150,
        trackedSince: null,
        peaks: [],
        totalChanges: [],
        problemChanges: [],
        totalProblemChanges: 0,
        hasMore: false,
        nextBeforeId: null,
      });
    }
    return c.json(await opts.teamHistory(c, teamKey, { slug, limit, beforeId }));
  });

  api.get('/changes', async (c) => {
    const slug = (c.req.query('slug') || '').trim().toLowerCase();
    const teamKey = (c.req.query('team') || '').trim();
    const signal = (c.req.query('signal') || '').trim().toLowerCase();
    const limit = Math.max(1, Math.min(300, Number(c.req.query('limit') || 120) || 120));
    const hours = Number(c.req.query('hours') || 0);
    const sinceMs = Number.isFinite(hours) && hours > 0 ? Date.now() - Math.min(720, hours) * 3600_000 : 0;
    const beforeRaw = Number(c.req.query('beforeId') || 0);
    const beforeId = Number.isFinite(beforeRaw) && beforeRaw > 0 ? Math.floor(beforeRaw) : 0;
    if (!opts.recentChanges) {
      return c.json<ChangesPayload>({
        ok: true,
        pollIntervalSec: 150,
        trackedSince: null,
        totalRecorded: 0,
        matchedCount: 0,
        peakTrackedCount: 0,
        changes: [],
        sandbagAlerts: [],
        hasMore: false,
        nextBeforeId: null,
      });
    }
    return c.json(await opts.recentChanges(c, { slug, teamKey, signal, limit, sinceMs, beforeId }));
  });

  api.get('/penalties', async (c) => {
    const limit = Math.max(1, Math.min(500, Number(c.req.query('limit') || 200) || 200));
    const eventLimit = Math.max(1, Math.min(200, Number(c.req.query('events') || 80) || 80));
    if (!opts.penalties) {
      return c.json<PenaltiesPayload>({
        ok: true,
        pollIntervalSec: 150,
        trackedSince: null,
        totalTeams: 0,
        vanishedCount: 0,
        rollbackCount: 0,
        summary: {
          medianPeakScore: null,
          maxPeakScore: null,
          medianBeforeScore: null,
          totalSubsDropped: 0,
        },
        teams: [],
        recentEvents: [],
      });
    }
    return c.json(await opts.penalties(c, { limit, eventLimit }));
  });

  api.get('/archive/:batchId', async (c) => {
    const batchId = c.req.param('batchId').trim().toLowerCase();
    if (!batchId || !opts.batchArchive) return c.json({ error: 'archive not found' }, 404);
    const data = await opts.batchArchive(c, batchId);
    if (!data) return c.json({ error: 'archive not found' }, 404);
    return c.json(data);
  });

  api.get('/board/:id', async (c) => {
    const id = c.req.param('id').trim().toLowerCase();
    const force = isForce(c);
    if (opts.snapshot) {
      const { snap } = await opts.snapshot(c, force);
      if (id === 'total') return c.json({ kind: 'total', contest: snap.contest, total: snap.total, problems: snap.problems });
      const hit = snap.problems.find((p) => p.meta.slug === id || p.meta.id.toLowerCase() === id);
      if (!hit) return c.json({ error: 'board not found' }, 404);
      if (hit.casesDeferred && opts.problemBoard) {
        const full = await opts.problemBoard(c, hit.meta.slug, force).catch(() => null);
        if (full) return c.json({ kind: 'problem', contest: snap.contest, problem: full });
      }
      return c.json({ kind: 'problem', contest: snap.contest, problem: hit });
    }
    const res = await getSingleBoard(id, { force });
    if (!res) return c.json({ error: 'board not found' }, 404);
    return c.json(res);
  });

  api.get('/export.csv', async (c) => {
    const id = (c.req.query('board') || 'total').trim().toLowerCase();
    const force = isForce(c);
    if (opts.snapshot) {
      const { snap } = await opts.snapshot(c, force);
      if (id === 'total') {
        const name = csvFilename('total');
        return c.body(totalRowsToCsv(snap.total.rows, snap.problems), 200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': contentDisposition(name),
        });
      }
      let hit = snap.problems.find((p) => p.meta.slug === id || p.meta.id.toLowerCase() === id);
      if (!hit) return c.json({ error: 'board not found' }, 404);
      if (hit.casesDeferred && opts.problemBoard) {
        hit = (await opts.problemBoard(c, hit.meta.slug, force).catch(() => null)) ?? hit;
      }
      const name = csvFilename(hit.meta.slug);
      return c.body(problemRowsToCsv(hit), 200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': contentDisposition(name),
      });
    }
    const res = await getSingleBoard(id, { force });
    if (!res) return c.json({ error: 'board not found' }, 404);
    const csv = res.kind === 'total' ? totalRowsToCsv(res.total.rows, res.problems) : problemRowsToCsv(res.problem);
    const name = csvFilename(res.kind === 'total' ? 'total' : res.problem.meta.slug);
    return c.body(csv, 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': contentDisposition(name),
    });
  });

  api.get('/online', async (c) => {
    if (!opts.online) return c.json<OnlineInfo>({ sockets: 0, lastPush: null, intervalMs: opts.pushIntervalMs ?? 0 });
    return c.json(await opts.online(c));
  });

  api.post('/hit', async (c) => {
    const s = opts.stats?.(c);
    if (!s) return c.body(null, 204);
    let body: unknown;
    try {
      body = JSON.parse(await c.req.text());
    } catch {
      return c.json({ ok: false }, 400);
    }
    const evt = parseHit(body);
    if (!evt) return c.json({ ok: false }, 400);
    await s.backend.hit(evt, s.ctx);
    return c.body(null, 204);
  });

  api.get('/stats', async (c) => {
    const s = opts.stats?.(c);
    if (!s || !safeEqual(statsKeyOf(c), s.key)) return c.json({ error: 'not found' }, 404);
    const [onlineRes, opsRes] = await Promise.all([
      opts.online ? opts.online(c).catch(() => null) : Promise.resolve(null),
      opts.opsStats ? opts.opsStats(c).catch(() => undefined) : Promise.resolve(undefined),
    ]);
    const summary = await s.backend.summary(clampDays(c.req.query('days')), onlineRes?.sockets ?? 0);
    return c.json(opsRes ? { ...summary, ops: opsRes } : summary);
  });

  api.notFound((c) => c.json({ error: 'unknown endpoint' }, 404));
  api.onError((err, c) => {
    console.error('[api]', c.req.path, err);
    return c.json({ error: 'upstream failure', detail: errMsg(err) }, 502);
  });

  return api;
}
