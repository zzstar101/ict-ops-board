// 纯函数分析模块：搜索、分数线、直方图、动态 tbest 效率与多用例聚合分析、榜首争夺、提分 ROI 诊断、队伍 PK、提分沙盘、实时变化检测与近期动态。
import { toMs } from './format.ts';
import { inferProblemBatch, inferScoringScope } from './schedule.ts';
import type {
  ProblemBatch,
  ProblemBoard,
  ProblemMeta,
  ProblemRow,
  RowCaseSummary,
  SandbagAlert,
  ScoringScope,
  Snapshot,
  TestcaseMetric,
  TotalRow,
  VisibleTestcase,
} from './types.ts';

export function problemBatchOf(meta: Pick<ProblemMeta, 'slug' | 'batch' | 'visibleTestcases'>): ProblemBatch {
  return meta.batch ?? inferProblemBatch(meta.slug, meta.visibleTestcases.length);
}

export function problemScoringScope(
  meta: Pick<ProblemMeta, 'slug' | 'batch' | 'scoringScope' | 'visibleTestcases' | 'totalTestcases'>,
): ScoringScope {
  if (meta.scoringScope) return meta.scoringScope;
  return inferScoringScope(problemBatchOf(meta), meta.visibleTestcases.length, meta.totalTestcases);
}

export const TIER_RANKS = [1, 3, 10, 20, 50, 100, 200, 500] as const;

