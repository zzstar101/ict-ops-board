// 上游 CANNJudge 公开接口抓取 + 字段归一化 + 跨题关联 + TTL/stale-while-error 缓存
// （Bun 本地服务、Cloudflare Worker、GitHub Pages 静态构建共用）。
//
// 公开接口（免登录，2026-11-25 验证）：
//   公共小组  GET /api/groups/name/public
//   赛事列表  GET /api/contests/group/:groupId
//   赛事详情  GET /api/contests/:contestId
//   赛事汇总  GET /api/submissions/contest/:contestId/stats?group=summary
//   题目列表  GET /api/problems/contest/:contestId
//   单题汇总  GET /api/submissions/contest/:contestId/stats?group=problem
//   赛事总榜  GET /api/submissions/contest/:contestId/stats
//   单题榜单  GET /api/problems/:problemId/ranking?page=P&size=100
import { problemScoringScope, summarizeProblemRow, visibleCaseLeaders } from '../shared/insights.ts';
import { BATCH1_END_MS, inferProblemBatch, inferScoringScope } from '../shared/schedule.ts';
import type {
  ContestMeta,
  ProblemBoard,
  ProblemMeta,
  ProblemRow,
  Snapshot,
  TeamProblemCell,
  TestcaseMetric,
  TotalBoard,
  TotalRow,
  VisibleTestcase,
} from '../shared/types.ts';

/** 超过该公开用例数时，主快照与 WS 广播自动裁剪逐行 testcases 数组，改由 /api/board/:slug 按需拉取 */
export const INLINE_MAX_VISIBLE_CASES = 10;

const ORIGIN = 'https://cannjudge.cn';
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const DEFAULT_CONTEST_SLUG = 'ictcompetition';
const DEFAULT_CONTEST_ID = '6a9e2d04bf41025d60f21804';
const PAGE_SIZE = 100;
const STATIC_META_TTL_MS = 5 * 60_000;
const DEFAULT_COLD_SWEEP_MS = 8 * 60_000;
const LOCKED_BATCH1_SWEEP_MS = 60 * 60_000;
const DEFAULT_HOT_WINDOW_MS = 90_000;
const HOT_RECHECK_MIN_GAP_MS = 25_000;

export interface UpstreamConfig {
  contestSlug: string;
  contestId: string;
  /** 缓存 TTL（毫秒） */
  ttlMs: number;
  /** 单次请求超时（毫秒） */
  timeoutMs: number;
  /** 单题最多抓取页数（每页 100 条；默认 12 页覆盖最多 1,200 支队伍） */
  maxProblemPages: number;
  /** 全局最大上游并发数（默认 4，用于隐藏缓存未命中 RTT；到达速率由 minIntervalMs 严格限制） */
  concurrency: number;
  /** 全局相邻请求启动最小间隔（毫秒，默认 360ms ≈ 2.78 req/s，远低于上游限流阈值；测试环境可设为 0） */
  minIntervalMs: number;
}

export interface SnapshotOptions {
  force?: boolean;
  /** 上一帧已持久化的完整快照（用于脏题比对与单题失败兜底，不依赖易失内存） */
  prevSnapshot?: Snapshot | null;
  /** 单轮最多抓取的单题榜数量（默认不限；Worker/Bun 增量轮询可设如 3，控制单分钟总请求低于上游限流） */
  maxProblemsPerRefresh?: number;
  /** 未变动冷题的低速轮巡间隔（毫秒，默认 8 分钟；第一批封榜后自动放宽至 60 分钟） */
  coldSweepIntervalMs?: number;
  /** 检测到提交增长后保持复查的热窗口（毫秒，默认 90 秒，防评测排队延迟漏出分） */
  hotWindowMs?: number;
  /** 忽略增量优化，强制全量抓取所有题目（如 GitHub Pages 构建） */
  full?: boolean;
  /** 遇到上游长 Retry-After 时允许单次阻塞等待的最大毫秒数（增量模式默认 10s 超出则快退兜底；full 模式默认 65s 等满窗稳拿全量） */
  maxRateLimitWaitMs?: number;
}

