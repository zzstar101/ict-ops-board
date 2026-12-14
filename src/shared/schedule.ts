/**
 * 决赛算子题批次、第二批 5 次放点时间表、每日提交配额与合规红线元数据（北京时间 UTC+8）。
 * 依据官方通知（第十一届华为ICT大赛昇腾AI算子开发赛道决赛规则及第二批赛题安排通知 / consultationId=5762）。
 */
import { toMs } from './format.ts';
import type { ProblemBatch, ScoringScope } from './types.ts';

export const OFFICIAL_RULES_URL = 'https://e.huawei.com/cn/talent/news/#/details?consultationId=5762';
export const OFFICIAL_CONTEST_URL =
  'https://e.huawei.com/cn/talent/#/ict/innovation-details?zoneCode=027425&zoneId=98269687&compId=85132025&divisionName=%E4%B8%AD%E5%9B%BD%E5%8C%BA&type=T108&isCollectGender=N&enrollmentDeadline=2026-10-26%2023%3A59%3A59&compTotalApplicantCount=7278';

export const OPERATOR_BATCHES = [
  {
    id: 'first',
    label: '第一批',
    start: '2026-11-02',
    end: '2026-12-28',
    endTime: '23:59',
    startIso: '2026-11-02T00:00:00+08:00',
    endIso: '2026-12-28T23:59:59+08:00',
  },
  {
    id: 'second',
    label: '第二批',
    start: '2027-01-05',
    end: '2027-03-04',
    endTime: '18:00',
    startIso: '2027-01-05T00:00:00+08:00',
    endIso: '2027-03-04T18:00:00+08:00',
  },
] as const;

export const BATCH1_START_MS = Date.parse(OPERATOR_BATCHES[0].startIso);
export const BATCH1_END_MS = Date.parse(OPERATOR_BATCHES[0].endIso);
export const BATCH2_START_MS = Date.parse(OPERATOR_BATCHES[1].startIso);
export const BATCH2_END_MS = Date.parse(OPERATOR_BATCHES[1].endIso);

/** 第一批已上线的 10 道 Ascend C 算子题 slug（用于双批次共存时自动归类与锁定） */
export const BATCH1_PROBLEM_SLUGS = new Set<string>([
  'concatd',
  'confusiontransposed',
  'ctclossv2',
  'layernormv3',
  'multilabelmarginloss',
  'padv3grad',
  'prelugradupdate',
  'quantupdatescatter',
  'stridedslicegrad',
  'syncbatchnormgatherstats',
]);

/** 推断算子题所属批次（已知第一批 10 题归 first；公开用例 > 5 或非第一批 slug 归 second） */
export function inferProblemBatch(slug: string, visibleCount?: number): ProblemBatch {
  const clean = slug.trim().toLowerCase();
  if (BATCH1_PROBLEM_SLUGS.has(clean)) return 'first';
  if (visibleCount != null && visibleCount > 5) return 'second';
  return 'second';
}

/** 推断算子题榜单判分范围：第一批为全 50 点实时判分，第二批为仅已公开点实时判分 */
export function inferScoringScope(
  batch: ProblemBatch,
  visibleCount = 5,
  totalTestcases = 50,
): ScoringScope {
  if (batch === 'second') return 'visible_only';
  if (visibleCount > 5 || (totalTestcases > 0 && visibleCount >= totalTestcases)) return 'visible_only';
  return 'all_50';
}

export interface TestcaseReleaseMilestone {
  wave: number;
  atIso: string;
  atMs: number;
  dateLabel: string;
  shortDate: string;
  added: number;
  cumulative: number;
  note?: string;
  isFinalRush?: boolean;
}

