// 公开只读 MCP 工具：9 个有界、免认证的查榜、行为追踪与分析工具。
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import { cadenceFromHistoryPoints, fmtHourRange } from '../shared/cadence.ts';
import {
  caseLeaderTally,
  compareTeams,
  computeCutoffs,
  diagnoseTeam,
  nearSweepTeams,
  nextTierForRow,
  operatorBattles,
  problemBatchOf,
  problemScoringScope,
  recentActivity,
  searchProblemRows,
  searchTotalRows,
  visibleCaseLeaders,
  visibleEfficiencyOf,
} from '../shared/insights.ts';
import { BATCH2_TESTCASE_RELEASES, batchScheduleProgress, dailyTeamQuotaForTime } from '../shared/schedule.ts';
import type { ChangesPayload, HistoryPayload, PenaltiesPayload, ProblemBoard, Snapshot, TeamHistoryPayload } from '../shared/types.ts';
import { getSnapshot } from './upstream.ts';

export interface McpDataSource {
  getSnapshot(): Promise<Snapshot>;
  getProblemBoard?(slug: string): Promise<ProblemBoard | null>;
  getHistory?(): Promise<HistoryPayload>;
  getTeamHistory?(teamKey: string, opts?: { slug?: string; limit?: number }): Promise<TeamHistoryPayload>;
  getRecentChanges?(opts?: {
    slug?: string;
    teamKey?: string;
    signal?: string;
    limit?: number;
    sinceMs?: number;
  }): Promise<ChangesPayload>;
  getPenalties?(opts?: { limit?: number; eventLimit?: number }): Promise<PenaltiesPayload>;
  now?(): number;
}

export const defaultMcpDataSource: McpDataSource = {
  getSnapshot: () => getSnapshot(),
  now: () => Date.now(),
};

const STALE_MS = 180_000;
const boardIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(60)
  .describe('榜单 ID：total 表示赛事总榜，或传算子题 slug（先调用 ict_list_boards 发现，如 concatd、layernormv3）');
const teamIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .describe('队伍标识：teamId、teamObjectId、数字 displayId 或精确队名');
const outputSchema = z.object({ ok: z.boolean(), status: z.string() }).passthrough();
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

type Payload = Record<string, unknown> & { ok: boolean; status: string };

const safeIso = (at: number | null | undefined): string | null =>
  at != null && Number.isFinite(at) && at > 0 && Math.abs(at) < 8.64e15 ? new Date(at).toISOString() : null;

function buildMeta(fetchedAt: number | null | undefined, stale: boolean, error: string | null, now: number, generatedAt?: string) {
  const iso = safeIso(fetchedAt);
  const ageSeconds = iso ? Math.max(0, Math.round((now - fetchedAt!) / 1000)) : null;
  const warnings: string[] = [];
  if (stale || error) warnings.push('上游抓取异常，当前返回最近一次成功缓存。');
  if (!iso) warnings.push('榜单缓存时间未知。');
  if (ageSeconds != null && ageSeconds > STALE_MS / 1000) warnings.push(`缓存已超过 ${STALE_MS / 1000} 秒。`);
  return {
    fetchedAt: iso,
    ...(generatedAt ? { generatedAt } : {}),
    stale: stale || Boolean(error) || !iso || (ageSeconds != null && ageSeconds > STALE_MS / 1000),
    ageSeconds,
    staleAfterSeconds: STALE_MS / 1000,
    warnings,
  };
}

function reply(payload: Payload): CallToolResult {
  return {
    structuredContent: payload,
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    ...(!payload.ok ? { isError: true } : {}),
  };
}

async function safely(action: () => Promise<Payload>, now: () => number): Promise<CallToolResult> {
  try {
    return reply({ ...(await action()), checkedAt: safeIso(now()) });
  } catch {
    return reply({ ok: false, status: 'upstream_error', checkedAt: safeIso(now()), message: '公开榜单数据暂不可用' });
  }
}

function findTeamKey(snap: Snapshot, raw: string): string | null {
  const needle = raw.trim();
  const lower = needle.toLowerCase();
  const exact = snap.total.rows.find(
    (r) =>
      r.teamKey === needle ||
      r.teamId === needle ||
      r.teamObjectId === needle ||
      (r.displayId != null && String(r.displayId) === needle) ||
      r.name.toLowerCase() === lower,
  );
  if (exact) return exact.teamKey;
  for (const pb of snap.problems) {
    const row = pb.rows.find(
      (r) =>
        r.teamKey === needle ||
        r.teamId === needle ||
        r.teamObjectId === needle ||
        (r.displayId != null && String(r.displayId) === needle) ||
        r.name.toLowerCase() === lower,
    );
    if (row) return row.teamKey;
  }
  return null;
}

