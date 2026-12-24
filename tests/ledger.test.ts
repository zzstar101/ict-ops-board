import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { ChangeLedger, type SqlDriver } from '../src/server/ledger.ts';
import { compactSnapshotForWire, enrichTotalWithProblems, rankProblemRows, rankTotalRows } from '../src/server/upstream.ts';
import type { ProblemRow, Snapshot, TotalRow } from '../src/shared/types.ts';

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

function makeSnap(opts: {
  alphaScore: number;
  alphaStatus?: string;
  alphaAt: string;
  alphaSubs: number;
  alphaCaseRatio?: number;
  betaScore?: number;
  betaAt?: string;
  betaSubs?: number;
}): Snapshot {
  const ratio = opts.alphaCaseRatio ?? 1.05;
  const alphaPass = (opts.alphaStatus ?? 'Pass') === 'Pass' && opts.alphaScore > 0;
  const rows: ProblemRow[] = rankProblemRows([
    {
      rank: 0,
      teamKey: 'alpha',
      displayId: 1,
      name: 'Alpha',
      submitter: 'devA',
      score: opts.alphaScore,
      status: opts.alphaStatus,
      submittedAt: opts.alphaAt,
      testcases: alphaPass
        ? Array.from({ length: 5 }, () => ({ time: Math.round(3.5 * ratio * 1000) / 1000, ratio }))
        : Array.from({ length: 5 }, () => ({ status: opts.alphaStatus ?? 'Wrong Answer', time: null, ratio: null })),
    },
    {
      rank: 0,
      teamKey: 'beta',
      displayId: 2,
      name: 'Beta',
      submitter: 'devB',
      score: opts.betaScore ?? 80,
      submittedAt: opts.betaAt ?? '2026-12-08T01:00:00.000Z',
      testcases: Array.from({ length: 5 }, () => ({ time: 3.85, ratio: 1.1 })),
    },
  ]);

  const pb = {
    meta: {
      id: 'p1',
      slug: 'stridedslicegrad',
      title: 'StridedSliceGrad',
      difficulty: 3,
      cannVersion: '9.1.0',
      totalTestcases: 50,
      visibleTestcases: Array.from({ length: 5 }, (_, i) => ({ id: `tc${i + 1}`, index: i + 1, caseId: i + 1, tbest: 3.5 })),
      attemptCount: 100,
      passCount: 80,
      wrongCount: 10,
      failCount: 2,
      submissionCount: 500,
      sourceUrl: 'https://cannjudge.cn/public/ictcompetition/stridedslicegrad',
    },
    rows,
    reportedTotal: rows.length,
    truncated: false,
    error: null,
    stale: false,
    fetchedAt: Date.parse(opts.alphaAt),
  };

  const alphaRank1 = rows.find((r) => r.teamKey === 'alpha')?.rank === 1 && opts.alphaScore > 0;
  const betaRank1 = rows.find((r) => r.teamKey === 'beta')?.rank === 1;
  const rawTotal: TotalRow[] = rankTotalRows([
    {
      rank: 0,
      teamKey: 'alpha',
      teamId: 'alpha',
      teamObjectId: 'alpha',
      displayId: 1,
      name: 'Alpha',
      score: Math.round((opts.alphaScore * 3 + (alphaRank1 ? 30 : 0)) * 100) / 100,
      weightedScore: 0,
      leaderBonus: 0,
      leaderCount: 0,
      passCount: 1, // CANNJudge keeps passCount=1 once passed, even if latest submission is RE!
      attemptCount: 1,
      submissionCount: opts.alphaSubs,
      latestSubmitAt: null,
      problems: {},
    },
    {
      rank: 0,
      teamKey: 'beta',
      teamId: 'beta',
      teamObjectId: 'beta',
      displayId: 2,
      name: 'Beta',
      score: Math.round(((opts.betaScore ?? 80) * 3 + (betaRank1 ? 30 : 0)) * 100) / 100,
      weightedScore: 0,
      leaderBonus: 0,
      leaderCount: 0,
      passCount: 1,
      attemptCount: 1,
      submissionCount: opts.betaSubs ?? 10,
      latestSubmitAt: null,
      problems: {},
    },
  ]);

  return {
    contest: {
      id: 'cid',
      slug: 'ictcompetition',
      title: 'ICT Test',
      desc: '',
      startTime: '2026-11-01T16:00:00.000Z',
      endTime: '2027-03-04T15:59:00.000Z',
      organizationMode: 'huawei_team',
      scoringRule: 'difficulty_weighted',
      dailyLimit: 50,
      visibleTestcaseCount: 5,
      participantCount: 100,
      submissionCount: 1000,
      problemCount: 1,
      sourceUrl: 'https://cannjudge.cn/public/ictcompetition',
    },
    generatedAt: opts.alphaAt,
    total: {
      rows: enrichTotalWithProblems(rawTotal, [pb]),
      reportedTotal: 2,
      error: null,
      stale: false,
      fetchedAt: Date.parse(opts.alphaAt),
    },
    problems: [pb],
  };
}