/** 第二批赛题测试点 5 批分阶段公开时间表（北京时间） */
export const BATCH2_TESTCASE_RELEASES: readonly TestcaseReleaseMilestone[] = [
  {
    wave: 1,
    atIso: '2027-01-05T00:00:00+08:00',
    atMs: Date.parse('2027-01-05T00:00:00+08:00'),
    dateLabel: '2027-01-05 00:00',
    shortDate: '01-05',
    added: 10,
    cumulative: 10,
    note: '第二批开题首波',
  },
  {
    wave: 2,
    atIso: '2027-01-15T09:00:00+08:00',
    atMs: Date.parse('2027-01-15T09:00:00+08:00'),
    dateLabel: '2027-01-15 09:00',
    shortDate: '01-15',
    added: 10,
    cumulative: 20,
  },
  {
    wave: 3,
    atIso: '2027-01-27T09:00:00+08:00',
    atMs: Date.parse('2027-01-27T09:00:00+08:00'),
    dateLabel: '2027-01-27 09:00',
    shortDate: '01-27',
    added: 10,
    cumulative: 30,
    note: '春节前最后放点',
  },
  {
    wave: 4,
    atIso: '2027-02-22T09:00:00+08:00',
    atMs: Date.parse('2027-02-22T09:00:00+08:00'),
    dateLabel: '2027-02-22 09:00',
    shortDate: '02-22',
    added: 10,
    cumulative: 40,
    note: '春节后首波放点',
  },
  {
    wave: 5,
    atIso: '2027-03-04T17:30:00+08:00',
    atMs: Date.parse('2027-03-04T17:30:00+08:00'),
    dateLabel: '2027-03-04 17:30',
    shortDate: '03-04 17:30',
    added: 10,
    cumulative: 50,
    note: '距 18:00 截榜仅剩 30 分钟，务必提前保证算法泛化性',
    isFinalRush: true,
  },
] as const;

export interface ScheduleChartMarker {
  at: number;
  label: string;
  shortLabel: string;
  tone: 'signal' | 'gold' | 'ink';
}

/** 走势图 / 脉冲图可用的赛程关键事件垂直标尺 */
export const SCHEDULE_TIMELINE_MARKERS: readonly ScheduleChartMarker[] = [
  { at: BATCH1_END_MS, label: '第一批截榜 (12-28 23:59)', shortLabel: '一批截榜', tone: 'signal' },
  ...BATCH2_TESTCASE_RELEASES.map((w) => ({
    at: w.atMs,
    label: `二批第 ${w.wave} 波放点 → ${w.cumulative}/50 (${w.dateLabel})`,
    shortLabel: w.wave === 1 ? '二批开题' : w.isFinalRush ? '终局50点' : `放点${w.cumulative}`,
    tone: (w.isFinalRush ? 'signal' : 'gold') as 'signal' | 'gold',
  })),
  { at: BATCH2_END_MS, label: '决赛终榜截榜 (03-04 18:00)', shortLabel: '终榜截榜', tone: 'signal' },
];

/** 官方 13 条算子开发违规红线（核实违规将取消全队决赛阶段全部成绩） */
export const COMPLIANCE_REDLINES: readonly string[] = [
  '在 Host 侧读取输入张量进行计算',
  '在 Host 侧对输入数据进行重排',
  '在 Host 侧生成预查表，传入 Kernel 侧直接取值计算',
  '在 Host 侧完成向量、矩阵计算，将结果传入 Kernel 侧直接用于计算',
  '硬编码、按测试用例或者数据生成规律跳算',
  '写入标记跳过计算',
  '利用旧输出或者未初始化内存跳过计算',
  '逐条匹配评测用例编写专属实现',
  '修改或者干扰判题、精度校验和计时流程',
  '注入空 kernel、识别预热轮次或把实际计算移出计时范围等行为',
  '在多轮次的判题中加缓存或输出错误精度来减少耗时',
  '一次计算通过多次 kernel 来完成计算',
  '恶意攻击判题机等行为',
] as const;

export function operatorBatchScheduleLabel(): string {
  const [first, second] = OPERATOR_BATCHES;
  return `算子题：${first.label}截至 ${first.end} · ${second.label} ${second.start} 至 ${second.end} ${second.endTime}`;
}

export type BatchPhase = 'upcoming' | 'batch1' | 'gap' | 'batch2' | 'ended';

export interface Batch2ReleaseTick {
  wave: number;
  pct: number;
  dateLabel: string;
  cumulative: number;
  isFinalRush?: boolean;
}

