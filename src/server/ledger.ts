// 全量队伍 × 全量题目行为追踪与历史峰值账本（SQLite 驱动，DO ctx.storage.sql 与 Bun bun:sqlite 共用）。
//
// 针对 CANNJudge ranking_submission_mode = "latest" 的特性：
//   1. 记录每队每题每一次真实提交 / 状态切换 / 主动降分 / 亮牌恢复（跳过他人刷新 tbest 导致的被动掉分噪音）；
//   2. 维护 team_problem_peaks 历史峰值表，捕捉「故意刷低分 / 交 RE/TLE/WA 藏后手」前的真实高分与 est_hid；
//   3. 自动打标行为意图（sandbag / probe / restore / hidden_gain / visible_spike / crown / pb / new / submit）；
//   4. 记录每轮总榜提交数增量（subs_delta），即便队伍在巡检间隔内快速试探并切回，也能捕捉提交爆发。
import { computeSubmissionCadence } from '../shared/cadence.ts';
import { downsampleHistoryPoints } from '../shared/history.ts';
import { visibleEfficiencyOf } from '../shared/insights.ts';
import type {
  ChangeSignal,
  ChangesPayload,
  HistoryPoint,
  ProblemChangeRecord,
  ProblemRow,
  SandbagAlert,
  Snapshot,
  SubmissionCadence,
  SubmissionTick,
  TeamHistoryPayload,
  TeamProblemPeak,
  TotalChangeRecord,
} from '../shared/types.ts';

export type SqlParam = string | number | null | Uint8Array;

export interface SqlDriver {
  exec(sql: string, ...params: SqlParam[]): void;
  query<T extends Record<string, unknown>>(sql: string, ...params: SqlParam[]): T[];
}

const MAX_PROBLEM_CHANGES = 250_000;
const MAX_TOTAL_CHANGES = 150_000;
const TICK_MIN_INTERVAL_MS = 120_000;
const TICK_RETENTION_MS = 14 * 86_400_000;

const VALID_SIGNALS = new Set<ChangeSignal>([
  'crown',
  'sandbag',
  'probe',
  'restore',
  'hidden_gain',
  'visible_spike',
  'pb',
  'new',
  'submit',
]);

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

