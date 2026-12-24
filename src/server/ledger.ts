// 全量队伍 × 全量题目行为追踪与历史峰值账本（SQLite 驱动，DO ctx.storage.sql 与 Bun bun:sqlite 共用）。
//
// 针对 CANNJudge ranking_submission_mode = "latest" 的特性：
//   1. 记录每队每题每一次真实提交 / 状态切换 / 主动降分 / 亮牌恢复（跳过他人刷新 tbest 导致的被动掉分噪音）；
//   2. 维护 team_problem_peaks 历史峰值表，捕捉「故意刷低分 / 交 RE/TLE/WA 藏后手」前的真实高分与 est_hid；
//   3. 自动打标行为意图（sandbag / probe / restore / hidden_gain / visible_spike / crown / pb / new / submit）；
//   4. 记录每轮总榜提交数增量（subs_delta），即便队伍在巡检间隔内快速试探并切回，也能捕捉提交爆发。
import { computeSubmissionCadence } from '../shared/cadence.ts';
import { TZ_OFFSET_MS } from '../shared/format.ts';
import { downsampleHistoryPoints } from '../shared/history.ts';
import { computeCutoffs, problemBatchOf, problemScoringScope, visibleEfficiencyOf } from '../shared/insights.ts';
import { BATCH1_END_MS, dailyTeamQuotaForTime } from '../shared/schedule.ts';
import type {
  BatchArchiveMeta,
  BatchArchivePayload,
  BatchArchiveTeam,
  ChangeSignal,
  ChangesPayload,
  HistoryPoint,
  PenaltiesPayload,
  PenaltyEventRecord,
  PenaltyProblemSnapshot,
  PenaltyTeamRecord,
  PenaltyTrigger,
  ProblemChangeRecord,
  ProblemMeta,
  ProblemRow,
  SandbagAlert,
  ScoringScope,
  Snapshot,
  SubmissionCadence,
  SubmissionTick,
  TeamHistoryPayload,
  TeamProblemPeak,
  TotalChangeRecord,
  TotalRow,
} from '../shared/types.ts';

export type SqlParam = string | number | null | Uint8Array;

export interface SqlDriver {
  exec(sql: string, ...params: SqlParam[]): void;
  query<T extends Record<string, unknown>>(sql: string, ...params: SqlParam[]): T[];
}

const MAX_PROBLEM_CHANGES = 250_000;
const MAX_TOTAL_CHANGES = 150_000;
const MAX_PENALTY_EVENTS = 10_000;
const TICK_MIN_INTERVAL_MS = 120_000;
const TICK_RETENTION_MS = 14 * 86_400_000;
const PENALTY_WAVE_WINDOW_MS = 6 * 3_600_000;

const VALID_SIGNALS = new Set<ChangeSignal>([
  'crown',
  'revoked',
  'sandbag',
  'probe',
  'restore',
  'hidden_gain',
  'visible_spike',
  'case_drop',
  'case_adapt',
  'pb',
  'new',
  'submit',
]);

const TRIGGER_PRIORITY: Record<PenaltyTrigger, number> = {
  team_vanished: 0,
  subs_rollback: 1,
  problem_removed: 2,
  time_rollback: 3,
  peak_archive: 4,
};

const VALID_TRIGGERS = new Set<PenaltyTrigger>([
  'team_vanished',
  'subs_rollback',
  'problem_removed',
  'time_rollback',
  'peak_archive',
]);

const bjDayOf = (ms: number) => new Date(ms + TZ_OFFSET_MS).toISOString().slice(0, 10);
const bjDayStartMs = (ymd: string) => Date.parse(`${ymd}T00:00:00+08:00`);

interface ProblemChangeRowDb extends Record<string, unknown> {
  id: number;
  detected_at: number;
  team_key: string;
  team_name: string;
  slug: string;
  problem_title: string;
  difficulty: number;
  rank: number;
  prev_rank: number | null;
  score: number;
  prev_score: number | null;
  visible_eff: number | null;
  prev_visible_eff: number | null;
  est_hid: number | null;
  prev_est_hid: number | null;
  submitter: string;
  status: string;
  prev_status: string | null;
  submitted_at: string | null;
  signal: string;
  signal_note: string;
  subs_delta: number;
  cases_json: string | null;
}

interface PeakRowDb extends Record<string, unknown> {
  team_key: string;
  slug: string;
  team_name: string;
  problem_title: string;
  difficulty: number;
  peak_score: number;
  peak_est_hid: number | null;
  peak_visible_eff: number | null;
  peak_rank: number | null;
  peak_at: number;
  peak_submitted_at: string | null;
  peak_submitter: string;
  peak_cases_json: string | null;
  visible_count?: number;
}

interface TotalChangeRowDb extends Record<string, unknown> {
  id: number;
  detected_at: number;
  team_key: string;
  team_name: string;
  rank: number;
  prev_rank: number | null;
  score: number;
  prev_score: number | null;
  weighted_score: number;
  leader_bonus: number;
  pass_count: number;
  submission_count: number;
  subs_delta: number;
}

interface TotalPeakRowDb extends Record<string, unknown> {
  team_key: string;
  team_name: string;
  display_id: number | null;
  peak_score: number;
  peak_weighted: number;
  peak_rank: number | null;
  peak_at: number;
  last_score: number;
  last_weighted: number;
  last_rank: number | null;
  last_pass_count: number;
  last_subs: number;
  last_seen_at: number;
  last_problems_json: string | null;
}

interface PendingVanishedRowDb extends Record<string, unknown> {
  team_key: string;
  team_name: string;
  display_id: number | null;
  first_missing_at: number;
  miss_count: number;
  before_rank: number | null;
  before_score: number | null;
  before_weighted: number | null;
  before_pass_count: number | null;
  before_subs: number | null;
  before_problems_json: string | null;
}

interface PenaltyTeamRowDb extends Record<string, unknown> {
  team_key: string;
  team_name: string;
  display_id: number | null;
  first_detected_at: number;
  last_detected_at: number;
  triggers_json: string;
  before_rank: number | null;
  before_score: number | null;
  before_weighted: number | null;
  before_pass_count: number | null;
  before_subs: number | null;
  peak_total_score: number | null;
  peak_rank: number | null;
  peak_weighted_score: number | null;
  peak_at: number | null;
  after_rank: number | null;
  after_score: number | null;
  after_pass_count: number | null;
  after_subs: number | null;
  subs_dropped: number;
  affected_slugs_json: string;
  before_problems_json: string;
  note: string;
  event_count: number;
}

interface PenaltyEventRowDb extends Record<string, unknown> {
  id: number;
  detected_at: number;
  team_key: string;
  team_name: string;
  trigger: string;
  before_score: number | null;
  after_score: number | null;
  before_rank: number | null;
  after_rank: number | null;
  subs_dropped: number;
  affected_slugs_json: string;
  note: string;
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as T[]) : [];
  } catch {
    return [];
  }
}

function parseTriggers(raw: string | null | undefined): PenaltyTrigger[] {
  const uniq = new Set<PenaltyTrigger>();
  for (const item of parseJsonArray<string>(raw)) {
    if (VALID_TRIGGERS.has(item as PenaltyTrigger)) uniq.add(item as PenaltyTrigger);
  }
  return [...uniq].sort((a, b) => TRIGGER_PRIORITY[a] - TRIGGER_PRIORITY[b]);
}

function mergeTriggers(a: readonly PenaltyTrigger[], b: readonly PenaltyTrigger[]): PenaltyTrigger[] {
  const uniq = new Set<PenaltyTrigger>([...a, ...b]);
  return [...uniq].sort((x, y) => TRIGGER_PRIORITY[x] - TRIGGER_PRIORITY[y]);
}

function parseProblemsSnapshot(raw: string | null | undefined): Record<string, PenaltyProblemSnapshot> {
  if (!raw) return {};
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
    const out: Record<string, PenaltyProblemSnapshot> = {};
    for (const [slug, v] of Object.entries(obj as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const rec = v as Record<string, unknown>;
      const score = Number(rec.score);
      if (!Number.isFinite(score)) continue;
      out[slug] = {
        title: String(rec.title || slug),
        difficulty: Math.max(1, Math.round(Number(rec.difficulty) || 1)),
        score: Math.round(score * 100) / 100,
        rank: rec.rank == null ? null : Number(rec.rank),
      };
    }
    return out;
  } catch {
    return {};
  }
}

function buildProblemsSnapshot(
  row: TotalRow | undefined,
  probMetaBySlug: ReadonlyMap<string, Pick<ProblemMeta, 'title' | 'difficulty'>>,
): Record<string, PenaltyProblemSnapshot> {
  if (!row) return {};
  const out: Record<string, PenaltyProblemSnapshot> = {};
  for (const [slug, cell] of Object.entries(row.problems)) {
    if (!cell || cell.score <= 0) continue;
    const meta = probMetaBySlug.get(slug);
    out[slug] = {
      title: meta?.title ?? slug,
      difficulty: meta?.difficulty ?? 1,
      score: Math.round(cell.score * 100) / 100,
      rank: Number.isFinite(cell.rank) ? cell.rank : null,
    };
  }
  return out;
}

function medianOf(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const val = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return Math.round(val * 100) / 100;
}

function mapPenaltyEvent(r: PenaltyEventRowDb): PenaltyEventRecord {
  const rawTrigger = String(r.trigger) as PenaltyTrigger;
  return {
    id: Number(r.id),
    detectedAt: Number(r.detected_at),
    teamKey: String(r.team_key),
    teamName: String(r.team_name),
    trigger: VALID_TRIGGERS.has(rawTrigger) ? rawTrigger : 'subs_rollback',
    beforeScore: r.before_score == null ? null : Number(r.before_score),
    afterScore: r.after_score == null ? null : Number(r.after_score),
    beforeRank: r.before_rank == null ? null : Number(r.before_rank),
    afterRank: r.after_rank == null ? null : Number(r.after_rank),
    subsDropped: Number(r.subs_dropped || 0),
    affectedSlugs: parseJsonArray<string>(r.affected_slugs_json),
    note: String(r.note || ''),
  };
}

function parseCasesJson(raw: string | null): (number | null)[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map((x) => (typeof x === 'number' && Number.isFinite(x) ? x : null)) : [];
  } catch {
    return [];
  }
}

function casesOf(row: ProblemRow): (number | null)[] {
  return row.testcases.map((t) =>
    t.time != null && t.time > 0 && (!t.status || t.status === 'Pass') ? t.time : null,
  );
}

function casesChanged(a: (number | null)[], b: (number | null)[]): boolean {
  if (a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x == null && y == null) continue;
    if (x == null || y == null) return true;
    if (Math.abs(x - y) > 0.005) return true;
  }
  return false;
}

function mapProblemChange(r: ProblemChangeRowDb): ProblemChangeRecord {
  const rawSig = String(r.signal) as ChangeSignal;
  return {
    id: Number(r.id),
    detectedAt: Number(r.detected_at),
    teamKey: String(r.team_key),
    teamName: String(r.team_name),
    slug: String(r.slug),
    problemTitle: String(r.problem_title),
    difficulty: Number(r.difficulty),
    rank: Number(r.rank),
    prevRank: r.prev_rank == null ? null : Number(r.prev_rank),
    score: Number(r.score),
    prevScore: r.prev_score == null ? null : Number(r.prev_score),
    visibleEff: r.visible_eff == null ? null : Number(r.visible_eff),
    prevVisibleEff: r.prev_visible_eff == null ? null : Number(r.prev_visible_eff),
    estHid: r.est_hid == null ? null : Number(r.est_hid),
    prevEstHid: r.prev_est_hid == null ? null : Number(r.prev_est_hid),
    submitter: String(r.submitter || ''),
    status: String(r.status || 'Pass'),
    prevStatus: r.prev_status == null ? null : String(r.prev_status),
    submittedAt: r.submitted_at == null ? null : String(r.submitted_at),
    signal: VALID_SIGNALS.has(rawSig) ? rawSig : 'submit',
    signalNote: String(r.signal_note || ''),
    subsDelta: Number(r.subs_delta || 0),
    casesUs: parseCasesJson(r.cases_json),
  };
}

function mapPeak(r: PeakRowDb): TeamProblemPeak {
  return {
    teamKey: String(r.team_key),
    teamName: String(r.team_name),
    slug: String(r.slug),
    problemTitle: String(r.problem_title),
    difficulty: Number(r.difficulty),
    peakScore: Number(r.peak_score),
    peakEstHid: r.peak_est_hid == null ? null : Number(r.peak_est_hid),
    peakVisibleEff: r.peak_visible_eff == null ? null : Number(r.peak_visible_eff),
    peakRank: r.peak_rank == null ? null : Number(r.peak_rank),
    peakAt: Number(r.peak_at),
    peakSubmittedAt: r.peak_submitted_at == null ? null : String(r.peak_submitted_at),
    peakSubmitter: String(r.peak_submitter || ''),
    peakCasesUs: parseCasesJson(r.peak_cases_json),
    peakVisibleCount: r.visible_count != null ? Number(r.visible_count) : undefined,
  };
}

function mapTotalChange(r: TotalChangeRowDb): TotalChangeRecord {
  return {
    id: Number(r.id),
    detectedAt: Number(r.detected_at),
    teamKey: String(r.team_key),
    teamName: String(r.team_name),
    rank: Number(r.rank),
    prevRank: r.prev_rank == null ? null : Number(r.prev_rank),
    score: Number(r.score),
    prevScore: r.prev_score == null ? null : Number(r.prev_score),
    weightedScore: Number(r.weighted_score),
    leaderBonus: Number(r.leader_bonus),
    passCount: Number(r.pass_count),
    submissionCount: Number(r.submission_count),
    subsDelta: Number(r.subs_delta || 0),
  };
}