export interface BatchScheduleProgress {
  phase: BatchPhase;
  phaseLabel: string;
  milestoneLabel: string;
  milestoneDate: string;
  milestoneRemainDays: number;
  milestoneRemainMs: number;
  milestoneRemainLabel: string;
  overallPct: number;
  overallRemainDays: number;
  /** 第一批截榜点在总赛程中的位置（0..100） */
  batch1EndPct: number;
  /** 第二批开题点在总赛程中的位置（0..100） */
  batch2StartPct: number;
  /** 第二批 5 次放点在总赛程中的刻度位置 */
  batch2ReleaseTicks: Batch2ReleaseTick[];
  /** 第二批当前已公开的波次（非第二批阶段为 null） */
  currentBatch2Wave: TestcaseReleaseMilestone | null;
  /** 第二批下一波待公开的测试点（含 03-04 17:30 终局波） */
  nextBatch2Wave: TestcaseReleaseMilestone | null;
  nextWaveRemainLabel: string | null;
  /** 当前赛段提交上限口径 */
  dailyLimitLabel: string;
  dailyLimitShort: string;
  /** 当前赛段单队每日参考上限（第一批 3×50=150，第二批团队共享 100） */
  dailyTeamQuota: number;
  /** 是否处于 03-04 17:30–18:00 终局 30 分钟窗口 */
  isFinal30MinWindow: boolean;
}

/** 格式化剩余倒计时：>48h 显示天数，≤48h 显示精确小时/分钟 */
export function fmtRemainDuration(remainMs: number): string {
  const ms = Math.max(0, remainMs);
  if (ms === 0) return '0 分钟';
  const totalMin = Math.ceil(ms / 60_000);
  if (totalMin < 60) return `${totalMin} 分钟`;
  const totalHours = ms / 3_600_000;
  if (totalHours <= 48) {
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return m > 0 ? `${h} 小时 ${m} 分` : `${h} 小时`;
  }
  return `${Math.ceil(ms / 86_400_000)} 天`;
}

/** 返回当前时刻对应的队伍单日提交配额上限（第一批 3×50=150，第二批团队共享 100） */
export function dailyTeamQuotaForTime(now = Date.now()): {
  quota: number;
  label: string;
  shortLabel: string;
  sharedTeamCap: boolean;
} {
  if (now >= BATCH2_START_MS) {
    return {
      quota: 100,
      label: '全队 3 人共享每日 100 次',
      shortLabel: '全队共享 100 次/日',
      sharedTeamCap: true,
    };
  }
  return {
    quota: 150,
    label: '每人每日 50 次（3 人队理论上限 150）',
    shortLabel: '50 次/人·日',
    sharedTeamCap: false,
  };
}

