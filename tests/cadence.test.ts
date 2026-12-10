import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { ChangeLedger, type SqlDriver } from '../src/server/ledger.ts';
import { computeSubmissionCadence, fmtHourRange } from '../src/shared/cadence.ts';
import type { SubmissionTick } from '../src/shared/types.ts';

function memorySqlDriver(): SqlDriver {
  const db = new Database(':memory:');
  return {
    exec: (sql, ...params) => {
      db.query(sql).run(...params);
    },
    query: <T extends Record<string, unknown>>(sql: string, ...params: unknown[]) =>
      db.query(sql).all(...(params as any[])) as T[],
  };
}

describe('submission cadence & judge stability window', () => {
  test('computes 24h circadian profile, quiet/peak windows, and skips negative counter prunes', () => {
    // 构造 48 小时北京时间（UTC+8）10 分钟粒度样本：05-07 时低谷 (~1.2/min)，19-21 时高峰 (~9.0/min)
    const startUtc = Date.parse('2026-12-08T16:00:00.000Z'); // 北京时间 2026-12-09 00:00
    const ticks: SubmissionTick[] = [];
    let subs = 250_000;
    const stepMs = 10 * 60_000;

    for (let i = 0; i <= 48 * 6; i++) {
      const at = startUtc + i * stepMs;
      if (i > 0) {
        const bjHour = new Date(at - stepMs / 2 + 8 * 3_600_000).getUTCHours();
        // 在第 80 个点模拟一次上游作废/回退 -500 次提交
        if (i === 80) {
          subs -= 500;
        } else {
          const rate =
            bjHour >= 5 && bjHour <= 7
              ? 1.2
              : bjHour >= 19 && bjHour <= 21
                ? 9.0
                : bjHour >= 3 && bjHour <= 8
                  ? 2.2
                  : 5.5;
          subs += Math.round(rate * 10);
        }
      }
      ticks.push({ at, totalSubs: subs });
    }

    // 在北京时间 2026-12-10 21:30 评估（最后一个样本时间 + 0）
    const now = startUtc + (45 * 6 + 3) * stepMs; // 北京 2026-12-10 21:30
    const filteredTicks = ticks.filter((t) => t.at <= now);
    const res = computeSubmissionCadence(filteredTicks, now);

    expect(res.hourly).toHaveLength(24);
    expect(res.hourly[6]!.avgRate).toBeCloseTo(1.2, 1);
    expect(res.hourly[6]!.tier).toBe('quiet');
    expect(res.hourly[20]!.avgRate).toBeCloseTo(9.0, 1);
    expect(res.hourly[20]!.tier).toBe('busy');

    expect(res.quietWindow).not.toBeNull();
    expect(fmtHourRange(res.quietWindow!.startHour, res.quietWindow!.endHour)).toBe('05:00–08:00');
    expect(res.quietWindow!.avgRate).toBeCloseTo(1.2, 1);

    expect(res.peakWindow).not.toBeNull();
    expect(fmtHourRange(res.peakWindow!.startHour, res.peakWindow!.endHour)).toBe('19:00–22:00');
    expect(res.peakWindow!.avgRate).toBeCloseTo(9.0, 1);

    expect(res.peakToTroughRatio).toBeGreaterThan(7);
    expect(res.currentTier).toBe('busy');
    expect(res.currentRatePerMin).toBeCloseTo(9.0, 1);
    expect(res.subs1h).toBeGreaterThan(500);
    expect(res.subs24h).toBeGreaterThan(5_000);
    // 21:30 距离 03:00 低谷开始应为 5.5 小时 = 330 分钟
    expect(res.nextQuietHour).toBe(3);
    expect(res.nextQuietInMin).toBe(330);
    expect(res.recent15m.length).toBeGreaterThan(20);
    expect(res.recent1h.length).toBeGreaterThan(24);
  });

  test('splits cross-hour segments proportionally across Beijing hour boundaries', () => {
    // 北京时间 06:50 -> 07:10 共 20 分钟新增 40 次（2.0 次/分）
    const t0 = Date.parse('2026-12-09T22:50:00.000Z'); // BJ 06:50
    const t1 = Date.parse('2026-12-09T23:10:00.000Z'); // BJ 07:10
    const res = computeSubmissionCadence(
      [
        { at: t0, totalSubs: 1000 },
        { at: t1, totalSubs: 1040 },
      ],
      t1,
    );
    expect(res.hourly[6]!.coveredMin).toBe(10);
    expect(res.hourly[7]!.coveredMin).toBe(10);
    expect(res.hourly[6]!.avgRate).toBeCloseTo(2.0, 2);
    expect(res.hourly[7]!.avgRate).toBeCloseTo(2.0, 2);
  });

  test('ChangeLedger seeds historical ticks, throttles 2-min ticks, and computes cadence', () => {
    const ledger = new ChangeLedger(memorySqlDriver(), 150);
    const t0 = Date.parse('2026-12-10T00:00:00.000Z');
    ledger.seedSubmissionTicks([
      { at: t0, cutoffs: {}, fullPassCount: 1, scoredCount: 1, submissionCount: 10000, problems: {} },
      { at: t0 + 10 * 60_000, cutoffs: {}, fullPassCount: 1, scoredCount: 1, submissionCount: 10050, problems: {} },
    ]);

    // 30 秒内节流跳过
    expect(ledger.recordSubmissionTick(10055, t0 + 10 * 60_000 + 30_000)).toBe(false);
    // 满 2 分钟成功入库
    expect(ledger.recordSubmissionTick(10070, t0 + 12 * 60_000)).toBe(true);

    const ticks = ledger.getSubmissionTicks(t0 - 1000);
    expect(ticks).toHaveLength(3);
    const cadence = ledger.getSubmissionCadence([], null, t0 + 12 * 60_000);
    expect(cadence.sampleCount).toBe(3);
    expect(cadence.currentRatePerMin).toBeGreaterThan(5);
  });

  test('computes hourly minRate/maxRate from uniform 15-min buckets instead of noisy 2-min ticks', () => {
    // 北京时间 14:00 -> 15:00，每 2 分钟采样一次，交替 18 次/分 与 2 次/分（真实均值恒为 10 次/分）
    const startUtc = Date.parse('2026-12-10T06:00:00.000Z'); // BJ 14:00
    const ticks: SubmissionTick[] = [{ at: startUtc, totalSubs: 50_000 }];
    let subs = 50_000;
    for (let i = 1; i <= 30; i++) {
      const rate = i % 2 === 1 ? 18 : 2;
      subs += rate * 2;
      ticks.push({ at: startUtc + i * 2 * 60_000, totalSubs: subs });
    }
    const res = computeSubmissionCadence(ticks, startUtc + 60 * 60_000);
    const h14 = res.hourly[14]!;
    expect(h14.avgRate).toBeCloseTo(10, 1);
    // 等长 15 分钟重采样后，极值区间应稳定在均值附近（~8.5..11.5），而非 2 分钟原始极值 2..18
    expect(h14.minRate!).toBeGreaterThan(8);
    expect(h14.maxRate!).toBeLessThan(12);
  });
});
