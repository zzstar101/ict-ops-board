// 纯函数分析模块：搜索、分数线、直方图、动态 tbest 效率分析、榜首争夺、提分 ROI 诊断、队伍 PK、提分沙盘、实时变化检测与近期动态。
import { toMs } from './format.ts';
import type { ProblemBoard, ProblemRow, SandbagAlert, Snapshot, TestcaseMetric, TotalRow, VisibleTestcase } from './types.ts';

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

/**
 * 基于公开 V 个用例的动态 tbest 均效率：avg(100 × tbest / time) = avg(100 / ratio)，
 * 并按等权 50 用例模型反推隐藏 (N - V) 个用例的平均得分：
 *   est_hid = (N * score - V * visibleEff) / (N - V)
 * 仅统计 Pass 且耗时有效的用例，避免 Compile Error / Wrong Answer / Skipped 的 0 耗时污染统计。
 */
export function visibleEfficiencyOf(
  row: ProblemRow,
  totalTestcases = 50,
): {
  /** 公开用例折算均分（0..100） */
  visibleEffPct: number | null;
  /** 反推的隐藏用例平均得分 est_hid（0..100；需全部公开用例有效 Pass 且 totalTestcases > 公开数） */
  estHid: number | null;
  /** 综合得分 − 公开均效率（负值越大说明隐藏用例明显拖后腿，接近 0 或为正说明隐藏用例泛化极强） */
  hiddenDelta: number | null;
  /** 公开用例平均耗时倍率（time / tbest） */
  avgRatio: number | null;
} {
  if ((row.status && row.status !== 'Pass') || row.score <= 0) {
    return { visibleEffPct: null, estHid: null, hiddenDelta: null, avgRatio: null };
  }
  const ratios = row.testcases
    .filter((t) => isPassTestcase(t))
    .map((t) => t.ratio)
    .filter((x): x is number => x != null && Number.isFinite(x) && x > 0);
  if (!ratios.length) return { visibleEffPct: null, estHid: null, hiddenDelta: null, avgRatio: null };
  const eff = ratios.reduce((s, r) => s + Math.min(100, 100 / r), 0) / ratios.length;
  const avgRatio = ratios.reduce((s, r) => s + r, 0) / ratios.length;
  const visibleEffPct = Math.round(eff * 10) / 10;
  const hiddenDelta = Math.round((row.score - visibleEffPct) * 10) / 10;

  const visibleCount = row.testcases.length;
  const hiddenCount = totalTestcases - visibleCount;
  let estHid: number | null = null;
  if (visibleCount > 0 && hiddenCount > 0 && ratios.length === visibleCount) {
    const rawEst = (totalTestcases * row.score - visibleCount * eff) / hiddenCount;
    estHid = Math.round(Math.min(100, Math.max(0, rawEst)) * 100) / 100;
  }

  return { visibleEffPct, estHid, hiddenDelta, avgRatio: Math.round(avgRatio * 1000) / 1000 };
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

/** 10 道算子的榜首争夺与动态 tbest 碎片余量总览 */
export interface OperatorBattle {
  slug: string;
  problemId: string;
  title: string;
  difficulty: number;
  crownBonus: number;
  rankedCount: number;
  attemptCount: number;
  passCount: number;
  passRate: number;
  submissionCount: number;
  leader: ProblemRow | null;
  runnerUp: ProblemRow | null;
  leadMargin: number | null;
  /** 100 − #1得分：反映 50 个用例 tbest 在各队间的分散程度（越大说明仍有综合泛化提升空间） */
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
    return {
      slug: pb.meta.slug,
      problemId: pb.meta.id,
      title: pb.meta.title,
      difficulty: pb.meta.difficulty,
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
  /** 公开 5 用例均效率 (avg 100 * tbest / time) */
  visibleEffPct: number | null;
  /** 反推的隐藏用例平均得分 est_hid */
  estHid: number | null;
  /** 综合得分 − 公开均效率（透视 45 个隐藏用例泛化偏差） */
  hiddenDelta: number | null;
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
      ? visibleEfficiencyOf(row, pb.meta.totalTestcases)
      : { visibleEffPct: null, estHid: null, hiddenDelta: null, avgRatio: null };
    return {
      slug: pb.meta.slug,
      title: pb.meta.title,
      difficulty: diff,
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
 * 实时变化事件：严格区分「真实提交刷分」「单题榜首易主」与「tbest 破纪录引发全场重算」，
 * 避免某用例 tbest 刷新导致全题几百支未提交队伍被动掉分刷屏。
 */
export type LiveChangeKind = 'submit' | 'crown' | 'tbest';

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
  /** 附加说明（如 tbest 刷新详情 / 榜首奖励转移） */
  detail?: string;
  detectedAt: number;
}

export function diffSnapshots(prev: Snapshot, next: Snapshot, now = Date.now()): LiveChange[] {
  const out: LiveChange[] = [];
  const prevProbs = new Map(prev.problems.map((p) => [p.meta.slug, p]));
  const problemsWithTbestShift = new Set<string>();

  // 1) 单题榜分析：检测公开 tbest 刷新、隐含隐藏用例 tbest 重算、榜首易主、以及真实提交
  for (const pb of next.problems) {
    const oldPb = prevProbs.get(pb.meta.slug);
    if (!oldPb) continue;

    // 1a) 公开 5 用例 tbest 直接变化
    const visibleShifts: string[] = [];
    for (let i = 0; i < pb.meta.visibleTestcases.length; i++) {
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

    // 1c) 逐队区分「真提交」vs「未提交但被动掉分（隐藏用例 tbest 被卷低）」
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

      if (submittedChanged || scoreDelta > 0.005) {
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
      } else if (scoreDelta < -0.005) {
        // submittedAt 没变却掉分 → 必然是该题某个用例 tbest 刷新引发的被动重算
        passiveDrops.push(scoreDelta);
      }
    }

    if (visibleShifts.length > 0 || passiveDrops.length >= 3) {
      problemsWithTbestShift.add(pb.meta.slug);
      passiveDrops.sort((a, b) => a - b);
      const medDrop = passiveDrops.length ? passiveDrops[Math.floor(passiveDrops.length / 2)]! : null;
      const detailParts: string[] = [];
      if (visibleShifts.length) detailParts.push(visibleShifts.join('；'));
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

  // 2) 总榜分析：过滤因 tbest 导致的纯被动掉分，仅保留真实提交 / 涨分 / 新上榜
  const prevTotal = new Map(prev.total.rows.map((r) => [r.teamKey, r]));
  for (const r of next.total.rows) {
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
    const crownSwung = r.leaderBonus !== old.leaderBonus;

    // 只有真正涨分、有新提交、或榜首奖励变动才记录总榜变更；忽略纯 tbest 被动重算掉分
    if (scoreDelta > 0.01 || (didSubmit && Math.abs(scoreDelta) > 0.01) || crownSwung) {
      // 如果没有任何新提交且是因为 tbest 重算导致的纯掉分，跳过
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

  const priority: Record<LiveChangeKind, number> = { crown: 0, tbest: 1, submit: 2 };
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

/** 单题 5 个公开用例当前最优耗时持有者溯源（仅统计有效 Pass 提交） */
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
  holders: CaseLeaderHolder[];
}

export function visibleCaseLeaders(pb: ProblemBoard): VisibleCaseLeader[] {
  const passRows = pb.rows.filter((r) => (!r.status || r.status === 'Pass') && r.score > 0);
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
      return { index: tc.index, id: tc.id, caseId: tc.caseId, tbest: tc.tbest, fastestTime: null, holders: [] };
    }
    const tol = Math.max(0.005, bestTime * 0.003);
    const holders = candidates
      .filter((c) => c.time <= bestTime + tol)
      .sort((a, b) => a.time - b.time || a.rank - b.rank)
      .slice(0, 3);
    return {
      index: tc.index,
      id: tc.id,
      caseId: tc.caseId,
      tbest: tc.tbest,
      fastestTime: bestTime,
      holders,
    };
  });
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

/** 两支队伍全题横向 PK（分差、加权分差、榜首奖励差与 5 公开用例对比） */
export interface TeamCompareProblem {
  slug: string;
  title: string;
  difficulty: number;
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

  const items: TeamCompareProblem[] = snap.problems.map((pb) => {
    const rowA = pb.rows.find((r) => r.teamKey === teamA.teamKey) ?? null;
    const rowB = pb.rows.find((r) => r.teamKey === teamB.teamKey) ?? null;
    const diff = pb.meta.difficulty;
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
    if (scoreDiff > 0.005) winsA += 1;
    else if (scoreDiff < -0.005) winsB += 1;
    else ties += 1;

    const effA = rowA ? visibleEfficiencyOf(rowA, pb.meta.totalTestcases) : null;
    const effB = rowB ? visibleEfficiencyOf(rowB, pb.meta.totalTestcases) : null;
    const estHidA = effA?.estHid ?? null;
    const estHidB = effB?.estHid ?? null;
    const estHidDiff = estHidA != null && estHidB != null ? Math.round((estHidA - estHidB) * 100) / 100 : null;

    return {
      slug: pb.meta.slug,
      title: pb.meta.title,
      difficulty: diff,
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

/** 明显藏分 / 异常回撤综合预警（合并服务端观测峰值回撤 + 官方曾过题现 0 分 + 高均分异常低分） */
export type SandbagReason = 'peak_drop' | 'passed_now_zero' | 'score_outlier';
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
    const posCells: { slug: string; title: string; diff: number; score: number }[] = [];
    const zeroCells: { slug: string; title: string; diff: number; status: string }[] = [];

    for (const pb of snap.problems) {
      const c = r.problems[pb.meta.slug];
      if (!c) continue;
      if (c.score > 0) {
        posCells.push({ slug: pb.meta.slug, title: pb.meta.title, diff: pb.meta.difficulty, score: c.score });
      } else {
        zeroCells.push({ slug: pb.meta.slug, title: pb.meta.title, diff: pb.meta.difficulty, status: c.status || '0分' });
      }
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

    // 1) 服务端明确观测到的历史峰值回撤（最高置信度）
    if (teamPeakMap) {
      for (const [slug, alert] of teamPeakMap) {
        const pb = probBySlug.get(slug);
        if (!pb || alert.peakScore == null) continue;
        const cur = r.problems[slug]?.score ?? 0;
        const gain = Math.max(0, (alert.peakScore - cur) * pb.meta.difficulty);
        if (gain < 20) continue;
        seenSlugs.add(slug);
        items.push({
          slug,
          title: pb.meta.title,
          difficulty: pb.meta.difficulty,
          currentScore: cur,
          currentStatus: alert.currentStatus || (cur > 0 ? 'Pass' : '0分'),
          peakScore: alert.peakScore,
          estScore: alert.peakScore,
          estWeightedGain: Math.round(gain * 100) / 100,
          reason: 'peak_drop',
        });
      }
    }

    // 2) 官方 passCount > 当前有效正分题数：说明曾通过但最新提交为 0 分 / RE / TLE / WA / CE
    const hiddenPassedCount = Math.max(0, r.passCount - posCells.length);
    if (hiddenPassedCount > 0 && normalAvg != null && normalAvg >= 45) {
      const remainingZero = zeroCells
        .filter((z) => !seenSlugs.has(z.slug))
        .sort((a, b) => b.diff - a.diff);
      const countToPick = Math.max(0, hiddenPassedCount - items.filter((i) => i.currentScore <= 0).length);
      for (const z of remainingZero.slice(0, countToPick)) {
        const gain = Math.round(normalAvg * z.diff * 100) / 100;
        seenSlugs.add(z.slug);
        items.push({
          slug: z.slug,
          title: z.title,
          difficulty: z.diff,
          currentScore: 0,
          currentStatus: z.status,
          peakScore: null,
          estScore: normalAvg,
          estWeightedGain: gain,
          reason: 'passed_now_zero',
        });
      }
    }

    // 3) 高均分队伍（≥6 题正分、中位数 ≥65）存在极低正分（<20 且低于中位数 45 分以上）
    if (posCells.length >= 6 && posMedian != null && posMedian >= 65 && normalAvg != null) {
      for (const pc of posCells) {
        if (seenSlugs.has(pc.slug)) continue;
        if (pc.score < 20 && pc.score < posMedian - 45) {
          const gain = Math.round((normalAvg - pc.score) * pc.diff * 100) / 100;
          if (gain < 60) continue;
          seenSlugs.add(pc.slug);
          items.push({
            slug: pc.slug,
            title: pc.title,
            difficulty: pc.diff,
            currentScore: pc.score,
            currentStatus: 'Pass',
            peakScore: null,
            estScore: normalAvg,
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
    const hasPassedZero = items.some((i) => i.reason === 'passed_now_zero');

    // 只把“明显藏分 / 有实质排名威胁”的队伍贴出来做预警，避免尾部噪音刷屏
    const isObvious =
      (hasPeakDrop && (estimatedGain >= 60 || estimatedRank <= 120)) ||
      (hasPassedZero && (estimatedRank <= 50 || (r.rank <= 150 && estimatedGain >= 130))) ||
      (!hasPeakDrop && !hasPassedZero && estimatedRank <= 60 && estimatedGain >= 100);

    if (!isObvious) continue;

    const confidence: SandbagConfidence =
      hasPeakDrop || (hasPassedZero && (estimatedRank <= 30 || estimatedGain >= 180)) ? 'confirmed' : 'high';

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