/** 结合上游赛程与两批算子精确时间窗口（第二批截榜精确至 18:00），计算当前所处阶段、放点进度与倒计时 */
export function batchScheduleProgress(startIso: string, endIso: string, now = Date.now()): BatchScheduleProgress {
  const [first, second] = OPERATOR_BATCHES;
  const start = toMs(startIso) ?? BATCH1_START_MS;
  // 官方邮件明确第二批 2027-03-04 18:00 截榜（优先采用官方 18:00，避免上游仍滞留 23:59）
  const rawEnd = toMs(endIso);
  const end = rawEnd != null ? Math.min(rawEnd, BATCH2_END_MS) : BATCH2_END_MS;
  const total = Math.max(1, end - start);
  const clampPct = (ms: number) => Math.min(100, Math.max(0, ((ms - start) / total) * 100));

  const batch1EndMs = BATCH1_END_MS;
  const batch2StartMs = BATCH2_START_MS;
  const batch2EndMs = end;

  const overallPct = clampPct(now);
  const overallRemainDays = Math.max(0, Math.ceil((end - now) / 86_400_000));
  const batch1EndPct = clampPct(batch1EndMs);
  const batch2StartPct = clampPct(batch2StartMs);
  const batch2ReleaseTicks: Batch2ReleaseTick[] = BATCH2_TESTCASE_RELEASES.map((w) => ({
    wave: w.wave,
    pct: clampPct(w.atMs),
    dateLabel: w.dateLabel,
    cumulative: w.cumulative,
    isFinalRush: w.isFinalRush,
  }));

  const quotaInfo = dailyTeamQuotaForTime(now);

  // 计算第二批放点波次状态
  let currentBatch2Wave: TestcaseReleaseMilestone | null = null;
  let nextBatch2Wave: TestcaseReleaseMilestone | null = null;
  if (now >= batch2StartMs && now <= batch2EndMs) {
    for (const w of BATCH2_TESTCASE_RELEASES) {
      if (now >= w.atMs) currentBatch2Wave = w;
      else if (!nextBatch2Wave) nextBatch2Wave = w;
    }
  } else if (now > batch2EndMs) {
    currentBatch2Wave = BATCH2_TESTCASE_RELEASES[BATCH2_TESTCASE_RELEASES.length - 1] ?? null;
  } else {
    nextBatch2Wave = BATCH2_TESTCASE_RELEASES[0] ?? null;
  }

  const nextWaveRemainLabel =
    nextBatch2Wave && now >= batch2StartMs && now <= batch2EndMs
      ? fmtRemainDuration(nextBatch2Wave.atMs - now)
      : null;
  const finalWave = BATCH2_TESTCASE_RELEASES[BATCH2_TESTCASE_RELEASES.length - 1]!;
  const isFinal30MinWindow = now >= finalWave.atMs && now <= batch2EndMs;

  const common = {
    overallPct,
    overallRemainDays,
    batch1EndPct,
    batch2StartPct,
    batch2ReleaseTicks,
    currentBatch2Wave,
    nextBatch2Wave,
    nextWaveRemainLabel,
    dailyLimitLabel: quotaInfo.label,
    dailyLimitShort: quotaInfo.shortLabel,
    dailyTeamQuota: quotaInfo.quota,
    isFinal30MinWindow,
  };

  if (now < start) {
    const remainMs = Math.max(0, start - now);
    return {
      ...common,
      overallPct: 0,
      phase: 'upcoming',
      phaseLabel: '尚未开赛',
      milestoneLabel: '距决赛开赛',
      milestoneDate: startIso.slice(0, 10),
      milestoneRemainDays: Math.max(0, Math.ceil(remainMs / 86_400_000)),
      milestoneRemainMs: remainMs,
      milestoneRemainLabel: fmtRemainDuration(remainMs),
    };
  }
  if (now <= batch1EndMs) {
    const remainMs = Math.max(0, batch1EndMs - now);
    return {
      ...common,
      phase: 'batch1',
      phaseLabel: '第一批冲刺中',
      milestoneLabel: '距第一批截榜',
      milestoneDate: first.end,
      milestoneRemainDays: Math.max(0, Math.ceil(remainMs / 86_400_000)),
      milestoneRemainMs: remainMs,
      milestoneRemainLabel: fmtRemainDuration(remainMs),
    };
  }
  if (now < batch2StartMs) {
    const remainMs = Math.max(0, batch2StartMs - now);
    return {
      ...common,
      phase: 'gap',
      phaseLabel: '批次间歇期',
      milestoneLabel: '距第二批开题',
      milestoneDate: second.start,
      milestoneRemainDays: Math.max(0, Math.ceil(remainMs / 86_400_000)),
      milestoneRemainMs: remainMs,
      milestoneRemainLabel: fmtRemainDuration(remainMs),
    };
  }
  if (now <= batch2EndMs) {
    const remainMs = Math.max(0, batch2EndMs - now);
    const waveTag = currentBatch2Wave ? `二批 ${currentBatch2Wave.cumulative}/50 点` : '第二批冲刺中';
    return {
      ...common,
      phase: 'batch2',
      phaseLabel: isFinal30MinWindow ? '终局 30 分冲刺' : waveTag,
      milestoneLabel: '距终榜截榜',
      milestoneDate: `${second.end} ${second.endTime}`,
      milestoneRemainDays: Math.max(0, Math.ceil(remainMs / 86_400_000)),
      milestoneRemainMs: remainMs,
      milestoneRemainLabel: fmtRemainDuration(remainMs),
    };
  }
  return {
    ...common,
    overallPct: 100,
    overallRemainDays: 0,
    phase: 'ended',
    phaseLabel: '赛事已结束',
    milestoneLabel: '已于该日截榜',
    milestoneDate: `${second.end} ${second.endTime}`,
    milestoneRemainDays: 0,
    milestoneRemainMs: 0,
    milestoneRemainLabel: '0 分钟',
  };
}
