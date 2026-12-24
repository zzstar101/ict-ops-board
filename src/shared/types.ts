// 全项目共享的数据契约：CANNJudge 上游归一化 → 服务端 / Worker → 前端 / 分析 / MCP。

/** 算子题所属决赛批次 */
export type ProblemBatch = 'first' | 'second';

/** 算子题榜单判分范围：all_50（第一批：公开 5 + 隐藏 45 全部实时判分）vs visible_only（第二批：仅已公开测试点实时判分） */
export type ScoringScope = 'all_50' | 'visible_only';

/** 公开测试点元数据（隐藏测试点在服务端即剔除，仅保留公开用例） */
export interface VisibleTestcase {
  id: string;
  /** 公开用例序号（第一批 1..5，第二批逐步公开 1..50） */
  index: number;
  /** CANNJudge 用例 ID */
  caseId: number | null;
  /** 全场最优耗时（μs） */
  tbest: number | null;
}

/** 单题单行公开用例聚合摘要（多用例延迟加载模式下的轻量统计 + 紧凑热力条） */
export interface RowCaseSummary {
  /** 公开用例折算均分（0..100） */
  visibleEffPct: number | null;
  /** 反推隐藏用例均分 est_hid（仅 all_50 判分模式有效） */
  estHid: number | null;
  /** 综合得分 − 公开均分 */
  hiddenDelta: number | null;
  /** 公开用例平均耗时倍率（time / tbest） */
  avgRatio: number | null;
  /** 公开用例有效通过数 */
  passCount: number;
  /** 公开用例近最优数（ratio <= 1.05） */
  nearBestCount: number;
  /** 最慢公开用例的 1-based 序号 */
  worstCaseIndex: number | null;
  /** 最慢公开用例倍率 */
  worstRatio: number | null;
  /** 按每 10 用例分批的均分（用于对比老用例 vs 新放 10 用例） */
  batchEffs?: (number | null)[];
  /** 紧凑逐用例热力串：0=未过, 1=≤1.05×, 2=≤1.3×, 3=≤2.0×, 4=>2.0× */
  heat?: string;
}

/** 单题公开用例最优耗时持有者条目 */
export interface CaseLeaderHolderMeta {
  teamKey: string;
  name: string;
  rank: number;
  time: number;
  ratio: number | null;
}

/** 单题单个公开用例的最优耗时溯源与离群指标 */
export interface VisibleCaseLeaderMeta {
  index: number;
  id: string;
  caseId: number | null;
  tbest: number | null;
  fastestTime: number | null;
  /** 除最优持有者外的次快有效耗时（μs） */
  secondFastestTime?: number | null;
  /** 次快 / 最快倍率（≥3.0 表示存在显著离群 tbest） */
  outlierRatio?: number | null;
  holders: CaseLeaderHolderMeta[];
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
  /** 所属决赛批次（first / second） */
  batch?: ProblemBatch;
  /** 判分口径：all_50（第一批全 50 点实时判分）或 visible_only（第二批仅已公开点实时判分） */
  scoringScope?: ScoringScope;
  cannVersion: string;
  totalTestcases: number;
  visibleTestcases: VisibleTestcase[];
  /** 多用例延迟加载模式下预计算的各公开用例 tbest 持有者与离群信息 */
  caseLeaders?: VisibleCaseLeaderMeta[];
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
  /** 今日（北京时间 00:00 起）累计提交次数（由服务端账本按日基线推算） */
  todaySubs?: number | null;
  /** 跨题最新有效提交时间 */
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
  /** 公开用例耗时（与 meta.visibleTestcases 下标一一对应；在 casesDeferred 模式下主快照置空，按需从 /api/board/:slug 拉取） */
  testcases: TestcaseMetric[];
  /** 预计算的多用例聚合摘要与紧凑热力条（多用例模式下附带，免去主快照携带 50 格明细） */
  summary?: RowCaseSummary;
}

export interface ProblemBoard {
  meta: ProblemMeta;
  rows: ProblemRow[];
  /** 上游声明的总条数 */
  reportedTotal: number;
  /** 是否有分页截断 */
  truncated: boolean;
  /** true 表示主快照已裁剪大数组 testcases，完整逐用例耗时需按需请求 /api/board/:slug */
  casesDeferred?: boolean;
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

export type PersistedEventKind = 'submit' | 'crown' | 'tbest' | 'release';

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
  | 'revoked'
  | 'sandbag'
  | 'probe'
  | 'restore'
  | 'hidden_gain'
  | 'visible_spike'
  | 'case_drop'
  | 'case_adapt'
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
  /** 该峰值记录对应的公开测试点数量（防止第二批分批放点时跨代误报藏分） */
  peakVisibleCount?: number;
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
  /** 队伍名称（用于已离榜队伍的只读历史视图展示） */
  teamName?: string | null;
  /** 若该队命中撤分 / 离榜观测记录，附带摘要 */
  penalty?: PenaltyTeamRecord | null;
  pollIntervalSec: number;
  trackedSince: number | null;
  /** 该队今日（北京时间 00:00 起）已消耗提交次数 */
  todaySubs?: number | null;
  /** 当前赛段队伍日提交参考上限（第一批 3×50=150，第二批团队共享 100） */
  dailyTeamQuota?: number | null;
  peaks: TeamProblemPeak[];
  totalChanges: TotalChangeRecord[];
  problemChanges: ProblemChangeRecord[];
  totalProblemChanges?: number;
  hasMore?: boolean;
  nextBeforeId?: number | null;
}

