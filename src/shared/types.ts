// 全项目共享的数据契约：CANNJudge 上游归一化 → 服务端 / Worker → 前端 / 分析 / MCP。

/** 公开测试点元数据（隐藏测试点在服务端即剔除，仅保留公开用例） */
export interface VisibleTestcase {
  id: string;
  /** 公开用例序号（1..5） */
  index: number;
  /** CANNJudge 用例 ID */
  caseId: number | null;
  /** 全场最优耗时（μs） */
  tbest: number | null;
}

/** 单条单题榜记录的单个公开用例结果（下标与 meta.visibleTestcases 一一对应，省略冗余 ID） */
export interface TestcaseMetric {
  /** 仅在非 Pass 时携带，默认视为 Pass */
  status?: string;
  /** 实测耗时（μs）；未通过或隐藏时为 null */
  time: number | null;
  /** 相对全场最优 tbest 的倍率（time / tbest，越接近 1.00 越优） */
  ratio: number | null;
}

/** 单支队伍在某一道算子题上的精简成绩（挂载在总榜行 problems[slug] 上） */
export interface TeamProblemCell {
  rank: number;
  score: number;
  /** 该题是否当前第 1 名（触发 difficulty × 10 榜首奖励）；仅 true 时存在 */
  isLeader?: boolean;
  /** 仅在非 Pass（如 Compile Error / Wrong Answer）时携带 */
  status?: string;
  updatedAt?: string | null;
}

/** 赛事元信息 */
export interface ContestMeta {
  id: string;
  slug: string;
  title: string;
  desc: string;
  startTime: string;
  endTime: string;
  organizationMode: string;
  scoringRule: string;
  dailyLimit: number | null;
  visibleTestcaseCount: number;
  /** 报名总人数/队数（来自 summary） */
  participantCount: number;
  /** 全赛事累计提交次数（来自 summary） */
  submissionCount: number;
  /** 题目总数 */
  problemCount: number;
  sourceUrl: string;
}

/** 算子题目元信息与聚合统计 */
export interface ProblemMeta {
  /** Mongo ObjectId */
  id: string;
  /** 规范短名（slug，例如 concatd） */
  slug: string;
  /** 展示标题（例如 ConcatD） */
  title: string;
  /** 难度权重（1 / 2 / 3；总分中单题分 × difficulty，榜首奖励 = difficulty × 10） */
  difficulty: number;
  cannVersion: string;
  totalTestcases: number;
  visibleTestcases: VisibleTestcase[];
  /** 来自 /stats?group=problem */
  attemptCount: number;
  passCount: number;
  wrongCount: number;
  failCount: number;
  submissionCount: number;
  /** 源站题目链接 */
  sourceUrl: string;
}

/** 总榜的一行（每支参赛队伍一行） */
export interface TotalRow {
  rank: number;
  /** 跨榜唯一关联键（优先 team_id，兜底 team_object_id） */
  teamKey: string;
  teamId: string;
  teamObjectId: string;
  /** CANNJudge 展示用数字 ID */
  displayId: number | null;
  name: string;
  /** 官方加权总分（含榜首奖励） */
  score: number;
  /** 按单题榜交叉核验的 Σ(difficulty × score) */
  weightedScore: number;
  /** 按单题榜交叉核验的 Σ_{rank=1}(difficulty × 10) */
  leaderBonus: number;
  /** 当前手握单题第 1 的数量 */
  leaderCount: number;
  passCount: number;
  attemptCount: number;
  submissionCount: number;
  /** 跨 10 题最新有效提交时间 */
  latestSubmitAt: string | null;
  /** key = problem.slug */
  problems: Record<string, TeamProblemCell>;
}

/** 单题榜的一行 */
export interface ProblemRow {
  rank: number;
  teamKey: string;
  teamId?: string;
  teamObjectId?: string;
  displayId: number | null;
  name: string;
  /** 最近一次有效提交的成员昵称 */
  submitter: string;
  submitterId?: number | null;
  score: number;
  /** 仅在非 Pass 时携带，默认视为 Pass */
  status?: string;
  submittedAt: string | null;
  /** 公开用例耗时（长度通常为 5，与 meta.visibleTestcases 下标一一对应） */
  testcases: TestcaseMetric[];
}

export interface ProblemBoard {
  meta: ProblemMeta;
  rows: ProblemRow[];
  /** 上游声明的总条数 */
  reportedTotal: number;
  /** 是否有分页截断 */
  truncated: boolean;
  error: string | null;
  stale: boolean;
  fetchedAt: number;
}

export interface TotalBoard {
  rows: TotalRow[];
  reportedTotal: number;
  error: string | null;
  stale: boolean;
  fetchedAt: number;
}

