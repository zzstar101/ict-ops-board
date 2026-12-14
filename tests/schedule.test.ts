import { describe, expect, test } from 'bun:test';
import {
  BATCH2_TESTCASE_RELEASES,
  COMPLIANCE_REDLINES,
  OPERATOR_BATCHES,
  batchScheduleProgress,
  dailyTeamQuotaForTime,
  fmtRemainDuration,
  inferProblemBatch,
  inferScoringScope,
  operatorBatchScheduleLabel,
} from '../src/shared/schedule.ts';

describe('operator problem batches & official schedule rules', () => {
  test('encodes exact batch windows (batch2 ends 2027-03-04 18:00), 5 release waves, and 13 compliance redlines', () => {
    expect(OPERATOR_BATCHES[0]).toMatchObject({
      id: 'first',
      label: '第一批',
      start: '2026-11-02',
      end: '2026-12-28',
      endTime: '23:59',
    });
    expect(OPERATOR_BATCHES[1]).toMatchObject({
      id: 'second',
      label: '第二批',
      start: '2027-01-05',
      end: '2027-03-04',
      endTime: '18:00',
    });
    expect(operatorBatchScheduleLabel()).toBe(
      '算子题：第一批截至 2026-12-28 · 第二批 2027-01-05 至 2027-03-04 18:00',
    );
    expect(BATCH2_TESTCASE_RELEASES.map((w) => [w.dateLabel, w.cumulative])).toEqual([
      ['2027-01-05 00:00', 10],
      ['2027-01-15 09:00', 20],
      ['2027-01-27 09:00', 30],
      ['2027-02-22 09:00', 40],
      ['2027-03-04 17:30', 50],
    ]);
    expect(BATCH2_TESTCASE_RELEASES[4]!.isFinalRush).toBe(true);
    expect(COMPLIANCE_REDLINES).toHaveLength(13);
  });

  test('README states the updated batch dates and rules', async () => {
    const readme = await Bun.file(new URL('../README.md', import.meta.url)).text();
    expect(readme).toContain('第一批截至 2026-12-28');
    expect(readme).toContain('第二批为 2027-01-05 至 2027-03-04 18:00');
  });

  test('batchScheduleProgress tracks batch1, gap, batch2 waves, final 30-min rush, and 18:00 cutoff accurately', () => {
    const start = '2026-11-01T16:00:00.000Z';
    // Even if upstream still reports 23:59 (15:59Z), official cutoff is 18:00 Beijing time (10:00Z)!
    const staleUpstreamEnd = '2027-03-04T15:59:00.000Z';

    const b1 = batchScheduleProgress(start, staleUpstreamEnd, Date.parse('2026-12-08T08:00:00+08:00'));
    expect(b1.phase).toBe('batch1');
    expect(b1.milestoneDate).toBe('2026-12-28');
    expect(b1.milestoneRemainDays).toBe(21);
    expect(b1.dailyTeamQuota).toBe(150);
    expect(b1.isFinal30MinWindow).toBe(false);

    const b1LastDay = batchScheduleProgress(start, staleUpstreamEnd, Date.parse('2026-12-28T12:00:00+08:00'));
    expect(b1LastDay.milestoneRemainLabel).toBe('12 小时');

    const gap = batchScheduleProgress(start, staleUpstreamEnd, Date.parse('2027-01-01T12:00:00+08:00'));
    expect(gap.phase).toBe('gap');
    expect(gap.milestoneDate).toBe('2027-01-05');

    // Wave 3 active (after Jan 27 09:00, before Feb 22 09:00)
    const b2 = batchScheduleProgress(start, staleUpstreamEnd, Date.parse('2027-02-01T12:00:00+08:00'));
    expect(b2.phase).toBe('batch2');
    expect(b2.milestoneDate).toBe('2027-03-04 18:00');
    expect(b2.dailyTeamQuota).toBe(100);
    expect(b2.currentBatch2Wave?.cumulative).toBe(30);
    expect(b2.nextBatch2Wave?.cumulative).toBe(40);
    expect(b2.isFinal30MinWindow).toBe(false);

    // Final 30-min window: 2027-03-04 17:45 +08:00
    const rush = batchScheduleProgress(start, staleUpstreamEnd, Date.parse('2027-03-04T17:45:00+08:00'));
    expect(rush.phase).toBe('batch2');
    expect(rush.isFinal30MinWindow).toBe(true);
    expect(rush.currentBatch2Wave?.cumulative).toBe(50);
    expect(rush.nextBatch2Wave).toBeNull();
    expect(rush.milestoneRemainLabel).toBe('15 分钟');

    // Past 18:00 on 2027-03-04 must already be ended even though upstream end was 23:59
    const ended = batchScheduleProgress(start, staleUpstreamEnd, Date.parse('2027-03-04T18:05:00+08:00'));
    expect(ended.phase).toBe('ended');
    expect(ended.overallPct).toBe(100);
  });

  test('infers problem batch, scoring scope, daily quota, and duration labels', () => {
    expect(inferProblemBatch('concatd', 5)).toBe('first');
    expect(inferScoringScope('first', 5, 50)).toBe('all_50');
    expect(inferProblemBatch('newbatch2op', 10)).toBe('second');
    expect(inferScoringScope('second', 10, 50)).toBe('visible_only');
    expect(inferScoringScope('second', 50, 50)).toBe('visible_only');

    expect(dailyTeamQuotaForTime(Date.parse('2026-12-14T18:00:00+08:00')).sharedTeamCap).toBe(false);
    expect(dailyTeamQuotaForTime(Date.parse('2027-01-05T00:00:00+08:00'))).toMatchObject({
      quota: 100,
      sharedTeamCap: true,
    });
    expect(fmtRemainDuration(35 * 60_000)).toBe('35 分钟');
    expect(fmtRemainDuration(26.5 * 3_600_000)).toBe('26 小时 30 分');
    expect(fmtRemainDuration(5 * 86_400_000)).toBe('5 天');
  });
});
