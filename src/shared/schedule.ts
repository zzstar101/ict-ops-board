/**
 * 决赛算子题批次（北京时间，日期含首尾当天）。
 * 上游赛事 startTime / endTime 仍是整段决赛窗口，不在这里改写。
 */
export const OPERATOR_BATCHES = [
  { id: 'first', label: '第一批', end: '2026-12-28' },
  { id: 'second', label: '第二批', start: '2027-01-05', end: '2027-03-04' },
] as const;

export function operatorBatchScheduleLabel(): string {
  const [first, second] = OPERATOR_BATCHES;
  return `算子题：${first.label}截至 ${first.end} · ${second.label} ${second.start} 至 ${second.end}`;
}