const envOf = (): Record<string, string | undefined> =>
  (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const numOr = (v: unknown, d: number) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
const strOr = (v: unknown, d: string) => (typeof v === 'string' && v.trim() ? v.trim() : d);

const config: UpstreamConfig = {
  contestSlug: strOr(envOf().CONTEST_SLUG, DEFAULT_CONTEST_SLUG),
  contestId: strOr(envOf().CONTEST_ID, DEFAULT_CONTEST_ID),
  ttlMs: numOr(envOf().CACHE_TTL_MS, 25_000),
  timeoutMs: numOr(envOf().UPSTREAM_TIMEOUT_MS, 15_000),
  maxProblemPages: numOr(envOf().MAX_PROBLEM_PAGES, 12),
  concurrency: Math.max(1, numOr(envOf().UPSTREAM_CONCURRENCY, 4)),
  minIntervalMs: Math.max(0, numOr(envOf().UPSTREAM_MIN_INTERVAL_MS, 360)),
};

export function configure(opts: Partial<Record<keyof UpstreamConfig, unknown>>) {
  if (opts.contestSlug != null) config.contestSlug = strOr(opts.contestSlug, config.contestSlug);
  if (opts.contestId != null) config.contestId = strOr(opts.contestId, config.contestId);
  if (opts.ttlMs != null) config.ttlMs = numOr(opts.ttlMs, config.ttlMs);
  if (opts.timeoutMs != null) config.timeoutMs = numOr(opts.timeoutMs, config.timeoutMs);
  if (opts.maxProblemPages != null) config.maxProblemPages = numOr(opts.maxProblemPages, config.maxProblemPages);
  if (opts.concurrency != null) config.concurrency = Math.max(1, numOr(opts.concurrency, config.concurrency));
  if (opts.minIntervalMs != null) config.minIntervalMs = Math.max(0, numOr(opts.minIntervalMs, config.minIntervalMs));
}

export const getConfig = (): Readonly<UpstreamConfig> => config;

export type FetchFn = (input: URL | string | Request, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchFn = (input, init) => fetch(input, init);
export function setFetch(f: FetchFn) {
  fetchImpl = f;
}

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class UpstreamHttpError extends Error {
  constructor(
    public readonly status: number,
    statusText: string,
    public readonly retryAfterMs: number | null = null,
  ) {
    super(`HTTP ${status} ${statusText}`.trim());
    this.name = 'UpstreamHttpError';
  }
}

function parseRetryAfterMs(raw: string | null): number | null {
  if (!raw) return null;
  const sec = Number(raw.trim());
  if (Number.isFinite(sec) && sec >= 0) return Math.min(65_000, Math.round(sec * 1000));
  const at = Date.parse(raw);
  if (Number.isFinite(at)) return Math.min(65_000, Math.max(0, at - Date.now()));
  return null;
}

/** 全局上游请求限速器：统一约束并发度、启动最小间隔，并在任一请求触发 429 时联动冷却全部在途等待者 */
class UpstreamPacer {
  private active = 0;
  private waiters: Array<() => void> = [];
  private nextStartAt = 0;
  private blockedUntil = 0;
  private pacingChain: Promise<void> = Promise.resolve();

  reset() {
    this.nextStartAt = 0;
    this.blockedUntil = 0;
  }

  remainingCooldownMs(now = Date.now()): number {
    return Math.max(0, this.blockedUntil - now);
  }

  penalize(waitMs: number) {
    if (waitMs <= 0) return;
    const target = Date.now() + waitMs;
    if (target > this.blockedUntil) this.blockedUntil = target;
    if (target > this.nextStartAt) this.nextStartAt = target;
  }

  async run<T>(fn: () => Promise<T>, maxWaitMs?: number): Promise<T> {
    await this.acquireSlot();
    try {
      await this.waitTurn(maxWaitMs);
      return await fn();
    } finally {
      this.releaseSlot();
    }
  }

  private acquireSlot(): Promise<void> {
    const limit = Math.max(1, config.concurrency);
    if (this.active < limit) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      this.waiters.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  private releaseSlot() {
    this.active = Math.max(0, this.active - 1);
    const limit = Math.max(1, config.concurrency);
    if (this.active < limit && this.waiters.length > 0) {
      const next = this.waiters.shift()!;
      next();
    }
  }

  private waitTurn(maxWaitMs?: number): Promise<void> {
    const task = this.pacingChain.then(async () => {
      for (;;) {
        const now = Date.now();
        const target = Math.max(this.nextStartAt, this.blockedUntil);
        if (target <= now) {
          this.nextStartAt = now + Math.max(0, config.minIntervalMs);
          return;
        }
        const wait = target - now;
        if (maxWaitMs != null && wait > maxWaitMs) {
          throw new UpstreamHttpError(429, 'Too Many Requests (cooldown)', wait);
        }
        await new Promise((r) => setTimeout(r, Math.min(wait, 1_000)));
      }
    });
    this.pacingChain = task.catch(() => undefined);
    return task;
  }
}

const pacer = new UpstreamPacer();

const num = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

export async function getJson<T = any>(
  path: string,
  params?: Record<string, string | number>,
  tries = 4,
  maxRateLimitWaitMs = 10_000,
): Promise<T> {
  const url = new URL(ORIGIN + path);
  if (params) {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
  }
  let lastErr: unknown;
  for (let i = 0; i < tries; i++) {
    if (pacer.remainingCooldownMs() > maxRateLimitWaitMs) {
      throw new UpstreamHttpError(429, 'Too Many Requests (cooldown)', pacer.remainingCooldownMs());
    }
    try {
      return await pacer.run(async () => {
        const res = await fetchImpl(url, {
          headers: {
            'User-Agent': UA,
            Referer: `${ORIGIN}/public/${config.contestSlug}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(config.timeoutMs),
        });
        if (!res.ok) {
          const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
          await res.body?.cancel().catch(() => undefined);
          throw new UpstreamHttpError(res.status, res.statusText, retryAfterMs);
        }
        return (await res.json()) as T;
      }, maxRateLimitWaitMs);
    } catch (err) {
      lastErr = err;
      if (err instanceof UpstreamHttpError && err.status >= 400 && err.status < 500 && err.status !== 429 && err.status !== 408) {
        break;
      }
      if (i < tries - 1) {
        if (err instanceof UpstreamHttpError && (err.status === 429 || err.status === 503)) {
          const baseWait =
            err.retryAfterMs ??
            (config.minIntervalMs === 0 ? 20 * (i + 1) : Math.min(10_000, 1_500 * 2 ** i));
          const jitter = config.minIntervalMs > 0 ? Math.floor(Math.random() * 350) : 0;
          const waitMs = baseWait + jitter;
          pacer.penalize(waitMs);
          // 若上游明确返回长窗口 Retry-After 超出当前模式容忍上限，立刻快退交由持久化缓存兜底，避免卡死或顶窗重试
          if (waitMs > maxRateLimitWaitMs) break;
          await new Promise((r) => setTimeout(r, waitMs));
        } else {
          const waitMs = config.minIntervalMs === 0 ? 10 * (i + 1) : 500 * (i + 1);
          await new Promise((r) => setTimeout(r, waitMs));
        }
      }
    }
  }
  throw new Error(`${path} failed: ${errMsg(lastErr)}`);
}

/** 限制并发的异步 map */
async function mapPool<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await fn(items[idx]!, idx);
    }
  });
  await Promise.all(workers);
  return results;
}

/** 根据 slug 解析 contestId（配置已有 24 位 ObjectId 时直接使用） */
async function resolveContestId(): Promise<string> {
  if (/^[0-9a-fA-F]{24}$/.test(config.contestId)) return config.contestId;
  const group = await getJson<{ _id?: string; id?: string }>('/api/groups/name/public');
  const groupId = str(group?._id || group?.id);
  if (!groupId) throw new Error('public group not found');
  const contests = await getJson<any[]>(`/api/contests/group/${groupId}`);
  const hit = (Array.isArray(contests) ? contests : []).find(
    (c) => str(c?.name).toLowerCase() === config.contestSlug.toLowerCase(),
  );
  const id = str(hit?._id || hit?.id);
  if (!id) throw new Error(`contest "${config.contestSlug}" not found`);
  return id;
}

function teamIdentityOf(rawTeam: any): { teamKey: string; teamId: string; teamObjectId: string; displayId: number | null; name: string } {
  const teamObj = rawTeam && typeof rawTeam === 'object' ? rawTeam : {};
  const teamId = str(teamObj.team_id);
  const teamObjectId = str(teamObj._id || teamObj.id);
  const displayId = num(teamObj.ID);
  const name = str(teamObj.team_name) || (displayId != null ? `Team #${displayId}` : '未命名队伍');
  const teamKey = teamId || teamObjectId || (displayId != null ? `id:${displayId}` : name);
  return { teamKey, teamId, teamObjectId, displayId, name };
}

/** 竞赛排名（同分并列：1, 1, 3…；总榜同分时按通过题数降序、提交数升序稳定排） */
export function rankTotalRows(rows: TotalRow[]): TotalRow[] {
  const sorted = [...rows].sort(
    (a, b) => b.score - a.score || b.passCount - a.passCount || a.submissionCount - b.submissionCount || a.name.localeCompare(b.name, 'zh-CN'),
  );
  let prevScore: number | null = null;
  let prevRank = 0;
  sorted.forEach((r, i) => {
    if (i > 0 && Math.abs(r.score - prevScore!) < 1e-6) r.rank = prevRank;
    else prevRank = r.rank = i + 1;
    prevScore = r.score;
  });
  return sorted;
}

export function rankProblemRows(rows: ProblemRow[]): ProblemRow[] {
  const sorted = [...rows].sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score;
    const ta = a.submittedAt ? Date.parse(a.submittedAt) : Number.MAX_SAFE_INTEGER;
    const tb = b.submittedAt ? Date.parse(b.submittedAt) : Number.MAX_SAFE_INTEGER;
    return ta - tb;
  });
  let prevScore: number | null = null;
  let prevRank = 0;
  sorted.forEach((r, i) => {
    if (i > 0 && Math.abs(r.score - prevScore!) < 1e-6) r.rank = prevRank;
    else prevRank = r.rank = i + 1;
    prevScore = r.score;
  });
  return sorted;
}

interface ContestStaticMeta {
  contestId: string;
  detail: any;
  rawProblems: any[];
  metaRevById: Map<string, string>;
}

interface ContestBundle {
  contest: ContestMeta;
  problems: ProblemMeta[];
  metaRevById: Map<string, string>;
  probStatsOk: boolean;
}

function problemMetaRevision(p: any): string {
  return [
    str(p?.judge_revision),
    num(p?.ranking_testcase_count) ?? '',
    num(p?.version_no) ?? '',
    num(p?.difficulty) ?? '',
    str(p?.offline_at),
    Array.isArray(p?.testcases) ? p.testcases.length : '',
  ].join('|');
}

function problemStatSignature(m: Pick<ProblemMeta, 'submissionCount' | 'passCount' | 'wrongCount' | 'failCount' | 'attemptCount'>): string {
  return `${m.submissionCount}|${m.passCount}|${m.wrongCount}|${m.failCount}|${m.attemptCount}`;
}

async function fetchContestStaticMeta(maxRateLimitWaitMs = 10_000): Promise<ContestStaticMeta> {
  const contestId = await resolveContestId();
  const [detail, rawProblems] = await Promise.all([
    getJson<any>(`/api/contests/${contestId}`, undefined, 4, maxRateLimitWaitMs),
    getJson<any[]>(`/api/problems/contest/${contestId}`, undefined, 4, maxRateLimitWaitMs),
  ]);
  const list = Array.isArray(rawProblems) ? rawProblems : [];
  const metaRevById = new Map<string, string>();
  for (const p of list) {
    const id = str(p?._id || p?.id);
    if (id) metaRevById.set(id, problemMetaRevision(p));
  }
  return { contestId, detail, rawProblems: list, metaRevById };
}

async function fetchContestBundle(
  full = false,
  prevSnapshot?: Snapshot | null,
  maxRateLimitWaitMs = 10_000,
): Promise<ContestBundle> {
  const staticRes = await getContestStaticMeta(full, maxRateLimitWaitMs);
  const { contestId, detail, rawProblems, metaRevById } = staticRes.value;

  const [summaryRes, probStatsRes] = await Promise.all([
    getJson<any>(`/api/submissions/contest/${contestId}/stats`, { group: 'summary' }, 4, maxRateLimitWaitMs)
      .then((data) => ({ ok: true as const, data }))
      .catch(() => ({ ok: false as const, data: null })),
    getJson<any[]>(`/api/submissions/contest/${contestId}/stats`, { group: 'problem' }, 4, maxRateLimitWaitMs)
      .then((data) => ({ ok: true as const, data: Array.isArray(data) ? data : [] }))
      .catch(() => ({ ok: false as const, data: null })),
  ]);

  const slug = str(detail?.name) || config.contestSlug;
  const statByProb = new Map<string, any>();
  if (probStatsRes.ok && probStatsRes.data) {
    for (const s of probStatsRes.data) {
      const pid = str(s?.problem_id);
      if (pid) statByProb.set(pid, s);
    }
  }
  const prevProbById = new Map<string, ProblemMeta>();
  for (const pb of prevSnapshot?.problems ?? []) {
    if (pb.meta.id) prevProbById.set(pb.meta.id, pb.meta);
  }

  const ordered = [...rawProblems].sort((a, b) =>
    str(a?.title || a?.name).localeCompare(str(b?.title || b?.name), 'en', { sensitivity: 'base' }),
  );

  const problems: ProblemMeta[] = ordered.map((p) => {
    const id = str(p?._id || p?.id);
    const pSlug = str(p?.name || p?.canonical_name || id).toLowerCase();
    const title = str(p?.title || p?.name || id);
    const st = probStatsRes.ok ? statByProb.get(id) : null;
    const prevMeta = prevProbById.get(id);
    return {
      id,
      slug: pSlug,
      title,
      difficulty: Math.max(1, Math.round(num(p?.difficulty) ?? 1)),
      cannVersion: str(p?.cann_version),
      totalTestcases: Array.isArray(p?.testcases) ? p.testcases.length : (prevMeta?.totalTestcases ?? 50),
      visibleTestcases: [],
      attemptCount: st ? (num(st.attemptCount) ?? 0) : (prevMeta?.attemptCount ?? 0),
      passCount: st ? (num(st.passUserCount ?? st.passCount) ?? 0) : (prevMeta?.passCount ?? 0),
      wrongCount: st ? (num(st.wrongCount) ?? 0) : (prevMeta?.wrongCount ?? 0),
      failCount: st ? (num(st.failCount) ?? 0) : (prevMeta?.failCount ?? 0),
      submissionCount: st ? (num(st.submissionCount) ?? 0) : (prevMeta?.submissionCount ?? 0),
      sourceUrl: `${ORIGIN}/public/${slug}/${pSlug}`,
    };
  });

  const summary = summaryRes.ok ? summaryRes.data : null;
  const prevContest = prevSnapshot?.contest;
  const contest: ContestMeta = {
    id: contestId,
    slug,
    title: str(detail?.title) || '第十一届华为ICT大赛｜昇腾AI算子开发赛道（决赛）',
    desc: str(detail?.desc),
    startTime: str(detail?.start_time),
    endTime: str(detail?.end_time),
    organizationMode: str(detail?.organization_mode) || 'huawei_team',
    scoringRule: str(detail?.scoring_rule) || 'difficulty_weighted',
    dailyLimit: num(detail?.effective_daily_limit ?? detail?.submission_daily_limit),
    visibleTestcaseCount: num(detail?.visible_testcase_count) ?? 5,
    participantCount: summary ? (num(summary.participantCount) ?? 0) : (prevContest?.participantCount ?? 0),
    submissionCount: summary ? (num(summary.submissionCount) ?? 0) : (prevContest?.submissionCount ?? 0),
    problemCount: summary ? (num(summary.problemCount) ?? problems.length) : (prevContest?.problemCount ?? problems.length),
    sourceUrl: `${ORIGIN}/public/${slug}`,
  };

  return { contest, problems, metaRevById, probStatsOk: probStatsRes.ok };
}

async function fetchRawTotalRows(
  contestId: string,
  maxRateLimitWaitMs = 10_000,
): Promise<{ rows: TotalRow[]; reportedTotal: number }> {
  const data = await getJson<any[]>(`/api/submissions/contest/${contestId}/stats`, undefined, 4, maxRateLimitWaitMs);
  const list = Array.isArray(data) ? data : [];
  const rows: TotalRow[] = list.map((item) => {
    const id = teamIdentityOf(item?.team);
    const teamId = id.teamId || str(item?.team_id);
    const teamObjectId = id.teamObjectId || str(item?.team_object_id);
    const teamKey = teamId || teamObjectId || id.teamKey;
    return {
      rank: 0,
      teamKey,
      teamId,
      teamObjectId,
      displayId: id.displayId,
      name: id.name,
      score: Math.round((num(item?.score) ?? 0) * 100) / 100,
      weightedScore: 0,
      leaderBonus: 0,
      leaderCount: 0,
      passCount: num(item?.passCount) ?? 0,
      attemptCount: num(item?.attemptCount) ?? 0,
      submissionCount: num(item?.submissionCount) ?? 0,
      latestSubmitAt: null,
      problems: {},
    };
  });
  return { rows: rankTotalRows(rows), reportedTotal: list.length };
}

interface ProblemRankingPayload {
  rows: ProblemRow[];
  visibleTestcases: VisibleTestcase[];
  totalTestcases: number;
  reportedTotal: number;
  truncated: boolean;
}

function parseVisibleTestcases(rawTestcases: unknown): VisibleTestcase[] {
  if (!Array.isArray(rawTestcases)) return [];
  const visible: VisibleTestcase[] = [];
  for (const tc of rawTestcases) {
    if (!tc || typeof tc !== 'object' || (tc as any).hidden) continue;
    const id = str((tc as any)._id || (tc as any).id);
    if (!id) continue;
    visible.push({
      id,
      index: visible.length + 1,
      caseId: num((tc as any).ID),
      tbest: num((tc as any).tbest),
    });
  }
  return visible;
}

function normalizeProblemRow(item: any, visibleTestcases: VisibleTestcase[]): ProblemRow {
  const id = teamIdentityOf(item?.team);
  const sub = item?.submitter || item?.user || {};
  const resultList = Array.isArray(item?.result) ? item.result : [];
  const byId = new Map<string, any>();
  for (const res of resultList) {
    const tid = str(res?.testcase_id);
    if (tid) byId.set(tid, res);
  }
  const testcases: TestcaseMetric[] = visibleTestcases.map((vc) => {
    const hit = byId.get(vc.id);
    const st = str(hit?.testcase_status) || 'Unknown';
    const rawTime = num(hit?.time);
    const validTime = rawTime != null && rawTime > 0 ? Math.round(rawTime * 1000) / 1000 : null;
    if (st === 'Pass') {
      const ratio = validTime != null && vc.tbest != null && vc.tbest > 0 ? Math.round((validTime / vc.tbest) * 1000) / 1000 : null;
      return { time: validTime, ratio };
    }
    return { status: st, time: validTime, ratio: null };
  });
  const status = str(item?.status || item?.submission?.status) || 'Pass';
  const row: ProblemRow = {
    rank: num(item?.rank) ?? 0,
    teamKey: id.teamKey,
    displayId: id.displayId,
    name: id.name,
    submitter: str(sub?.nickname || sub?.group_nickname) || (sub?.ID != null ? `#${sub.ID}` : '—'),
    score: Math.round((num(item?.score) ?? 0) * 100) / 100,
    submittedAt: str(item?.create_time || item?.submission?.create_time) || null,
    testcases,
  };
  if (id.teamId && id.teamId !== id.teamKey) row.teamId = id.teamId;
  if (id.teamObjectId && id.teamObjectId !== id.teamKey) row.teamObjectId = id.teamObjectId;
  if (status !== 'Pass') row.status = status;
  return row;
}

async function fetchProblemRanking(
  problemId: string,
  maxPages = config.maxProblemPages,
  maxRateLimitWaitMs = 10_000,
): Promise<ProblemRankingPayload> {
  const first = await getJson<any>(
    `/api/problems/${encodeURIComponent(problemId)}/ranking`,
    { page: 1, size: PAGE_SIZE },
    4,
    maxRateLimitWaitMs,
  );
  const visibleTestcases = parseVisibleTestcases(first?.testcases);
  const totalTestcases = num(first?.total_testcase_count) ?? (Array.isArray(first?.testcases) ? first.testcases.length : 50);
  const reportedTotal = num(first?.total) ?? (Array.isArray(first?.rows) ? first.rows.length : 0);
  const totalPages = Math.max(1, num(first?.pages) ?? Math.ceil(reportedTotal / PAGE_SIZE));
  const targetPages = Math.min(totalPages, Math.max(1, maxPages));

  const allRaw: any[] = Array.isArray(first?.rows) ? [...first.rows] : [];
  if (targetPages > 1) {
    const restPages = Array.from({ length: targetPages - 1 }, (_, i) => i + 2);
    const pages = await mapPool(restPages, Math.min(4, config.concurrency), (page) =>
      getJson<any>(`/api/problems/${encodeURIComponent(problemId)}/ranking`, { page, size: PAGE_SIZE }, 4, maxRateLimitWaitMs),
    );
    for (const p of pages) {
      if (Array.isArray(p?.rows)) allRaw.push(...p.rows);
    }
  }

  // 按 teamKey 去重（分页刷新期间可能出现边界行重复）
  const seen = new Set<string>();
  const normalized: ProblemRow[] = [];
  for (const item of allRaw) {
    const row = normalizeProblemRow(item, visibleTestcases);
    if (seen.has(row.teamKey)) continue;
    seen.add(row.teamKey);
    normalized.push(row);
  }

  return {
    rows: rankProblemRows(normalized),
    visibleTestcases,
    totalTestcases,
    reportedTotal,
    truncated: reportedTotal > normalized.length,
  };
}

// ---------------------------------------------------------------- TTL 缓存层 & 增量轮询状态

export interface Cached<T> {
  value: T;
  stale: boolean;
  error: string | null;
  at: number;
}

interface Entry<T> {
  at: number;
  promise: Promise<Cached<T>>;
}

interface ProblemPollState {
  hotUntil: number;
  needsTrailingRecheck: boolean;
  lastFetchedAt: number;
  lastStatSig: string;
  lastMetaRev: string;
  failStreak: number;
}

const cache = new Map<string, Entry<any>>();
const lastGood = new Map<string, { value: any; at: number }>();
const pollStates = new Map<string, ProblemPollState>();

export function clearCache() {
  cache.clear();
  lastGood.clear();
  pollStates.clear();
  pacer.reset();
}

export function cached<T>(key: string, loader: () => Promise<T>, ttl: number): Promise<Cached<T>> {
  const hit = cache.get(key) as Entry<T> | undefined;
  const now = Date.now();
  if (hit && now - hit.at < ttl) return hit.promise;
  const entry: Entry<T> = { at: now, promise: null as unknown as Promise<Cached<T>> };
  entry.promise = loader().then(
    (value) => {
      const at = Date.now();
      lastGood.set(key, { value, at });
      return { value, stale: false, error: null, at };
    },
    (err) => {
      const prev = lastGood.get(key);
      if (!prev) {
        if (cache.get(key) === entry) cache.delete(key);
        throw err;
      }
      entry.at = Date.now() - Math.max(0, ttl - 3_000);
      return { value: prev.value as T, stale: true, error: errMsg(err), at: prev.at };
    },
  );
  cache.set(key, entry);
  return entry.promise;
}

const getContestStaticMeta = (full = false, maxRateLimitWaitMs = 10_000) =>
  cached('contest:static', () => fetchContestStaticMeta(maxRateLimitWaitMs), full ? 0 : STATIC_META_TTL_MS);
const getContestBundle = (force = false, full = false, prevSnapshot?: Snapshot | null, maxRateLimitWaitMs = 10_000) =>
  cached(
    'contest:bundle',
    () => fetchContestBundle(full, prevSnapshot, maxRateLimitWaitMs),
    force || full ? 0 : 60_000,
  );
const getTotalCached = (contestId: string, force = false, maxRateLimitWaitMs = 10_000) =>
  cached(`total:${contestId}`, () => fetchRawTotalRows(contestId, maxRateLimitWaitMs), force ? 0 : config.ttlMs);
const getProblemCached = (problemId: string, force = false, maxRateLimitWaitMs = 10_000) =>
  cached(
    `problem:${problemId}`,
    () => fetchProblemRanking(problemId, config.maxProblemPages, maxRateLimitWaitMs),
    force ? 0 : Math.max(config.ttlMs, 30_000),
  );

function hasAnyTotalScoreChange(prevRows: readonly TotalRow[] | undefined, nextRows: readonly TotalRow[]): boolean {
  if (!prevRows || !prevRows.length || !nextRows.length) return false;
  const prevByKey = new Map<string, number>();
  for (const r of prevRows) prevByKey.set(r.teamKey, r.score);
  for (const r of nextRows) {
    const old = prevByKey.get(r.teamKey);
    if (old == null) {
      if (r.score > 0) return true;
    } else if (Math.abs(r.score - old) > 0.005) {
      return true;
    }
  }
  return false;
}

/** 把 10 道算子单题榜交叉回填到总榜行（计算加权分、榜首奖励、每题成绩格、最新提交时刻） */
export function enrichTotalWithProblems(totalRows: TotalRow[], problemBoards: ProblemBoard[]): TotalRow[] {
  const byTeam = new Map<
    string,
    {
      problems: Record<string, TeamProblemCell>;
      weightedScore: number;
      leaderBonus: number;
      leaderCount: number;
      latestMs: number;
      latestIso: string | null;
    }
  >();

  for (const pb of problemBoards) {
    const diff = pb.meta.difficulty;
    for (const r of pb.rows) {
      let acc = byTeam.get(r.teamKey);
      if (!acc) {
        acc = { problems: {}, weightedScore: 0, leaderBonus: 0, leaderCount: 0, latestMs: 0, latestIso: null };
        byTeam.set(r.teamKey, acc);
      }
      const isLeader = r.rank === 1 && r.score > 0;
      const cell: TeamProblemCell = {
        rank: r.rank,
        score: r.score,
      };
      if (isLeader) cell.isLeader = true;
      if (r.status && r.status !== 'Pass') cell.status = r.status;
      if (r.submittedAt) cell.updatedAt = r.submittedAt;
      acc.problems[pb.meta.slug] = cell;
      acc.weightedScore += r.score * diff;
      if (isLeader) {
        acc.leaderCount += 1;
        acc.leaderBonus += diff * 10;
      }
      const ms = r.submittedAt ? Date.parse(r.submittedAt) : 0;
      if (ms > acc.latestMs) {
        acc.latestMs = ms;
        acc.latestIso = r.submittedAt;
      }
    }
  }

  return totalRows.map((row) => {
    const acc = byTeam.get(row.teamKey);
    if (!acc) return { ...row, problems: {} };
    return {
      ...row,
      weightedScore: Math.round(acc.weightedScore * 100) / 100,
      leaderBonus: acc.leaderBonus,
      leaderCount: acc.leaderCount,
      latestSubmitAt: acc.latestIso,
      problems: acc.problems,
    };
  });
}

function reuseProblemBoard(
  prevPb: ProblemBoard,
  freshMeta: ProblemMeta,
  opts: { stale: boolean; error: string | null; preserveCounters: boolean },
): ProblemBoard {
  const visLen = prevPb.meta.visibleTestcases.length;
  const totalTc = prevPb.meta.totalTestcases || freshMeta.totalTestcases;
  const batch = prevPb.meta.batch ?? inferProblemBatch(freshMeta.slug, visLen);
  const scoringScope = prevPb.meta.scoringScope ?? inferScoringScope(batch, visLen, totalTc);
  return {
    ...prevPb,
    meta: {
      ...prevPb.meta,
      id: freshMeta.id,
      slug: freshMeta.slug,
      title: freshMeta.title,
      difficulty: freshMeta.difficulty,
      cannVersion: freshMeta.cannVersion || prevPb.meta.cannVersion,
      sourceUrl: freshMeta.sourceUrl,
      batch,
      scoringScope,
      totalTestcases: totalTc,
      ...(opts.preserveCounters
        ? {}
        : {
            attemptCount: freshMeta.attemptCount,
            passCount: freshMeta.passCount,
            wrongCount: freshMeta.wrongCount,
            failCount: freshMeta.failCount,
            submissionCount: freshMeta.submissionCount,
          }),
    },
    stale: opts.stale,
    error: opts.error,
  };
}

/**
 * 获取完整快照（总榜 + 全部算子单题榜，并完成交叉关联）。
 *
 * 当传入 prevSnapshot 时启用「轻探针 + 脏题增量抓取 + 90s 热题复查 + 低速冷题轮巡 + 失败回退旧单题榜」：
 *   - 闲时仅发 3 个轻量接口（summary / group=problem / total）；
 *   - 有提交时仅重抓统计有变动的脏题，并在热窗口内自动复查一次以捕捉评测延迟出分；
 *   - 单轮受 maxProblemsPerRefresh 与全局 UpstreamPacer 双重保护，兼顾 30s 实时性与零 429。
 */
export async function getSnapshot(opts: SnapshotOptions = {}): Promise<Snapshot> {
  const {
    force = false,
    prevSnapshot = null,
    maxProblemsPerRefresh,
    coldSweepIntervalMs = DEFAULT_COLD_SWEEP_MS,
    hotWindowMs = DEFAULT_HOT_WINDOW_MS,
    full = false,
    maxRateLimitWaitMs = full || !prevSnapshot ? 65_000 : 10_000,
  } = opts;

  const bundleCached = await getContestBundle(force, full, prevSnapshot, maxRateLimitWaitMs);
  const { contest, problems: probMetas, metaRevById, probStatsOk } = bundleCached.value;

  const totalRes = await getTotalCached(contest.id, force || full, maxRateLimitWaitMs).catch(
    (err): Cached<{ rows: TotalRow[]; reportedTotal: number }> => {
      if (prevSnapshot && prevSnapshot.total.rows.length > 0) {
        return {
          value: { rows: prevSnapshot.total.rows, reportedTotal: prevSnapshot.total.reportedTotal },
          stale: true,
          error: errMsg(err),
          at: prevSnapshot.total.fetchedAt,
        };
      }
      return {
        value: { rows: [], reportedTotal: 0 },
        stale: false,
        error: errMsg(err),
        at: 0,
      };
    },
  );

  const now = Date.now();
  const totalScoreChanged = hasAnyTotalScoreChange(prevSnapshot?.total.rows, totalRes.value.rows);

  // 从 prevSnapshot 与进程内存 lastGood 构造上一版有效单题榜映射（仅接受非空 rows）
  const prevBySlug = new Map<string, ProblemBoard>();
  for (const pb of prevSnapshot?.problems ?? []) {
    if (pb.rows.length > 0) prevBySlug.set(pb.meta.slug, pb);
  }

  interface Candidate {
    index: number;
    meta: ProblemMeta;
    prevPb: ProblemBoard | null;
    state: ProblemPollState;
    statSig: string;
    metaRev: string;
    priority: number; // 0=missing/full, 1=dirty, 2=hot-recheck, 3=stale, 4=clean
    statsChanged: boolean;
    metaRevChanged: boolean;
    subDelta: number;
    lastFetchedAt: number;
  }

  const candidates: Candidate[] = probMetas.map((meta, index) => {
    const prevPb = prevBySlug.get(meta.slug) ?? null;
    const statSig = problemStatSignature(meta);
    const metaRev = metaRevById.get(meta.id) ?? '';

    let state = pollStates.get(meta.id);
    if (!state) {
      state = {
        hotUntil: 0,
        needsTrailingRecheck: false,
        lastFetchedAt: prevPb?.fetchedAt ?? 0,
        lastStatSig: prevPb ? problemStatSignature(prevPb.meta) : '',
        lastMetaRev: metaRev,
        failStreak: 0,
      };
      pollStates.set(meta.id, state);
    } else if (prevPb && state.lastFetchedAt === 0 && prevPb.fetchedAt > 0) {
      state.lastFetchedAt = prevPb.fetchedAt;
      if (!state.lastStatSig) state.lastStatSig = problemStatSignature(prevPb.meta);
    }

    const isMissing = !prevPb || prevPb.rows.length === 0;
    const baselineSig = state.lastStatSig || (prevPb ? problemStatSignature(prevPb.meta) : '');
    const statsChanged = probStatsOk && !isMissing && baselineSig !== '' && statSig !== baselineSig;
    const metaRevChanged = !isMissing && state.lastMetaRev !== '' && metaRev !== '' && metaRev !== state.lastMetaRev;
    const subDelta = prevPb ? Math.max(0, meta.submissionCount - prevPb.meta.submissionCount) : meta.submissionCount;

    if (statsChanged || metaRevChanged) {
      state.hotUntil = Math.max(state.hotUntil, now + hotWindowMs);
      state.needsTrailingRecheck = true;
    }

    const lastFetchedAt = Math.max(state.lastFetchedAt, prevPb?.fetchedAt ?? 0);
    let priority = 4;
    if (full || isMissing) {
      priority = 0;
    } else if (statsChanged || metaRevChanged) {
      priority = 1;
    } else if (state.needsTrailingRecheck && now <= state.hotUntil && now - lastFetchedAt >= HOT_RECHECK_MIN_GAP_MS) {
      priority = 2;
    } else if (prevPb.stale || Boolean(prevPb.error)) {
      priority = 3;
    }

    return {
      index,
      meta,
      prevPb,
      state,
      statSig,
      metaRev,
      priority,
      statsChanged,
      metaRevChanged,
      subDelta,
      lastFetchedAt,
    };
  });

  // 决定本轮抓取哪些题：无 prevSnapshot 或 full 模式抓全量；增量模式下按优先级受预算上限约束
  const useIncremental = !full && prevSnapshot != null && prevBySlug.size > 0;
  const budget = useIncremental ? Math.max(1, maxProblemsPerRefresh ?? probMetas.length) : probMetas.length;
  const selectedIndices = new Set<number>();

  if (!useIncremental) {
    for (const c of candidates) selectedIndices.add(c.index);
  } else {
    const active = candidates
      .filter((c) => c.priority <= 3)
      .sort((a, b) => a.priority - b.priority || b.subDelta - a.subDelta || a.lastFetchedAt - b.lastFetchedAt);
    for (const c of active) {
      if (selectedIndices.size >= budget) break;
      selectedIndices.add(c.index);
    }

    // 兜底 1：总榜有队伍分数变动，但无任何脏题/热题（如静默重判或统计接口滞后），优先挑最多 2 道最久未刷的非封榜题
    const hasImmediateDirty = active.some((c) => c.priority <= 2);
    if (totalScoreChanged && !hasImmediateDirty && selectedIndices.size < budget) {
      const isLockedBatch1 = (c: Candidate) => {
        const batch = c.prevPb?.meta.batch ?? inferProblemBatch(c.meta.slug, c.prevPb?.meta.visibleTestcases.length);
        return batch === 'first' && now > BATCH1_END_MS + 3_600_000;
      };
      const sweepPool = candidates
        .filter((c) => !selectedIndices.has(c.index))
        .sort((a, b) => Number(isLockedBatch1(a)) - Number(isLockedBatch1(b)) || a.lastFetchedAt - b.lastFetchedAt);
      const maxSafety = Math.min(2, budget - selectedIndices.size);
      for (const c of sweepPool.slice(0, maxSafety)) selectedIndices.add(c.index);
    } else if (selectedIndices.size < budget) {
      // 兜底 2：低速冷题轮巡（每次最多顺带 1 道超龄冷题；第一批 12-28 封榜后自动放宽至 60 分钟）
      const overdue = candidates
        .filter((c) => {
          if (selectedIndices.has(c.index)) return false;
          const batch = c.prevPb?.meta.batch ?? inferProblemBatch(c.meta.slug, c.prevPb?.meta.visibleTestcases.length);
          const sweepMs =
            batch === 'first' && now > BATCH1_END_MS + 3_600_000
              ? Math.max(coldSweepIntervalMs, LOCKED_BATCH1_SWEEP_MS)
              : coldSweepIntervalMs;
          return now - c.lastFetchedAt >= sweepMs;
        })
        .sort((a, b) => a.lastFetchedAt - b.lastFetchedAt);
      if (overdue[0]) selectedIndices.add(overdue[0].index);
    }
  }

  // 逐题串行抓取（题内分页仍通过全局 UpstreamPacer 控制并发 ≤ 2 与最小间隔），确保单题尽快完整落袋、避免多题半途同时失败
  const problemResults = new Array<ProblemBoard>(candidates.length);
  for (const c of candidates) {
    if (!selectedIndices.has(c.index) && c.prevPb) {
      // 被预算延后的脏题保留旧计数，确保下轮（甚至 DO 重启后）依然能被识别为脏题
      const deferredDirty = c.statsChanged || c.metaRevChanged || c.priority <= 3;
      problemResults[c.index] = reuseProblemBoard(c.prevPb, c.meta, {
        stale: deferredDirty ? c.prevPb.stale : false,
        error: deferredDirty ? c.prevPb.error : null,
        preserveCounters: deferredDirty,
      });
      continue;
    }

    try {
      const res = await getProblemCached(c.meta.id, force || full || useIncremental, maxRateLimitWaitMs);
      const batch = inferProblemBatch(c.meta.slug, res.value.visibleTestcases.length);
      const scoringScope = inferScoringScope(batch, res.value.visibleTestcases.length, res.value.totalTestcases);
      if (res.stale || res.error) {
        c.state.failStreak += 1;
        if (c.prevPb && c.prevPb.rows.length > 0) {
          problemResults[c.index] = reuseProblemBoard(c.prevPb, c.meta, {
            stale: true,
            error: res.error,
            preserveCounters: true,
          });
        } else {
          problemResults[c.index] = {
            meta: {
              ...c.meta,
              batch,
              scoringScope,
              visibleTestcases: res.value.visibleTestcases,
              totalTestcases: res.value.totalTestcases,
            },
            rows: res.value.rows,
            reportedTotal: res.value.reportedTotal,
            truncated: res.value.truncated,
            error: res.error,
            stale: res.stale,
            fetchedAt: res.at,
          };
        }
      } else {
        c.state.lastFetchedAt = res.at || Date.now();
        c.state.lastStatSig = c.statSig;
        c.state.lastMetaRev = c.metaRev;
        c.state.failStreak = 0;
        if (c.priority === 2 && !c.statsChanged && !c.metaRevChanged) {
          c.state.needsTrailingRecheck = false;
        }
        problemResults[c.index] = {
          meta: {
            ...c.meta,
            batch,
            scoringScope,
            visibleTestcases: res.value.visibleTestcases,
            totalTestcases: res.value.totalTestcases,
          },
          rows: res.value.rows,
          reportedTotal: res.value.reportedTotal,
          truncated: res.value.truncated,
          error: null,
          stale: false,
          fetchedAt: res.at,
        };
      }
    } catch (err) {
      c.state.failStreak += 1;
      const errText = errMsg(err);
      if (c.prevPb && c.prevPb.rows.length > 0) {
        // 持久化级兜底：保留上一版完好单题榜与旧计数，绝不覆写为空榜 0 行
        problemResults[c.index] = reuseProblemBoard(c.prevPb, c.meta, {
          stale: true,
          error: errText,
          preserveCounters: true,
        });
      } else {
        const batch = inferProblemBatch(c.meta.slug, c.meta.visibleTestcases.length);
        problemResults[c.index] = {
          meta: {
            ...c.meta,
            batch,
            scoringScope: inferScoringScope(batch, c.meta.visibleTestcases.length, c.meta.totalTestcases),
          },
          rows: [],
          reportedTotal: 0,
          truncated: false,
          error: errText,
          stale: false,
          fetchedAt: 0,
        };
      }
    }
  }

  const enrichedTotalRows = enrichTotalWithProblems(totalRes.value.rows, problemResults);

  const totalBoard: TotalBoard = {
    rows: enrichedTotalRows,
    reportedTotal: totalRes.value.reportedTotal,
    error: totalRes.error,
    stale: totalRes.stale,
    fetchedAt: totalRes.at,
  };

  return {
    contest,
    generatedAt: new Date().toISOString(),
    total: totalBoard,
    problems: problemResults,
  };
}

/**
 * 面向主快照 / WebSocket 广播的瘦身裁剪：
 * 当某道题的公开用例数超过 inlineMaxCases（如第二批扩至 20..50 个公开测试点）时，
 * 预计算每行的聚合摘要与紧凑热力串（RowCaseSummary）及各用例 tbest 持有者（caseLeaders），
 * 然后裁剪掉体积庞大的逐行 testcases 明细（改为进入该题时按需查 /api/board/:slug），
 * 确保 Cloudflare DO KV 与 WS 单帧体积始终远低于上限。
 */
export function compactSnapshotForWire(snap: Snapshot, inlineMaxCases = INLINE_MAX_VISIBLE_CASES): Snapshot {
  const needsCompact = snap.problems.some((pb) => pb.meta.visibleTestcases.length > inlineMaxCases && !pb.casesDeferred);
  if (!needsCompact) return snap;

  return {
    ...snap,
    problems: snap.problems.map((pb) => {
      if (pb.meta.visibleTestcases.length <= inlineMaxCases || pb.casesDeferred) return pb;
      const scope = problemScoringScope(pb.meta);
      const leaders = visibleCaseLeaders(pb);
      return {
        ...pb,
        casesDeferred: true,
        meta: {
          ...pb.meta,
          caseLeaders: leaders,
        },
        rows: pb.rows.map((r) => ({
          ...r,
          summary: r.summary ?? summarizeProblemRow(r, pb.meta.totalTestcases, scope),
          testcases: [],
        })),
      };
    }),
  };
}

/** 单榜读取（用于 /api/board/:id 与 CSV 导出） */
export async function getSingleBoard(
  boardId: string,
  { force = false } = {},
): Promise<{ kind: 'total'; contest: ContestMeta; total: TotalBoard; problems: ProblemBoard[] } | { kind: 'problem'; contest: ContestMeta; problem: ProblemBoard } | null> {
  const clean = boardId.trim().toLowerCase();
  const snap = await getSnapshot({ force });
  if (clean === 'total') {
    return { kind: 'total', contest: snap.contest, total: snap.total, problems: snap.problems };
  }
  const hit = snap.problems.find((p) => p.meta.slug === clean || p.meta.id.toLowerCase() === clean);
  if (!hit) return null;
  return { kind: 'problem', contest: snap.contest, problem: hit };
}