export interface StaticBuildInfo {
  builtAt: string;
  builtBy: string;
  fetchMs: number;
  brokenBoards: { id: string; title: string; error: string | null }[];
}

export interface PushInfo {
  intervalMs: number;
  clients: number;
}

export interface Snapshot {
  contest: ContestMeta;
  generatedAt: string;
  total: TotalBoard;
  problems: ProblemBoard[];
  static?: StaticBuildInfo;
  push?: PushInfo;
}

/** /api/online */
export interface OnlineInfo {
  sockets: number;
  lastPush: number | null;
  intervalMs: number;
}

/** /api/health */
export interface HealthInfo {
  ok: true;
  contestSlug: string;
  contestId: string;
  cacheTtlMs: number;
  at: string;
  runtime: 'bun' | 'cloudflare-worker';
  push: { intervalMs: number } | null;
  stats: boolean;
}

/** 前端 / 服务端打点事件（/api/hit，sendBeacon text/plain） */
export type HitKind = 'pv' | 'board' | 'csv' | 'out' | 'team' | 'mcp';
export interface HitEvent {
  k: HitKind;
  t?: string;
  r?: string;
}

export interface StatsDay {
  day: string;
  pv: number;
  uv: number;
  csv: number;
  out: number;
  team: number;
  mcp: number;
}

export interface NamedCount {
  name: string;
  count: number;
}

export interface OpsHealthStats {
  pollIntervalSec: number;
  pushIntervalSec: number;
  lastCheckedAt: number | null;
  lastSnapshotAt: number | null;
  lastRefreshMs: number | null;
  nextAlarmAt: number | null;
  trackedSince: number | null;
  problemChangeCount: number;
  totalChangeCount: number;
  peakCount: number;
  historyPointCount: number;
  changes24h: number;
  dbSizeBytes: number | null;
  signalBreakdown: NamedCount[];
}

export interface StatsSummary {
  ok: true;
  days: number;
  today: StatsDay;
  series: StatsDay[];
  totals: {
    pv: number;
    uvDaySum: number;
    uvPeak: number;
    csv: number;
    out: number;
    team: number;
    mcp: number;
  };
  boards: NamedCount[];
  todayBoards: NamedCount[];
  mcpTools: NamedCount[];
  refs: NamedCount[];
  geo: NamedCount[];
  dev: NamedCount[];
  online: number;
  ops?: OpsHealthStats;
}

/** 持久化历史采样点（用于分数线趋势与各题 tbest 收敛曲线） */
export interface HistoryProblemPoint {
  top1: number | null;
  top10: number | null;
  tbest: (number | null)[];
}

export interface HistoryPoint {
  /** 采样时间戳（ms） */
  at: number;
  /** 关键名次分数线：key = "1" | "3" | "10" | "20" | "50" | "100" */
  cutoffs: Record<string, number | null>;
  fullPassCount: number;
  scoredCount: number;
  submissionCount: number;
  /** key = problem.slug */
  problems: Record<string, HistoryProblemPoint>;
}

export type PersistedEventKind = 'submit' | 'crown' | 'tbest';

export interface PersistedEvent {
  id: string;
  kind: PersistedEventKind;
  boardId: string;
  boardTitle: string;
  teamKey: string;
  name: string;
  rank: number;
  prevRank: number | null;
  score: number;
  prevScore: number | null;
  detail?: string;
  detectedAt: number;
}

/** 评测机提交负载分级（用于判断机器性能抖动风险） */
export type LoadTier = 'quiet' | 'moderate' | 'busy' | 'none';

/** 全赛场总提交计数心跳点（用于精确还原全量提交频率，含 WA/CE/TLE/RE） */
export interface SubmissionTick {
  at: number;
  totalSubs: number;
}

/** 按北京时间（UTC+8）00..23 聚合的分时段提交负载画像 */
export interface HourlyCadence {
  hour: number;
  avgRate: number | null;
  minRate: number | null;
  maxRate: number | null;
  coveredMin: number;
  samples: number;
  tier: LoadTier;
}

/** 近期提交频率时间桶（15m 或 1h） */
export interface CadenceBucket {
  at: number;
  endAt: number;
  rate: number;
  subs: number;
  tier: LoadTier;
}

/** 连续多小时低谷 / 高峰窗口摘要 */
export interface CadenceWindowSummary {
  startHour: number;
  endHour: number;
  avgRate: number;
}