export function registerIctBoardTools(server: McpServer, source: McpDataSource = defaultMcpDataSource): void {
  const now = () => source.now?.() ?? Date.now();
  const run = (action: () => Promise<Payload>) => safely(action, now);

  server.registerTool(
    'ict_list_boards',
    {
      title: '发现 ICT 算子赛榜单',
      description: '列出赛事元信息、当前批次与放点进度、总榜及全部算子题的 boardId（slug）、所属批次（first/second）、判分口径（all_50/visible_only）、难度权重（×1/×2/×3）、榜首奖励（+10×难度）、当前榜首与数据时效。',
      inputSchema: z.object({}).strict(),
      outputSchema,
      annotations,
    },
    () =>
      run(async () => {
        const snap = await source.getSnapshot();
        const at = now();
        const prog = batchScheduleProgress(snap.contest.startTime, snap.contest.endTime, at);
        const boards = [
          {
            boardId: 'total',
            kind: 'total',
            title: `${snap.contest.title} · 总榜`,
            scoringFormula: 'Σ(difficulty × score) + Σ_{rank=1}(difficulty × 10)',
            rankedTeams: snap.total.rows.length,
            reportedTotal: snap.total.reportedTotal,
            leader: snap.total.rows[0] ? { name: snap.total.rows[0].name, score: snap.total.rows[0].score, leaderCount: snap.total.rows[0].leaderCount } : null,
            meta: buildMeta(snap.total.fetchedAt, snap.total.stale, snap.total.error, at, snap.generatedAt),
          },
          ...snap.problems.map((pb) => ({
            boardId: pb.meta.slug,
            problemId: pb.meta.id,
            kind: 'problem',
            title: pb.meta.title,
            batch: problemBatchOf(pb.meta),
            scoringScope: problemScoringScope(pb.meta),
            visibleTestcaseCount: pb.meta.visibleTestcases.length,
            totalTestcases: pb.meta.totalTestcases,
            difficulty: pb.meta.difficulty,
            crownBonus: pb.meta.difficulty * 10,
            rankedTeams: pb.rows.length,
            reportedTotal: pb.reportedTotal,
            truncated: pb.truncated,
            passCount: pb.meta.passCount,
            attemptCount: pb.meta.attemptCount,
            submissionCount: pb.meta.submissionCount,
            leader: pb.rows[0] ? { name: pb.rows[0].name, score: pb.rows[0].score, submittedAt: pb.rows[0].submittedAt } : null,
            meta: buildMeta(pb.fetchedAt, pb.stale, pb.error, at, snap.generatedAt),
          })),
        ];
        return {
          ok: true,
          status: snap.problems.some((p) => p.error) || snap.total.error ? 'partial' : 'ok',
          contest: snap.contest,
          schedule: {
            phase: prog.phase,
            phaseLabel: prog.phaseLabel,
            milestoneLabel: prog.milestoneLabel,
            milestoneDate: prog.milestoneDate,
            milestoneRemainLabel: prog.milestoneRemainLabel,
            dailyLimitLabel: prog.dailyLimitLabel,
            dailyTeamQuota: prog.dailyTeamQuota,
            currentBatch2Wave: prog.currentBatch2Wave,
            nextBatch2Wave: prog.nextBatch2Wave,
            batch2Releases: BATCH2_TESTCASE_RELEASES.map((w) => ({
              wave: w.wave,
              at: w.dateLabel,
              cumulative: w.cumulative,
              ...(w.note ? { note: w.note } : {}),
            })),
          },
          boards,
          readOnly: true,
          authentication: 'none',
        };
      }),
  );

  server.registerTool(
    'ict_query_leaderboard',
    {
      title: '筛选分页查询榜单',
      description: '查询总榜（boardId="total"）或任意单题算子榜（如 concatd），支持队名/提交者/ID 关键词筛选与分页（limit 1..100）。',
      inputSchema: z
        .object({
          boardId: boardIdSchema,
          query: z.string().trim().max(120).optional().describe('关键词，空格分词且须全部命中'),
          onlyFullPass: z.boolean().optional().describe('仅总榜生效：只看全通队伍'),
          onlyLeaders: z.boolean().optional().describe('仅总榜生效：只看至少手握 1 题榜首的队伍'),
          offset: z.number().int().min(0).max(100_000).default(0),
          limit: z.number().int().min(1).max(100).default(20),
        })
        .strict(),
      outputSchema,
      annotations,
    },
    (args) =>
      run(async () => {
        const snap = await source.getSnapshot();
        const at = now();
        const id = args.boardId.toLowerCase();
        if (id === 'total') {
          let rows = searchTotalRows(snap.total.rows, args.query);
          if (args.onlyFullPass) rows = rows.filter((r) => r.passCount >= snap.problems.length);
          if (args.onlyLeaders) rows = rows.filter((r) => r.leaderCount > 0);
          const page = rows.slice(args.offset, args.offset + args.limit);
          return {
            ok: true,
            status: page.length ? 'ok' : 'empty',
            boardId: 'total',
            meta: buildMeta(snap.total.fetchedAt, snap.total.stale, snap.total.error, at, snap.generatedAt),
            total: rows.length,
            offset: args.offset,
            limit: args.limit,
            hasMore: args.offset + page.length < rows.length,
            rows: page.map((r) => ({
              rank: r.rank,
              teamKey: r.teamKey,
              displayId: r.displayId,
              name: r.name,
              score: r.score,
              weightedScore: r.weightedScore,
              leaderBonus: r.leaderBonus,
              leaderCount: r.leaderCount,
              passCount: r.passCount,
              attemptCount: r.attemptCount,
              submissionCount: r.submissionCount,
              ...(r.todaySubs != null ? { todaySubs: r.todaySubs } : {}),
              latestSubmitAt: r.latestSubmitAt,
            })),
          };
        }

        const pb = snap.problems.find((p) => p.meta.slug === id || p.meta.id.toLowerCase() === id);
        if (!pb) return { ok: false, status: 'not_found', boardId: args.boardId, message: '未找到该算子题，请先调用 ict_list_boards' };
        const scope = problemScoringScope(pb.meta);
        const rows = searchProblemRows(pb.rows, args.query);
        const page = rows.slice(args.offset, args.offset + args.limit);
        const multiCase = pb.meta.visibleTestcases.length > 10;
        return {
          ok: true,
          status: page.length ? 'ok' : 'empty',
          boardId: pb.meta.slug,
          problem: {
            title: pb.meta.title,
            batch: problemBatchOf(pb.meta),
            scoringScope: scope,
            difficulty: pb.meta.difficulty,
            crownBonus: pb.meta.difficulty * 10,
            visibleTestcaseCount: pb.meta.visibleTestcases.length,
            totalTestcases: pb.meta.totalTestcases,
            ...(multiCase ? {} : { visibleTestcases: pb.meta.visibleTestcases }),
          },
          meta: buildMeta(pb.fetchedAt, pb.stale, pb.error, at, snap.generatedAt),
          total: rows.length,
          offset: args.offset,
          limit: args.limit,
          hasMore: args.offset + page.length < rows.length,
          rows: page.map((r) => {
            const eff = visibleEfficiencyOf(r, pb.meta.totalTestcases, scope);
            return {
              rank: r.rank,
              teamKey: r.teamKey,
              displayId: r.displayId,
              name: r.name,
              submitter: r.submitter,
              score: r.score,
              visibleEffPct: eff.visibleEffPct,
              estHid: eff.estHid,
              hiddenDelta: eff.hiddenDelta,
              avgRatio: eff.avgRatio,
              nearBestCount: eff.nearBestCount,
              worstCaseIndex: eff.worstCaseIndex,
              worstRatio: eff.worstRatio,
              ...(eff.batchEffs ? { batchEffs: eff.batchEffs } : {}),
              submittedAt: r.submittedAt,
              ...(multiCase ? {} : { testcases: r.testcases }),
            };
          }),
        };
      }),
  );

  server.registerTool(
    'ict_get_team',
    {
      title: '队伍全题画像与提分诊断',
      description: '按 teamId / displayId / 精确队名查询一支队伍在总榜和全部算子题上的详细得分、榜首奖励、今日提交消耗与逐题提分空间（含反超榜首可获总分增量）。',
      inputSchema: z.object({ team: teamIdSchema }).strict(),
      outputSchema,
      annotations,
    },
    ({ team }) =>
      run(async () => {
        const snap = await source.getSnapshot();
        const at = now();
        const key = findTeamKey(snap, team);
        if (!key) return { ok: false, status: 'not_found', team, message: '当前公开榜单中未找到该队伍' };
        const diag = diagnoseTeam(snap, key);
        const topOpportunities = [...diag.items]
          .filter((x) => !x.isLeader && x.maxTotalGain > 0)
          .sort((a, b) => b.maxTotalGain - a.maxTotalGain)
          .slice(0, 3);
        return {
          ok: true,
          status: 'ok',
          meta: buildMeta(snap.total.fetchedAt, snap.total.stale, snap.total.error, at, snap.generatedAt),
          total: diag.total,
          syncDelta: diag.syncDelta,
          nextTier: diag.nextTier,
          problems: diag.items,
          topOpportunities,
        };
      }),
  );

  server.registerTool(
    'ict_analyze_cutoff',
    {
      title: '分析分数线与冲刺形势',
      description: '计算总榜或单题榜的指定名次分数线（默认第 10 / 50 / 100 名），可选指定队伍计算差距；总榜附带全通人数与差 1–2 题冲刺队伍数量。',
      inputSchema: z
        .object({
          boardId: boardIdSchema.default('total'),
          rank: z.number().int().min(1).max(10_000).default(50),
          team: teamIdSchema.optional(),
        })
        .strict(),
      outputSchema,
      annotations,
    },
    (args) =>
      run(async () => {
        const snap = await source.getSnapshot();
        const at = now();
        const id = args.boardId.toLowerCase();
        const teamKey = args.team ? findTeamKey(snap, args.team) : null;

        if (id === 'total') {
          const cutoffs = computeCutoffs(snap.total.rows, [1, 3, 10, 20, 50, 100, args.rank]);
          const targetCut = cutoffs.find((c) => c.rank === args.rank) ?? null;
          const targetTeam = teamKey ? snap.total.rows.find((r) => r.teamKey === teamKey) ?? null : null;
          const fullPassCount = snap.total.rows.filter((r) => r.passCount >= snap.problems.length).length;
          return {
            ok: true,
            status: 'ok',
            boardId: 'total',
            meta: buildMeta(snap.total.fetchedAt, snap.total.stale, snap.total.error, at, snap.generatedAt),
            targetRank: args.rank,
            cutoffScore: targetCut?.score ?? null,
            cutoffs,
            fullPassCount,
            nearSweepCount: nearSweepTeams(snap, snap.problems.length - 2).length,
            team: targetTeam ? { name: targetTeam.name, rank: targetTeam.rank, score: targetTeam.score, passCount: targetTeam.passCount } : null,
            gapToCutoff:
              targetCut?.score != null && targetTeam != null
                ? Math.max(0, Math.round((targetCut.score - targetTeam.score) * 100) / 100)
                : null,
            nextTier: targetTeam ? nextTierForRow(targetTeam, snap.total.rows) : null,
          };
        }

        const pb = snap.problems.find((p) => p.meta.slug === id || p.meta.id.toLowerCase() === id);
        if (!pb) return { ok: false, status: 'not_found', boardId: args.boardId, message: '未找到该算子题' };
        const cutoffs = computeCutoffs(pb.rows, [1, 3, 10, 20, 50, 100, args.rank]);
        const targetCut = cutoffs.find((c) => c.rank === args.rank) ?? null;
        const targetTeam = teamKey ? pb.rows.find((r) => r.teamKey === teamKey) ?? null : null;
        return {
          ok: true,
          status: 'ok',
          boardId: pb.meta.slug,
          title: pb.meta.title,
          difficulty: pb.meta.difficulty,
          meta: buildMeta(pb.fetchedAt, pb.stale, pb.error, at, snap.generatedAt),
          targetRank: args.rank,
          cutoffScore: targetCut?.score ?? null,
          cutoffs,
          team: targetTeam ? { name: targetTeam.name, rank: targetTeam.rank, score: targetTeam.score } : null,
          gapToCutoff:
            targetCut?.score != null && targetTeam != null
              ? Math.max(0, Math.round((targetCut.score - targetTeam.score) * 100) / 100)
              : null,
        };
      }),
  );

  server.registerTool(
    'ict_analyze_problem',
    {
      title: '算子榜首战局与公开用例 tbest 分析',
      description: '分析全部算子的榜首归属、冠亚军分差、离群 tbest 与通过率；传入特定 boardId 时返回该题公开用例 tbest 持有者与前 10 名表现（第二批多用例题支持传 caseBatch=1..5 按每 10 个用例分批查看，避免上下文膨胀）。',
      inputSchema: z
        .object({
          boardId: z.string().trim().max(60).optional().describe('可选算子 slug；省略时返回全部算子战局总览'),
          caseBatch: z
            .number()
            .int()
            .min(1)
            .max(5)
            .optional()
            .describe('多用例题（>10 公开用例）可选分批号 1..5（分别对应 C1–10、C11–20…C41–50）'),
        })
        .strict(),
      outputSchema,
      annotations,
    },
    ({ boardId, caseBatch }) =>
      run(async () => {
        const snap = await source.getSnapshot();
        const at = now();
        if (!boardId) {
          const battles = operatorBattles(snap.problems).map((b) => ({
            slug: b.slug,
            title: b.title,
            batch: b.batch,
            scoringScope: b.scoringScope,
            visibleCount: b.visibleCount,
            totalTestcases: b.totalTestcases,
            difficulty: b.difficulty,
            crownBonus: b.crownBonus,
            rankedCount: b.rankedCount,
            passRate: Math.round(b.passRate * 1000) / 10,
            submissionCount: b.submissionCount,
            leader: b.leader ? { name: b.leader.name, score: b.leader.score } : null,
            runnerUp: b.runnerUp ? { name: b.runnerUp.name, score: b.runnerUp.score } : null,
            leadMargin: b.leadMargin,
            headroomTo100: b.headroomTo100,
            top10Cutoff: b.top10Cutoff,
            medianScore: b.medianScore,
            ...(b.maxOutlierRatio != null && b.maxOutlierRatio >= 3
              ? { maxOutlierRatio: b.maxOutlierRatio, outlierCaseIndex: b.outlierCaseIndex }
              : {}),
          }));
          return {
            ok: true,
            status: 'ok',
            meta: buildMeta(snap.total.fetchedAt, snap.total.stale, snap.total.error, at, snap.generatedAt),
            battles,
          };
        }
        const id = boardId.toLowerCase();
        let pb = snap.problems.find((p) => p.meta.slug === id || p.meta.id.toLowerCase() === id);
        if (!pb) return { ok: false, status: 'not_found', boardId, message: '未找到该算子题' };
        if (pb.casesDeferred && source.getProblemBoard) {
          pb = (await source.getProblemBoard(pb.meta.slug).catch(() => null)) ?? pb;
        }
        const scope = problemScoringScope(pb.meta);
        const allLeaders = visibleCaseLeaders(pb);
        const visCount = pb.meta.visibleTestcases.length;
        const multiCase = visCount > 10;
        const startIdx = caseBatch != null ? (caseBatch - 1) * 10 : 0;
        const endIdx = caseBatch != null ? Math.min(visCount, startIdx + 10) : multiCase ? Math.min(visCount, 10) : visCount;
        const slicedLeaders = allLeaders.slice(startIdx, endIdx);
        const outlierCases = allLeaders
          .filter((cl) => cl.outlierRatio != null && cl.outlierRatio >= 3)
          .map((cl) => ({
            index: cl.index,
            fastestTime: cl.fastestTime,
            secondFastestTime: cl.secondFastestTime,
            outlierRatio: cl.outlierRatio,
            holder: cl.holders[0]?.name ?? null,
          }));
        const { caseLeaders: _drop, ...metaClean } = pb.meta;
        return {
          ok: true,
          status: 'ok',
          meta: buildMeta(pb.fetchedAt, pb.stale, pb.error, at, snap.generatedAt),
          problem: {
            ...metaClean,
            batch: problemBatchOf(pb.meta),
            scoringScope: scope,
            visibleTestcases: multiCase ? pb.meta.visibleTestcases.slice(startIdx, endIdx) : pb.meta.visibleTestcases,
          },
          ...(multiCase
            ? {
                caseBatchApplied: caseBatch ?? 1,
                totalCaseBatches: Math.ceil(visCount / 10),
                caseLeaderTally: caseLeaderTally(allLeaders).slice(0, 10),
              }
            : {}),
          outlierCases,
          visibleCaseLeaders: slicedLeaders,
          top10: pb.rows.slice(0, 10).map((r) => {
            const eff = visibleEfficiencyOf(r, pb.meta.totalTestcases, scope);
            return {
              ...r,
              testcases: multiCase ? r.testcases.slice(startIdx, endIdx) : r.testcases,
              ...eff,
            };
          }),
        };
      }),
  );

  server.registerTool(
    'ict_compare_teams',
    {
      title: '两支队伍全题横向 PK 对比',
      description: '输入两支队伍的 teamId / displayId / 精确队名，对比双方总分、基础加权分、榜首奖励以及每道算子题的分差与公开用例表现。',
      inputSchema: z
        .object({
          teamA: teamIdSchema.describe('队伍 A（基准队伍）'),
          teamB: teamIdSchema.describe('队伍 B（对比对手）'),
        })
        .strict(),
      outputSchema,
      annotations,
    },
    ({ teamA, teamB }) =>
      run(async () => {
        const snap = await source.getSnapshot();
        const at = now();
        const keyA = findTeamKey(snap, teamA);
        const keyB = findTeamKey(snap, teamB);
        if (!keyA) return { ok: false, status: 'not_found', team: teamA, message: `未找到队伍 ${teamA}` };
        if (!keyB) return { ok: false, status: 'not_found', team: teamB, message: `未找到队伍 ${teamB}` };
        const cmp = compareTeams(snap, keyA, keyB);
        if (!cmp) return { ok: false, status: 'not_found', message: '总榜中缺少指定队伍' };
        const trailingForA = [...cmp.items]
          .filter((x) => x.netDiff < 0)
          .sort((a, b) => a.netDiff - b.netDiff)
          .slice(0, 3);
        const leadingForA = [...cmp.items]
          .filter((x) => x.netDiff > 0)
          .sort((a, b) => b.netDiff - a.netDiff)
          .slice(0, 3);
        return {
          ok: true,
          status: 'ok',
          meta: buildMeta(snap.total.fetchedAt, snap.total.stale, snap.total.error, at, snap.generatedAt),
          summary: {
            teamA: { name: cmp.teamA.name, rank: cmp.teamA.rank, score: cmp.teamA.score, weightedScore: cmp.teamA.weightedScore, leaderBonus: cmp.teamA.leaderBonus, passCount: cmp.teamA.passCount },
            teamB: { name: cmp.teamB.name, rank: cmp.teamB.rank, score: cmp.teamB.score, weightedScore: cmp.teamB.weightedScore, leaderBonus: cmp.teamB.leaderBonus, passCount: cmp.teamB.passCount },
            totalDiff: cmp.totalDiff,
            weightedDiff: cmp.weightedDiff,
            bonusDiff: cmp.bonusDiff,
            ...(cmp.batchDiffs ? { batchDiffs: cmp.batchDiffs } : {}),
            winsA: cmp.winsA,
            winsB: cmp.winsB,
            ties: cmp.ties,
          },
          trailingForA,
          leadingForA,
          problems: cmp.items.map(({ visibleTestcases: _vt, testcasesA, testcasesB, ...rest }) => ({
            ...rest,
            avgRatioA: testcasesA.filter((t) => !t.status && t.ratio != null).reduce((s, t, _, a) => s + t.ratio! / a.length, 0) || null,
            avgRatioB: testcasesB.filter((t) => !t.status && t.ratio != null).reduce((s, t, _, a) => s + t.ratio! / a.length, 0) || null,
          })),
        };
      }),
  );

  server.registerTool(
    'ict_recent_activity',
    {
      title: '查询近期刷分动态、藏分回撤与 Probe 探测信号',
      description: '查询指定小时数内各题有效成绩刷新与 150s 全量行为追踪记录（支持按算子、队伍与行为信号 sandbag/probe/restore/hidden_gain/visible_spike/crown/pb 筛选），并附带疑似藏分/异常回撤告警列表。',
      inputSchema: z
        .object({
          hours: z.number().min(0.5).max(168).default(24).describe('时间窗口（小时，0.5..168，默认 24）'),
          boardId: z.string().trim().max(60).optional().describe('可选算子 slug 过滤'),
          team: teamIdSchema.optional().describe('可选队伍过滤'),
          signal: z
            .enum(['crown', 'revoked', 'sandbag', 'probe', 'restore', 'hidden_gain', 'visible_spike', 'case_drop', 'case_adapt', 'pb', 'new', 'submit'])
            .optional()
            .describe('可选行为意图信号过滤，例如 sandbag（藏分回撤）、revoked（撤分回滚）、probe（探测）或 case_drop/case_adapt（二批放点承压/适配）'),
          limit: z.number().int().min(1).max(100).default(30),
        })
        .strict(),
      outputSchema,
      annotations,
    },
    (args) =>
      run(async () => {
        const snap = await source.getSnapshot();
        const at = now();
        const windowMs = args.hours * 3600_000;
        const slugFilter = args.boardId ? args.boardId.toLowerCase() : '';
        if (slugFilter && !snap.problems.some((p) => p.meta.slug === slugFilter)) {
          return { ok: false, status: 'not_found', boardId: args.boardId, message: '未找到该算子题' };
        }
        const teamKey = args.team ? findTeamKey(snap, args.team) : null;
        if (args.team && !teamKey) {
          return { ok: false, status: 'not_found', team: args.team, message: '未找到该队伍' };
        }
        let items = recentActivity(snap, windowMs, slugFilter, at, false);
        if (teamKey) items = items.filter((x) => x.teamKey === teamKey);

        const cutoffMs = at - windowMs;
        const hist = source.getHistory ? await source.getHistory().catch(() => null) : null;
        let events = (hist?.events ?? []).filter((e) => e.detectedAt >= cutoffMs);
        if (slugFilter) events = events.filter((e) => e.boardId === slugFilter);
        if (teamKey) events = events.filter((e) => e.teamKey === teamKey);

        const ledgerRes = source.getRecentChanges
          ? await source
              .getRecentChanges({
                slug: slugFilter,
                teamKey: teamKey ?? '',
                signal: args.signal ?? '',
                limit: args.limit,
                sinceMs: cutoffMs,
              })
              .catch(() => null)
          : null;

        const cadence =
          hist?.cadence ?? (hist?.points.length ? cadenceFromHistoryPoints(hist.points, snap, at) : null);

        return {
          ok: true,
          status: items.length || events.length || (ledgerRes?.changes.length ?? 0) ? 'ok' : 'empty',
          hours: args.hours,
          meta: buildMeta(snap.total.fetchedAt, snap.total.stale, snap.total.error, at, snap.generatedAt),
          pollIntervalSec: ledgerRes?.pollIntervalSec ?? 150,
          trackedSince: safeIso(ledgerRes?.trackedSince),
          submissionCadence: cadence
            ? {
                currentRatePerMin: cadence.currentRatePerMin,
                currentTier: cadence.currentTier,
                rate1hPerMin: cadence.rate1hPerMin,
                subs1h: cadence.subs1h,
                subs24h: cadence.subs24h,
                vsBaselinePct: cadence.vsBaselinePct,
                quietWindow: cadence.quietWindow
                  ? { ...cadence.quietWindow, label: fmtHourRange(cadence.quietWindow.startHour, cadence.quietWindow.endHour) }
                  : null,
                peakWindow: cadence.peakWindow
                  ? { ...cadence.peakWindow, label: fmtHourRange(cadence.peakWindow.startHour, cadence.peakWindow.endHour) }
                  : null,
                peakToTroughRatio: cadence.peakToTroughRatio,
                nextQuietInMin: cadence.nextQuietInMin,
                spanHours: cadence.spanHours,
              }
            : null,
          totalSubmissions: items.length,
          submissions: items.slice(0, args.limit),
          trackedChanges: ledgerRes?.changes ?? [],
          sandbagAlerts: (ledgerRes?.sandbagAlerts ?? []).slice(0, 30),
          persistedEvents: events.slice(0, 30),
        };
      }),
  );

  server.registerTool(
    'ict_team_history',
    {
      title: '查询单支队伍的逐题变动历史、历史峰值与行为意图',
      description: '查询指定队伍被服务端（每 150 秒全量巡检）记录的每道算子历次提交、分数与 est_hid 变动、异常状态切换（RE/TLE/WA/CE）、历史最高峰值（识别藏后手）及总分排名轨迹。',
      inputSchema: z
        .object({
          team: teamIdSchema,
          boardId: z.string().trim().max(60).optional().describe('可选算子 slug，仅看该题变动'),
          limit: z.number().int().min(1).max(100).default(40),
        })
        .strict(),
      outputSchema,
      annotations,
    },
    (args) =>
      run(async () => {
        const snap = await source.getSnapshot();
        const at = now();
        let teamKey = findTeamKey(snap, args.team);
        if (!teamKey && source.getPenalties) {
          const pen = await source.getPenalties({ limit: 500, eventLimit: 1 }).catch(() => null);
          const needle = args.team.trim();
          const lower = needle.toLowerCase();
          const hit = pen?.teams.find(
            (t) =>
              t.teamKey === needle ||
              (t.displayId != null && String(t.displayId) === needle) ||
              t.teamName.toLowerCase() === lower,
          );
          if (hit) teamKey = hit.teamKey;
        }
        if (!teamKey) return { ok: false, status: 'not_found', team: args.team, message: '未找到该队伍' };
        const slugFilter = args.boardId ? args.boardId.toLowerCase() : '';
        if (slugFilter && !snap.problems.some((p) => p.meta.slug === slugFilter)) {
          return { ok: false, status: 'not_found', boardId: args.boardId, message: '未找到该算子题' };
        }
        const total = snap.total.rows.find((r) => r.teamKey === teamKey) ?? null;
        const hist = source.getTeamHistory
          ? await source.getTeamHistory(teamKey, { slug: slugFilter, limit: args.limit })
          : {
              ok: true as const,
              teamKey,
              pollIntervalSec: 150,
              trackedSince: null,
              peaks: [],
              totalChanges: [],
              problemChanges: [],
            };
        const peakWeighted = hist.peaks.reduce((s, p) => s + p.peakScore * p.difficulty, 0);
        return {
          ok: true,
          status: 'ok',
          meta: buildMeta(snap.total.fetchedAt, snap.total.stale, snap.total.error, at, snap.generatedAt),
          team: total
            ? {
                teamKey: total.teamKey,
                name: total.name,
                rank: total.rank,
                score: total.score,
                passCount: total.passCount,
                submissionCount: total.submissionCount,
                todaySubs: hist.todaySubs ?? total.todaySubs ?? null,
                dailyTeamQuota: hist.dailyTeamQuota ?? dailyTeamQuotaForTime(at).quota,
              }
            : { teamKey, name: hist.teamName ?? null, offBoard: true },
          ...(hist.penalty ? { penalty: hist.penalty } : {}),
          pollIntervalSec: hist.pollIntervalSec,
          trackedSince: safeIso(hist.trackedSince),
          observedPeakWeightedScore: Math.round(peakWeighted * 100) / 100,
          peaks: hist.peaks,
          totalChanges: hist.totalChanges,
          problemChanges: hist.problemChanges,
        };
      }),
  );

  server.registerTool(
    'ict_list_penalties',
    {
      title: '查询成绩撤销 / 离榜观察榜',
      description: '基于 150s 全量差分观测，列出整队离榜、累计提交净回退、单题记录移除、提交时间倒流或从历史峰值账本回溯出的已离榜队伍，返回变动前总分、历史最高分与当前状态（不代表官方违规认定）。',
      inputSchema: z
        .object({
          query: z.string().trim().max(120).optional().describe('按队名或队伍 ID 关键词筛选'),
          onlyVanished: z.boolean().optional().describe('仅看当前已不在公开总榜的队伍'),
          limit: z.number().int().min(1).max(100).default(30),
        })
        .strict(),
      outputSchema,
      annotations,
    },
    (args) =>
      run(async () => {
        const snap = await source.getSnapshot();
        const at = now();
        const data = source.getPenalties
          ? await source.getPenalties({ limit: 500, eventLimit: 40 })
          : {
              ok: true as const,
              pollIntervalSec: 150,
              trackedSince: null,
              totalTeams: 0,
              vanishedCount: 0,
              rollbackCount: 0,
              summary: { medianPeakScore: null, maxPeakScore: null, medianBeforeScore: null, totalSubsDropped: 0 },
              teams: [],
              recentEvents: [],
            };
        const tokens = (args.query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
        let teams = data.teams;
        if (args.onlyVanished) teams = teams.filter((t) => !t.currentlyOnBoard);
        if (tokens.length) {
          teams = teams.filter((t) => {
            const hay = `${t.teamName} ${t.displayId ?? ''} ${t.teamKey}`.toLowerCase();
            return tokens.every((tok) => hay.includes(tok));
          });
        }
        return {
          ok: true,
          status: teams.length ? 'ok' : 'empty',
          meta: buildMeta(snap.total.fetchedAt, snap.total.stale, snap.total.error, at, snap.generatedAt),
          trackedSince: safeIso(data.trackedSince),
          totalTeams: data.totalTeams,
          vanishedCount: data.vanishedCount,
          rollbackCount: data.rollbackCount,
          matchedCount: teams.length,
          summary: data.summary,
          teams: teams.slice(0, args.limit),
          recentEvents: data.recentEvents.slice(0, 20),
        };
      }),
  );
}