function shortSt(st: string): string {
  const s = st.toLowerCase();
  if (s.includes('compile')) return 'CE';
  if (s.includes('wrong')) return 'WA';
  if (s.includes('time')) return 'TLE';
  if (s.includes('memory')) return 'MLE';
  if (s.includes('runtime')) return 'RE';
  return st;
}

/** 根据前后状态、得分、est_hid / 分批均分、公开均分与同代历史峰值推断客观可解释的行为意图标签 */
export function classifySubmissionSignal(input: {
  isNew: boolean;
  wonCrown: boolean;
  prevScore: number | null;
  score: number;
  prevStatus: string | null;
  status: string;
  prevVisibleEff: number | null;
  visibleEff: number | null;
  prevEstHid: number | null;
  estHid: number | null;
  prevPeakScore: number | null;
  prevPeakVisibleCount?: number | null;
  visibleCount?: number;
  prevVisibleCount?: number;
  releasedNewCases?: boolean;
  timeRollback?: boolean;
  scoringScope?: ScoringScope;
  prevBatchEffs?: (number | null)[];
  batchEffs?: (number | null)[];
  subsDelta: number;
}): { signal: ChangeSignal; note: string } {
  const {
    isNew,
    wonCrown,
    prevScore,
    score,
    prevStatus,
    status,
    prevVisibleEff,
    visibleEff,
    prevEstHid,
    estHid,
    prevPeakScore,
    prevPeakVisibleCount,
    visibleCount,
    prevVisibleCount,
    releasedNewCases = false,
    timeRollback = false,
    scoringScope = 'all_50',
    prevBatchEffs,
    batchEffs,
    subsDelta,
  } = input;

  const isFailed = score <= 0 || status !== 'Pass';
  const wasFailed = prevScore != null && (prevScore <= 0 || (prevStatus != null && prevStatus !== 'Pass'));
  const scoreDelta = prevScore != null ? Math.round((score - prevScore) * 100) / 100 : null;
  const visDelta =
    visibleEff != null && prevVisibleEff != null ? Math.round((visibleEff - prevVisibleEff) * 10) / 10 : null;
  const hidDelta = estHid != null && prevEstHid != null ? Math.round((estHid - prevEstHid) * 100) / 100 : null;
  const samePeakGen =
    prevPeakVisibleCount == null || visibleCount == null || prevPeakVisibleCount === visibleCount;

  // 提交时间戳倒流：上游撤销/作废了最新提交并回滚至更早一次提交，绝不能误判为藏分或主动 Probe
  if (!isNew && timeRollback) {
    const scorePart =
      prevScore != null
        ? `${prevScore.toFixed(2)} → ${isFailed ? shortSt(status) : score.toFixed(2)}`
        : isFailed
          ? shortSt(status)
          : score.toFixed(2);
    return {
      signal: 'revoked',
      note: `${scorePart}（提交时间回滚，疑原最新提交被撤销）`,
    };
  }

  if (wonCrown) {
    return {
      signal: 'crown',
      note: prevScore != null ? `${prevScore.toFixed(2)} → ${score.toFixed(2)} 夺得单题榜首` : `首次上榜即夺冠 (${score.toFixed(2)})`,
    };
  }

  if (isNew) {
    if (isFailed) {
      return { signal: 'probe', note: `首次试探提交：${shortSt(status)} (0 分)` };
    }
    return {
      signal: 'new',
      note: estHid != null ? `首次上榜 ${score.toFixed(2)}（估隐 ${estHid.toFixed(2)}）` : `首次上榜 ${score.toFixed(2)}`,
    };
  }

  // 0) 恰逢第二批新测试点公开扩容：严禁把正常分母扩容导致的降分误判为藏分
  if (releasedNewCases) {
    const spanTag =
      prevVisibleCount != null && visibleCount != null ? `公开用例 ${prevVisibleCount}→${visibleCount}` : '新批次放点';
    if (isFailed) {
      return {
        signal: 'case_drop',
        note: `${spanTag}，提交后变为 ${shortSt(status)}（新测试点未通过）`,
      };
    }
    if (scoreDelta != null && scoreDelta <= -3) {
      return {
        signal: 'case_drop',
        note: `${spanTag}，得分 ${prevScore!.toFixed(2)} → ${score.toFixed(2)}（${scoreDelta.toFixed(2)}，新测试点拉低均分）`,
      };
    }
    return {
      signal: 'case_adapt',
      note: `${spanTag}，重交适配后 ${prevScore != null ? `${prevScore.toFixed(2)} → ` : ''}${score.toFixed(2)}`,
    };
  }

  // 1) 同代公开用例下，明确观测到高分后仍为 Pass（得分 > 0）却主动大幅降分（排除 CE/WA/RE/TLE 报错提交与放点跨代）
  if (samePeakGen && !isFailed && prevScore != null && prevScore >= 30 && scoreDelta != null && scoreDelta <= -8) {
    return {
      signal: 'sandbag',
      note: `${prevScore.toFixed(2)} → ${score.toFixed(2)}（Pass 主动降分 ${scoreDelta.toFixed(2)}，疑藏后手）`,
    };
  }

  // 2) 报错 / 异常状态提交或状态切换（RE / TLE / WA / CE，归类为 Probe/调试而非藏分）
  if (isFailed) {
    if (prevScore != null && prevScore >= 30) {
      return {
        signal: 'probe',
        note: `Pass ${prevScore.toFixed(2)} → ${shortSt(status)}（报错/调试或 Probe${subsDelta > 1 ? `，本轮 +${subsDelta} 次提交` : ''}）`,
      };
    }
    if (prevStatus && prevStatus !== status) {
      return {
        signal: 'probe',
        note: `${shortSt(prevStatus)} → ${shortSt(status)}（状态切换探测${subsDelta > 1 ? `，本轮 +${subsDelta} 次提交` : ''}）`,
      };
    }
    return {
      signal: 'probe',
      note: `持续 ${shortSt(status)} 调试/探测${subsDelta > 1 ? `（本轮 +${subsDelta} 次提交）` : ''}`,
    };
  }

  // 3) 从失败/低分大幅恢复高分（亮牌；仅同代峰值对比）
  if (
    (wasFailed && score >= 40) ||
    (samePeakGen && scoreDelta != null && scoreDelta >= 12 && prevPeakScore != null && prevScore != null && prevScore < prevPeakScore - 8)
  ) {
    return {
      signal: 'restore',
      note: wasFailed
        ? `从 ${shortSt(prevStatus || '0分')} 恢复至 ${score.toFixed(2)}${estHid != null ? `（估隐 ${estHid.toFixed(2)}）` : ''}`
        : `从 ${prevScore!.toFixed(2)} 亮牌拉回至 ${score.toFixed(2)} (+${scoreDelta!.toFixed(2)})`,
    };
  }

  // 4) 第二批（仅已公开点判分）多波次对比：最新一波 10 个测试点的适配提分 / 承压回落
  if (scoringScope === 'visible_only' && batchEffs && batchEffs.length >= 2) {
    const latestIdx = batchEffs.length - 1;
    const latestEff = batchEffs[latestIdx] ?? null;
    const prevLatestEff = prevBatchEffs?.[latestIdx] ?? null;
    const earlierValid = batchEffs.slice(0, latestIdx).filter((x): x is number => x != null);
    const earlierAvg = earlierValid.length ? earlierValid.reduce((s, x) => s + x, 0) / earlierValid.length : null;
    if (latestEff != null && prevLatestEff != null) {
      const waveDelta = Math.round((latestEff - prevLatestEff) * 10) / 10;
      if (waveDelta >= 5 && scoreDelta != null && scoreDelta > 0.2) {
        return {
          signal: 'case_adapt',
          note: `第 ${latestIdx + 1} 批新用例均分 +${waveDelta.toFixed(1)}（${prevLatestEff.toFixed(1)}→${latestEff.toFixed(1)}），新点适配显著提速`,
        };
      }
      if (waveDelta <= -6) {
        return {
          signal: 'case_drop',
          note: `第 ${latestIdx + 1} 批新用例均分 ${waveDelta.toFixed(1)}（${prevLatestEff.toFixed(1)}→${latestEff.toFixed(1)}）`,
        };
      }
    } else if (latestEff != null && earlierAvg != null && earlierAvg - latestEff >= 20 && scoreDelta != null && scoreDelta < -2) {
      return {
        signal: 'case_drop',
        note: `新批均分 ${latestEff.toFixed(1)} 明显低于前批均分 ${earlierAvg.toFixed(1)}（疑新点泛化承压）`,
      };
    }
  }

  // 5) 第一批（全 50 用例实时判分）：公开几乎没变但 est_hid 大幅波动 → 隐藏用例探测/突破
  if (scoringScope === 'all_50' && visDelta != null && hidDelta != null && Math.abs(visDelta) < 1.5 && Math.abs(hidDelta) >= 5) {
    if (hidDelta < 0) {
      return {
        signal: 'probe',
        note: `公开几乎不变 (${visDelta >= 0 ? '+' : ''}${visDelta.toFixed(1)}) 但估隐 ${hidDelta.toFixed(2)}（疑探隐藏用例）`,
      };
    }
    return {
      signal: 'hidden_gain',
      note: `公开 ${visDelta >= 0 ? '+' : ''}${visDelta.toFixed(1)} · 估隐 +${hidDelta.toFixed(2)}（隐藏用例专项突破）`,
    };
  }

  // 6) 第一批：隐藏用例显著提速 vs 公开用例专项冲刺
  if (scoringScope === 'all_50' && scoreDelta != null && scoreDelta > 0.2 && hidDelta != null && visDelta != null) {
    if (hidDelta >= 1.5 && hidDelta > visDelta + 1.0) {
      return {
        signal: 'hidden_gain',
        note: `估隐 +${hidDelta.toFixed(2)}（公开 ${visDelta >= 0 ? '+' : ''}${visDelta.toFixed(1)}），隐藏泛化显著增强`,
      };
    }
    if (visDelta >= 2.0 && visDelta > hidDelta + 1.5) {
      return {
        signal: 'visible_spike',
        note: `公开 +${visDelta.toFixed(1)}（估隐 ${hidDelta >= 0 ? '+' : ''}${hidDelta.toFixed(2)}），疑似主攻公开用例 / tbest`,
      };
    }
  }

  // 7) 刷新同代观测队史最高分
  if (samePeakGen && prevPeakScore != null && score > prevPeakScore + 0.05) {
    return {
      signal: 'pb',
      note: `刷新历史峰值 ${prevPeakScore.toFixed(2)} → ${score.toFixed(2)} (+${(score - prevPeakScore).toFixed(2)})`,
    };
  }

  // 8) 主动小幅降分 / 高频连交未创新高
  if (scoreDelta != null && scoreDelta < -0.5) {
    return {
      signal: 'probe',
      note: `${prevScore!.toFixed(2)} → ${score.toFixed(2)} (${scoreDelta.toFixed(2)}，疑似实验/探测提交)`,
    };
  }
  if (subsDelta >= 3 && (scoreDelta == null || scoreDelta <= 0.05)) {
    return {
      signal: 'probe',
      note: `本轮连交 +${subsDelta} 次未涨分（疑似调试或 Probe）`,
    };
  }

  return {
    signal: 'submit',
    note:
      scoreDelta != null && Math.abs(scoreDelta) >= 0.01
        ? `${prevScore!.toFixed(2)} → ${score.toFixed(2)} (${scoreDelta > 0 ? `+${scoreDelta.toFixed(2)}` : scoreDelta.toFixed(2)})`
        : `重交保持 ${score.toFixed(2)}`,
  };
}

export class ChangeLedger {
  private trackedSince: number | null = null;
  private peakCache = new Map<string, { score: number; visibleCount: number }>();
  private peakTeams = new Set<string>();
  private totalPeakCache = new Map<
    string,
    { peakScore: number; lastScore: number; lastSubs: number; lastPass: number; teamName: string }
  >();
  private pendingVanishedCount = 0;
  private dailyDay = '';
  private dailyBaseCache = new Map<string, number>();
  private archivedBatches = new Set<string>();
  private writesSincePrune = 0;
  private lastTickAt = 0;
  private ticksSincePrune = 0;
  private historyCache: { at: number; totalPoints: number; points: HistoryPoint[] } | null = null;