/** 提交频率与评测机低波动窗口分析 */
export interface SubmissionCadence {
  updatedAt: number;
  sampleCount: number;
  spanHours: number;
  currentRatePerMin: number | null;
  currentTier: LoadTier;
  rate1hPerMin: number | null;
  subs1h: number | null;
  subs24h: number | null;
  currentHourBj: number;
  currentHourBaseline: number | null;
  vsBaselinePct: number | null;
  quietThreshold: number;
  busyThreshold: number;
  peakToTroughRatio: number | null;
  quietWindow: CadenceWindowSummary | null;
  peakWindow: CadenceWindowSummary | null;
  /** 距离下一个低波动时段开始还有多少分钟（0 表示当前正处于低波动时段） */
  nextQuietInMin: number | null;
  nextQuietHour: number | null;
  hourly: HourlyCadence[];
  recent15m: CadenceBucket[];
  recent1h: CadenceBucket[];
}

/** /api/history */
export interface HistoryPayload {
  ok: true;
  points: HistoryPoint[];
  /** SQLite 归档的原始采样点总数（points 经多分辨率抽稀返回） */
  totalPoints?: number;
  events: PersistedEvent[];
  cadence?: SubmissionCadence;
}

/** WebSocket 轻量心跳帧（榜单无变化时免广播 685KB 快照） */
export interface StreamHeartbeat {
  type: 'heartbeat';
  at: number;
  generatedAt: string;
  clients: number;
}

/** 持久化变动行为意图标签 */
export type ChangeSignal =
  | 'crown'
  | 'sandbag'
  | 'probe'
  | 'restore'
  | 'hidden_gain'
  | 'visible_spike'
  | 'pb'
  | 'new'
  | 'submit';

/** 持久化全量单题变动记录（每队每题每次真实提交/状态切换/回撤/亮牌） */
export interface ProblemChangeRecord {
  id: number;
  detectedAt: number;
  teamKey: string;
  teamName: string;
  slug: string;
  problemTitle: string;
  difficulty: number;
  rank: number;
  prevRank: number | null;
  score: number;
  prevScore: number | null;
  visibleEff: number | null;
  prevVisibleEff: number | null;
  estHid: number | null;
  prevEstHid: number | null;
  submitter: string;
  status: string;
  prevStatus: string | null;
  submittedAt: string | null;
  signal: ChangeSignal;
  signalNote: string;
  subsDelta: number;
  casesUs: (number | null)[];
}

/** 每队每题观测到的历史峰值（用于识别藏后手 / 主动回撤） */
export interface TeamProblemPeak {
  teamKey: string;
  teamName: string;
  slug: string;
  problemTitle: string;
  difficulty: number;
  peakScore: number;
  peakEstHid: number | null;
  peakVisibleEff: number | null;
  peakRank: number | null;
  peakAt: number;
  peakSubmittedAt: string | null;
  peakSubmitter: string;
  peakCasesUs: (number | null)[];
}

/** 疑似藏分 / 异常回撤告警条目 */
export interface SandbagAlert {
  teamKey: string;
  teamName: string;
  totalRank: number;
  totalScore: number;
  slug: string;
  problemTitle: string;
  difficulty: number;
  currentScore: number;
  currentStatus: string;
  peakScore: number | null;
  peakEstHid: number | null;
  peakAt: number | null;
  dropPoints: number | null;
  weightedDrop: number | null;
  /** 'peak_drop' 表示观测到明确历史高分后回撤；'passed_now_zero' 表示官方 passCount 表明曾过题但当前为 0 分/异常状态 */
  reason: 'peak_drop' | 'passed_now_zero';
}

/** 持久化队伍总榜变动记录 */
export interface TotalChangeRecord {
  id: number;
  detectedAt: number;
  teamKey: string;
  teamName: string;
  rank: number;
  prevRank: number | null;
  score: number;
  prevScore: number | null;
  weightedScore: number;
  leaderBonus: number;
  passCount: number;
  submissionCount: number;
  subsDelta: number;
}

/** /api/team/:key/history */
export interface TeamHistoryPayload {
  ok: true;
  teamKey: string;
  pollIntervalSec: number;
  trackedSince: number | null;
  peaks: TeamProblemPeak[];
  totalChanges: TotalChangeRecord[];
  problemChanges: ProblemChangeRecord[];
  totalProblemChanges?: number;
  hasMore?: boolean;
  nextBeforeId?: number | null;
}

/** /api/changes */
export interface ChangesPayload {
  ok: true;
  pollIntervalSec: number;
  trackedSince: number | null;
  totalRecorded: number;
  matchedCount?: number;
  peakTrackedCount: number;
  changes: ProblemChangeRecord[];
  sandbagAlerts: SandbagAlert[];
  hasMore?: boolean;
  nextBeforeId?: number | null;
}