/** 撤分 / 离榜观测触发依据（严格基于公开榜单客观差分，不代表官方违规认定） */
export type PenaltyTrigger =
  | 'team_vanished'
  | 'subs_rollback'
  | 'problem_removed'
  | 'time_rollback'
  | 'peak_archive';

/** 变动前单题成绩快照 */
export interface PenaltyProblemSnapshot {
  title: string;
  difficulty: number;
  score: number;
  rank: number | null;
}

/** 单支队伍的撤分 / 离榜观察聚合记录 */
export interface PenaltyTeamRecord {
  teamKey: string;
  teamName: string;
  displayId: number | null;
  firstDetectedAt: number;
  lastDetectedAt: number;
  triggers: PenaltyTrigger[];
  /** 变动前总榜状态（上线前已离榜的存量回溯可能为 null） */
  beforeRank: number | null;
  beforeScore: number | null;
  beforeWeightedScore: number | null;
  beforePassCount: number | null;
  beforeSubs: number | null;
  /** 历史观测到的最高官方总分（含榜首奖励）与最高名次 */
  peakTotalScore: number | null;
  peakRank: number | null;
  /** 按单题历史峰值汇总的最高基础加权分（不含榜首奖励） */
  peakWeightedScore: number | null;
  peakAt: number | null;
  /** 最近一次变动发生后的即时状态 */
  afterRank: number | null;
  afterScore: number | null;
  afterPassCount: number | null;
  afterSubs: number | null;
  /** 累计观测到的提交数净回退量 */
  subsDropped: number;
  /** 涉及算子题 slug 列表 */
  affectedSlugs: string[];
  /** 变动前或历史峰值的逐题成绩对照 */
  beforeProblems: Record<string, PenaltyProblemSnapshot>;
  note: string;
  /** 基于当前实时快照计算的最新在榜状态 */
  currentlyOnBoard: boolean;
  currentRank: number | null;
  currentScore: number | null;
  currentPassCount: number | null;
  currentSubs: number | null;
  eventCount: number;
}

/** 单次撤分 / 离榜事件流水 */
export interface PenaltyEventRecord {
  id: number;
  detectedAt: number;
  teamKey: string;
  teamName: string;
  trigger: PenaltyTrigger;
  beforeScore: number | null;
  afterScore: number | null;
  beforeRank: number | null;
  afterRank: number | null;
  subsDropped: number;
  affectedSlugs: string[];
  note: string;
}

/** /api/penalties 响应负载 */
export interface PenaltiesPayload {
  ok: true;
  pollIntervalSec: number;
  trackedSince: number | null;
  totalTeams: number;
  vanishedCount: number;
  rollbackCount: number;
  summary: {
    medianPeakScore: number | null;
    maxPeakScore: number | null;
    medianBeforeScore: number | null;
    totalSubsDropped: number;
  };
  teams: PenaltyTeamRecord[];
  recentEvents: PenaltyEventRecord[];
}

/** 批次终榜归档元数据（用于 12-28 第一批封榜永久冻结） */
export interface BatchArchiveMeta {
  batchId: 'batch1';
  label: string;
  archivedAt: number;
  snapshotGeneratedAt: string;
  teamCount: number;
  problemCount: number;
  topTeamName: string | null;
  topScore: number | null;
  cutoffs: Record<string, number | null>;
}

export interface BatchArchiveTeam {
  rank: number;
  teamKey: string;
  displayId: number | null;
  name: string;
  score: number;
  weightedScore: number;
  leaderBonus: number;
  leaderCount: number;
  passCount: number;
  submissionCount: number;
  problems: Record<string, { rank: number; score: number; isLeader?: boolean }>;
}

export interface BatchArchivePayload {
  ok: true;
  meta: BatchArchiveMeta;
  problems: { slug: string; title: string; difficulty: number; leaderName: string | null; leaderScore: number | null }[];
  rows: BatchArchiveTeam[];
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