  constructor(
    private db: SqlDriver,
    private pollIntervalSec = 150,
  ) {
    this.initSchema();
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS ledger_meta (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      )
    `);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS problem_changes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        detected_at INTEGER NOT NULL,
        team_key TEXT NOT NULL,
        team_name TEXT NOT NULL,
        slug TEXT NOT NULL,
        problem_title TEXT NOT NULL,
        difficulty INTEGER NOT NULL,
        rank INTEGER NOT NULL,
        prev_rank INTEGER,
        score REAL NOT NULL,
        prev_score REAL,
        visible_eff REAL,
        prev_visible_eff REAL,
        est_hid REAL,
        prev_est_hid REAL,
        submitter TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'Pass',
        prev_status TEXT,
        submitted_at TEXT,
        signal TEXT NOT NULL DEFAULT 'submit',
        signal_note TEXT NOT NULL DEFAULT '',
        subs_delta INTEGER NOT NULL DEFAULT 0,
        cases_json TEXT
      )
    `);
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_pc_team_time ON problem_changes (team_key, detected_at DESC, id DESC)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_pc_slug_time ON problem_changes (slug, detected_at DESC, id DESC)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_pc_sig_time ON problem_changes (signal, detected_at DESC, id DESC)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_pc_time ON problem_changes (detected_at DESC, id DESC)');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS team_problem_peaks (
        team_key TEXT NOT NULL,
        slug TEXT NOT NULL,
        team_name TEXT NOT NULL,
        problem_title TEXT NOT NULL,
        difficulty INTEGER NOT NULL,
        peak_score REAL NOT NULL,
        peak_est_hid REAL,
        peak_visible_eff REAL,
        peak_rank INTEGER,
        peak_at INTEGER NOT NULL,
        peak_submitted_at TEXT,
        peak_submitter TEXT NOT NULL DEFAULT '',
        peak_cases_json TEXT,
        visible_count INTEGER NOT NULL DEFAULT 5,
        PRIMARY KEY (team_key, slug)
      )
    `);
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_tpp_team ON team_problem_peaks (team_key)');

    // 兼容存量 SQLite：补充 team_problem_peaks.visible_count 列
    const peakCols = this.db.query<{ name: string }>('PRAGMA table_info(team_problem_peaks)');
    if (!peakCols.some((c) => String(c.name) === 'visible_count')) {
      this.db.exec('ALTER TABLE team_problem_peaks ADD COLUMN visible_count INTEGER NOT NULL DEFAULT 5');
    }

    // 每日队伍提交基线表（按北京时间自然日记录每队当日首帧 submission_count，用于精准计算「今日已交 X/100」）
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS daily_team_baselines (
        bj_day TEXT NOT NULL,
        team_key TEXT NOT NULL,
        base_subs INTEGER NOT NULL,
        first_at INTEGER NOT NULL,
        PRIMARY KEY (bj_day, team_key)
      )
    `);
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_dtb_day ON daily_team_baselines (bj_day)');

    // 批次终榜冻结归档表（12-28 23:59 自动封存第一批终榜，防第二批变更或跨赛段查验）
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS batch_archives (
        batch_id TEXT PRIMARY KEY,
        archived_at INTEGER NOT NULL,
        meta_json TEXT NOT NULL,
        payload_json TEXT NOT NULL
      )
    `);

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS team_total_changes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        detected_at INTEGER NOT NULL,
        team_key TEXT NOT NULL,
        team_name TEXT NOT NULL,
        rank INTEGER NOT NULL,
        prev_rank INTEGER,
        score REAL NOT NULL,
        prev_score REAL,
        weighted_score REAL NOT NULL,
        leader_bonus INTEGER NOT NULL,
        pass_count INTEGER NOT NULL,
        submission_count INTEGER NOT NULL,
        subs_delta INTEGER NOT NULL DEFAULT 0
      )
    `);
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_ttc_team_time ON team_total_changes (team_key, detected_at DESC, id DESC)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_ttc_time ON team_total_changes (detected_at DESC, id DESC)');

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS submission_ticks (
        at INTEGER PRIMARY KEY,
        total_subs INTEGER NOT NULL
      )
    `);
    const lastTick = this.db.query<{ m: number | null }>('SELECT MAX(at) AS m FROM submission_ticks')[0];
    this.lastTickAt = lastTick?.m != null && Number.isFinite(Number(lastTick.m)) ? Number(lastTick.m) : 0;

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS history_points (
        at INTEGER PRIMARY KEY,
        payload TEXT NOT NULL
      )
    `);

    // 每支队伍的历史最高总分与最近在榜基线（永不裁剪，仅约 1,000 行）
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS team_total_peaks (
        team_key TEXT PRIMARY KEY,
        team_name TEXT NOT NULL,
        display_id INTEGER,
        peak_score REAL NOT NULL,
        peak_weighted REAL NOT NULL,
        peak_rank INTEGER,
        peak_at INTEGER NOT NULL,
        last_score REAL NOT NULL,
        last_weighted REAL NOT NULL,
        last_rank INTEGER,
        last_pass_count INTEGER NOT NULL DEFAULT 0,
        last_subs INTEGER NOT NULL DEFAULT 0,
        last_seen_at INTEGER NOT NULL,
        last_problems_json TEXT
      )
    `);

    // 整队离榜连续帧确认缓冲（需连续 2 帧无错健康快照均缺失才确认为整队离榜，防瞬时上游抖动）
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pending_vanished (
        team_key TEXT PRIMARY KEY,
        team_name TEXT NOT NULL,
        display_id INTEGER,
        first_missing_at INTEGER NOT NULL,
        miss_count INTEGER NOT NULL DEFAULT 1,
        before_rank INTEGER,
        before_score REAL,
        before_weighted REAL,
        before_pass_count INTEGER,
        before_subs INTEGER,
        before_problems_json TEXT
      )
    `);

    // 撤分 / 离榜观察聚合表（每队一行，永不裁剪，记录变动前分数与历史最高分）
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS penalty_teams (
        team_key TEXT PRIMARY KEY,
        team_name TEXT NOT NULL,
        display_id INTEGER,
        first_detected_at INTEGER NOT NULL,
        last_detected_at INTEGER NOT NULL,
        triggers_json TEXT NOT NULL,
        before_rank INTEGER,
        before_score REAL,
        before_weighted REAL,
        before_pass_count INTEGER,
        before_subs INTEGER,
        peak_total_score REAL,
        peak_rank INTEGER,
        peak_weighted_score REAL,
        peak_at INTEGER,
        after_rank INTEGER,
        after_score REAL,
        after_pass_count INTEGER,
        after_subs INTEGER,
        subs_dropped INTEGER NOT NULL DEFAULT 0,
        affected_slugs_json TEXT NOT NULL DEFAULT '[]',
        before_problems_json TEXT NOT NULL DEFAULT '{}',
        note TEXT NOT NULL DEFAULT '',
        event_count INTEGER NOT NULL DEFAULT 1
      )
    `);
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_pt_last ON penalty_teams (last_detected_at DESC)');

    // 撤分 / 离榜事件时间流水
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS penalty_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        detected_at INTEGER NOT NULL,
        team_key TEXT NOT NULL,
        team_name TEXT NOT NULL,
        trigger TEXT NOT NULL,
        before_score REAL,
        after_score REAL,
        before_rank INTEGER,
        after_rank INTEGER,
        subs_dropped INTEGER NOT NULL DEFAULT 0,
        affected_slugs_json TEXT NOT NULL DEFAULT '[]',
        note TEXT NOT NULL DEFAULT ''
      )
    `);
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_pe_time ON penalty_events (detected_at DESC, id DESC)');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_pe_team ON penalty_events (team_key, detected_at DESC, id DESC)');

    const row = this.db.query<{ v: string }>('SELECT v FROM ledger_meta WHERE k = ?', 'tracked_since')[0];
    if (row) {
      const n = Number(row.v);
      this.trackedSince = Number.isFinite(n) ? n : null;
    }

    // 把旧版本记成 sandbag 的 0 分 / 非 Pass 报错记录归回 probe
    this.db.exec(`UPDATE problem_changes SET signal = 'probe' WHERE signal = 'sandbag' AND (score <= 0 OR status != 'Pass')`);

    const peaks = this.db.query<{ team_key: string; slug: string; peak_score: number; visible_count: number }>(
      'SELECT team_key, slug, peak_score, visible_count FROM team_problem_peaks',
    );
    for (const p of peaks) {
      this.peakCache.set(`${p.team_key}:${p.slug}`, {
        score: Number(p.peak_score),
        visibleCount: Number(p.visible_count || 5),
      });
      if (Number(p.peak_score) > 0) this.peakTeams.add(String(p.team_key));
    }

    const totalPeaks = this.db.query<{
      team_key: string;
      team_name: string;
      peak_score: number;
      last_score: number;
      last_subs: number;
      last_pass_count: number;
    }>('SELECT team_key, team_name, peak_score, last_score, last_subs, last_pass_count FROM team_total_peaks');
    for (const tp of totalPeaks) {
      this.totalPeakCache.set(String(tp.team_key), {
        peakScore: Number(tp.peak_score),
        lastScore: Number(tp.last_score),
        lastSubs: Number(tp.last_subs),
        lastPass: Number(tp.last_pass_count),
        teamName: String(tp.team_name),
      });
    }

    this.pendingVanishedCount = Number(
      this.db.query<{ c: number }>('SELECT COUNT(*) AS c FROM pending_vanished')[0]?.c ?? 0,
    );

    const archives = this.db.query<{ batch_id: string }>('SELECT batch_id FROM batch_archives');
    for (const a of archives) {
      this.archivedBatches.add(String(a.batch_id));
    }
  }

  markTracked(now = Date.now()) {
    if (this.trackedSince != null) return;
    this.trackedSince = now;
    this.db.exec('INSERT OR IGNORE INTO ledger_meta (k, v) VALUES (?, ?)', 'tracked_since', String(now));
  }

  getTrackedSince(): number | null {
    return this.trackedSince;
  }

  /** 将快照中超过同代历史峰值的每队每题成绩写入 team_problem_peaks（公开用例数扩容时自动开启新一代基线） */
  syncPeaks(snap: Snapshot, now = Date.now()): number {
    this.markTracked(now);
    let updated = 0;
    for (const pb of snap.problems) {
      if (pb.error || pb.rows.length === 0) continue;
      const slug = pb.meta.slug;
      const totalTc = pb.meta.totalTestcases;
      const visCount = pb.meta.visibleTestcases.length || 5;
      const scope = problemScoringScope(pb.meta);
      for (const r of pb.rows) {
        if (r.score <= 0 || (r.status && r.status !== 'Pass')) continue;
        const pk = `${r.teamKey}:${slug}`;
        const curPeak = this.peakCache.get(pk);
        const sameGen = curPeak != null && curPeak.visibleCount === visCount;
        if (sameGen && r.score <= curPeak.score + 0.005) continue;
        const eff = visibleEfficiencyOf(r, totalTc, scope);
        const cases = casesOf(r);
        this.db.exec(
          `INSERT INTO team_problem_peaks (
            team_key, slug, team_name, problem_title, difficulty,
            peak_score, peak_est_hid, peak_visible_eff, peak_rank,
            peak_at, peak_submitted_at, peak_submitter, peak_cases_json, visible_count
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(team_key, slug) DO UPDATE SET
            team_name = excluded.team_name,
            problem_title = excluded.problem_title,
            difficulty = excluded.difficulty,
            peak_score = excluded.peak_score,
            peak_est_hid = excluded.peak_est_hid,
            peak_visible_eff = excluded.peak_visible_eff,
            peak_rank = excluded.peak_rank,
            peak_at = excluded.peak_at,
            peak_submitted_at = excluded.peak_submitted_at,
            peak_submitter = excluded.peak_submitter,
            peak_cases_json = excluded.peak_cases_json,
            visible_count = excluded.visible_count`,
          r.teamKey,
          slug,
          r.name,
          pb.meta.title,
          pb.meta.difficulty,
          r.score,
          eff.estHid,
          eff.visibleEffPct,
          r.rank,
          now,
          r.submittedAt ?? null,
          r.submitter || '',
          JSON.stringify(cases),
          visCount,
        );
        this.peakCache.set(pk, { score: r.score, visibleCount: visCount });
        this.peakTeams.add(r.teamKey);
        updated += 1;
      }
    }

    // 同步全队官方总分历史峰值与最近在榜快照（跳过异常/陈旧总榜，且仅对有变动的队伍写盘）
    if (snap.total.rows.length > 0 && !snap.total.error && !snap.total.stale) {
      const probMetaBySlug = new Map(snap.problems.map((p) => [p.meta.slug, p.meta]));
      for (const r of snap.total.rows) {
        if (r.score <= 0 && r.submissionCount <= 0) continue;
        const cur = this.totalPeakCache.get(r.teamKey);
        const isNewPeak = !cur || r.score > cur.peakScore + 0.005;
        const stateChanged =
          !cur ||
          isNewPeak ||
          Math.abs(r.score - cur.lastScore) > 0.05 ||
          r.submissionCount !== cur.lastSubs ||
          r.passCount !== cur.lastPass ||
          r.name !== cur.teamName;
        if (!stateChanged) continue;

        const probsJson = JSON.stringify(buildProblemsSnapshot(r, probMetaBySlug));
        if (!cur) {
          this.db.exec(
            `INSERT INTO team_total_peaks (
              team_key, team_name, display_id, peak_score, peak_weighted, peak_rank, peak_at,
              last_score, last_weighted, last_rank, last_pass_count, last_subs, last_seen_at, last_problems_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(team_key) DO UPDATE SET
              team_name = excluded.team_name,
              display_id = COALESCE(excluded.display_id, team_total_peaks.display_id),
              peak_score = CASE WHEN excluded.peak_score > team_total_peaks.peak_score THEN excluded.peak_score ELSE team_total_peaks.peak_score END,
              peak_weighted = CASE WHEN excluded.peak_score > team_total_peaks.peak_score THEN excluded.peak_weighted ELSE team_total_peaks.peak_weighted END,
              peak_rank = CASE WHEN excluded.peak_score > team_total_peaks.peak_score THEN excluded.peak_rank ELSE team_total_peaks.peak_rank END,
              peak_at = CASE WHEN excluded.peak_score > team_total_peaks.peak_score THEN excluded.peak_at ELSE team_total_peaks.peak_at END,
              last_score = excluded.last_score,
              last_weighted = excluded.last_weighted,
              last_rank = excluded.last_rank,
              last_pass_count = excluded.last_pass_count,
              last_subs = excluded.last_subs,
              last_seen_at = excluded.last_seen_at,
              last_problems_json = excluded.last_problems_json`,
            r.teamKey,
            r.name,
            r.displayId,
            r.score,
            r.weightedScore,
            r.rank,
            now,
            r.score,
            r.weightedScore,
            r.rank,
            r.passCount,
            r.submissionCount,
            now,
            probsJson,
          );
        } else if (isNewPeak) {
          this.db.exec(
            `UPDATE team_total_peaks SET
              team_name = ?, display_id = COALESCE(?, display_id),
              peak_score = ?, peak_weighted = ?, peak_rank = ?, peak_at = ?,
              last_score = ?, last_weighted = ?, last_rank = ?, last_pass_count = ?, last_subs = ?,
              last_seen_at = ?, last_problems_json = ?
             WHERE team_key = ?`,
            r.name,
            r.displayId,
            r.score,
            r.weightedScore,
            r.rank,
            now,
            r.score,
            r.weightedScore,
            r.rank,
            r.passCount,
            r.submissionCount,
            now,
            probsJson,
            r.teamKey,
          );
        } else {
          this.db.exec(
            `UPDATE team_total_peaks SET
              team_name = ?, display_id = COALESCE(?, display_id),
              last_score = ?, last_weighted = ?, last_rank = ?, last_pass_count = ?, last_subs = ?,
              last_seen_at = ?, last_problems_json = ?
             WHERE team_key = ?`,
            r.name,
            r.displayId,
            r.score,
            r.weightedScore,
            r.rank,
            r.passCount,
            r.submissionCount,
            now,
            probsJson,
            r.teamKey,
          );
        }

        this.totalPeakCache.set(r.teamKey, {
          peakScore: isNewPeak ? r.score : cur.peakScore,
          lastScore: r.score,
          lastSubs: r.submissionCount,
          lastPass: r.passCount,
          teamName: r.name,
        });
      }
    }

    return updated;
  }

  /** 对比前后两帧快照，持久化全量队伍的真实提交/藏分/Probe/撤分离榜/总榜轨迹，并同步更新同代峰值表（放点扩容轮不产生伪提交风暴） */
  recordDiff(prev: Snapshot, next: Snapshot, now = Date.now()): { problemChanges: number; totalChanges: number; peaksUpdated: number; penaltyEvents: number } {
    this.markTracked(now);
    // 先保证 prev 里的正分已有基线峰值，便于准确识别首次回撤与离榜前峰值
    if (this.peakCache.size === 0 || this.totalPeakCache.size === 0) this.syncPeaks(prev, now);

    const prevTotalMap = new Map(prev.total.rows.map((r) => [r.teamKey, r]));
    const nextTotalMap = new Map(next.total.rows.map((r) => [r.teamKey, r]));
    const subsDeltaByTeam = new Map<string, number>();
    for (const [tk, nr] of nextTotalMap) {
      const or = prevTotalMap.get(tk);
      const d = or ? Math.max(0, nr.submissionCount - or.submissionCount) : nr.submissionCount;
      if (d > 0) subsDeltaByTeam.set(tk, d);
    }

    let probCount = 0;
    let totalCount = 0;
    let penaltyCount = 0;
    const prevProbMap = new Map(prev.problems.map((p) => [p.meta.slug, p]));
    const prevProbMetaBySlug = new Map(prev.problems.map((p) => [p.meta.slug, p.meta]));
    const changedTeams = new Set<string>();

    const totalDiffSafe =
      prev.total.rows.length > 0 && next.total.rows.length > 0 && !prev.total.error && !next.total.error;
    const totalCleanForPenalty = totalDiffSafe && !prev.total.stale && !next.total.stale;

    interface FramePenaltyAcc {
      teamName: string;
      displayId: number | null;
      triggers: Set<PenaltyTrigger>;
      subsDropped: number;
      affectedSlugs: Set<string>;
      notes: string[];
    }
    const framePenalties = new Map<string, FramePenaltyAcc>();
    const ensurePenaltyAcc = (teamKey: string, fallbackName: string, fallbackDisplayId: number | null = null) => {
      let acc = framePenalties.get(teamKey);
      if (!acc) {
        const ref = nextTotalMap.get(teamKey) ?? prevTotalMap.get(teamKey);
        acc = {
          teamName: ref?.name || fallbackName,
          displayId: ref?.displayId ?? fallbackDisplayId,
          triggers: new Set(),
          subsDropped: 0,
          affectedSlugs: new Set(),
          notes: [],
        };
        framePenalties.set(teamKey, acc);
      }
      return acc;
    };

    for (const pb of next.problems) {
      const oldPb = prevProbMap.get(pb.meta.slug);
      if (!oldPb) continue;
      // 跳过因上游 429/异常导致的空榜或带错误帧，彻底杜绝空榜↔恢复时批量写入假提交风暴
      if (oldPb.rows.length === 0 || pb.rows.length === 0 || oldPb.error || pb.error) continue;
      const oldRows = new Map(oldPb.rows.map((r) => [r.teamKey, r]));
      const nextRows = new Map(pb.rows.map((r) => [r.teamKey, r]));
      const totalTc = pb.meta.totalTestcases;
      const prevVisCount = oldPb.meta.visibleTestcases.length;
      const nextVisCount = pb.meta.visibleTestcases.length;
      const releasedNewCases = nextVisCount > prevVisCount;
      const nextScope = problemScoringScope(pb.meta);
      const prevScope = problemScoringScope(oldPb.meta);
      const problemCleanForPenalty = !oldPb.stale && !pb.stale;

      for (const r of pb.rows) {
        const old = oldRows.get(r.teamKey);
        const isCrownNow = r.rank === 1 && r.score > 0;
        const wasCrown = Boolean(old && old.rank === 1 && old.score > 0);
        const wonCrown = isCrownNow && !wasCrown;
        const nextStatus = r.status ?? 'Pass';
        const prevStatus = old ? (old.status ?? 'Pass') : null;
        const nextCases = casesOf(r);
        const prevCases = old ? casesOf(old) : [];

        const prevSubMs = old?.submittedAt ? Date.parse(old.submittedAt) : 0;
        const nextSubMs = r.submittedAt ? Date.parse(r.submittedAt) : 0;
        const timeRollback =
          problemCleanForPenalty &&
          Boolean(old) &&
          Number.isFinite(prevSubMs) &&
          Number.isFinite(nextSubMs) &&
          prevSubMs > 0 &&
          nextSubMs > 0 &&
          nextSubMs < prevSubMs - 60_000;

        let shouldRecord = false;
        if (!old) {
          shouldRecord = true;
        } else {
          const submittedChanged = Boolean(r.submittedAt && r.submittedAt !== old.submittedAt);
          const statusChanged = nextStatus !== prevStatus;
          const timingComparable =
            !oldPb.casesDeferred && !pb.casesDeferred && prevCases.length === nextCases.length;
          const timingChanged = !releasedNewCases && timingComparable && casesChanged(nextCases, prevCases);
          const scoreDelta = r.score - old.score;
          // 放点扩容瞬间（10→20→30→40→50）：仅记录真正产生新提交或夺冠的队伍，杜绝全场 800 队伪提交入库！
          if (releasedNewCases) {
            if (wonCrown || submittedChanged) shouldRecord = true;
          } else if (wonCrown || submittedChanged || statusChanged || timingChanged || scoreDelta > 0.005) {
            shouldRecord = true;
          }
        }

        if (!shouldRecord) continue;

        if (timeRollback && old && (old.score > 0 || r.score !== old.score)) {
          const acc = ensurePenaltyAcc(r.teamKey, r.name, r.displayId);
          acc.triggers.add('time_rollback');
          acc.affectedSlugs.add(pb.meta.slug);
          acc.notes.push(
            `${pb.meta.title} 提交时间回滚（${old.score.toFixed(2)} → ${r.score > 0 ? r.score.toFixed(2) : shortSt(nextStatus)}）`,
          );
        }

        const nextEff = visibleEfficiencyOf(r, totalTc, nextScope);
        const prevEff = old ? visibleEfficiencyOf(old, oldPb.meta.totalTestcases, prevScope) : null;
        const prevPeakEntry = this.peakCache.get(`${r.teamKey}:${pb.meta.slug}`) ?? null;
        const subsDelta = subsDeltaByTeam.get(r.teamKey) ?? 0;

        const { signal, note } = classifySubmissionSignal({
          isNew: !old,
          wonCrown,
          prevScore: old?.score ?? null,
          score: r.score,
          prevStatus,
          status: nextStatus,
          prevVisibleEff: prevEff?.visibleEffPct ?? null,
          visibleEff: nextEff.visibleEffPct,
          prevEstHid: prevEff?.estHid ?? null,
          estHid: nextEff.estHid,
          prevPeakScore: prevPeakEntry?.score ?? null,
          prevPeakVisibleCount: prevPeakEntry?.visibleCount ?? null,
          visibleCount: nextVisCount || 5,
          prevVisibleCount: prevVisCount || 5,
          releasedNewCases,
          timeRollback,
          scoringScope: nextScope,
          prevBatchEffs: prevEff?.batchEffs,
          batchEffs: nextEff.batchEffs,
          subsDelta,
        });

        this.db.exec(
          `INSERT INTO problem_changes (
            detected_at, team_key, team_name, slug, problem_title, difficulty,
            rank, prev_rank, score, prev_score, visible_eff, prev_visible_eff,
            est_hid, prev_est_hid, submitter, status, prev_status, submitted_at,
            signal, signal_note, subs_delta, cases_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          now,
          r.teamKey,
          r.name,
          pb.meta.slug,
          pb.meta.title,
          pb.meta.difficulty,
          r.rank,
          old?.rank ?? null,
          r.score,
          old?.score ?? null,
          nextEff.visibleEffPct,
          prevEff?.visibleEffPct ?? null,
          nextEff.estHid,
          prevEff?.estHid ?? null,
          r.submitter || '',
          nextStatus,
          prevStatus,
          r.submittedAt ?? null,
          signal,
          note,
          subsDelta,
          JSON.stringify(nextCases),
        );
        probCount += 1;
        changedTeams.add(r.teamKey);
      }

      // 检测单题榜记录被彻底移除（仅非截断、无错、无陈旧帧，且过滤大面积异常波动；整队消失交由 pending_vanished 统一确认）
      if (problemCleanForPenalty && !oldPb.truncated && !pb.truncated) {
        const removedRows: ProblemRow[] = [];
        for (const oldRow of oldPb.rows) {
          if (oldRow.score <= 0) continue;
          if (!nextRows.has(oldRow.teamKey)) removedRows.push(oldRow);
        }
        const massAnomaly = oldPb.rows.length >= 20 && removedRows.length > oldPb.rows.length * 0.2;
        if (!massAnomaly) {
          for (const rem of removedRows) {
            // 若该队同时从总榜消失，交由整队离榜 2 帧确认机制处理，避免重复刷单题移除事件
            if (totalCleanForPenalty && !nextTotalMap.has(rem.teamKey)) continue;
            const acc = ensurePenaltyAcc(rem.teamKey, rem.name, rem.displayId);
            acc.triggers.add('problem_removed');
            acc.affectedSlugs.add(pb.meta.slug);
            acc.notes.push(`${pb.meta.title} 记录被移除（原 ${rem.score.toFixed(2)} 分）`);
          }
        }
      }
    }

    // 总榜变动：包含所有真实提交、提交数净回退（上游清理违规/作废提交）、榜首变化或单题变动
    const allProblemsValid =
      prev.problems.every((p) => p.rows.length > 0 && !p.error) &&
      next.problems.every((p) => p.rows.length > 0 && !p.error);

    if (totalDiffSafe) for (const r of next.total.rows) {
      const old = prevTotalMap.get(r.teamKey);
      const rawSubsDelta = old ? r.submissionCount - old.submissionCount : r.submissionCount;
      const subsDelta = Math.max(0, rawSubsDelta);

      if (totalCleanForPenalty && old && rawSubsDelta < 0) {
        const dropped = -rawSubsDelta;
        const significantDrop =
          dropped >= 3 ||
          r.score < old.score - 5 ||
          r.passCount < old.passCount ||
          framePenalties.has(r.teamKey);
        if (significantDrop) {
          const acc = ensurePenaltyAcc(r.teamKey, r.name, r.displayId);
          acc.triggers.add('subs_rollback');
          acc.subsDropped += dropped;
          acc.notes.unshift(
            `累计提交回退 ${dropped} 次（${old.submissionCount}→${r.submissionCount}），总分 ${old.score.toFixed(2)} → ${r.score.toFixed(2)}`,
          );
        }
      }

      if (!old) {
        if (r.score <= 0) continue;
      } else {
        const didSubmit =
          subsDelta > 0 ||
          (r.latestSubmitAt != null && r.latestSubmitAt !== old.latestSubmitAt) ||
          r.passCount !== old.passCount;
        const crownSwung = allProblemsValid && r.leaderBonus !== old.leaderBonus;
        const scoreRose = r.score - old.score > 0.05;
        const penalized = rawSubsDelta < 0 || framePenalties.has(r.teamKey);
        if (!didSubmit && !crownSwung && !scoreRose && !changedTeams.has(r.teamKey) && !penalized) continue;
      }

      this.db.exec(
        `INSERT INTO team_total_changes (
          detected_at, team_key, team_name, rank, prev_rank, score, prev_score,
          weighted_score, leader_bonus, pass_count, submission_count, subs_delta
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        now,
        r.teamKey,
        r.name,
        r.rank,
        old?.rank ?? null,
        r.score,
        old?.score ?? null,
        r.weightedScore,
        r.leaderBonus,
        r.passCount,
        r.submissionCount,
        rawSubsDelta < 0 ? rawSubsDelta : subsDelta,
      );
      totalCount += 1;
    }

    // 落盘本帧捕捉到的在榜撤分 / 回滚事件（提交数回退 / 单题移除 / 时间倒流）
    for (const [teamKey, acc] of framePenalties) {
      const triggers = [...acc.triggers].sort((a, b) => TRIGGER_PRIORITY[a] - TRIGGER_PRIORITY[b]);
      if (!triggers.length) continue;
      const beforeRow = prevTotalMap.get(teamKey);
      const afterRow = nextTotalMap.get(teamKey);
      const beforeProbs = buildProblemsSnapshot(beforeRow, prevProbMetaBySlug);
      this.recordPenaltyEvent({
        detectedAt: now,
        teamKey,
        teamName: acc.teamName,
        displayId: acc.displayId,
        primaryTrigger: triggers[0]!,
        triggers,
        beforeRank: beforeRow?.rank ?? null,
        beforeScore: beforeRow?.score ?? null,
        beforeWeightedScore: beforeRow?.weightedScore ?? null,
        beforePassCount: beforeRow?.passCount ?? null,
        beforeSubs: beforeRow?.submissionCount ?? null,
        afterRank: afterRow?.rank ?? null,
        afterScore: afterRow?.score ?? null,
        afterPassCount: afterRow?.passCount ?? null,
        afterSubs: afterRow?.submissionCount ?? null,
        subsDropped: acc.subsDropped,
        affectedSlugs: [...acc.affectedSlugs],
        beforeProblems: beforeProbs,
        note: acc.notes.slice(0, 3).join('；'),
      });
      penaltyCount += 1;
    }

    // 整队离榜检测（2 帧连续无错确认，彻底防单次上游异常误报）
    if (totalCleanForPenalty) {
      penaltyCount += this.reconcilePendingVanished(prev, next, now, prevProbMetaBySlug);
    }

    const peaksUpdated = this.syncPeaks(next, now);

    this.writesSincePrune += probCount + totalCount + penaltyCount;
    if (this.writesSincePrune >= 500) {
      this.writesSincePrune = 0;
      this.prune();
    }

    return { problemChanges: probCount, totalChanges: totalCount, peaksUpdated, penaltyEvents: penaltyCount };
  }

  private prune() {
    this.db.exec(
      `DELETE FROM problem_changes WHERE id NOT IN (
        SELECT id FROM problem_changes ORDER BY id DESC LIMIT ?
      )`,
      MAX_PROBLEM_CHANGES,
    );
    this.db.exec(
      `DELETE FROM team_total_changes WHERE id NOT IN (
        SELECT id FROM team_total_changes ORDER BY id DESC LIMIT ?
      )`,
      MAX_TOTAL_CHANGES,
    );
    this.db.exec(
      `DELETE FROM penalty_events WHERE id NOT IN (
        SELECT id FROM penalty_events ORDER BY id DESC LIMIT ?
      )`,
      MAX_PENALTY_EVENTS,
    );
  }

  /** 是否存在待下一帧确认的疑似整队离榜记录（O(1) 内存判断，稳态零 SQL 开销） */
  hasPendingVanished(): boolean {
    return this.pendingVanishedCount > 0;
  }

  /**
   * 在榜单无新变化（digest 相同）的静默轮巡中调用，确保上一帧消失的队伍在连续第 2 帧无错快照中立即完成离榜确认。
   */
  confirmPendingVanished(snap: Snapshot, now = Date.now()): number {
    if (this.pendingVanishedCount <= 0) return 0;
    if (!snap.total.rows.length || snap.total.error || snap.total.stale) return 0;
    const liveKeys = new Set(snap.total.rows.map((r) => r.teamKey));
    const pendingRows = this.db.query<PendingVanishedRowDb>('SELECT * FROM pending_vanished');
    let confirmed = 0;
    for (const p of pendingRows) {
      if (liveKeys.has(p.team_key)) {
        this.db.exec('DELETE FROM pending_vanished WHERE team_key = ?', p.team_key);
        continue;
      }
      const nextMiss = Number(p.miss_count || 1) + 1;
      if (nextMiss >= 2) {
        this.promoteVanishedTeam(p, now);
        this.db.exec('DELETE FROM pending_vanished WHERE team_key = ?', p.team_key);
        confirmed += 1;
      } else {
        this.db.exec('UPDATE pending_vanished SET miss_count = ? WHERE team_key = ?', nextMiss, p.team_key);
      }
    }
    this.pendingVanishedCount = Number(
      this.db.query<{ c: number }>('SELECT COUNT(*) AS c FROM pending_vanished')[0]?.c ?? 0,
    );
    return confirmed;
  }

  private reconcilePendingVanished(
    prev: Snapshot,
    next: Snapshot,
    now: number,
    prevProbMetaBySlug: ReadonlyMap<string, Pick<ProblemMeta, 'title' | 'difficulty'>>,
  ): number {
    const nextKeys = new Set(next.total.rows.map((r) => r.teamKey));

    // 1) 统计从 prev 到 next 消失的活跃/有分队伍，若单帧大面积蒸发（>25%）视作上游截断故障直接跳过
    const prevActive = prev.total.rows.filter(
      (r) => r.score > 0 || r.passCount > 0 || this.peakTeams.has(r.teamKey),
    );
    const newlyMissing = prevActive.filter((r) => !nextKeys.has(r.teamKey));
    if (prevActive.length >= 20 && newlyMissing.length > prevActive.length * 0.25) {
      return 0;
    }

    // 2) 先推进既有待确认队列（重现则撤销，持续缺失满 2 帧则确认整队离榜）
    let confirmed = 0;
    const existingPending = this.db.query<PendingVanishedRowDb>('SELECT * FROM pending_vanished');
    const pendingSet = new Set<string>();
    for (const p of existingPending) {
      if (nextKeys.has(p.team_key)) {
        this.db.exec('DELETE FROM pending_vanished WHERE team_key = ?', p.team_key);
        continue;
      }
      const nextMiss = Number(p.miss_count || 1) + 1;
      if (nextMiss >= 2) {
        this.promoteVanishedTeam(p, now);
        this.db.exec('DELETE FROM pending_vanished WHERE team_key = ?', p.team_key);
        confirmed += 1;
      } else {
        this.db.exec('UPDATE pending_vanished SET miss_count = ? WHERE team_key = ?', nextMiss, p.team_key);
        pendingSet.add(p.team_key);
      }
    }

    // 3) 将本帧新消失的活跃队伍写入待确认队列（miss_count = 1）
    for (const old of newlyMissing) {
      if (pendingSet.has(old.teamKey)) continue;
      const beforeProbs = buildProblemsSnapshot(old, prevProbMetaBySlug);
      this.db.exec(
        `INSERT OR REPLACE INTO pending_vanished (
          team_key, team_name, display_id, first_missing_at, miss_count,
          before_rank, before_score, before_weighted, before_pass_count, before_subs, before_problems_json
        ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
        old.teamKey,
        old.name,
        old.displayId,
        now,
        old.rank,
        old.score,
        old.weightedScore,
        old.passCount,
        old.submissionCount,
        JSON.stringify(beforeProbs),
      );
    }

    this.pendingVanishedCount = Number(
      this.db.query<{ c: number }>('SELECT COUNT(*) AS c FROM pending_vanished')[0]?.c ?? 0,
    );
    return confirmed;
  }

  private promoteVanishedTeam(p: PendingVanishedRowDb, now: number) {
    const beforeProbs = parseProblemsSnapshot(p.before_problems_json);
    const affectedSlugs = Object.keys(beforeProbs);
    const parts: string[] = [];
    if (p.before_score != null) parts.push(`离榜前 ${Number(p.before_score).toFixed(2)} 分`);
    if (p.before_rank != null) parts.push(`#${Number(p.before_rank)}`);
    if (p.before_pass_count != null && Number(p.before_pass_count) > 0) parts.push(`${Number(p.before_pass_count)} 题`);
    if (p.before_subs != null && Number(p.before_subs) > 0) parts.push(`累计 ${Number(p.before_subs)} 次提交`);
    const note = parts.length ? `连续多帧从公开总榜消失（${parts.join(' · ')}）` : '连续多帧从公开总榜消失';
    this.recordPenaltyEvent({
      detectedAt: now,
      teamKey: String(p.team_key),
      teamName: String(p.team_name),
      displayId: p.display_id == null ? null : Number(p.display_id),
      primaryTrigger: 'team_vanished',
      triggers: ['team_vanished'],
      beforeRank: p.before_rank == null ? null : Number(p.before_rank),
      beforeScore: p.before_score == null ? null : Number(p.before_score),
      beforeWeightedScore: p.before_weighted == null ? null : Number(p.before_weighted),
      beforePassCount: p.before_pass_count == null ? null : Number(p.before_pass_count),
      beforeSubs: p.before_subs == null ? null : Number(p.before_subs),
      afterRank: null,
      afterScore: null,
      afterPassCount: null,
      afterSubs: null,
      subsDropped: p.before_subs != null ? Math.max(0, Number(p.before_subs)) : 0,
      affectedSlugs,
      beforeProblems: beforeProbs,
      note,
    });
  }

  private lookupTeamPeaksSummary(teamKey: string): {
    peakTotalScore: number | null;
    peakRank: number | null;
    peakWeightedScore: number | null;
    peakAt: number | null;
    displayId: number | null;
    peakProblems: Record<string, PenaltyProblemSnapshot>;
  } {
    const tp = this.db.query<TotalPeakRowDb>('SELECT * FROM team_total_peaks WHERE team_key = ?', teamKey)[0];
    const probPeaks = this.db.query<PeakRowDb>('SELECT * FROM team_problem_peaks WHERE team_key = ?', teamKey);
    let weightedSum = 0;
    let maxPeakAt: number | null = tp ? Number(tp.peak_at) : null;
    const peakProblems: Record<string, PenaltyProblemSnapshot> = {};
    for (const pk of probPeaks) {
      const sc = Number(pk.peak_score);
      const diff = Number(pk.difficulty) || 1;
      if (sc > 0) {
        weightedSum += sc * diff;
        peakProblems[String(pk.slug)] = {
          title: String(pk.problem_title || pk.slug),
          difficulty: diff,
          score: Math.round(sc * 100) / 100,
          rank: pk.peak_rank == null ? null : Number(pk.peak_rank),
        };
      }
      const at = Number(pk.peak_at);
      if (Number.isFinite(at) && (maxPeakAt == null || at > maxPeakAt)) maxPeakAt = at;
    }

    let peakTotalScore: number | null = tp && Number(tp.peak_score) > 0 ? Number(tp.peak_score) : null;
    let peakRank: number | null = tp && tp.peak_rank != null ? Number(tp.peak_rank) : null;
    if (peakTotalScore == null) {
      const tcPeak = this.db.query<{ s: number | null; r: number | null; at: number | null }>(
        'SELECT score AS s, rank AS r, detected_at AS at FROM team_total_changes WHERE team_key = ? ORDER BY score DESC, detected_at DESC LIMIT 1',
        teamKey,
      )[0];
      if (tcPeak?.s != null && Number(tcPeak.s) > 0) {
        peakTotalScore = Number(tcPeak.s);
        peakRank = tcPeak.r == null ? null : Number(tcPeak.r);
        if (tcPeak.at != null && (maxPeakAt == null || Number(tcPeak.at) > maxPeakAt)) maxPeakAt = Number(tcPeak.at);
      }
    }

    const peakWeightedScore = weightedSum > 0 ? Math.round(weightedSum * 100) / 100 : null;
    return {
      peakTotalScore: peakTotalScore != null ? Math.round(peakTotalScore * 100) / 100 : null,
      peakRank,
      peakWeightedScore,
      peakAt: maxPeakAt,
      displayId: tp?.display_id == null ? null : Number(tp.display_id),
      peakProblems,
    };
  }

  private recordPenaltyEvent(ev: {
    detectedAt: number;
    teamKey: string;
    teamName: string;
    displayId: number | null;
    primaryTrigger: PenaltyTrigger;
    triggers: PenaltyTrigger[];
    beforeRank: number | null;
    beforeScore: number | null;
    beforeWeightedScore: number | null;
    beforePassCount: number | null;
    beforeSubs: number | null;
    afterRank: number | null;
    afterScore: number | null;
    afterPassCount: number | null;
    afterSubs: number | null;
    subsDropped: number;
    affectedSlugs: string[];
    beforeProblems: Record<string, PenaltyProblemSnapshot>;
    note: string;
  }) {
    const peaks = this.lookupTeamPeaksSummary(ev.teamKey);
    const existing = this.db.query<PenaltyTeamRowDb>('SELECT * FROM penalty_teams WHERE team_key = ?', ev.teamKey)[0];

    const peakTotalCandidates = [
      existing?.peak_total_score == null ? null : Number(existing.peak_total_score),
      peaks.peakTotalScore,
      ev.beforeScore,
    ].filter((x): x is number => x != null && Number.isFinite(x) && x > 0);
    const peakTotalScore = peakTotalCandidates.length ? Math.round(Math.max(...peakTotalCandidates) * 100) / 100 : null;

    let peakRank = peaks.peakRank ?? (existing?.peak_rank == null ? null : Number(existing.peak_rank));
    if (
      ev.beforeScore != null &&
      ev.beforeRank != null &&
      peakTotalScore != null &&
      ev.beforeScore >= peakTotalScore - 0.01
    ) {
      peakRank = peakRank == null ? ev.beforeRank : Math.min(peakRank, ev.beforeRank);
    }

    const peakWeightedCandidates = [
      existing?.peak_weighted_score == null ? null : Number(existing.peak_weighted_score),
      peaks.peakWeightedScore,
      ev.beforeWeightedScore,
    ].filter((x): x is number => x != null && Number.isFinite(x) && x > 0);
    const peakWeightedScore = peakWeightedCandidates.length
      ? Math.round(Math.max(...peakWeightedCandidates) * 100) / 100
      : null;

    const peakAt = peaks.peakAt ?? (existing?.peak_at == null ? ev.detectedAt : Number(existing.peak_at));

    const eventNote = ev.note || '观测到成绩撤销或离榜变动';
    this.db.exec(
      `INSERT INTO penalty_events (
        detected_at, team_key, team_name, trigger, before_score, after_score,
        before_rank, after_rank, subs_dropped, affected_slugs_json, note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ev.detectedAt,
      ev.teamKey,
      ev.teamName,
      ev.primaryTrigger,
      ev.beforeScore,
      ev.afterScore,
      ev.beforeRank,
      ev.afterRank,
      ev.subsDropped,
      JSON.stringify(ev.affectedSlugs),
      eventNote,
    );

    const mergedProblems: Record<string, PenaltyProblemSnapshot> =
      Object.keys(ev.beforeProblems).length > 0 ? ev.beforeProblems : peaks.peakProblems;

    if (!existing) {
      this.db.exec(
        `INSERT INTO penalty_teams (
          team_key, team_name, display_id, first_detected_at, last_detected_at, triggers_json,
          before_rank, before_score, before_weighted, before_pass_count, before_subs,
          peak_total_score, peak_rank, peak_weighted_score, peak_at,
          after_rank, after_score, after_pass_count, after_subs,
          subs_dropped, affected_slugs_json, before_problems_json, note, event_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        ev.teamKey,
        ev.teamName,
        ev.displayId ?? peaks.displayId,
        ev.detectedAt,
        ev.detectedAt,
        JSON.stringify(mergeTriggers(ev.triggers, [])),
        ev.beforeRank,
        ev.beforeScore,
        ev.beforeWeightedScore,
        ev.beforePassCount,
        ev.beforeSubs,
        peakTotalScore,
        peakRank,
        peakWeightedScore,
        peakAt,
        ev.afterRank,
        ev.afterScore,
        ev.afterPassCount,
        ev.afterSubs,
        ev.subsDropped,
        JSON.stringify(ev.affectedSlugs),
        JSON.stringify(mergedProblems),
        eventNote,
      );
      return;
    }

    // 同波次（6 小时内）连续撤分/离榜保留更高/更早的变动前基准分，避免第一波已扣分后第二波覆盖掉真实的“被封前分数”
    const sameWave = ev.detectedAt - Number(existing.last_detected_at) <= PENALTY_WAVE_WINDOW_MS;
    const keepOldBefore =
      sameWave &&
      existing.before_score != null &&
      (ev.beforeScore == null || ev.beforeScore < Number(existing.before_score) - 0.01);

    const nextBeforeRank = keepOldBefore ? (existing.before_rank == null ? null : Number(existing.before_rank)) : (ev.beforeRank ?? (existing.before_rank == null ? null : Number(existing.before_rank)));
    const nextBeforeScore = keepOldBefore ? Number(existing.before_score) : (ev.beforeScore ?? (existing.before_score == null ? null : Number(existing.before_score)));
    const nextBeforeWeighted = keepOldBefore ? (existing.before_weighted == null ? null : Number(existing.before_weighted)) : (ev.beforeWeightedScore ?? (existing.before_weighted == null ? null : Number(existing.before_weighted)));
    const nextBeforePass = keepOldBefore ? (existing.before_pass_count == null ? null : Number(existing.before_pass_count)) : (ev.beforePassCount ?? (existing.before_pass_count == null ? null : Number(existing.before_pass_count)));
    const nextBeforeSubs = keepOldBefore ? (existing.before_subs == null ? null : Number(existing.before_subs)) : (ev.beforeSubs ?? (existing.before_subs == null ? null : Number(existing.before_subs)));
    const nextBeforeProblemsJson = keepOldBefore
      ? existing.before_problems_json
      : Object.keys(mergedProblems).length > 0
        ? JSON.stringify(mergedProblems)
        : existing.before_problems_json;

    const mergedTriggers = mergeTriggers(parseTriggers(existing.triggers_json), ev.triggers);
    const mergedSlugs = [...new Set([...parseJsonArray<string>(existing.affected_slugs_json), ...ev.affectedSlugs])];
    const nextSubsDropped =
      ev.primaryTrigger === 'team_vanished'
        ? Math.max(
            Number(existing.subs_dropped || 0),
            ev.subsDropped,
            keepOldBefore && nextBeforeSubs != null ? nextBeforeSubs : 0,
          )
        : Number(existing.subs_dropped || 0) + ev.subsDropped;

    this.db.exec(
      `UPDATE penalty_teams SET
        team_name = ?,
        display_id = COALESCE(?, display_id),
        last_detected_at = ?,
        triggers_json = ?,
        before_rank = ?,
        before_score = ?,
        before_weighted = ?,
        before_pass_count = ?,
        before_subs = ?,
        peak_total_score = ?,
        peak_rank = ?,
        peak_weighted_score = ?,
        peak_at = ?,
        after_rank = ?,
        after_score = ?,
        after_pass_count = ?,
        after_subs = ?,
        subs_dropped = ?,
        affected_slugs_json = ?,
        before_problems_json = ?,
        note = ?,
        event_count = event_count + 1
       WHERE team_key = ?`,
      ev.teamName,
      ev.displayId ?? peaks.displayId,
      ev.detectedAt,
      JSON.stringify(mergedTriggers),
      nextBeforeRank,
      nextBeforeScore,
      nextBeforeWeighted,
      nextBeforePass,
      nextBeforeSubs,
      peakTotalScore,
      peakRank,
      peakWeightedScore,
      peakAt,
      ev.afterRank,
      ev.afterScore,
      ev.afterPassCount,
      ev.afterSubs,
      nextSubsDropped,
      JSON.stringify(mergedSlugs),
      nextBeforeProblemsJson,
      eventNote,
      ev.teamKey,
    );
  }

  private hydratePenaltyTeam(
    row: PenaltyTeamRowDb,
    liveTotalMap: ReadonlyMap<string, TotalRow> | null,
  ): PenaltyTeamRecord {
    const live = liveTotalMap?.get(row.team_key) ?? null;
    const peaks = this.lookupTeamPeaksSummary(row.team_key);
    const peakTotalCandidates = [
      row.peak_total_score == null ? null : Number(row.peak_total_score),
      peaks.peakTotalScore,
      row.before_score == null ? null : Number(row.before_score),
    ].filter((x): x is number => x != null && Number.isFinite(x) && x > 0);
    const peakTotalScore = peakTotalCandidates.length ? Math.round(Math.max(...peakTotalCandidates) * 100) / 100 : null;

    const peakWeightedCandidates = [
      row.peak_weighted_score == null ? null : Number(row.peak_weighted_score),
      peaks.peakWeightedScore,
      row.before_weighted == null ? null : Number(row.before_weighted),
    ].filter((x): x is number => x != null && Number.isFinite(x) && x > 0);
    const peakWeightedScore = peakWeightedCandidates.length
      ? Math.round(Math.max(...peakWeightedCandidates) * 100) / 100
      : null;

    const triggers = parseTriggers(row.triggers_json);
    const beforeProblems = parseProblemsSnapshot(row.before_problems_json);
    const problemsOut = Object.keys(beforeProblems).length > 0 ? beforeProblems : peaks.peakProblems;

    return {
      teamKey: String(row.team_key),
      teamName: live?.name || String(row.team_name),
      displayId: live?.displayId ?? (row.display_id == null ? peaks.displayId : Number(row.display_id)),
      firstDetectedAt: Number(row.first_detected_at),
      lastDetectedAt: Number(row.last_detected_at),
      triggers,
      beforeRank: row.before_rank == null ? null : Number(row.before_rank),
      beforeScore: row.before_score == null ? null : Number(row.before_score),
      beforeWeightedScore: row.before_weighted == null ? null : Number(row.before_weighted),
      beforePassCount: row.before_pass_count == null ? null : Number(row.before_pass_count),
      beforeSubs: row.before_subs == null ? null : Number(row.before_subs),
      peakTotalScore,
      peakRank: row.peak_rank == null ? peaks.peakRank : Number(row.peak_rank),
      peakWeightedScore,
      peakAt: row.peak_at == null ? peaks.peakAt : Number(row.peak_at),
      afterRank: row.after_rank == null ? null : Number(row.after_rank),
      afterScore: row.after_score == null ? null : Number(row.after_score),
      afterPassCount: row.after_pass_count == null ? null : Number(row.after_pass_count),
      afterSubs: row.after_subs == null ? null : Number(row.after_subs),
      subsDropped: Number(row.subs_dropped || 0),
      affectedSlugs: parseJsonArray<string>(row.affected_slugs_json),
      beforeProblems: problemsOut,
      note: String(row.note || ''),
      currentlyOnBoard: liveTotalMap ? live != null : !triggers.includes('team_vanished') && !triggers.includes('peak_archive'),
      currentRank: live?.rank ?? null,
      currentScore: live?.score ?? null,
      currentPassCount: live?.passCount ?? null,
      currentSubs: live?.submissionCount ?? null,
      eventCount: Number(row.event_count || 1),
    };
  }

  private buildPeakArchiveRecord(teamKey: string, probPeaks: PeakRowDb[]): PenaltyTeamRecord | null {
    if (!probPeaks.length) return null;
    let weightedSum = 0;
    let latestPeakAt = 0;
    let earliestPeakAt = Number.MAX_SAFE_INTEGER;
    let teamName = '';
    const beforeProblems: Record<string, PenaltyProblemSnapshot> = {};
    const affectedSlugs: string[] = [];

    for (const pk of probPeaks) {
      const sc = Number(pk.peak_score);
      const diff = Number(pk.difficulty) || 1;
      if (sc <= 0) continue;
      weightedSum += sc * diff;
      const at = Number(pk.peak_at);
      if (at >= latestPeakAt) {
        latestPeakAt = at;
        teamName = String(pk.team_name || teamName);
      }
      if (at < earliestPeakAt) earliestPeakAt = at;
      affectedSlugs.push(String(pk.slug));
      beforeProblems[String(pk.slug)] = {
        title: String(pk.problem_title || pk.slug),
        difficulty: diff,
        score: Math.round(sc * 100) / 100,
        rank: pk.peak_rank == null ? null : Number(pk.peak_rank),
      };
    }

    if (weightedSum <= 0) return null;
    const peakWeightedScore = Math.round(weightedSum * 100) / 100;

    const tp = this.db.query<TotalPeakRowDb>('SELECT * FROM team_total_peaks WHERE team_key = ?', teamKey)[0];
    const tcLatest = !tp
      ? this.db.query<TotalChangeRowDb>(
          'SELECT * FROM team_total_changes WHERE team_key = ? ORDER BY detected_at DESC, id DESC LIMIT 1',
          teamKey,
        )[0]
      : undefined;
    const tcMax = !tp
      ? this.db.query<{ s: number | null; r: number | null; at: number | null }>(
          'SELECT score AS s, rank AS r, detected_at AS at FROM team_total_changes WHERE team_key = ? ORDER BY score DESC, detected_at DESC LIMIT 1',
          teamKey,
        )[0]
      : undefined;

    const beforeScore =
      tp != null
        ? Number(tp.last_score)
        : tcLatest != null
          ? Number(tcLatest.score)
          : null;
    const beforeRank =
      tp?.last_rank != null
        ? Number(tp.last_rank)
        : tcLatest != null
          ? Number(tcLatest.rank)
          : null;
    const beforeWeightedScore =
      tp != null
        ? Number(tp.last_weighted)
        : tcLatest != null
          ? Number(tcLatest.weighted_score)
          : null;
    const beforePassCount =
      tp != null
        ? Number(tp.last_pass_count)
        : tcLatest != null
          ? Number(tcLatest.pass_count)
          : affectedSlugs.length;
    const beforeSubs =
      tp != null
        ? Number(tp.last_subs)
        : tcLatest != null
          ? Number(tcLatest.submission_count)
          : null;

    const peakTotalScore =
      tp && Number(tp.peak_score) > 0
        ? Math.round(Number(tp.peak_score) * 100) / 100
        : tcMax?.s != null && Number(tcMax.s) > 0
          ? Math.round(Number(tcMax.s) * 100) / 100
          : null;
    const peakRank =
      tp?.peak_rank != null
        ? Number(tp.peak_rank)
        : tcMax?.r != null
          ? Number(tcMax.r)
          : null;

    const at = latestPeakAt || (tp ? Number(tp.last_seen_at) : Date.now());
    return {
      teamKey,
      teamName: tp?.team_name || teamName || teamKey,
      displayId: tp?.display_id == null ? null : Number(tp.display_id),
      firstDetectedAt: earliestPeakAt < Number.MAX_SAFE_INTEGER ? earliestPeakAt : at,
      lastDetectedAt: at,
      triggers: ['peak_archive'],
      beforeRank,
      beforeScore,
      beforeWeightedScore,
      beforePassCount,
      beforeSubs,
      peakTotalScore,
      peakRank,
      peakWeightedScore,
      peakAt: tp ? Number(tp.peak_at) : latestPeakAt || null,
      afterRank: null,
      afterScore: null,
      afterPassCount: null,
      afterSubs: null,
      subsDropped: 0,
      affectedSlugs,
      beforeProblems,
      note: `历史峰值账本留存 ${affectedSlugs.length} 题成绩（峰值加权 ${peakWeightedScore.toFixed(2)}），当前已不在公开总榜`,
      currentlyOnBoard: false,
      currentRank: null,
      currentScore: null,
      currentPassCount: null,
      currentSubs: null,
      eventCount: 1,
    };
  }

  private getPenaltyForTeam(teamKey: string, snap: Snapshot | null): PenaltyTeamRecord | null {
    const healthySnap = snap != null && snap.total.rows.length > 0 && !snap.total.error && !snap.total.stale;
    const liveTotalMap = healthySnap ? new Map(snap.total.rows.map((r) => [r.teamKey, r])) : null;
    const row = this.db.query<PenaltyTeamRowDb>('SELECT * FROM penalty_teams WHERE team_key = ?', teamKey)[0];
    if (row) return this.hydratePenaltyTeam(row, liveTotalMap);
    if (liveTotalMap && !liveTotalMap.has(teamKey)) {
      const pending = this.db.query<{ team_key: string }>('SELECT team_key FROM pending_vanished WHERE team_key = ?', teamKey)[0];
      if (pending) return null;
      const probPeaks = this.db.query<PeakRowDb>('SELECT * FROM team_problem_peaks WHERE team_key = ?', teamKey);
      return this.buildPeakArchiveRecord(teamKey, probPeaks);
    }
    return null;
  }

  /** 读取撤分 / 离榜观察总榜（合并实时捕捉记录 + 从既有 team_problem_peaks 回溯的已离榜存量队伍） */
  getPenalties(snap: Snapshot | null, { limit = 200, eventLimit = 80 } = {}): PenaltiesPayload {
    const cleanLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const cleanEventLimit = Math.max(1, Math.min(200, Math.floor(eventLimit)));
    const healthySnap = snap != null && snap.total.rows.length > 0 && !snap.total.error && !snap.total.stale;
    const liveTotalMap = healthySnap ? new Map(snap.total.rows.map((r) => [r.teamKey, r])) : null;

    const persistedRows = this.db.query<PenaltyTeamRowDb>('SELECT * FROM penalty_teams ORDER BY last_detected_at DESC');
    const seenKeys = new Set<string>();
    const allTeams: PenaltyTeamRecord[] = [];
    for (const row of persistedRows) {
      seenKeys.add(row.team_key);
      allTeams.push(this.hydratePenaltyTeam(row, liveTotalMap));
    }

    // 回溯存量：从 team_problem_peaks 中找出历史上有正分但当前已彻底不在健康公开总榜的队伍（排除尚未满 2 帧确认的 pending_vanished）
    if (liveTotalMap) {
      const pendingKeys = new Set(
        this.db.query<{ team_key: string }>('SELECT team_key FROM pending_vanished').map((r) => String(r.team_key)),
      );
      const allPeakRows = this.db.query<PeakRowDb>('SELECT * FROM team_problem_peaks WHERE peak_score > 0');
      const archivedByTeam = new Map<string, PeakRowDb[]>();
      for (const pk of allPeakRows) {
        if (seenKeys.has(pk.team_key) || liveTotalMap.has(pk.team_key) || pendingKeys.has(pk.team_key)) continue;
        let list = archivedByTeam.get(pk.team_key);
        if (!list) {
          list = [];
          archivedByTeam.set(pk.team_key, list);
        }
        list.push(pk);
      }
      for (const [tk, pks] of archivedByTeam) {
        const rec = this.buildPeakArchiveRecord(tk, pks);
        if (rec) allTeams.push(rec);
      }
    }

    const bestPeakOf = (t: PenaltyTeamRecord) => t.peakTotalScore ?? t.peakWeightedScore ?? t.beforeScore ?? 0;
    allTeams.sort(
      (a, b) =>
        bestPeakOf(b) - bestPeakOf(a) ||
        b.lastDetectedAt - a.lastDetectedAt ||
        a.teamName.localeCompare(b.teamName, 'zh-CN'),
    );

    const vanishedCount = allTeams.filter((t) => !t.currentlyOnBoard).length;
    const rollbackCount = allTeams.filter((t) => t.currentlyOnBoard).length;
    const peakScores = allTeams.map(bestPeakOf).filter((x) => x > 0);
    const beforeScores = allTeams
      .map((t) => t.beforeScore)
      .filter((x): x is number => x != null && Number.isFinite(x) && x > 0);
    const totalSubsDropped = allTeams.reduce((s, t) => s + t.subsDropped, 0);

    const eventRows = this.db.query<PenaltyEventRowDb>(
      'SELECT * FROM penalty_events ORDER BY detected_at DESC, id DESC LIMIT ?',
      cleanEventLimit,
    );

    return {
      ok: true,
      pollIntervalSec: this.pollIntervalSec,
      trackedSince: this.trackedSince,
      totalTeams: allTeams.length,
      vanishedCount,
      rollbackCount,
      summary: {
        medianPeakScore: medianOf(peakScores),
        maxPeakScore: peakScores.length ? Math.round(Math.max(...peakScores) * 100) / 100 : null,
        medianBeforeScore: medianOf(beforeScores),
        totalSubsDropped,
      },
      teams: allTeams.slice(0, cleanLimit),
      recentEvents: eventRows.map(mapPenaltyEvent),
    };
  }

  /** 结合当前快照 + 历史峰值表，仅识别仍为有效 Pass（非 CE/WA/RE/TLE 报错）却明显降分藏后手的队伍 */
  computeSandbagAlerts(snap: Snapshot, limit = 60): SandbagAlert[] {
    const alerts: SandbagAlert[] = [];
    const totalByKey = new Map(snap.total.rows.map((r) => [r.teamKey, r]));
    const probBySlug = new Map(snap.problems.map((p) => [p.meta.slug, p]));

    const peakRows = this.db.query<PeakRowDb>('SELECT * FROM team_problem_peaks');
    for (const pr of peakRows) {
      const pb = probBySlug.get(pr.slug);
      const total = totalByKey.get(pr.team_key);
      if (!pb || !total) continue;
      // 严禁拿少测试点时代的旧峰值对比扩容后的当前得分（杜绝第二批分批放点时的藏分大面积误报）
      const curVisCount = pb.meta.visibleTestcases.length || 5;
      const peakVisCount = Number(pr.visible_count || 5);
      if (peakVisCount !== curVisCount) continue;
      const cell = total.problems[pr.slug];
      if (!cell || cell.score <= 0) continue;
      if (cell.status && cell.status !== 'Pass') continue;

      const curScore = cell.score;
      const drop = Math.round((Number(pr.peak_score) - curScore) * 100) / 100;
      // 仅对降幅 >= 10 分的 Pass 提交判为明显降分藏后手，过滤正常 tbest 微幅波动
      if (drop < 10) continue;

      alerts.push({
        teamKey: total.teamKey,
        teamName: total.name,
        totalRank: total.rank,
        totalScore: total.score,
        slug: pr.slug,
        problemTitle: pb.meta.title,
        difficulty: pb.meta.difficulty,
        currentScore: curScore,
        currentStatus: 'Pass',
        peakScore: Number(pr.peak_score),
        peakEstHid: pr.peak_est_hid == null ? null : Number(pr.peak_est_hid),
        peakAt: Number(pr.peak_at),
        dropPoints: drop,
        weightedDrop: Math.round(drop * pb.meta.difficulty * 100) / 100,
        reason: 'peak_drop',
      });
    }

    return alerts
      .sort((a, b) => {
        if (a.weightedDrop != null && b.weightedDrop != null && Math.abs(b.weightedDrop - a.weightedDrop) > 0.1) {
          return b.weightedDrop - a.weightedDrop;
        }
        return a.totalRank - b.totalRank;
      })
      .slice(0, limit);
  }

  getTeamHistory(
    teamKey: string,
    { slug = '', limit = 120, beforeId = 0 } = {},
    snap: Snapshot | null = null,
  ): TeamHistoryPayload {
    const cleanLimit = Math.max(1, Math.min(300, Math.floor(limit)));
    const cleanBefore = Number.isFinite(beforeId) && beforeId > 0 ? Math.floor(beforeId) : 0;

    const baseWhere = ['team_key = ?'];
    const baseParams: SqlParam[] = [teamKey];
    if (slug) {
      baseWhere.push('slug = ?');
      baseParams.push(slug);
    }
    const pageWhere = [...baseWhere];
    const pageParams: SqlParam[] = [...baseParams];
    if (cleanBefore > 0) {
      pageWhere.push('id < ?');
      pageParams.push(cleanBefore);
    }

    const probRows = this.db.query<ProblemChangeRowDb>(
      `SELECT * FROM problem_changes WHERE ${pageWhere.join(' AND ')} ORDER BY id DESC LIMIT ?`,
      ...pageParams,
      cleanLimit + 1,
    );
    const hasMore = probRows.length > cleanLimit;
    const page = hasMore ? probRows.slice(0, cleanLimit) : probRows;
    const nextBeforeId = hasMore && page.length > 0 ? Number(page[page.length - 1]!.id) : null;

    const totalProblemChanges = Number(
      this.db.query<{ c: number }>(`SELECT COUNT(*) AS c FROM problem_changes WHERE ${baseWhere.join(' AND ')}`, ...baseParams)[0]
        ?.c ?? 0,
    );

    const totalRows =
      cleanBefore > 0
        ? []
        : this.db.query<TotalChangeRowDb>(
            `SELECT * FROM team_total_changes WHERE team_key = ? ORDER BY detected_at DESC, id DESC LIMIT ?`,
            teamKey,
            cleanLimit,
          );
    const peakRows =
      cleanBefore > 0
        ? []
        : this.db.query<PeakRowDb>(
            `SELECT * FROM team_problem_peaks WHERE team_key = ? ORDER BY difficulty DESC, slug ASC`,
            teamKey,
          );
    const now = Date.now();
    const latestTotalSubs = totalRows[0] ? Number(totalRows[0].submission_count) : null;
    const todaySubs = latestTotalSubs != null ? this.getTeamTodaySubs(teamKey, latestTotalSubs, now) : null;
    const penalty = cleanBefore > 0 ? null : this.getPenaltyForTeam(teamKey, snap);
    const teamName =
      penalty?.teamName ??
      (peakRows[0]?.team_name ? String(peakRows[0].team_name) : null) ??
      (totalRows[0]?.team_name ? String(totalRows[0].team_name) : null) ??
      (page[0]?.team_name ? String(page[0].team_name) : null);
    return {
      ok: true,
      teamKey,
      ...(teamName ? { teamName } : {}),
      ...(penalty ? { penalty } : {}),
      pollIntervalSec: this.pollIntervalSec,
      trackedSince: this.trackedSince,
      todaySubs,
      dailyTeamQuota: dailyTeamQuotaForTime(now).quota,
      peaks: peakRows.map(mapPeak),
      totalChanges: totalRows.map(mapTotalChange),
      problemChanges: page.map(mapProblemChange),
      totalProblemChanges,
      hasMore,
      nextBeforeId,
    };
  }

  getRecentChanges(
    snap: Snapshot | null,
    { slug = '', teamKey = '', signal = '', limit = 120, sinceMs = 0, beforeId = 0 } = {},
  ): ChangesPayload {
    const cleanLimit = Math.max(1, Math.min(300, Math.floor(limit)));
    const cleanBefore = Number.isFinite(beforeId) && beforeId > 0 ? Math.floor(beforeId) : 0;
    const baseWhere: string[] = [];
    const baseParams: SqlParam[] = [];
    if (slug) {
      baseWhere.push('slug = ?');
      baseParams.push(slug);
    }
    if (teamKey) {
      baseWhere.push('team_key = ?');
      baseParams.push(teamKey);
    }
    if (signal && VALID_SIGNALS.has(signal as ChangeSignal)) {
      baseWhere.push('signal = ?');
      baseParams.push(signal);
    }
    if (sinceMs > 0) {
      baseWhere.push('detected_at >= ?');
      baseParams.push(sinceMs);
    }
    const pageWhere = [...baseWhere];
    const pageParams: SqlParam[] = [...baseParams];
    if (cleanBefore > 0) {
      pageWhere.push('id < ?');
      pageParams.push(cleanBefore);
    }

    const baseClause = baseWhere.length ? `WHERE ${baseWhere.join(' AND ')}` : '';
    const pageClause = pageWhere.length ? `WHERE ${pageWhere.join(' AND ')}` : '';

    const rows = this.db.query<ProblemChangeRowDb>(
      `SELECT * FROM problem_changes ${pageClause} ORDER BY id DESC LIMIT ?`,
      ...pageParams,
      cleanLimit + 1,
    );
    const hasMore = rows.length > cleanLimit;
    const page = hasMore ? rows.slice(0, cleanLimit) : rows;
    const nextBeforeId = hasMore && page.length > 0 ? Number(page[page.length - 1]!.id) : null;

    const cnt = this.db.query<{ c: number }>('SELECT COUNT(*) AS c FROM problem_changes')[0]?.c ?? 0;
    const matched = baseWhere.length
      ? Number(this.db.query<{ c: number }>(`SELECT COUNT(*) AS c FROM problem_changes ${baseClause}`, ...baseParams)[0]?.c ?? 0)
      : Number(cnt);
    const sandbagAlerts = snap && cleanBefore === 0 ? this.computeSandbagAlerts(snap) : [];
    return {
      ok: true,
      pollIntervalSec: this.pollIntervalSec,
      trackedSince: this.trackedSince,
      totalRecorded: Number(cnt),
      matchedCount: matched,
      peakTrackedCount: this.peakCache.size,
      changes: page.map(mapProblemChange),
      sandbagAlerts,
      hasMore,
      nextBeforeId,
    };
  }

  /** 将既有 KV 历史点导入 SQLite 永久归档表（保证 360 点滚动后不丢全赛季历史） */
  seedHistoryPoints(points: readonly HistoryPoint[]): number {
    let added = 0;
    for (const p of points) {
      if (!Number.isFinite(p.at) || p.at <= 0) continue;
      this.db.exec('INSERT OR IGNORE INTO history_points (at, payload) VALUES (?, ?)', Math.round(p.at), JSON.stringify(p));
      added += 1;
    }
    if (added > 0) this.historyCache = null;
    return added;
  }

  /** 持久化单个历史采样点至 SQLite（全赛季无上限留存） */
  recordHistoryPoint(point: HistoryPoint): void {
    if (!Number.isFinite(point.at) || point.at <= 0) return;
    this.db.exec('INSERT OR REPLACE INTO history_points (at, payload) VALUES (?, ?)', Math.round(point.at), JSON.stringify(point));
    this.historyCache = null;
  }

  getHistoryPointCount(): number {
    return Number(this.db.query<{ c: number }>('SELECT COUNT(*) AS c FROM history_points')[0]?.c ?? 0);
  }

  /** 读取全赛季归档并按多分辨率抽稀返回（带内存缓存，避免重复扫表） */
  getMultiResHistoryPoints(now = Date.now()): { totalPoints: number; points: HistoryPoint[] } {
    if (this.historyCache && now - this.historyCache.at < 300_000) {
      return { totalPoints: this.historyCache.totalPoints, points: this.historyCache.points };
    }
    const rows = this.db.query<{ payload: string }>('SELECT payload FROM history_points ORDER BY at ASC');
    const parsed: HistoryPoint[] = [];
    for (const r of rows) {
      try {
        parsed.push(JSON.parse(r.payload) as HistoryPoint);
      } catch {
        /* ignore malformed row */
      }
    }
    const points = downsampleHistoryPoints(parsed, now);
    this.historyCache = { at: now, totalPoints: parsed.length, points };
    return { totalPoints: parsed.length, points };
  }

  /** 把既有 HistoryPoint 历史采样导入 submission_ticks（避免 KV 360 点滚动淘汰后丢失 24h 频谱基线） */
  seedSubmissionTicks(points: readonly HistoryPoint[]): number {
    let added = 0;
    for (const p of points) {
      if (!Number.isFinite(p.at) || p.at <= 0 || !Number.isFinite(p.submissionCount) || p.submissionCount <= 0) continue;
      this.db.exec('INSERT OR IGNORE INTO submission_ticks (at, total_subs) VALUES (?, ?)', Math.round(p.at), Math.round(p.submissionCount));
      if (p.at > this.lastTickAt) this.lastTickAt = Math.round(p.at);
      added += 1;
    }
    return added;
  }

  /** 记录全赛场总提交数心跳（至少每 2 分钟落 1 点，滚动保留 14 天） */
  recordSubmissionTick(totalSubs: number, at = Date.now()): boolean {
    if (!Number.isFinite(totalSubs) || totalSubs <= 0 || !Number.isFinite(at) || at <= 0) return false;
    const ts = Math.round(at);
    if (this.lastTickAt > 0 && ts - this.lastTickAt < TICK_MIN_INTERVAL_MS) return false;
    this.db.exec('INSERT OR REPLACE INTO submission_ticks (at, total_subs) VALUES (?, ?)', ts, Math.round(totalSubs));
    if (ts > this.lastTickAt) this.lastTickAt = ts;
    this.ticksSincePrune += 1;
    if (this.ticksSincePrune >= 60) {
      this.ticksSincePrune = 0;
      this.db.exec('DELETE FROM submission_ticks WHERE at < ?', ts - TICK_RETENTION_MS);
    }
    return true;
  }

  getSubmissionTicks(sinceMs = Date.now() - TICK_RETENTION_MS): SubmissionTick[] {
    const rows = this.db.query<{ at: number; total_subs: number }>(
      'SELECT at, total_subs FROM submission_ticks WHERE at >= ? ORDER BY at ASC',
      Math.round(sinceMs),
    );
    return rows.map((r) => ({ at: Number(r.at), totalSubs: Number(r.total_subs) }));
  }

  getSubmissionCadence(
    fallbackPoints: readonly HistoryPoint[] = [],
    liveSnap: Snapshot | null = null,
    now = Date.now(),
  ): SubmissionCadence {
    const ticks = this.getSubmissionTicks(now - TICK_RETENTION_MS);
    if (!ticks.length && fallbackPoints.length) {
      for (const p of fallbackPoints) {
        if (p.submissionCount > 0) ticks.push({ at: p.at, totalSubs: p.submissionCount });
      }
    }
    if (liveSnap && liveSnap.contest.submissionCount > 0) {
      const snapAt = liveSnap.total.fetchedAt || Date.parse(liveSnap.generatedAt) || now;
      const last = ticks[ticks.length - 1];
      if (!last || snapAt > last.at + 30_000) {
        ticks.push({ at: snapAt, totalSubs: liveSnap.contest.submissionCount });
      }
    }
    return computeSubmissionCadence(ticks, now);
  }

  /** 运维后台统计：账本行数、24h 变动量与行为信号分布 */
  getOpsSummary(now = Date.now()) {
    const problemChangeCount = Number(
      this.db.query<{ c: number }>('SELECT COUNT(*) AS c FROM problem_changes')[0]?.c ?? 0,
    );
    const totalChangeCount = Number(
      this.db.query<{ c: number }>('SELECT COUNT(*) AS c FROM team_total_changes')[0]?.c ?? 0,
    );
    const changes24h = Number(
      this.db.query<{ c: number }>('SELECT COUNT(*) AS c FROM problem_changes WHERE detected_at >= ?', now - 86_400_000)[0]
        ?.c ?? 0,
    );
    const sigRows = this.db.query<{ signal: string; c: number }>(
      'SELECT signal, COUNT(*) AS c FROM problem_changes GROUP BY signal ORDER BY c DESC',
    );
    return {
      trackedSince: this.trackedSince,
      problemChangeCount,
      totalChangeCount,
      peakCount: this.peakCache.size,
      changes24h,
      signalBreakdown: sigRows.map((r) => ({ name: String(r.signal), count: Number(r.c) })),
    };
  }

  // ---------------------------------------------------------------- 每日提交配额基线（全队今日已用 X / 100）

  private ensureDailyCacheLoaded(bjDay: string) {
    if (this.dailyDay === bjDay) return;
    this.dailyDay = bjDay;
    this.dailyBaseCache.clear();
    const rows = this.db.query<{ team_key: string; base_subs: number }>(
      'SELECT team_key, base_subs FROM daily_team_baselines WHERE bj_day = ?',
      bjDay,
    );
    for (const r of rows) {
      this.dailyBaseCache.set(String(r.team_key), Number(r.base_subs));
    }
    // 首次升级当日若基线表为空，尝试从今天已有的 team_total_changes 回溯当日零点后最早基线
    if (this.dailyBaseCache.size === 0) {
      const startMs = bjDayStartMs(bjDay);
      if (Number.isFinite(startMs)) {
        const backfilled = this.db.query<{ team_key: string; base_subs: number }>(
          `SELECT team_key, MIN(MAX(0, submission_count - subs_delta)) AS base_subs
           FROM team_total_changes
           WHERE detected_at >= ?
           GROUP BY team_key`,
          startMs,
        );
        for (const b of backfilled) {
          const base = Math.max(0, Number(b.base_subs));
          this.dailyBaseCache.set(String(b.team_key), base);
          this.db.exec(
            'INSERT OR IGNORE INTO daily_team_baselines (bj_day, team_key, base_subs, first_at) VALUES (?, ?, ?, ?)',
            bjDay,
            String(b.team_key),
            base,
            startMs,
          );
        }
      }
    }
    // 清理 7 天前的旧日基线
    const pruneDay = bjDayOf(bjDayStartMs(bjDay) - 7 * 86_400_000);
    this.db.exec('DELETE FROM daily_team_baselines WHERE bj_day < ?', pruneDay);
  }

  /**
   * 同步北京时间当日各队提交基线，并返回全队今日已提交次数 Map<teamKey, todaySubs>。
   * 跨零点首帧若传入 prevSnap，会优先采用跨日前最后一帧的 submissionCount 作为零点基线，避免丢掉零点后首批提交。
   */
  syncDailyBaselines(snap: Snapshot, now = Date.now(), prevSnap: Snapshot | null = null): Map<string, number> {
    const bjDay = bjDayOf(now);
    this.ensureDailyCacheLoaded(bjDay);
    const prevMap = prevSnap ? new Map(prevSnap.total.rows.map((r) => [r.teamKey, r.submissionCount])) : null;
    const out = new Map<string, number>();

    for (const r of snap.total.rows) {
      let base = this.dailyBaseCache.get(r.teamKey);
      if (base == null) {
        const prevSubs = prevMap?.get(r.teamKey);
        base = prevSubs != null && prevSubs <= r.submissionCount ? prevSubs : r.submissionCount;
        this.dailyBaseCache.set(r.teamKey, base);
        this.db.exec(
          'INSERT OR IGNORE INTO daily_team_baselines (bj_day, team_key, base_subs, first_at) VALUES (?, ?, ?, ?)',
          bjDay,
          r.teamKey,
          base,
          now,
        );
      } else if (r.submissionCount < base) {
        // 防上游清理违规/作废提交导致总提交计数回退
        base = r.submissionCount;
        this.dailyBaseCache.set(r.teamKey, base);
        this.db.exec(
          'UPDATE daily_team_baselines SET base_subs = ? WHERE bj_day = ? AND team_key = ?',
          base,
          bjDay,
          r.teamKey,
        );
      }
      out.set(r.teamKey, Math.max(0, r.submissionCount - base));
    }
    return out;
  }

  /** 将今日提交消耗原地回填到快照总榜（零额外请求即可在 StarBar / 总榜 / 队伍抽屉透出） */
  enrichSnapshotDailySubs(snap: Snapshot, now = Date.now(), prevSnap: Snapshot | null = null): Snapshot {
    const todayMap = this.syncDailyBaselines(snap, now, prevSnap);
    for (const r of snap.total.rows) {
      const used = todayMap.get(r.teamKey);
      if (used != null) r.todaySubs = used;
    }
    return snap;
  }

  getTeamTodaySubs(teamKey: string, currentSubmissionCount: number, now = Date.now()): number | null {
    const bjDay = bjDayOf(now);
    this.ensureDailyCacheLoaded(bjDay);
    const base = this.dailyBaseCache.get(teamKey);
    if (base == null) return null;
    return Math.max(0, currentSubmissionCount - base);
  }

  // ---------------------------------------------------------------- 第一批（12-28 23:59）终榜自动归档

  /** 手动或自动封存指定批次终榜至 SQLite */
  archiveBatch(batchId: 'batch1', snap: Snapshot, now = Date.now()): BatchArchivePayload {
    const firstProblems = snap.problems.filter((pb) => problemBatchOf(pb.meta) === 'first');
    const targetProblems = firstProblems.length > 0 ? firstProblems : snap.problems;
    const targetSlugs = new Set(targetProblems.map((p) => p.meta.slug));
    const diffBySlug = new Map(targetProblems.map((p) => [p.meta.slug, p.meta.difficulty]));

    const rows: BatchArchiveTeam[] = snap.total.rows
      .map((r) => {
        let weighted = 0;
        let bonus = 0;
        let leaderCount = 0;
        let passCount = 0;
        const problems: BatchArchiveTeam['problems'] = {};
        for (const slug of targetSlugs) {
          const cell = r.problems[slug];
          if (!cell) continue;
          const diff = diffBySlug.get(slug) ?? 1;
          problems[slug] = {
            rank: cell.rank,
            score: cell.score,
            ...(cell.isLeader ? { isLeader: true } : {}),
          };
          if (cell.score > 0) {
            passCount += 1;
            weighted += cell.score * diff;
            if (cell.isLeader) {
              leaderCount += 1;
              bonus += diff * 10;
            }
          }
        }
        const weightedScore = Math.round(weighted * 100) / 100;
        const score = Math.round((weightedScore + bonus) * 100) / 100;
        return {
          rank: 0,
          teamKey: r.teamKey,
          displayId: r.displayId,
          name: r.name,
          score,
          weightedScore,
          leaderBonus: bonus,
          leaderCount,
          passCount,
          submissionCount: r.submissionCount,
          problems,
        };
      })
      .sort((a, b) => b.score - a.score || b.passCount - a.passCount || a.submissionCount - b.submissionCount);

    let prevScore: number | null = null;
    let prevRank = 0;
    rows.forEach((r, i) => {
      if (i > 0 && Math.abs(r.score - prevScore!) < 1e-6) r.rank = prevRank;
      else prevRank = r.rank = i + 1;
      prevScore = r.score;
    });

    const cutoffsList = computeCutoffs(rows, [1, 3, 10, 20, 50, 100]);
    const cutoffs: Record<string, number | null> = {};
    for (const c of cutoffsList) cutoffs[String(c.rank)] = c.score;

    const meta: BatchArchiveMeta = {
      batchId,
      label: '第一批算子赛终榜归档（2026-12-28 截榜）',
      archivedAt: now,
      snapshotGeneratedAt: snap.generatedAt,
      teamCount: rows.length,
      problemCount: targetProblems.length,
      topTeamName: rows[0]?.name ?? null,
      topScore: rows[0]?.score ?? null,
      cutoffs,
    };

    const payload: BatchArchivePayload = {
      ok: true,
      meta,
      problems: targetProblems.map((p) => ({
        slug: p.meta.slug,
        title: p.meta.title,
        difficulty: p.meta.difficulty,
        leaderName: p.rows[0]?.name ?? null,
        leaderScore: p.rows[0]?.score ?? null,
      })),
      rows,
    };

    this.db.exec(
      `INSERT OR REPLACE INTO batch_archives (batch_id, archived_at, meta_json, payload_json)
       VALUES (?, ?, ?, ?)`,
      batchId,
      now,
      JSON.stringify(meta),
      JSON.stringify(payload),
    );
    this.archivedBatches.add(batchId);
    return payload;
  }

  /** 当北京时间跨过第一批截榜时刻（2026-12-28 23:59）时自动封存第一批终榜（幂等，仅归档一次） */
  maybeArchiveBatch1(snap: Snapshot, now = Date.now()): boolean {
    if (this.archivedBatches.has('batch1')) return false;
    if (now < BATCH1_END_MS) return false;
    if (!snap.total.rows.length) return false;
    this.archiveBatch('batch1', snap, now);
    return true;
  }

  getBatchArchive(batchId: string): BatchArchivePayload | null {
    const row = this.db.query<{ payload_json: string }>(
      'SELECT payload_json FROM batch_archives WHERE batch_id = ?',
      batchId.trim().toLowerCase(),
    )[0];
    if (!row) return null;
    try {
      return JSON.parse(row.payload_json) as BatchArchivePayload;
    } catch {
      return null;
    }
  }
}