describe('ChangeLedger tactical tracking (sandbag, probe, restore, peaks)', () => {
  test('tracks sandbagging pullback, RE->TLE probe switching, restore, and skips passive tbest decay', () => {
    const ledger = new ChangeLedger(memorySqlDriver(), 150);

    // t0: Alpha at 88.50 (peak)
    const s0 = makeSnap({ alphaScore: 88.5, alphaAt: '2026-12-08T01:00:00.000Z', alphaSubs: 20 });
    ledger.syncPeaks(s0, 1000);

    // t1: Alpha intentionally submits a lower Pass score (45.0) to sandbag -> signal = 'sandbag' & flagged in sandbagAlerts
    const s1 = makeSnap({
      alphaScore: 45.0,
      alphaStatus: 'Pass',
      alphaAt: '2026-12-08T01:02:30.000Z',
      alphaSubs: 22,
    });
    const r1 = ledger.recordDiff(s0, s1, 2000);
    expect(r1.problemChanges).toBe(2); // Alpha sandbag + Beta won crown!

    const alphaHist1 = ledger.getTeamHistory('alpha');
    expect(alphaHist1.problemChanges[0]!.signal).toBe('sandbag');
    expect(alphaHist1.problemChanges[0]!.subsDelta).toBe(2);
    expect(alphaHist1.peaks[0]!.peakScore).toBe(88.5);

    // Sandbag radar MUST expose Alpha's Pass peak drop (88.5 -> 45.0)!
    const changes1 = ledger.getRecentChanges(s1);
    expect(changes1.sandbagAlerts.some((a) => a.teamKey === 'alpha' && a.reason === 'peak_drop' && a.peakScore === 88.5)).toBe(true);

    // t2: Alpha submits Runtime Error (0 pts) -> classified as 'probe' and NOT included in sandbagAlerts!
    const s2 = makeSnap({
      alphaScore: 0,
      alphaStatus: 'Runtime Error',
      alphaAt: '2026-12-08T01:05:00.000Z',
      alphaSubs: 25,
    });
    ledger.recordDiff(s1, s2, 3000);
    expect(ledger.getTeamHistory('alpha').problemChanges[0]!.signal).toBe('probe');
    expect(ledger.getTeamHistory('alpha').problemChanges[0]!.subsDelta).toBe(3);
    expect(ledger.getRecentChanges(s2).sandbagAlerts.some((a) => a.teamKey === 'alpha')).toBe(false);

    // t3: Beta suffers passive tbest drop (submittedAt/status/cases unchanged, score drops 80 -> 78) -> must NOT record noisy submit
    const s3 = structuredClone(s2);
    s3.problems[0]!.rows.find((r) => r.teamKey === 'beta')!.score = 78;
    const r3 = ledger.recordDiff(s2, s3, 4000);
    expect(r3.problemChanges).toBe(0);

    // t4: Alpha restores kernel with 75.0 (Pass, below Beta's 78) -> signal = 'restore'
    const s4 = makeSnap({
      alphaScore: 75.0,
      alphaStatus: 'Pass',
      alphaAt: '2026-12-08T01:07:30.000Z',
      alphaSubs: 26,
      betaScore: 78,
    });
    ledger.recordDiff(s3, s4, 5000);
    expect(ledger.getTeamHistory('alpha').problemChanges[0]!.signal).toBe('restore');
    // Peak remains 88.5
    expect(ledger.getTeamHistory('alpha').peaks[0]!.peakScore).toBe(88.5);
  });

  test('detects hidden_gain when est_hid jumps while visible cases barely change', () => {
    const ledger = new ChangeLedger(memorySqlDriver(), 150);
    const s0 = makeSnap({ alphaScore: 72.0, alphaCaseRatio: 1.05, alphaAt: '2026-12-08T02:00:00.000Z', alphaSubs: 10 });
    ledger.syncPeaks(s0, 1000);
    // Same visible cases (ratio 1.05 -> vis ~95.2), score jumps 72 -> 79 (est_hid jumps +7.8)
    const s1 = makeSnap({ alphaScore: 79.0, alphaCaseRatio: 1.05, alphaAt: '2026-12-08T02:02:30.000Z', alphaSubs: 11 });
    ledger.recordDiff(s0, s1, 2000);
    const rec = ledger.getTeamHistory('alpha').problemChanges[0]!;
    expect(rec.signal).toBe('hidden_gain');
    expect(rec.estHid!).toBeGreaterThan(rec.prevEstHid! + 7);
  });

  test('supports cursor pagination (beforeId) and lossless SQLite history_points archival', () => {
    const ledger = new ChangeLedger(memorySqlDriver(), 150);
    let prev = makeSnap({ alphaScore: 70, alphaAt: '2026-12-08T01:00:00.000Z', alphaSubs: 1 });
    ledger.syncPeaks(prev, 1000);
    for (let i = 1; i <= 5; i++) {
      const next = makeSnap({
        alphaScore: 70 + i * 2,
        alphaAt: `2026-12-08T01:0${i}:00.000Z`,
        alphaSubs: 1 + i,
      });
      ledger.recordDiff(prev, next, 1000 + i * 60_000);
      prev = next;
    }

    // Page 1 (limit=2) -> 2 rows, hasMore=true, matchedCount=5
    const p1 = ledger.getRecentChanges(prev, { limit: 2 });
    expect(p1.matchedCount).toBe(5);
    expect(p1.changes).toHaveLength(2);
    expect(p1.hasMore).toBe(true);
    expect(p1.nextBeforeId).toBe(p1.changes[1]!.id);

    // Page 2 (beforeId) -> next 2 rows, zero overlap
    const p2 = ledger.getRecentChanges(prev, { limit: 2, beforeId: p1.nextBeforeId! });
    expect(p2.changes).toHaveLength(2);
    expect(p2.hasMore).toBe(true);
    expect(p2.changes[0]!.id).toBeLessThan(p1.changes[1]!.id);

    // Page 3 -> final 1 row, hasMore=false
    const p3 = ledger.getRecentChanges(prev, { limit: 2, beforeId: p2.nextBeforeId! });
    expect(p3.changes).toHaveLength(1);
    expect(p3.hasMore).toBe(false);
    expect(p3.nextBeforeId).toBeNull();

    // Team history cursor pagination
    const th1 = ledger.getTeamHistory('alpha', { limit: 3 });
    expect(th1.totalProblemChanges).toBe(5);
    expect(th1.hasMore).toBe(true);
    const th2 = ledger.getTeamHistory('alpha', { limit: 3, beforeId: th1.nextBeforeId! });
    expect(th2.problemChanges).toHaveLength(2);
    expect(th2.hasMore).toBe(false);

    // SQLite history_points archival
    const t0 = Date.parse('2026-12-08T00:00:00Z');
    ledger.seedHistoryPoints([
      { at: t0, cutoffs: { '1': 100 }, fullPassCount: 1, scoredCount: 2, submissionCount: 10, problems: {} },
      { at: t0 + 3600_000, cutoffs: { '1': 110 }, fullPassCount: 1, scoredCount: 2, submissionCount: 20, problems: {} },
    ]);
    ledger.recordHistoryPoint({
      at: t0 + 7200_000,
      cutoffs: { '1': 120 },
      fullPassCount: 1,
      scoredCount: 2,
      submissionCount: 30,
      problems: {},
    });
    const archive = ledger.getMultiResHistoryPoints(t0 + 7200_000);
    expect(archive.totalPoints).toBe(3);
    expect(archive.points).toHaveLength(3);
  });

  test('prevents false sandbag/submit storms on Batch 2 testcase expansion (10->20), tracks daily quota, and archives Batch 1', () => {
    const ledger = new ChangeLedger(memorySqlDriver(), 150);

    // Helper to build a Batch 2 visible_only snapshot with N visible testcases
    const makeBatch2Snap = (opts: {
      visCount: number;
      alphaScore: number;
      betaScore: number;
      alphaAt: string;
      betaAt: string;
      alphaSubs: number;
      betaSubs: number;
      wave2RatioAlpha?: number;
    }): Snapshot => {
      const vis = Array.from({ length: opts.visCount }, (_, i) => ({
        id: `b2tc${i + 1}`,
        index: i + 1,
        caseId: i + 1,
        tbest: 10,
      }));
      const rows = rankProblemRows([
        {
          rank: 0,
          teamKey: 'alpha',
          displayId: 1,
          name: 'Alpha',
          submitter: 'devA',
          score: opts.alphaScore,
          submittedAt: opts.alphaAt,
          testcases: vis.map((_, i) => {
            const ratio = i >= 10 ? (opts.wave2RatioAlpha ?? 1.8) : 1.05;
            return { time: Math.round(10 * ratio * 100) / 100, ratio };
          }),
        },
        {
          rank: 0,
          teamKey: 'beta',
          displayId: 2,
          name: 'Beta',
          submitter: 'devB',
          score: opts.betaScore,
          submittedAt: opts.betaAt,
          testcases: vis.map(() => ({ time: 11, ratio: 1.1 })),
        },
      ]);
      const pb = {
        meta: {
          id: 'p2',
          slug: 'batch2op',
          title: 'Batch2Op',
          difficulty: 3,
          batch: 'second' as const,
          scoringScope: 'visible_only' as const,
          cannVersion: '9.1.0',
          totalTestcases: 50,
          visibleTestcases: vis,
          attemptCount: 50,
          passCount: 40,
          wrongCount: 2,
          failCount: 0,
          submissionCount: 200,
          sourceUrl: 'https://cannjudge.cn/public/ictcompetition/batch2op',
        },
        rows,
        reportedTotal: 2,
        truncated: false,
        error: null,
        stale: false,
        fetchedAt: Date.parse(opts.alphaAt),
      };
      const rawTotal: TotalRow[] = rankTotalRows([
        {
          rank: 0,
          teamKey: 'alpha',
          teamId: 'alpha',
          teamObjectId: 'alpha',
          displayId: 1,
          name: 'Alpha',
          score: opts.alphaScore * 3 + (rows[0]!.teamKey === 'alpha' ? 30 : 0),
          weightedScore: 0,
          leaderBonus: 0,
          leaderCount: 0,
          passCount: 1,
          attemptCount: 1,
          submissionCount: opts.alphaSubs,
          latestSubmitAt: null,
          problems: {},
        },
        {
          rank: 0,
          teamKey: 'beta',
          teamId: 'beta',
          teamObjectId: 'beta',
          displayId: 2,
          name: 'Beta',
          score: opts.betaScore * 3 + (rows[0]!.teamKey === 'beta' ? 30 : 0),
          weightedScore: 0,
          leaderBonus: 0,
          leaderCount: 0,
          passCount: 1,
          attemptCount: 1,
          submissionCount: opts.betaSubs,
          latestSubmitAt: null,
          problems: {},
        },
      ]);
      return {
        contest: {
          id: 'cid',
          slug: 'ictcompetition',
          title: 'ICT Test',
          desc: '',
          startTime: '2026-11-01T16:00:00.000Z',
          endTime: '2027-03-04T10:00:00.000Z',
          organizationMode: 'huawei_team',
          scoringRule: 'difficulty_weighted',
          dailyLimit: 100,
          visibleTestcaseCount: opts.visCount,
          participantCount: 100,
          submissionCount: 1000,
          problemCount: 1,
          sourceUrl: 'https://cannjudge.cn/public/ictcompetition',
        },
        generatedAt: opts.alphaAt,
        total: {
          rows: enrichTotalWithProblems(rawTotal, [pb]),
          reportedTotal: 2,
          error: null,
          stale: false,
          fetchedAt: Date.parse(opts.alphaAt),
        },
        problems: [pb],
      };
    };

    // Wave 1 (10 cases): Alpha peaks at 95, Beta at 90
    const w1 = makeBatch2Snap({
      visCount: 10,
      alphaScore: 95,
      betaScore: 90,
      alphaAt: '2027-01-15T00:30:00.000Z', // 08:30 Beijing
      betaAt: '2027-01-15T00:10:00.000Z',
      alphaSubs: 100,
      betaSubs: 80,
    });
    const tW1 = Date.parse('2027-01-15T08:30:00+08:00');
    ledger.enrichSnapshotDailySubs(w1, tW1);
    expect(w1.total.rows.find((r) => r.teamKey === 'alpha')!.todaySubs).toBe(0);
    ledger.syncPeaks(w1, tW1);

    // Wave 2 releases (+10 cases -> 20 cases at 09:00 Beijing):
    // Beta has NOT submitted (betaAt unchanged) yet drops 90 -> 82;
    // Alpha submits to adapt and drops 95 -> 74 (wave 2 slow).
    const w2 = makeBatch2Snap({
      visCount: 20,
      alphaScore: 74,
      betaScore: 82,
      alphaAt: '2027-01-15T01:05:00.000Z', // 09:05 Beijing (new submission!)
      betaAt: '2027-01-15T00:10:00.000Z', // unchanged
      alphaSubs: 112,
      betaSubs: 80,
      wave2RatioAlpha: 1.9,
    });
    const tW2 = Date.parse('2027-01-15T09:05:00+08:00');
    ledger.enrichSnapshotDailySubs(w2, tW2, w1);
    expect(w2.total.rows.find((r) => r.teamKey === 'alpha')!.todaySubs).toBe(12);
    expect(w2.total.rows.find((r) => r.teamKey === 'beta')!.todaySubs).toBe(0);

    const diffW2 = ledger.recordDiff(w1, w2, tW2);
    // Alpha submitted (case_drop) + Beta won crown; Beta's passive drop must NOT spam fake submit
    expect(diffW2.problemChanges).toBe(2);
    const alphaRec = ledger.getTeamHistory('alpha').problemChanges[0]!;
    expect(alphaRec.signal).toBe('case_drop'); // NOT sandbag!
    expect(alphaRec.estHid).toBeNull(); // visible_only never fakes est_hid!

    // Peak table rolled over to visible_count=20 -> zero false sandbag alerts!
    const afterRelease = ledger.getRecentChanges(w2);
    expect(afterRelease.sandbagAlerts).toHaveLength(0);
    expect(ledger.getTeamHistory('alpha').peaks[0]!.peakVisibleCount).toBe(20);
    expect(ledger.getTeamHistory('alpha').peaks[0]!.peakScore).toBe(74);

    // Next day (2027-01-16 00:05 Beijing): daily baseline rolls over cleanly using prevSnap
    // Simulate DO hibernation: prev snapshot comes back compacted (casesDeferred=true, testcases=[])!
    const w2Compacted = compactSnapshotForWire(w2, 10);
    expect(w2Compacted.problems[0]!.casesDeferred).toBe(true);
    const nextDay = makeBatch2Snap({
      visCount: 20,
      alphaScore: 81,
      betaScore: 82,
      alphaAt: '2027-01-15T16:05:00.000Z', // 2027-01-16 00:05 Beijing
      betaAt: '2027-01-15T00:10:00.000Z', // Beta unchanged!
      alphaSubs: 115,
      betaSubs: 80,
      wave2RatioAlpha: 1.2, // wave 2 improved sharply -> case_adapt!
    });
    const tNextDay = Date.parse('2027-01-16T00:05:00+08:00');
    ledger.enrichSnapshotDailySubs(nextDay, tNextDay, w2Compacted);
    expect(nextDay.total.rows.find((r) => r.teamKey === 'alpha')!.todaySubs).toBe(3); // 115 - 112
    const wakeDiff = ledger.recordDiff(w2Compacted, nextDay, tNextDay);
    // Only Alpha changed — Beta must NOT be logged as a fake change even after compacted hibernation!
    expect(wakeDiff.problemChanges).toBe(1);
    expect(ledger.getTeamHistory('alpha').problemChanges[0]!.signal).toBe('case_adapt');

    // Batch 1 auto-archival: does NOT trigger before 2026-12-28 23:59:59, triggers once after
    const b1Snap = makeSnap({ alphaScore: 91, alphaAt: '2026-12-28T15:50:00.000Z', alphaSubs: 40 });
    expect(ledger.maybeArchiveBatch1(b1Snap, Date.parse('2026-12-28T23:50:00+08:00'))).toBe(false);
    expect(ledger.getBatchArchive('batch1')).toBeNull();
    expect(ledger.maybeArchiveBatch1(b1Snap, Date.parse('2026-12-29T00:01:00+08:00'))).toBe(true);
    expect(ledger.maybeArchiveBatch1(b1Snap, Date.parse('2026-12-29T00:05:00+08:00'))).toBe(false); // idempotent
    const archived = ledger.getBatchArchive('batch1');
    expect(archived).not.toBeNull();
    expect(archived!.meta.topTeamName).toBe('Alpha');
    expect(archived!.problems).toHaveLength(1);
    expect(archived!.rows[0]!.rank).toBe(1);
  });

  test('tracks revoked submissions (time_rollback, subs_rollback, problem_removed), 2-frame team_vanished confirmation, and peak_archive backfill', () => {
    const ledger = new ChangeLedger(memorySqlDriver(), 150);

    // t0: Alpha peaks at 92.0 (total 306.0, #1, 45 subs)
    const s0 = makeSnap({ alphaScore: 92.0, alphaAt: '2026-12-20T08:00:00.000Z', alphaSubs: 45 });
    ledger.syncPeaks(s0, 1_000);

    // t1: Alpha submits a slightly lower score 88.0 (total 294.0, #1, 50 subs)
    const s1 = makeSnap({ alphaScore: 88.0, alphaAt: '2026-12-20T09:00:00.000Z', alphaSubs: 50 });
    ledger.recordDiff(s0, s1, 2_000);

    // t2: Single-frame transient vanish (Alpha missing from s2) -> enters pending_vanished, MUST NOT fire penalty yet!
    const s2 = structuredClone(s1);
    s2.total.rows = s2.total.rows.filter((r) => r.teamKey !== 'alpha');
    s2.problems[0]!.rows = s2.problems[0]!.rows.filter((r) => r.teamKey !== 'alpha');
    const r2 = ledger.recordDiff(s1, s2, 3_000);
    expect(r2.penaltyEvents).toBe(0);
    expect(ledger.hasPendingVanished()).toBe(true);
    expect(ledger.getPenalties(s2).totalTeams).toBe(0);

    // t2b: If Alpha reappears on next frame -> transient blip cleared with zero false positive!
    ledger.recordDiff(s2, s1, 3_500);
    expect(ledger.hasPendingVanished()).toBe(false);
    expect(ledger.getPenalties(s1).totalTeams).toBe(0);

    // t3: Real ban Wave 1 — submission rolled back in time (09:00 -> 06:00) AND submissionCount drops 50 -> 32 (-18), score 88 -> 60
    const s3 = makeSnap({
      alphaScore: 60.0,
      alphaAt: '2026-12-20T06:00:00.000Z', // earlier than 09:00!
      alphaSubs: 32,
      betaScore: 80,
    });
    const r3 = ledger.recordDiff(s1, s3, 4_000);
    expect(r3.penaltyEvents).toBe(1);
    // Must classify problem_change as 'revoked', NOT 'sandbag'!
    expect(ledger.getTeamHistory('alpha', {}, s3).problemChanges[0]!.signal).toBe('revoked');

    const pen3 = ledger.getPenalties(s3);
    expect(pen3.totalTeams).toBe(1);
    expect(pen3.rollbackCount).toBe(1);
    expect(pen3.vanishedCount).toBe(0);
    expect(pen3.teams[0]!.teamName).toBe('Alpha');
    expect(pen3.teams[0]!.triggers).toEqual(['subs_rollback', 'time_rollback']);
    expect(pen3.teams[0]!.beforeScore).toBe(294);
    expect(pen3.teams[0]!.peakTotalScore).toBe(306);
    expect(pen3.teams[0]!.subsDropped).toBe(18);
    expect(pen3.teams[0]!.currentlyOnBoard).toBe(true);
    expect(pen3.teams[0]!.currentScore).toBe(180);

    // t4 + t5 (same wave 10 min later): Alpha completely vanishes for 2 consecutive frames (t5 confirmed via confirmPendingVanished on quiet digest!)
    const s4 = structuredClone(s3);
    s4.total.rows = s4.total.rows.filter((r) => r.teamKey !== 'alpha');
    s4.problems[0]!.rows = s4.problems[0]!.rows.filter((r) => r.teamKey !== 'alpha');
    ledger.recordDiff(s3, s4, 600_000);
    expect(ledger.hasPendingVanished()).toBe(true);
    const confirmed = ledger.confirmPendingVanished(s4, 750_000);
    expect(confirmed).toBe(1);
    expect(ledger.hasPendingVanished()).toBe(false);

    const pen5 = ledger.getPenalties(s4);
    expect(pen5.totalTeams).toBe(1);
    expect(pen5.vanishedCount).toBe(1);
    expect(pen5.teams[0]!.triggers).toEqual(['team_vanished', 'subs_rollback', 'time_rollback']);
    // Same wave preserves pre-wave beforeScore (294) rather than damaged intermediate 180!
    expect(pen5.teams[0]!.beforeScore).toBe(294);
    expect(pen5.teams[0]!.peakTotalScore).toBe(306);
    expect(pen5.teams[0]!.subsDropped).toBe(50);
    expect(pen5.teams[0]!.currentlyOnBoard).toBe(false);
    expect(pen5.teams[0]!.currentScore).toBeNull();
    expect(pen5.recentEvents).toHaveLength(2);

    // Off-board team history still resolves teamName and penalty metadata!
    const offHist = ledger.getTeamHistory('alpha', {}, s4);
    expect(offHist.teamName).toBe('Alpha');
    expect(offHist.penalty?.currentlyOnBoard).toBe(false);
    expect(offHist.penalty?.peakTotalScore).toBe(306);

    // Test problem_removed while team remains on total board (and guard against truncated boards!)
    const dbRem = memorySqlDriver();
    const ledgerRem = new ChangeLedger(dbRem, 150);
    const p0 = makeSnap({ alphaScore: 86.0, alphaAt: '2026-12-20T08:00:00.000Z', alphaSubs: 25 });
    ledgerRem.syncPeaks(p0, 1_000);
    // Truncated board MUST NOT trigger false problem_removed
    const pTrunc = structuredClone(p0);
    pTrunc.problems[0]!.truncated = true;
    pTrunc.problems[0]!.rows = pTrunc.problems[0]!.rows.filter((r) => r.teamKey !== 'alpha');
    expect(ledgerRem.recordDiff(p0, pTrunc, 2_000).penaltyEvents).toBe(0);
    // Non-truncated healthy problem board where Alpha disappears while remaining on total board -> triggers problem_removed!
    const pRem = structuredClone(p0);
    pRem.problems[0]!.rows = pRem.problems[0]!.rows.filter((r) => r.teamKey !== 'alpha');
    pRem.total.rows.find((r) => r.teamKey === 'alpha')!.score = 0;
    pRem.total.rows.find((r) => r.teamKey === 'alpha')!.problems = {};
    expect(ledgerRem.recordDiff(p0, pRem, 3_000).penaltyEvents).toBe(1);
    const remPen = ledgerRem.getPenalties(pRem);
    expect(remPen.totalTeams).toBe(1);
    expect(remPen.teams[0]!.triggers).toEqual(['problem_removed']);
    expect(remPen.teams[0]!.affectedSlugs).toEqual(['stridedslicegrad']);
    expect(remPen.teams[0]!.beforeScore).toBe(288);
    expect(remPen.teams[0]!.currentlyOnBoard).toBe(true);

    // Test retroactive peak_archive backfill for a team already in team_problem_peaks before deployment
    const db2 = memorySqlDriver();
    const ledger2 = new ChangeLedger(db2, 150);
    const oldSnap = makeSnap({ alphaScore: 85.0, alphaAt: '2026-12-10T08:00:00.000Z', alphaSubs: 30 });
    // Simulate legacy DB where only team_problem_peaks had Alpha (no team_total_peaks yet)
    ledger2.syncPeaks(oldSnap, 1_000);
    db2.exec('DELETE FROM team_total_peaks WHERE team_key = ?', 'alpha');
    const laterSnap = structuredClone(oldSnap);
    laterSnap.total.rows = laterSnap.total.rows.filter((r) => r.teamKey !== 'alpha');
    laterSnap.problems[0]!.rows = laterSnap.problems[0]!.rows.filter((r) => r.teamKey !== 'alpha');

    const backfilled = ledger2.getPenalties(laterSnap);
    expect(backfilled.totalTeams).toBe(1);
    expect(backfilled.vanishedCount).toBe(1);
    expect(backfilled.teams[0]!.teamKey).toBe('alpha');
    expect(backfilled.teams[0]!.triggers).toEqual(['peak_archive']);
    expect(backfilled.teams[0]!.peakWeightedScore).toBe(255); // 85 * 3
    expect(backfilled.teams[0]!.beforeScore).toBeNull();
    expect(backfilled.teams[0]!.currentlyOnBoard).toBe(false);
  });
});