/** 多关键词搜索（空格分词，AND 匹配） */
export function searchTotalRows(rows: TotalRow[], query: string | undefined): TotalRow[] {
  const tokens = (query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return rows;
  return rows.filter((r) => {
    const hay = `${r.name} ${r.displayId ?? ''} ${r.teamId}`.toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

export function searchProblemRows(rows: ProblemRow[], query: string | undefined): ProblemRow[] {
  const tokens = (query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return rows;
  return rows.filter((r) => {
    const hay = `${r.name} ${r.submitter} ${r.displayId ?? ''} ${r.teamId}`.toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

/** 判断单个公开用例是否为有效通过结果 */
export function isPassTestcase(t: TestcaseMetric | null | undefined): boolean {
  if (!t) return false;
  if (t.status && t.status !== 'Pass') return false;
  return t.time != null && Number.isFinite(t.time) && t.time > 0;
}

/** 单用例热力等级码：0=未过, 1=≤1.05×, 2=≤1.3×, 3=≤2.0×, 4=>2.0× */
export function testcaseHeatCode(t: TestcaseMetric | null | undefined): string {
  if (!isPassTestcase(t)) return '0';
  const r = t?.ratio;
  if (r == null || !Number.isFinite(r) || r <= 0) return '2';
  if (r <= 1.05) return '1';
  if (r <= 1.3) return '2';
  if (r <= 2.0) return '3';
  return '4';
}

const EMPTY_EFFICIENCY: RowCaseSummary = {
  visibleEffPct: null,
  estHid: null,
  hiddenDelta: null,
  avgRatio: null,
  passCount: 0,
  nearBestCount: 0,
  worstCaseIndex: null,
  worstRatio: null,
};

/**
 * 基于公开 V 个用例的动态 tbest 均效率：avg(100 × tbest / time) = avg(100 / ratio)，
 * 同时产出多用例摘要（通过数、近最优数、最慢短板、每 10 用例分批均分、紧凑热力串）。
 *
 * 仅在 scoringScope === 'all_50'（第一批：5 公开 + 45 隐藏全量计分）时按等权模型反推隐藏均分：
 *   est_hid = (N * score - V * visibleEff) / (N - V)
 * 第二批（scoringScope === 'visible_only'，仅对已公开点实时判分）不产出虚假 est_hid。
 * 若主快照处于多用例延迟加载模式（row.testcases 为空且携带预计算 row.summary），直接透传摘要。
 */
export function visibleEfficiencyOf(
  row: ProblemRow,
  totalTestcases = 50,
  scoringScope: ScoringScope = 'all_50',
): RowCaseSummary {
  if (row.summary && row.testcases.length === 0) {
    return scoringScope === 'visible_only' ? { ...row.summary, estHid: null } : row.summary;
  }
  if ((row.status && row.status !== 'Pass') || row.score <= 0) {
    return { ...EMPTY_EFFICIENCY };
  }
  if (!row.testcases.length) {
    return { ...EMPTY_EFFICIENCY };
  }

  let effSum = 0;
  let ratioSum = 0;
  let passCount = 0;
  let nearBestCount = 0;
  let worstCaseIndex: number | null = null;
  let worstRatio: number | null = null;
  const heatChars: string[] = [];

  for (let i = 0; i < row.testcases.length; i++) {
    const tc = row.testcases[i];
    heatChars.push(testcaseHeatCode(tc));
    if (!isPassTestcase(tc)) continue;
    const r = tc?.ratio;
    if (r == null || !Number.isFinite(r) || r <= 0) continue;
    passCount += 1;
    effSum += Math.min(100, 100 / r);
    ratioSum += r;
    if (r <= 1.05) nearBestCount += 1;
    if (worstRatio == null || r > worstRatio) {
      worstRatio = r;
      worstCaseIndex = i + 1;
    }
  }

  if (passCount === 0) {
    return { ...EMPTY_EFFICIENCY, heat: heatChars.join('') };
  }

  const eff = effSum / passCount;
  const avgRatio = ratioSum / passCount;
  const visibleEffPct = Math.round(eff * 10) / 10;
  const hiddenDelta = Math.round((row.score - visibleEffPct) * 10) / 10;

  const visibleCount = row.testcases.length;
  const hiddenCount = totalTestcases - visibleCount;
  let estHid: number | null = null;
  if (
    scoringScope === 'all_50' &&
    visibleCount > 0 &&
    hiddenCount > 0 &&
    passCount === visibleCount
  ) {
    const rawEst = (totalTestcases * row.score - visibleCount * eff) / hiddenCount;
    estHid = Math.round(Math.min(100, Math.max(0, rawEst)) * 100) / 100;
  }

  // 当公开用例 > 5（第二批 10..50 用例）时，按每 10 个分批统计各批均分，便于对比老用例 vs 新放用例
  let batchEffs: (number | null)[] | undefined;
  if (visibleCount > 5) {
    batchEffs = [];
    for (let start = 0; start < visibleCount; start += 10) {
      const end = Math.min(visibleCount, start + 10);
      let bSum = 0;
      let bCnt = 0;
      for (let i = start; i < end; i++) {
        const tc = row.testcases[i];
        if (!isPassTestcase(tc) || tc?.ratio == null || !Number.isFinite(tc.ratio) || tc.ratio <= 0) continue;
        bSum += Math.min(100, 100 / tc.ratio);
        bCnt += 1;
      }
      batchEffs.push(bCnt > 0 ? Math.round((bSum / bCnt) * 10) / 10 : null);
    }
  }

  return {
    visibleEffPct,
    estHid,
    hiddenDelta,
    avgRatio: Math.round(avgRatio * 1000) / 1000,
    passCount,
    nearBestCount,
    worstCaseIndex,
    worstRatio: worstRatio != null ? Math.round(worstRatio * 1000) / 1000 : null,
    ...(batchEffs ? { batchEffs } : {}),
    heat: heatChars.join(''),
  };
}

export function summarizeProblemRow(
  row: ProblemRow,
  totalTestcases = 50,
  scoringScope: ScoringScope = 'all_50',
): RowCaseSummary {
  return visibleEfficiencyOf(row, totalTestcases, scoringScope);
}

export interface Cutoff {
  rank: number;
  score: number | null;
  countAtOrAbove: number;
}

export function computeCutoffs<T extends { score: number }>(rows: T[], ranks: readonly number[] = TIER_RANKS): Cutoff[] {
  const valid = rows.filter((r) => Number.isFinite(r.score) && r.score > 0);
  return ranks.map((rank) => {
    const target = valid[rank - 1];
    if (!target) return { rank, score: null, countAtOrAbove: valid.length };
    const score = target.score;
    const countAtOrAbove = valid.filter((r) => r.score >= score - 1e-9).length;
    return { rank, score, countAtOrAbove };
  });
}

export interface NextTierInfo {
  targetRank: number;
  targetScore: number;
  gap: number;
}

export function nextTierForRow<T extends { rank: number; score: number }>(
  row: T,
  rows: T[],
  tiers: readonly number[] = TIER_RANKS,
): NextTierInfo | null {
  if (row.rank <= 1) return null;
  const targets = [...tiers].filter((t) => t < row.rank).sort((a, b) => b - a);
  const targetRank = targets[0] ?? 1;
  const target = rows[targetRank - 1];
  if (!target) return null;
  const gap = Math.max(0, Math.round((target.score - row.score) * 100) / 100);
  return { targetRank, targetScore: target.score, gap };
}

export interface HistBin {
  from: number;
  to: number;
  count: number;
  label: string;
}

export function scoreHistogram<T extends { score: number }>(rows: T[], binCount = 16): HistBin[] {
  const scores = rows.map((r) => r.score).filter((s) => Number.isFinite(s) && s > 0);
  if (!scores.length) return [];
  const max = Math.max(...scores);
  const stepRaw = max / binCount;
  const step = stepRaw <= 10 ? Math.max(5, Math.ceil(stepRaw / 5) * 5) : Math.ceil(stepRaw / 25) * 25;
  const upper = Math.ceil(max / step) * step;
  const bins: HistBin[] = [];
  for (let from = 0; from < upper; from += step) {
    bins.push({ from, to: from + step, count: 0, label: `${from}–${from + step}` });
  }
  for (const s of scores) {
    const idx = Math.min(bins.length - 1, Math.floor(s / step));
    if (bins[idx]) bins[idx]!.count += 1;
  }
  return bins;
}

/** 算子的榜首争夺与动态 tbest 碎片余量总览 */
export interface OperatorBattle {
  slug: string;
  problemId: string;
  title: string;
  difficulty: number;
  batch: ProblemBatch;
  scoringScope: ScoringScope;
  visibleCount: number;
  totalTestcases: number;
  /** 该题公开用例中最大的「次快/最快」离群倍率（≥3.0 表示存在极端离群 tbest） */
  maxOutlierRatio: number | null;
  outlierCaseIndex: number | null;
  crownBonus: number;
  rankedCount: number;
  attemptCount: number;
  passCount: number;
  passRate: number;
  submissionCount: number;
  leader: ProblemRow | null;
  runnerUp: ProblemRow | null;
  leadMargin: number | null;
  /** 100 − #1得分：反映各计分用例 tbest 在各队间的分散程度（越大说明仍有综合泛化提升空间） */
  headroomTo100: number | null;
  top10Cutoff: number | null;
  medianScore: number | null;
  sourceUrl: string;
}

export function operatorBattles(problems: ProblemBoard[]): OperatorBattle[] {
  return problems.map((pb) => {
    const leader = pb.rows[0] ?? null;
    const runnerUp = pb.rows[1] ?? null;
    const leadMargin = leader && runnerUp ? Math.round((leader.score - runnerUp.score) * 100) / 100 : null;
    const headroomTo100 = leader ? Math.max(0, Math.round((100 - leader.score) * 100) / 100) : null;
    const top10Cutoff = pb.rows[9]?.score ?? null;
    const validScores = pb.rows.map((r) => r.score).filter((s) => s > 0);
    const medianScore = validScores.length ? validScores[Math.floor(validScores.length / 2)]! : null;
    const caseLeaders = visibleCaseLeaders(pb);
    let maxOutlierRatio: number | null = null;
    let outlierCaseIndex: number | null = null;
    for (const cl of caseLeaders) {
      if (cl.outlierRatio != null && (maxOutlierRatio == null || cl.outlierRatio > maxOutlierRatio)) {
        maxOutlierRatio = cl.outlierRatio;
        outlierCaseIndex = cl.index;
      }
    }
    return {
      slug: pb.meta.slug,
      problemId: pb.meta.id,
      title: pb.meta.title,
      difficulty: pb.meta.difficulty,
      batch: problemBatchOf(pb.meta),
      scoringScope: problemScoringScope(pb.meta),
      visibleCount: pb.meta.visibleTestcases.length,
      totalTestcases: pb.meta.totalTestcases,
      maxOutlierRatio,
      outlierCaseIndex,
      crownBonus: pb.meta.difficulty * 10,
      rankedCount: pb.reportedTotal || pb.rows.length,
      attemptCount: pb.meta.attemptCount,
      passCount: pb.meta.passCount,
      passRate: pb.meta.attemptCount > 0 ? pb.meta.passCount / pb.meta.attemptCount : 0,
      submissionCount: pb.meta.submissionCount,
      leader,
      runnerUp,
      leadMargin,
      headroomTo100,
      top10Cutoff,
      medianScore,
      sourceUrl: pb.meta.sourceUrl,
    };
  });
}

/** 单支队伍的逐题提分 ROI 诊断 */
export interface ProblemDiagnosis {
  slug: string;
  title: string;
  difficulty: number;
  batch: ProblemBatch;
  scoringScope: ScoringScope;
  totalTestcases: number;
  casesDeferred: boolean;
  crownBonus: number;
  teamScore: number | null;
  teamRank: number | null;
  weightedScore: number;
  isLeader: boolean;
  leaderName: string | null;
  leaderScore: number | null;
  gapToFirst: number | null;
  /** 若追平/反超单题第 1 可获得的总分增量（含榜首奖励 +difficulty*10；实际若同时压低 tbest 会额外拉开对手） */
  maxTotalGain: number;
  weightPerPoint: number;
  avgTestcaseRatio: number | null;
  /** 公开用例均效率 (avg 100 * tbest / time) */
  visibleEffPct: number | null;
  /** 反推的隐藏用例平均得分 est_hid（仅 all_50 模式有效） */
  estHid: number | null;
  /** 综合得分 − 公开均效率（透视隐藏用例泛化偏差） */
  hiddenDelta: number | null;
  /** 多用例摘要（含近最优数、最慢倍率、分批均分、热力串） */
  summary: RowCaseSummary;
  submittedAt: string | null;
  submitter: string | null;
  /** 非 Pass 状态（如 Compile Error / Wrong Answer） */
  status: string | null;
  /** 公开用例耗时明细（与 visibleTestcases 下标对齐） */
  testcases: TestcaseMetric[];
  visibleTestcases: VisibleTestcase[];
  sourceUrl: string;
}

export function diagnoseTeam(snap: Snapshot, teamKey: string): {
  total: TotalRow | null;
  items: ProblemDiagnosis[];
  nextTier: NextTierInfo | null;
  /** 官方总分与按当前单题榜核算值（weightedScore + leaderBonus）之间的瞬时动态重算差 */
  syncDelta: number;
} {
  const total = snap.total.rows.find((r) => r.teamKey === teamKey || r.teamId === teamKey || r.teamObjectId === teamKey) ?? null;
  const resolvedKey = total?.teamKey ?? teamKey;

  const items: ProblemDiagnosis[] = snap.problems.map((pb) => {
    const row = pb.rows.find((r) => r.teamKey === resolvedKey || r.teamId === resolvedKey || r.teamObjectId === resolvedKey) ?? null;
    const leader = pb.rows[0] ?? null;
    const diff = pb.meta.difficulty;
    const batch = problemBatchOf(pb.meta);
    const scoringScope = problemScoringScope(pb.meta);
    const crownBonus = diff * 10;
    const score = row?.score ?? null;
    const isLeader = row != null && row.rank === 1 && row.score > 0;
    const gapToFirst = leader ? Math.max(0, Math.round((leader.score - (score ?? 0)) * 100) / 100) : null;
    const maxTotalGain =
      leader == null
        ? 0
        : isLeader
          ? 0
          : Math.round(((leader.score - (score ?? 0)) * diff + crownBonus) * 100) / 100;
    const eff = row
      ? visibleEfficiencyOf(row, pb.meta.totalTestcases, scoringScope)
      : { ...EMPTY_EFFICIENCY };
    return {
      slug: pb.meta.slug,
      title: pb.meta.title,
      difficulty: diff,
      batch,
      scoringScope,
      totalTestcases: pb.meta.totalTestcases,
      casesDeferred: Boolean(pb.casesDeferred),
      crownBonus,
      teamScore: score,
      teamRank: row?.rank ?? null,
      weightedScore: score != null ? Math.round(score * diff * 100) / 100 : 0,
      isLeader,
      leaderName: leader?.name ?? null,
      leaderScore: leader?.score ?? null,
      gapToFirst,
      maxTotalGain,
      weightPerPoint: diff,
      avgTestcaseRatio: eff.avgRatio,
      visibleEffPct: eff.visibleEffPct,
      estHid: eff.estHid,
      hiddenDelta: eff.hiddenDelta,
      summary: eff,
      submittedAt: row?.submittedAt ?? null,
      submitter: row?.submitter ?? null,
      status: row?.status && row.status !== 'Pass' ? row.status : null,
      testcases: row?.testcases ?? [],
      visibleTestcases: pb.meta.visibleTestcases,
      sourceUrl: pb.meta.sourceUrl,
    };
  });

  const nextTier = total ? nextTierForRow(total, snap.total.rows) : null;
  const syncDelta = total ? Math.round((total.score - (total.weightedScore + total.leaderBonus)) * 100) / 100 : 0;
  return { total, items, nextTier, syncDelta };
}

/** 冲刺全通的队伍（已过 N-2 或 N-1 题；同时区分未提交与已尝试 0 分未过） */
export interface MissingProblemInfo {
  slug: string;
  title: string;
  difficulty: number;
  /** true 表示已有提交记录但当前为 0 分未过（WA/CE 等） */
  attempted: boolean;
  status: string | null;
}

export interface NearSweepTeam {
  team: TotalRow;
  missingSlugs: MissingProblemInfo[];
}

export function nearSweepTeams(snap: Snapshot, minPass = 8): NearSweepTeam[] {
  const totalProbCount = snap.problems.length;
  if (totalProbCount < 2) return [];
  return snap.total.rows
    .filter((r) => r.passCount >= minPass && r.passCount < totalProbCount)
    .map((team) => ({
      team,
      missingSlugs: snap.problems
        .filter((pb) => {
          const cell = team.problems[pb.meta.slug];
          return !cell || cell.score <= 0;
        })
        .map((pb) => {
          const cell = team.problems[pb.meta.slug];
          return {
            slug: pb.meta.slug,
            title: pb.meta.title,
            difficulty: pb.meta.difficulty,
            attempted: Boolean(cell),
            status: cell?.status ?? null,
          };
        }),
    }))
    .sort((a, b) => b.team.passCount - a.team.passCount || b.team.score - a.team.score);
}

/**
 * 实时变化事件：严格区分「官方放出新测试点」「真实提交刷分」「单题榜首易主」与「tbest 破纪录引发全场重算」，
 * 避免某用例 tbest 刷新或新放 10 个测试点导致全场未提交队伍被动掉分刷屏。
 */
export type LiveChangeKind = 'submit' | 'crown' | 'tbest' | 'release';

export interface LiveChange {
  id: string;
  kind: LiveChangeKind;
  boardId: string;
  boardTitle: string;
  teamKey: string;
  name: string;
  rank: number;
  prevRank: number | null;
  score: number;
  prevScore: number | null;
  /** 附加说明（如 tbest 刷新详情 / 榜首奖励转移 / 放点扩容） */
  detail?: string;
  detectedAt: number;
}

export function diffSnapshots(prev: Snapshot, next: Snapshot, now = Date.now()): LiveChange[] {
  const out: LiveChange[] = [];
  const prevProbs = new Map(prev.problems.map((p) => [p.meta.slug, p]));
  const problemsWithTbestShift = new Set<string>();
  const problemsWithRelease = new Set<string>();

  // 1) 单题榜分析：检测放点扩容、公开 tbest 刷新、隐含隐藏用例 tbest 重算、榜首易主、以及真实提交
  for (const pb of next.problems) {
    const oldPb = prevProbs.get(pb.meta.slug);
    if (!oldPb) {
      if (pb.error || pb.rows.length === 0 || pb.meta.visibleTestcases.length === 0) continue;
      out.push({
        id: `rel:${pb.meta.slug}:new:${now}`,
        kind: 'release',
        boardId: pb.meta.slug,
        boardTitle: pb.meta.title,
        teamKey: '',
        name: `${pb.meta.title} · 新赛题上线`,
        rank: 1,
        prevRank: null,
        score: pb.rows[0]?.score ?? 0,
        prevScore: null,
        detail: `权重 ×${pb.meta.difficulty} · 首批公开 ${pb.meta.visibleTestcases.length}/${pb.meta.totalTestcases} 用例`,
        detectedAt: now,
      });
      problemsWithRelease.add(pb.meta.slug);
      continue;
    }

    // 跳过因上游 429/异常导致的空榜或报错帧，防止空榜恢复时误报「0→5 放点」与全员「新上榜」
    if (oldPb.error || pb.error || oldPb.rows.length === 0 || pb.rows.length === 0) continue;

    const oldVisLen = oldPb.meta.visibleTestcases.length;
    const nextVisLen = pb.meta.visibleTestcases.length;
    const releasedNewCases = oldVisLen > 0 && nextVisLen > oldVisLen;
    if (releasedNewCases) {
      problemsWithRelease.add(pb.meta.slug);
      out.push({
        id: `rel:${pb.meta.slug}:${oldVisLen}->${nextVisLen}:${now}`,
        kind: 'release',
        boardId: pb.meta.slug,
        boardTitle: pb.meta.title,
        teamKey: '',
        name: `${pb.meta.title} · 新测试点公开`,
        rank: 1,
        prevRank: null,
        score: pb.rows[0]?.score ?? 0,
        prevScore: oldPb.rows[0]?.score ?? null,
        detail: `公开测试点扩容 ${oldVisLen} → ${nextVisLen} / ${pb.meta.totalTestcases}（+${nextVisLen - oldVisLen} 个）`,
        detectedAt: now,
      });
    }

    // 1a) 公开用例 tbest 直接变化（仅对比已有序号区间，避免新放点被当成旧点 tbest 变化）
    const visibleShifts: string[] = [];
    const commonLen = Math.min(pb.meta.visibleTestcases.length, oldPb.meta.visibleTestcases.length);
    for (let i = 0; i < commonLen; i++) {
      const nTc = pb.meta.visibleTestcases[i];
      const oTc = oldPb.meta.visibleTestcases[i];
      if (nTc?.tbest != null && oTc?.tbest != null && nTc.tbest < oTc.tbest - 1e-6) {
        const dropPct = ((oTc.tbest - nTc.tbest) / oTc.tbest) * 100;
        visibleShifts.push(`Case ${nTc.index}: ${oTc.tbest.toFixed(2)}→${nTc.tbest.toFixed(2)}μs (-${dropPct.toFixed(1)}%)`);
      }
    }

    // 1b) 榜首易主检测
    const oldLeader = oldPb.rows[0];
    const newLeader = pb.rows[0];
    if (oldLeader && newLeader && oldLeader.teamKey !== newLeader.teamKey) {
      out.push({
        id: `crown:${pb.meta.slug}:${newLeader.teamKey}:${now}`,
        kind: 'crown',
        boardId: pb.meta.slug,
        boardTitle: pb.meta.title,
        teamKey: newLeader.teamKey,
        name: newLeader.name,
        rank: 1,
        prevRank: oldPb.rows.find((r) => r.teamKey === newLeader.teamKey)?.rank ?? null,
        score: newLeader.score,
        prevScore: oldLeader.score,
        detail: `反超 ${oldLeader.name} 夺得榜首（+${pb.meta.difficulty * 10} 奖励）`,
        detectedAt: now,
      });
    }

    // 1c) 逐队区分「真提交」vs「未提交但被动掉分（tbest 刷新或放点重算）」
    const oldMap = new Map(oldPb.rows.map((r) => [r.teamKey, r]));
    const passiveDrops: number[] = [];

    for (const r of pb.rows) {
      const old = oldMap.get(r.teamKey);
      if (!old) {
        out.push({
          id: `sub:${pb.meta.slug}:${r.teamKey}:${now}`,
          kind: 'submit',
          boardId: pb.meta.slug,
          boardTitle: pb.meta.title,
          teamKey: r.teamKey,
          name: r.name,
          rank: r.rank,
          prevRank: null,
          score: r.score,
          prevScore: null,
          detail: '新上榜',
          detectedAt: now,
        });
        continue;
      }

      const submittedChanged = Boolean(r.submittedAt && r.submittedAt !== old.submittedAt);
      const scoreDelta = r.score - old.score;

      if (submittedChanged || (!releasedNewCases && scoreDelta > 0.005)) {
        out.push({
          id: `sub:${pb.meta.slug}:${r.teamKey}:${now}`,
          kind: 'submit',
          boardId: pb.meta.slug,
          boardTitle: pb.meta.title,
          teamKey: r.teamKey,
          name: r.name,
          rank: r.rank,
          prevRank: old.rank,
          score: r.score,
          prevScore: old.score,
          detectedAt: now,
        });
      } else if (!releasedNewCases && scoreDelta < -0.005) {
        // submittedAt 没变却掉分 → 必然是该题某个用例 tbest 刷新引发的被动重算
        passiveDrops.push(scoreDelta);
      }
    }

    if (!releasedNewCases && (visibleShifts.length > 0 || passiveDrops.length >= 3)) {
      problemsWithTbestShift.add(pb.meta.slug);
      passiveDrops.sort((a, b) => a - b);
      const medDrop = passiveDrops.length ? passiveDrops[Math.floor(passiveDrops.length / 2)]! : null;
      const detailParts: string[] = [];
      if (visibleShifts.length) {
        detailParts.push(
          visibleShifts.length > 4
            ? `${visibleShifts.slice(0, 3).join('；')} 等 ${visibleShifts.length} 个用例`
            : visibleShifts.join('；'),
        );
      }
      if (passiveDrops.length) {
        detailParts.push(`触发 ${passiveDrops.length} 队被动重算${medDrop != null ? `（中位 ${medDrop.toFixed(2)} 分）` : ''}`);
      }
      out.push({
        id: `tbest:${pb.meta.slug}:${now}`,
        kind: 'tbest',
        boardId: pb.meta.slug,
        boardTitle: pb.meta.title,
        teamKey: newLeader?.teamKey ?? '',
        name: `${pb.meta.title} · tbest 纪录刷新`,
        rank: 1,
        prevRank: null,
        score: newLeader?.score ?? 0,
        prevScore: oldLeader?.score ?? null,
        detail: detailParts.join(' · '),
        detectedAt: now,
      });
    }
  }

  // 2) 总榜分析：过滤因 tbest 或放点扩容导致的纯被动重算，仅保留真实提交 / 涨分 / 新上榜
  const totalDiffSafe =
    prev.total.rows.length > 0 && next.total.rows.length > 0 && !prev.total.error && !next.total.error;
  const allProblemsValid =
    prev.problems.every((p) => p.rows.length > 0 && !p.error) &&
    next.problems.every((p) => p.rows.length > 0 && !p.error);
  const prevTotal = new Map(prev.total.rows.map((r) => [r.teamKey, r]));
  if (totalDiffSafe) for (const r of next.total.rows) {
    const old = prevTotal.get(r.teamKey);
    if (!old) {
      if (r.score > 0) {
        out.push({
          id: `total:${r.teamKey}:${now}`,
          kind: 'submit',
          boardId: 'total',
          boardTitle: '总榜',
          teamKey: r.teamKey,
          name: r.name,
          rank: r.rank,
          prevRank: null,
          score: r.score,
          prevScore: null,
          detail: '新上总榜',
          detectedAt: now,
        });
      }
      continue;
    }

    const scoreDelta = r.score - old.score;
    const didSubmit =
      r.submissionCount > old.submissionCount ||
      (r.latestSubmitAt != null && r.latestSubmitAt !== old.latestSubmitAt) ||
      r.passCount > old.passCount;
    const crownSwung = allProblemsValid && r.leaderBonus !== old.leaderBonus;

    if (problemsWithRelease.size > 0 && !didSubmit && !crownSwung) continue;

    // 只有真正涨分、有新提交、或榜首奖励变动才记录总榜变更；忽略纯 tbest 被动重算掉分
    if (scoreDelta > 0.01 || (didSubmit && Math.abs(scoreDelta) > 0.01) || crownSwung) {
      if (!didSubmit && !crownSwung && scoreDelta < 0 && problemsWithTbestShift.size > 0) continue;
      out.push({
        id: `total:${r.teamKey}:${now}`,
        kind: crownSwung && !didSubmit ? 'crown' : 'submit',
        boardId: 'total',
        boardTitle: '总榜',
        teamKey: r.teamKey,
        name: r.name,
        rank: r.rank,
        prevRank: old.rank,
        score: r.score,
        prevScore: old.score,
        detail: crownSwung ? `榜首奖励 ${old.leaderBonus} → ${r.leaderBonus}` : undefined,
        detectedAt: now,
      });
    }
  }

  const priority: Record<LiveChangeKind, number> = { release: 0, crown: 1, tbest: 2, submit: 3 };
  return out
    .sort((a, b) => priority[a.kind] - priority[b.kind] || a.rank - b.rank || b.score - a.score)
    .slice(0, 100);
}

/** 从单题榜的 submittedAt 聚合出近期刷新动态 */
export interface RecentActivityItem {
  id: string;
  slug: string;
  title: string;
  difficulty: number;
  teamKey: string;
  name: string;
  submitter: string;
  rank: number;
  score: number;
  isLeader: boolean;
  atMs: number;
  submittedAt: string;
}

export function recentActivity(
  snap: Snapshot,
  windowMs: number,
  slugFilter = '',
  now = Date.now(),
  includeZero = false,
): RecentActivityItem[] {
  const cutoff = now - windowMs;
  const items: RecentActivityItem[] = [];
  for (const pb of snap.problems) {
    if (slugFilter && pb.meta.slug !== slugFilter) continue;
    for (const r of pb.rows) {
      if (!includeZero && r.score <= 0) continue;
      const ms = toMs(r.submittedAt);
      if (ms == null || ms < cutoff) continue;
      items.push({
        id: `${pb.meta.slug}:${r.teamKey}:${ms}`,
        slug: pb.meta.slug,
        title: pb.meta.title,
        difficulty: pb.meta.difficulty,
        teamKey: r.teamKey,
        name: r.name,
        submitter: r.submitter,
        rank: r.rank,
        score: r.score,
        isLeader: r.rank === 1 && r.score > 0,
        atMs: ms,
        submittedAt: r.submittedAt!,
      });
    }
  }
  items.sort((a, b) => b.atMs - a.atMs || a.rank - b.rank);
  return items;
}

/** 单题全部公开用例当前最优耗时持有者溯源与离群指标（仅统计有效 Pass 提交） */
export interface CaseLeaderHolder {
  teamKey: string;
  name: string;
  rank: number;
  time: number;
  ratio: number | null;
}

export interface VisibleCaseLeader {
  index: number;
  id: string;
  caseId: number | null;
  tbest: number | null;
  fastestTime: number | null;
  /** 除最优持有者外的次快有效耗时（μs） */
  secondFastestTime: number | null;
  /** 次快 / 最快倍率（≥3.0 表示存在显著离群 tbest） */
  outlierRatio: number | null;
  holders: CaseLeaderHolder[];
}

export interface CaseLeaderTally {
  teamKey: string;
  name: string;
  count: number;
  bestRank: number;
}

export function visibleCaseLeaders(pb: ProblemBoard): VisibleCaseLeader[] {
  if (pb.casesDeferred && pb.meta.caseLeaders?.length) {
    return pb.meta.caseLeaders.map((cl) => ({
      ...cl,
      secondFastestTime: cl.secondFastestTime ?? null,
      outlierRatio: cl.outlierRatio ?? null,
    }));
  }
  const passRows = pb.rows.filter((r) => (!r.status || r.status === 'Pass') && r.score > 0 && r.testcases.length > 0);
  return pb.meta.visibleTestcases.map((tc, idx) => {
    let bestTime = Number.POSITIVE_INFINITY;
    const candidates: CaseLeaderHolder[] = [];
    for (const r of passRows) {
      const m = r.testcases[idx];
      if (!isPassTestcase(m) || m!.time == null) continue;
      const time = m!.time;
      if (time < bestTime) bestTime = time;
      candidates.push({ teamKey: r.teamKey, name: r.name, rank: r.rank, time, ratio: m!.ratio });
    }
    if (!Number.isFinite(bestTime)) {
      return {
        index: tc.index,
        id: tc.id,
        caseId: tc.caseId,
        tbest: tc.tbest,
        fastestTime: null,
        secondFastestTime: null,
        outlierRatio: null,
        holders: [],
      };
    }
    const tol = Math.max(0.005, bestTime * 0.003);
    const holders = candidates
      .filter((c) => c.time <= bestTime + tol)
      .sort((a, b) => a.time - b.time || a.rank - b.rank)
      .slice(0, 3);
    const holderKeys = new Set(holders.map((h) => h.teamKey));
    let secondFastest = Number.POSITIVE_INFINITY;
    for (const c of candidates) {
      if (holderKeys.has(c.teamKey)) continue;
      if (c.time < secondFastest) secondFastest = c.time;
    }
    const secondFastestTime = Number.isFinite(secondFastest) ? secondFastest : null;
    const outlierRatio =
      secondFastestTime != null && bestTime > 0 ? Math.round((secondFastestTime / bestTime) * 100) / 100 : null;

    return {
      index: tc.index,
      id: tc.id,
      caseId: tc.caseId,
      tbest: tc.tbest,
      fastestTime: bestTime,
      secondFastestTime,
      outlierRatio,
      holders,
    };
  });
}

/** 汇总单题各队掌握公开用例 tbest 的数量排行（适用于第二批 10..50 公开用例场景） */
export function caseLeaderTally(leaders: readonly VisibleCaseLeader[]): CaseLeaderTally[] {
  const map = new Map<string, CaseLeaderTally>();
  for (const cl of leaders) {
    const first = cl.holders[0];
    if (!first) continue;
    const cur = map.get(first.teamKey);
    if (cur) {
      cur.count += 1;
      cur.bestRank = Math.min(cur.bestRank, first.rank);
    } else {
      map.set(first.teamKey, { teamKey: first.teamKey, name: first.name, count: 1, bestRank: first.rank });
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.bestRank - b.bestRank);
}

/** 算子区分度、分位与踩坑指数分析 */
export interface ProblemSpreadStat {
  slug: string;
  title: string;
  difficulty: number;
  validCount: number;
  leaderScore: number | null;
  top10Score: number | null;
  p25Score: number | null;
  medianScore: number | null;
  p75Score: number | null;
  top100Score: number | null;
  spreadTop10: number | null;
  spreadMedian: number | null;
  passRate: number;
  /** 总提交数 / 通过队数：反映算子平均调优与踩坑代价 */
  subsPerPass: number | null;
  wrongCount: number;
  failCount: number;
  submissionCount: number;
}

export function problemSpreadStats(problems: ProblemBoard[]): ProblemSpreadStat[] {
  return problems.map((pb) => {
    const valid = pb.rows.map((r) => r.score).filter((s) => Number.isFinite(s) && s > 0);
    const atPct = (p: number) => (valid.length ? valid[Math.min(valid.length - 1, Math.floor(valid.length * p))]! : null);
    const leaderScore = valid[0] ?? null;
    const top10Score = valid[9] ?? null;
    const p25Score = atPct(0.25);
    const medianScore = atPct(0.5);
    const p75Score = atPct(0.75);
    const top100Score = valid[99] ?? null;
    const passCount = pb.meta.passCount || valid.length;
    return {
      slug: pb.meta.slug,
      title: pb.meta.title,
      difficulty: pb.meta.difficulty,
      validCount: valid.length,
      leaderScore,
      top10Score,
      p25Score,
      medianScore,
      p75Score,
      top100Score,
      spreadTop10: leaderScore != null && top10Score != null ? Math.round((leaderScore - top10Score) * 100) / 100 : null,
      spreadMedian: leaderScore != null && medianScore != null ? Math.round((leaderScore - medianScore) * 100) / 100 : null,
      passRate: pb.meta.attemptCount > 0 ? pb.meta.passCount / pb.meta.attemptCount : 0,
      subsPerPass: passCount > 0 ? Math.round((pb.meta.submissionCount / passCount) * 10) / 10 : null,
      wrongCount: pb.meta.wrongCount,
      failCount: pb.meta.failCount,
      submissionCount: pb.meta.submissionCount,
    };
  });
}

/** 两支队伍全题横向 PK（分差、加权分差、榜首奖励差、双批次拆分与公开用例对比） */
export interface TeamCompareProblem {
  slug: string;
  title: string;
  difficulty: number;
  batch: ProblemBatch;
  scoringScope: ScoringScope;
  casesDeferred: boolean;
  crownBonus: number;
  scoreA: number | null;
  scoreB: number | null;
  rankA: number | null;
  rankB: number | null;
  isLeaderA: boolean;
  isLeaderB: boolean;
  scoreDiff: number;
  weightedDiff: number;
  bonusDiff: number;
  netDiff: number;
  submitterA: string | null;
  submitterB: string | null;
  visibleEffA: number | null;
  visibleEffB: number | null;
  estHidA: number | null;
  estHidB: number | null;
  estHidDiff: number | null;
  testcasesA: TestcaseMetric[];
  testcasesB: TestcaseMetric[];
  visibleTestcases: VisibleTestcase[];
}

export interface TeamComparison {
  teamA: TotalRow;
  teamB: TotalRow;
  totalDiff: number;
  weightedDiff: number;
  bonusDiff: number;
  /** 当快照同时包含第一批与第二批题目时，分别给出两批净分差（含榜首奖励） */
  batchDiffs: { first: number; second: number } | null;
  winsA: number;
  winsB: number;
  ties: number;
  items: TeamCompareProblem[];
}

export function compareTeams(snap: Snapshot, keyA: string, keyB: string): TeamComparison | null {
  const findTotal = (k: string) =>
    snap.total.rows.find((r) => r.teamKey === k || r.teamId === k || r.teamObjectId === k) ?? null;
  const teamA = findTotal(keyA);
  const teamB = findTotal(keyB);
  if (!teamA || !teamB) return null;

  let winsA = 0;
  let winsB = 0;
  let ties = 0;
  let hasFirst = false;
  let hasSecond = false;
  let firstDiff = 0;
  let secondDiff = 0;

  const items: TeamCompareProblem[] = snap.problems.map((pb) => {
    const rowA = pb.rows.find((r) => r.teamKey === teamA.teamKey) ?? null;
    const rowB = pb.rows.find((r) => r.teamKey === teamB.teamKey) ?? null;
    const diff = pb.meta.difficulty;
    const batch = problemBatchOf(pb.meta);
    const scoringScope = problemScoringScope(pb.meta);
    const crownBonus = diff * 10;
    const scoreA = rowA?.score ?? null;
    const scoreB = rowB?.score ?? null;
    const numA = scoreA ?? 0;
    const numB = scoreB ?? 0;
    const isLeaderA = Boolean(rowA && rowA.rank === 1 && rowA.score > 0);
    const isLeaderB = Boolean(rowB && rowB.rank === 1 && rowB.score > 0);
    const scoreDiff = Math.round((numA - numB) * 100) / 100;
    const weightedDiff = Math.round(scoreDiff * diff * 100) / 100;
    const bonusDiff = (isLeaderA ? crownBonus : 0) - (isLeaderB ? crownBonus : 0);
    const netDiff = Math.round((weightedDiff + bonusDiff) * 100) / 100;
    if (batch === 'first') {
      hasFirst = true;
      firstDiff += netDiff;
    } else {
      hasSecond = true;
      secondDiff += netDiff;
    }
    if (scoreDiff > 0.005) winsA += 1;
    else if (scoreDiff < -0.005) winsB += 1;
    else ties += 1;

    const effA = rowA ? visibleEfficiencyOf(rowA, pb.meta.totalTestcases, scoringScope) : null;
    const effB = rowB ? visibleEfficiencyOf(rowB, pb.meta.totalTestcases, scoringScope) : null;
    const estHidA = effA?.estHid ?? null;
    const estHidB = effB?.estHid ?? null;
    const estHidDiff = estHidA != null && estHidB != null ? Math.round((estHidA - estHidB) * 100) / 100 : null;

    return {
      slug: pb.meta.slug,
      title: pb.meta.title,
      difficulty: diff,
      batch,
      scoringScope,
      casesDeferred: Boolean(pb.casesDeferred),
      crownBonus,
      scoreA,
      scoreB,
      rankA: rowA?.rank ?? null,
      rankB: rowB?.rank ?? null,
      isLeaderA,
      isLeaderB,
      scoreDiff,
      weightedDiff,
      bonusDiff,
      netDiff,
      submitterA: rowA?.submitter ?? null,
      submitterB: rowB?.submitter ?? null,
      visibleEffA: effA?.visibleEffPct ?? null,
      visibleEffB: effB?.visibleEffPct ?? null,
      estHidA,
      estHidB,
      estHidDiff,
      testcasesA: rowA?.testcases ?? [],
      testcasesB: rowB?.testcases ?? [],
      visibleTestcases: pb.meta.visibleTestcases,
    };
  });

  return {
    teamA,
    teamB,
    totalDiff: Math.round((teamA.score - teamB.score) * 100) / 100,
    weightedDiff: Math.round((teamA.weightedScore - teamB.weightedScore) * 100) / 100,
    bonusDiff: teamA.leaderBonus - teamB.leaderBonus,
    batchDiffs:
      hasFirst && hasSecond
        ? { first: Math.round(firstDiff * 100) / 100, second: Math.round(secondDiff * 100) / 100 }
        : null,
    winsA,
    winsB,
    ties,
    items,
  };
}

/** What-if 提分沙盘：模拟调高/调低若干算子得分后的加权总分、榜首奖励抢夺与预计总榜名次 */
export interface StolenCrownInfo {
  slug: string;
  title: string;
  bonus: number;
  fromTeamKey: string;
  fromTeamName: string;
}

export interface WhatIfProblemResult {
  slug: string;
  title: string;
  difficulty: number;
  oldScore: number;
  newScore: number;
  weightedDelta: number;
  bonusDelta: number;
  totalDelta: number;
  gainsCrown: boolean;
  losesCrown: boolean;
}

export interface WhatIfSimulation {
  team: TotalRow;
  oldScore: number;
  newScore: number;
  totalDelta: number;
  weightedDelta: number;
  bonusDelta: number;
  oldRank: number;
  newRank: number;
  rankGain: number;
  stolenCrowns: StolenCrownInfo[];
  perProblem: WhatIfProblemResult[];
}

export function simulateTeamWhatIf(
  snap: Snapshot,
  teamKey: string,
  overrides: Record<string, number>,
): WhatIfSimulation | null {
  const team = snap.total.rows.find((r) => r.teamKey === teamKey || r.teamId === teamKey || r.teamObjectId === teamKey);
  if (!team) return null;

  let weightedDelta = 0;
  let bonusDelta = 0;
  const rivalPenalty = new Map<string, number>();
  const stolenCrowns: StolenCrownInfo[] = [];
  const perProblem: WhatIfProblemResult[] = [];

  for (const pb of snap.problems) {
    const slug = pb.meta.slug;
    const diff = pb.meta.difficulty;
    const crownBonus = diff * 10;
    const currentRow = pb.rows.find((r) => r.teamKey === team.teamKey) ?? null;
    const oldScore = currentRow?.score ?? 0;
    const hasOverride = Object.prototype.hasOwnProperty.call(overrides, slug) && Number.isFinite(overrides[slug]);
    const newScore = hasOverride ? Math.max(0, Math.min(100, Math.round(overrides[slug]! * 100) / 100)) : oldScore;

    const leader = pb.rows[0] && pb.rows[0].score > 0 ? pb.rows[0] : null;
    const runnerUp = pb.rows[1] && pb.rows[1].score > 0 ? pb.rows[1] : null;
    const wasLeader = Boolean(currentRow && currentRow.rank === 1 && currentRow.score > 0);

    const wDelta = Math.round((newScore - oldScore) * diff * 100) / 100;
    let bDelta = 0;
    let gainsCrown = false;
    let losesCrown = false;

    if (!wasLeader && newScore > 0) {
      if (!leader || newScore > leader.score + 1e-6) {
        gainsCrown = true;
        bDelta = crownBonus;
        if (leader && leader.teamKey !== team.teamKey) {
          rivalPenalty.set(leader.teamKey, (rivalPenalty.get(leader.teamKey) ?? 0) - crownBonus);
          stolenCrowns.push({
            slug,
            title: pb.meta.title,
            bonus: crownBonus,
            fromTeamKey: leader.teamKey,
            fromTeamName: leader.name,
          });
        }
      }
    } else if (wasLeader && runnerUp && newScore < runnerUp.score - 1e-6) {
      losesCrown = true;
      bDelta = -crownBonus;
      rivalPenalty.set(runnerUp.teamKey, (rivalPenalty.get(runnerUp.teamKey) ?? 0) + crownBonus);
    }

    weightedDelta += wDelta;
    bonusDelta += bDelta;
    perProblem.push({
      slug,
      title: pb.meta.title,
      difficulty: diff,
      oldScore,
      newScore,
      weightedDelta: wDelta,
      bonusDelta: bDelta,
      totalDelta: Math.round((wDelta + bDelta) * 100) / 100,
      gainsCrown,
      losesCrown,
    });
  }

  weightedDelta = Math.round(weightedDelta * 100) / 100;
  const totalDelta = Math.round((weightedDelta + bonusDelta) * 100) / 100;
  const newScore = Math.max(0, Math.round((team.score + totalDelta) * 100) / 100);

  let ahead = 0;
  for (const r of snap.total.rows) {
    if (r.teamKey === team.teamKey) continue;
    const adj = r.score + (rivalPenalty.get(r.teamKey) ?? 0);
    if (adj > newScore + 1e-6) ahead += 1;
  }
  const newRank = ahead + 1;

  return {
    team,
    oldScore: team.score,
    newScore,
    totalDelta,
    weightedDelta,
    bonusDelta,
    oldRank: team.rank,
    newRank,
    rankGain: team.rank - newRank,
    stolenCrowns,
    perProblem,
  };
}

/** 明显藏分预警（仅统计有效 Pass 得分 > 0 的实锤降分回撤与高均分异常低分，不把 CE/WA/RE/TLE 报错当作藏分） */
export type SandbagReason = 'peak_drop' | 'score_outlier';
export type SandbagConfidence = 'confirmed' | 'high';

export interface SandbagSuspectProblem {
  slug: string;
  title: string;
  difficulty: number;
  currentScore: number;
  currentStatus: string;
  peakScore: number | null;
  estScore: number;
  estWeightedGain: number;
  reason: SandbagReason;
}

export interface SandbagSuspectTeam {
  team: TotalRow;
  confidence: SandbagConfidence;
  /** 合并已观测峰值与其余题均分反推的亮牌估算总分（不含潜在榜首抢夺） */
  estimatedScore: number;
  estimatedGain: number;
  estimatedRank: number;
  rankJump: number;
  /** 其余正常正分题的加权均分 */
  normalAvg: number | null;
  items: SandbagSuspectProblem[];
}

export function detectSandbagSuspects(
  snap: Snapshot,
  serverAlerts: readonly SandbagAlert[] = [],
): SandbagSuspectTeam[] {
  const probBySlug = new Map(snap.problems.map((p) => [p.meta.slug, p]));
  const peakAlertsByTeam = new Map<string, Map<string, SandbagAlert>>();
  for (const a of serverAlerts) {
    if (a.reason !== 'peak_drop' || a.peakScore == null) continue;
    // 排除所有报错 / 0 分状态，只保留仍为有效 Pass 的降分回撤
    if (a.currentScore <= 0 || (a.currentStatus && a.currentStatus !== 'Pass')) continue;
    let map = peakAlertsByTeam.get(a.teamKey);
    if (!map) {
      map = new Map();
      peakAlertsByTeam.set(a.teamKey, map);
    }
    map.set(a.slug, a);
  }

  const suspects: SandbagSuspectTeam[] = [];

  for (const r of snap.total.rows) {
    const teamPeakMap = peakAlertsByTeam.get(r.teamKey);
    const posCells: { slug: string; title: string; diff: number; score: number; batch: ProblemBatch }[] = [];

    for (const pb of snap.problems) {
      const c = r.problems[pb.meta.slug];
      if (!c || c.score <= 0 || (c.status && c.status !== 'Pass')) continue;
      posCells.push({
        slug: pb.meta.slug,
        title: pb.meta.title,
        diff: pb.meta.difficulty,
        score: c.score,
        batch: problemBatchOf(pb.meta),
      });
    }

    // 正常正分题的加权均分与中位数（剔除明显异常低分再估均分）
    const sortedPos = [...posCells].map((x) => x.score).sort((a, b) => a - b);
    const posMedian = sortedPos.length ? sortedPos[Math.floor(sortedPos.length / 2)]! : null;
    const normalPos =
      posCells.length >= 6 && posMedian != null && posMedian >= 60
        ? posCells.filter((x) => !(x.score < 20 && x.score < posMedian - 40))
        : posCells;
    const normalWeight = normalPos.reduce((s, x) => s + x.diff, 0);
    const normalAvg =
      normalWeight > 0 ? Math.round((normalPos.reduce((s, x) => s + x.score * x.diff, 0) / normalWeight) * 10) / 10 : null;

    const items: SandbagSuspectProblem[] = [];
    const seenSlugs = new Set<string>();

    // 1) 服务端明确观测到的 Pass 历史峰值降分回撤（最高置信度）
    if (teamPeakMap) {
      for (const [slug, alert] of teamPeakMap) {
        const pb = probBySlug.get(slug);
        const cell = r.problems[slug];
        if (!pb || !cell || cell.score <= 0 || (cell.status && cell.status !== 'Pass') || alert.peakScore == null) {
          continue;
        }
        const drop = alert.peakScore - cell.score;
        const gain = Math.max(0, drop * pb.meta.difficulty);
        if (drop < 10 || gain < 20) continue;
        seenSlugs.add(slug);
        items.push({
          slug,
          title: pb.meta.title,
          difficulty: pb.meta.difficulty,
          currentScore: cell.score,
          currentStatus: 'Pass',
          peakScore: alert.peakScore,
          estScore: alert.peakScore,
          estWeightedGain: Math.round(gain * 100) / 100,
          reason: 'peak_drop',
        });
      }
    }

    // 2) 同批次内高均分队伍（该批次 ≥6 题正分、中位数 ≥65）存在极低 Pass 正分（<20 且低于同批中位数 45 分以上）
    for (const batch of ['first', 'second'] as const) {
      const bCells = posCells.filter((x) => x.batch === batch);
      if (bCells.length < 6) continue;
      const bSorted = bCells.map((x) => x.score).sort((a, b) => a - b);
      const bMedian = bSorted[Math.floor(bSorted.length / 2)]!;
      if (bMedian < 65) continue;
      const bNormal = bCells.filter((x) => !(x.score < 20 && x.score < bMedian - 40));
      const bWeight = bNormal.reduce((s, x) => s + x.diff, 0);
      if (bWeight <= 0) continue;
      const bAvg = Math.round((bNormal.reduce((s, x) => s + x.score * x.diff, 0) / bWeight) * 10) / 10;
      for (const pc of bCells) {
        if (seenSlugs.has(pc.slug)) continue;
        if (pc.score < 20 && pc.score < bMedian - 45) {
          const gain = Math.round((bAvg - pc.score) * pc.diff * 100) / 100;
          if (gain < 60) continue;
          seenSlugs.add(pc.slug);
          items.push({
            slug: pc.slug,
            title: pc.title,
            difficulty: pc.diff,
            currentScore: pc.score,
            currentStatus: 'Pass',
            peakScore: null,
            estScore: bAvg,
            estWeightedGain: gain,
            reason: 'score_outlier',
          });
        }
      }
    }

    if (!items.length) continue;

    const estimatedGain = Math.round(items.reduce((s, x) => s + x.estWeightedGain, 0) * 100) / 100;
    const estimatedScore = Math.round((r.score + estimatedGain) * 100) / 100;
    const estimatedRank =
      snap.total.rows.filter((x) => x.teamKey !== r.teamKey && x.score > estimatedScore + 1e-6).length + 1;
    const rankJump = Math.max(0, r.rank - estimatedRank);

    const hasPeakDrop = items.some((i) => i.reason === 'peak_drop');

    // 只贴出真正明显且有实质影响的 Pass 藏分队伍
    const isObvious =
      (hasPeakDrop && (estimatedGain >= 20 || estimatedRank <= 150)) ||
      (!hasPeakDrop && estimatedRank <= 80 && estimatedGain >= 80);

    if (!isObvious) continue;

    const confidence: SandbagConfidence = hasPeakDrop ? 'confirmed' : 'high';

    suspects.push({
      team: r,
      confidence,
      estimatedScore,
      estimatedGain,
      estimatedRank,
      rankJump,
      normalAvg,
      items,
    });
  }

  return suspects.sort((a, b) => {
    if (a.confidence !== b.confidence) return a.confidence === 'confirmed' ? -1 : 1;
    return a.estimatedRank - b.estimatedRank || b.estimatedGain - a.estimatedGain;
  });
}
