/**
 * 决赛算子题批次（北京时间，日期含首尾当天）。
 * 上游赛事 startTime / endTime 仍是整段决赛窗口，不在这里改写。
 */
import { toMs } from './format.ts';

export const OPERATOR_BATCHES = [
  { id: 'first', label: '第一批', end: '2026-12-28' },
  { id: 'second', label: '第二批', start: '2027-01-05', end: '2027-03-04' },
] as const;

export function operatorBatchScheduleLabel(): string {
  const [first, second] = OPERATOR_BATCHES;
  return `算子题：${first.label}截至 ${first.end} · ${second.label} ${second.start} 至 ${second.end}`;
}

export type BatchPhase = 'upcoming' | 'batch1' | 'gap' | 'batch2' | 'ended';

export interface BatchScheduleProgress {
  phase: BatchPhase;
  phaseLabel: string;
  milestoneLabel: string;
  milestoneDate: string;
  milestoneRemainDays: number;
  overallPct: number;
  overallRemainDays: number;
  /** 第一批截榜点在总赛程中的位置（0..100） */
  batch1EndPct: number;
  /** 第二批开题点在总赛程中的位置（0..100） */
  batch2StartPct: number;
}

const bjStartOfDay = (ymd: string) => Date.parse(`${ymd}T00:00:00+08:00`);
const bjEndOfDay = (ymd: string) => Date.parse(`${ymd}T23:59:59+08:00`);

/** 结合上游赛程与两批算子时间窗口，计算当前所处阶段、下一节点倒计时和总进度刻度 */
export function batchScheduleProgress(startIso: string, endIso: string, now = Date.now()): BatchScheduleProgress {
  const [first, second] = OPERATOR_BATCHES;
  const start = toMs(startIso) ?? bjStartOfDay('2026-11-02');
  const end = toMs(endIso) ?? bjEndOfDay(second.end);
  const total = Math.max(1, end - start);
  const clampPct = (ms: number) => Math.min(100, Math.max(0, ((ms - start) / total) * 100));

  const batch1EndMs = bjEndOfDay(first.end);
  const batch2StartMs = bjStartOfDay(second.start);
  const batch2EndMs = Math.min(end, bjEndOfDay(second.end));

  const overallPct = clampPct(now);
  const overallRemainDays = Math.max(0, Math.ceil((end - now) / 86_400_000));
  const batch1EndPct = clampPct(batch1EndMs);
  const batch2StartPct = clampPct(batch2StartMs);

  if (now < start) {
    return {
      phase: 'upcoming',
      phaseLabel: '尚未开赛',
      milestoneLabel: '距决赛开赛',
      milestoneDate: startIso.slice(0, 10),
      milestoneRemainDays: Math.max(0, Math.ceil((start - now) / 86_400_000)),
      overallPct: 0,
      overallRemainDays,
      batch1EndPct,
      batch2StartPct,
    };
  }
  if (now <= batch1EndMs) {
    return {
      phase: 'batch1',
      phaseLabel: '第一批冲刺中',
      milestoneLabel: '距第一批截榜',
      milestoneDate: first.end,
      milestoneRemainDays: Math.max(0, Math.ceil((batch1EndMs - now) / 86_400_000)),
      overallPct,
      overallRemainDays,
      batch1EndPct,
      batch2StartPct,
    };
  }
  if (now < batch2StartMs) {
    return {
      phase: 'gap',
      phaseLabel: '批次间歇期',
      milestoneLabel: '距第二批开题',
      milestoneDate: second.start,
      milestoneRemainDays: Math.max(0, Math.ceil((batch2StartMs - now) / 86_400_000)),
      overallPct,
      overallRemainDays,
      batch1EndPct,
      batch2StartPct,
    };
  }
  if (now <= end) {
    return {
      phase: 'batch2',
      phaseLabel: '第二批冲刺中',
      milestoneLabel: '距终榜截榜',
      milestoneDate: second.end,
      milestoneRemainDays: Math.max(0, Math.ceil((batch2EndMs - now) / 86_400_000)),
      overallPct,
      overallRemainDays,
      batch1EndPct,
      batch2StartPct,
    };
  }
  return {
    phase: 'ended',
    phaseLabel: '赛事已结束',
    milestoneLabel: '已于该日截榜',
    milestoneDate: second.end,
    milestoneRemainDays: 0,
    overallPct: 100,
    overallRemainDays: 0,
    batch1EndPct,
    batch2StartPct,
  };
}
