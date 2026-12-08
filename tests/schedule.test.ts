import { describe, expect, test } from 'bun:test';
import { batchScheduleProgress, OPERATOR_BATCHES, operatorBatchScheduleLabel } from '../src/shared/schedule.ts';

describe('operator problem batches', () => {
  test('first batch ends 2026-12-28 and second batch is 2027-01-05 through 2027-03-04', () => {
    expect(OPERATOR_BATCHES).toEqual([
      { id: 'first', label: '第一批', end: '2026-12-28' },
      { id: 'second', label: '第二批', start: '2027-01-05', end: '2027-03-04' },
    ]);
    expect(operatorBatchScheduleLabel()).toBe('算子题：第一批截至 2026-12-28 · 第二批 2027-01-05 至 2027-03-04');
  });

  test('README states the same batch dates', async () => {
    const readme = await Bun.file(new URL('../README.md', import.meta.url)).text();
    expect(readme).toContain('第一批截至 2026-12-28');
    expect(readme).toContain('第二批为 2027-01-05 至 2027-03-04');
  });

  test('batchScheduleProgress tracks batch1, gap, batch2, and ended milestones accurately', () => {
    const start = '2026-11-01T16:00:00.000Z';
    const end = '2027-03-04T15:59:00.000Z';

    const b1 = batchScheduleProgress(start, end, Date.parse('2026-12-08T08:00:00+08:00'));
    expect(b1.phase).toBe('batch1');
    expect(b1.milestoneDate).toBe('2026-12-28');
    expect(b1.milestoneRemainDays).toBe(21);

    const gap = batchScheduleProgress(start, end, Date.parse('2027-01-01T12:00:00+08:00'));
    expect(gap.phase).toBe('gap');
    expect(gap.milestoneDate).toBe('2027-01-05');

    const b2 = batchScheduleProgress(start, end, Date.parse('2027-02-01T12:00:00+08:00'));
    expect(b2.phase).toBe('batch2');
    expect(b2.milestoneDate).toBe('2027-03-04');

    const ended = batchScheduleProgress(start, end, Date.parse('2027-03-05T12:00:00+08:00'));
    expect(ended.phase).toBe('ended');
    expect(ended.overallPct).toBe(100);
  });
});