/** 根据前后状态、得分、est_hid、公开均分与历史峰值推断客观可解释的行为意图标签 */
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
    subsDelta,
  } = input;

  const isFailed = score <= 0 || status !== 'Pass';
  const wasFailed = prevScore != null && (prevScore <= 0 || (prevStatus != null && prevStatus !== 'Pass'));
  const scoreDelta = prevScore != null ? Math.round((score - prevScore) * 100) / 100 : null;
  const visDelta =
    visibleEff != null && prevVisibleEff != null ? Math.round((visibleEff - prevVisibleEff) * 10) / 10 : null;
  const hidDelta = estHid != null && prevEstHid != null ? Math.round((estHid - prevEstHid) * 100) / 100 : null;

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

  // 1) 明确观测到高分后仍为 Pass（得分 > 0）却主动大幅降分（排除 CE/WA/RE/TLE 报错提交）
  if (!isFailed && prevScore != null && prevScore >= 30 && scoreDelta != null && scoreDelta <= -8) {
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

  // 3) 从失败/低分大幅恢复高分（亮牌）
  if ((wasFailed && score >= 40) || (scoreDelta != null && scoreDelta >= 12 && prevPeakScore != null && prevScore != null && prevScore < prevPeakScore - 8)) {
    return {
      signal: 'restore',
      note: wasFailed
        ? `从 ${shortSt(prevStatus || '0分')} 恢复至 ${score.toFixed(2)}${estHid != null ? `（估隐 ${estHid.toFixed(2)}）` : ''}`
        : `从 ${prevScore!.toFixed(2)} 亮牌拉回至 ${score.toFixed(2)} (+${scoreDelta!.toFixed(2)})`,
    };
  }

  // 4) 公开几乎没变但 est_hid 大幅波动 → 典型隐藏用例探测/分支调优
  if (visDelta != null && hidDelta != null && Math.abs(visDelta) < 1.5 && Math.abs(hidDelta) >= 5) {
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

  // 5) 隐藏用例显著提速 vs 公开用例专项冲刺
  if (scoreDelta != null && scoreDelta > 0.2 && hidDelta != null && visDelta != null) {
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

  // 6) 刷新观测队史最高分
  if (prevPeakScore != null && score > prevPeakScore + 0.05) {
    return {
      signal: 'pb',
      note: `刷新历史峰值 ${prevPeakScore.toFixed(2)} → ${score.toFixed(2)} (+${(score - prevPeakScore).toFixed(2)})`,
    };
  }

  // 7) 主动小幅降分 / 高频连交未创新高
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
  private peakCache = new Map<string, number>();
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
        PRIMARY KEY (team_key, slug)
      )
    `);
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_tpp_team ON team_problem_peaks (team_key)');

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

    const row = this.db.query<{ v: string }>('SELECT v FROM ledger_meta WHERE k = ?', 'tracked_since')[0];
    if (row) {
      const n = Number(row.v);
      this.trackedSince = Number.isFinite(n) ? n : null;
    }

    // 把旧版本记成 sandbag 的 0 分 / 非 Pass 报错记录归回 probe
    this.db.exec(`UPDATE problem_changes SET signal = 'probe' WHERE signal = 'sandbag' AND (score <= 0 OR status != 'Pass')`);

    const peaks = this.db.query<{ team_key: string; slug: string; peak_score: number }>(
      'SELECT team_key, slug, peak_score FROM team_problem_peaks',
    );
    for (const p of peaks) {
      this.peakCache.set(`${p.team_key}:${p.slug}`, Number(p.peak_score));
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

  /** 将快照中超过历史峰值的每队每题成绩写入 team_problem_peaks（内存缓存命中时 0 写入） */
  syncPeaks(snap: Snapshot, now = Date.now()): number {
    this.markTracked(now);
    let updated = 0;
    for (const pb of snap.problems) {
      const slug = pb.meta.slug;
      const totalTc = pb.meta.totalTestcases;
      for (const r of pb.rows) {
        if (r.score <= 0 || (r.status && r.status !== 'Pass')) continue;
        const pk = `${r.teamKey}:${slug}`;
        const curPeak = this.peakCache.get(pk);
        if (curPeak != null && r.score <= curPeak + 0.005) continue;
        const eff = visibleEfficiencyOf(r, totalTc);
        const cases = casesOf(r);
        this.db.exec(
          `INSERT INTO team_problem_peaks (
            team_key, slug, team_name, problem_title, difficulty,
            peak_score, peak_est_hid, peak_visible_eff, peak_rank,
            peak_at, peak_submitted_at, peak_submitter, peak_cases_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
            peak_cases_json = excluded.peak_cases_json`,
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
        );
        this.peakCache.set(pk, r.score);
        updated += 1;
      }
    }
    return updated;
  }

  /** 对比前后两帧快照，持久化全量队伍的真实提交/藏分/Probe/总榜轨迹，并同步更新峰值表 */
  recordDiff(prev: Snapshot, next: Snapshot, now = Date.now()): { problemChanges: number; totalChanges: number; peaksUpdated: number } {
    this.markTracked(now);
    // 先保证 prev 里的正分已有基线峰值，便于准确识别首次回撤
    if (this.peakCache.size === 0) this.syncPeaks(prev, now);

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
    const prevProbMap = new Map(prev.problems.map((p) => [p.meta.slug, p]));
    const changedTeams = new Set<string>();

    for (const pb of next.problems) {
      const oldPb = prevProbMap.get(pb.meta.slug);
      if (!oldPb) continue;
      const oldRows = new Map(oldPb.rows.map((r) => [r.teamKey, r]));
      const totalTc = pb.meta.totalTestcases;

      for (const r of pb.rows) {
        const old = oldRows.get(r.teamKey);
        const isCrownNow = r.rank === 1 && r.score > 0;
        const wasCrown = Boolean(old && old.rank === 1 && old.score > 0);
        const wonCrown = isCrownNow && !wasCrown;
        const nextStatus = r.status ?? 'Pass';
        const prevStatus = old ? (old.status ?? 'Pass') : null;
        const nextCases = casesOf(r);
        const prevCases = old ? casesOf(old) : [];

        let shouldRecord = false;
        if (!old) {
          shouldRecord = true;
        } else {
          const submittedChanged = Boolean(r.submittedAt && r.submittedAt !== old.submittedAt);
          const statusChanged = nextStatus !== prevStatus;
          const timingChanged = casesChanged(nextCases, prevCases);
          const scoreDelta = r.score - old.score;
          // 跳过「submittedAt/状态/公开耗时都没变、仅分数被动下降」的 tbest 全场重算噪音
          if (wonCrown || submittedChanged || statusChanged || timingChanged || scoreDelta > 0.005) {
            shouldRecord = true;
          }
        }

        if (!shouldRecord) continue;

        const nextEff = visibleEfficiencyOf(r, totalTc);
        const prevEff = old ? visibleEfficiencyOf(old, oldPb.meta.totalTestcases) : null;
        const prevPeak = this.peakCache.get(`${r.teamKey}:${pb.meta.slug}`) ?? null;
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
          prevPeakScore: prevPeak,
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
    }

    // 总榜变动：包含所有真实提交（含提交数增量）、榜首变化或单题产生变动
    for (const r of next.total.rows) {
      const old = prevTotalMap.get(r.teamKey);
      const subsDelta = old ? Math.max(0, r.submissionCount - old.submissionCount) : r.submissionCount;
      if (!old) {
        if (r.score <= 0) continue;
      } else {
        const didSubmit =
          subsDelta > 0 ||
          (r.latestSubmitAt != null && r.latestSubmitAt !== old.latestSubmitAt) ||
          r.passCount !== old.passCount;
        const crownSwung = r.leaderBonus !== old.leaderBonus;
        const scoreRose = r.score - old.score > 0.05;
        if (!didSubmit && !crownSwung && !scoreRose && !changedTeams.has(r.teamKey)) continue;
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
        subsDelta,
      );
      totalCount += 1;
    }

    const peaksUpdated = this.syncPeaks(next, now);

    this.writesSincePrune += probCount + totalCount;
    if (this.writesSincePrune >= 500) {
      this.writesSincePrune = 0;
      this.prune();
    }

    return { problemChanges: probCount, totalChanges: totalCount, peaksUpdated };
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

  getTeamHistory(teamKey: string, { slug = '', limit = 120, beforeId = 0 } = {}): TeamHistoryPayload {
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
    return {
      ok: true,
      teamKey,
      pollIntervalSec: this.pollIntervalSec,
      trackedSince: this.trackedSince,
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
}
