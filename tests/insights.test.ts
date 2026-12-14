import { describe, expect, test } from 'bun:test';
import {
  caseLeaderTally,
  compareTeams,
  computeCutoffs,
  detectSandbagSuspects,
  diagnoseTeam,
  diffSnapshots,
  nearSweepTeams,
  operatorBattles,
  problemSpreadStats,
  recentActivity,
  scoreHistogram,
  searchTotalRows,
  simulateTeamWhatIf,
  visibleCaseLeaders,
  visibleEfficiencyOf,
} from '../src/shared/insights.ts';
import { compactSnapshotForWire, enrichTotalWithProblems, rankProblemRows, rankTotalRows } from '../src/server/upstream.ts';
import type { ProblemBoard, Snapshot, TotalRow } from '../src/shared/types.ts';

function makeProblem(slug: string, title: string, difficulty: number, rows: { key: string; name: string; score: number; at?: string }[]): ProblemBoard {
  return {
    meta: {
      id: `pid-${slug}`,
      slug,
      title,
      difficulty,
      cannVersion: '9.1.0',
      totalTestcases: 50,
      visibleTestcases: [{ id: 'tc1', index: 1, caseId: 1, tbest: 3.5 }],
      attemptCount: 100,
      passCount: 80,
      wrongCount: 10,
      failCount: 2,
      submissionCount: 500,
      sourceUrl: `https://cannjudge.cn/public/ictcompetition/${slug}`,
    },
    rows: rankProblemRows(
      rows.map((r) => ({
        rank: 0,
        teamKey: r.key,
        teamId: r.key,
        teamObjectId: r.key,
        displayId: 100,
        name: r.name,
        submitter: 'dev',
        submitterId: 1,
        score: r.score,
        status: 'Pass',
        submittedAt: r.at ?? '2026-11-24T10:00:00.000Z',
        testcases: [{ time: 3.6, ratio: 1.029 }],
      })),
    ),
    reportedTotal: rows.length,
    truncated: false,
    error: null,
    stale: false,
    fetchedAt: Date.parse('2026-11-25T09:00:00.000Z'),
  };
}

function makeSnapshot(): Snapshot {
  const p1 = makeProblem('concatd', 'ConcatD', 3, [
    { key: 't1', name: 'Alpha', score: 80, at: '2026-11-25T08:00:00.000Z' },
    { key: 't2', name: 'Beta', score: 75, at: '2026-11-25T07:00:00.000Z' },
  ]);
  const p2 = makeProblem('layernormv3', 'LayerNormV3', 2, [
    { key: 't2', name: 'Beta', score: 90, at: '2026-11-25T08:30:00.000Z' },
    { key: 't1', name: 'Alpha', score: 85, at: '2026-11-25T06:00:00.000Z' },
  ]);
  const rawTotal: TotalRow[] = rankTotalRows([
    {
      rank: 0,
      teamKey: 't1',
      teamId: 't1',
      teamObjectId: 't1',
      displayId: 1,
      name: 'Alpha',
      score: 440, // 80*3 + 85*2 + 30 (ConcatD crown)
      weightedScore: 0,
      leaderBonus: 0,
      leaderCount: 0,
      passCount: 2,
      attemptCount: 2,
      submissionCount: 20,
      latestSubmitAt: null,
      problems: {},
    },
    {
      rank: 0,
      teamKey: 't2',
      teamId: 't2',
      teamObjectId: 't2',
      displayId: 2,
      name: 'Beta',
      score: 425, // 75*3 + 90*2 + 20 (LayerNormV3 crown)
      weightedScore: 0,
      leaderBonus: 0,
      leaderCount: 0,
      passCount: 2,
      attemptCount: 2,
      submissionCount: 30,
      latestSubmitAt: null,
      problems: {},
    },
    {
      rank: 0,
      teamKey: 't3',
      teamId: 't3',
      teamObjectId: 't3',
      displayId: 3,
      name: 'Gamma',
      score: 120,
      weightedScore: 0,
      leaderBonus: 0,
      leaderCount: 0,
      passCount: 1,
      attemptCount: 2,
      submissionCount: 10,
      latestSubmitAt: null,
      problems: {},
    },
  ]);

  const enriched = enrichTotalWithProblems(rawTotal, [p1, p2]);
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
      problemCount: 2,
      sourceUrl: 'https://cannjudge.cn/public/ictcompetition',
    },
    generatedAt: '2026-11-25T09:00:00.000Z',
    total: { rows: enriched, reportedTotal: enriched.length, error: null, stale: false, fetchedAt: Date.parse('2026-11-25T09:00:00.000Z') },
    problems: [p1, p2],
  };
}

describe('ICT scoring enrichment & insights', () => {
  test('computes weighted score and +10*difficulty crown bonus accurately', () => {
    const snap = makeSnapshot();
    const alpha = snap.total.rows.find((r) => r.teamKey === 't1')!;
    const beta = snap.total.rows.find((r) => r.teamKey === 't2')!;
    expect(alpha.weightedScore).toBe(410);
    expect(alpha.leaderBonus).toBe(30);
    expect(alpha.leaderCount).toBe(1);
    expect(alpha.weightedScore + alpha.leaderBonus).toBe(alpha.score);

    expect(beta.weightedScore).toBe(405);
    expect(beta.leaderBonus).toBe(20);
    expect(beta.leaderCount).toBe(1);
    expect(beta.weightedScore + beta.leaderBonus).toBe(beta.score);
  });

  test('diagnoseTeam calculates maxTotalGain including crown swing', () => {
    const snap = makeSnapshot();
    const diag = diagnoseTeam(snap, 't2');
    const concat = diag.items.find((x) => x.slug === 'concatd')!;
    const ln = diag.items.find((x) => x.slug === 'layernormv3')!;
    // Beta has 75 vs Alpha 80 on ConcatD (x3): (80-75)*3 + 30 = 45
    expect(concat.gapToFirst).toBe(5);
    expect(concat.maxTotalGain).toBe(45);
    expect(ln.isLeader).toBe(true);
    expect(ln.maxTotalGain).toBe(0);
  });

  test('operatorBattles, cutoffs, histogram, search, nearSweep & activity work', () => {
    const snap = makeSnapshot();
    const battles = operatorBattles(snap.problems);
    expect(battles).toHaveLength(2);
    expect(battles[0]!.leadMargin).toBe(5);
    expect(computeCutoffs(snap.total.rows, [1, 2])[1]!.score).toBe(425);
    expect(scoreHistogram(snap.total.rows, 6).reduce((s, b) => s + b.count, 0)).toBe(3);
    expect(searchTotalRows(snap.total.rows, 'bet')).toHaveLength(1);
    expect(nearSweepTeams(snap, 1)).toHaveLength(1);
    const act = recentActivity(snap, 4 * 3600_000, '', Date.parse('2026-11-25T09:00:00.000Z'));
    expect(act[0]!.slug).toBe('layernormv3');
    expect(act[0]!.name).toBe('Beta');
  });

  test('diffSnapshots detects genuine submissions, crown changes, and tbest shifts without passive-drop spam', () => {
    const prev = makeSnapshot();
    // 1) Genuine score improvement
    const next = structuredClone(prev);
    next.total.rows[1]!.score = 455;
    next.total.rows[1]!.submissionCount += 1;
    next.total.rows = rankTotalRows(next.total.rows);
    const diffs = diffSnapshots(prev, next, Date.parse('2026-11-25T09:05:00.000Z'));
    expect(diffs.some((d) => d.kind === 'submit' && d.boardId === 'total' && d.teamKey === 't2' && d.score === 455)).toBe(true);

    // 2) Visible tbest shift + passive score decay (submittedAt unchanged) must emit a single tbest event, not per-team drops
    const afterTbest = structuredClone(prev);
    afterTbest.problems[0]!.meta.visibleTestcases[0]!.tbest = 3.2;
    for (const r of afterTbest.problems[0]!.rows) {
      r.score = Math.round((r.score - 1.5) * 100) / 100;
    }
    for (const r of afterTbest.total.rows) {
      r.score = Math.round((r.score - 4.5) * 100) / 100;
    }
    const tbestDiffs = diffSnapshots(prev, afterTbest, Date.parse('2026-11-25T09:10:00.000Z'));
    expect(tbestDiffs.some((d) => d.kind === 'tbest' && d.boardId === 'concatd')).toBe(true);
    expect(tbestDiffs.filter((d) => d.kind === 'submit')).toHaveLength(0);

    // 3) visibleEfficiencyOf (including estHid) & headroomTo100
    const eff = visibleEfficiencyOf(prev.problems[0]!.rows[0]!, 50);
    expect(eff.visibleEffPct).toBeCloseTo(97.2, 0);
    // 1 visible case at ~97.18, 49 hidden cases -> (50*80 - 1*97.1817)/49 = 79.65
    expect(eff.estHid).toBeCloseTo(79.65, 1);
    expect(operatorBattles(prev.problems)[0]!.headroomTo100).toBe(20);

    // 4) Exact 5 visible + 45 hidden est_hid formula check
    const fiveCaseRow = {
      ...prev.problems[0]!.rows[0]!,
      score: 84.91,
      testcases: [
        { time: 3.66, ratio: 100 / 92 },
        { time: 3.66, ratio: 100 / 92 },
        { time: 3.66, ratio: 100 / 92 },
        { time: 3.66, ratio: 100 / 92 },
        { time: 3.66, ratio: 100 / 92 },
      ],
    };
    const fiveEff = visibleEfficiencyOf(fiveCaseRow, 50);
    expect(fiveEff.visibleEffPct).toBe(92);
    // (50 * 84.91 - 5 * 92) / 45 = 3785.5 / 45 = 84.1222... -> 84.12
    expect(fiveEff.estHid).toBe(84.12);
  });

  test('ignores failed testcases in visibleEfficiencyOf & visibleCaseLeaders, and fixes nearSweepTeams 0-score cells', () => {
    const snap = makeSnapshot();
    // Inject a 0-score CE row on ConcatD and a 0-score WA row on LayerNormV3 for Gamma (t3, passCount=1)
    snap.problems[0]!.rows.push({
      rank: 3,
      teamKey: 't3',
      displayId: 3,
      name: 'Gamma',
      submitter: 'dev3',
      score: 0,
      status: 'Compile Error',
      submittedAt: '2026-11-25T08:50:00.000Z',
      testcases: [{ status: 'Compile Error', time: null, ratio: null }],
    });
    snap.problems[1]!.rows.push({
      rank: 3,
      teamKey: 't3',
      displayId: 3,
      name: 'Gamma',
      submitter: 'dev3',
      score: 0,
      status: 'Wrong Answer',
      submittedAt: '2026-11-25T08:55:00.000Z',
      testcases: [{ status: 'Wrong Answer', time: 3.1, ratio: null }],
    });
    snap.total.rows = enrichTotalWithProblems(snap.total.rows, snap.problems);

    // Failed row must not get visible efficiency
    expect(visibleEfficiencyOf(snap.problems[0]!.rows[2]!).visibleEffPct).toBeNull();
    expect(visibleEfficiencyOf(snap.problems[1]!.rows[2]!).visibleEffPct).toBeNull();

    // visibleCaseLeaders must NOT pick the 0-score WA row even though its raw time 3.1 < 3.6
    const leaders = visibleCaseLeaders(snap.problems[1]!);
    expect(leaders[0]!.holders.every((h) => h.teamKey !== 't3')).toBe(true);
    expect(leaders[0]!.fastestTime).toBe(3.6);

    // nearSweepTeams must list 0-score attempted problems as missing with attempted=true
    const ns = nearSweepTeams(snap, 1);
    expect(ns).toHaveLength(1);
    expect(ns[0]!.missingSlugs).toHaveLength(2);
    expect(ns[0]!.missingSlugs.every((m) => m.attempted)).toBe(true);

    // recentActivity excludes 0-score rows by default, includes them when includeZero=true
    const validOnly = recentActivity(snap, 4 * 3600_000, '', Date.parse('2026-11-25T09:00:00.000Z'));
    expect(validOnly.some((x) => x.teamKey === 't3')).toBe(false);
    const withZero = recentActivity(snap, 4 * 3600_000, '', Date.parse('2026-11-25T09:00:00.000Z'), true);
    expect(withZero.some((x) => x.teamKey === 't3')).toBe(true);
  });

  test('compareTeams, simulateTeamWhatIf (with crown steal swing), and problemSpreadStats work', () => {
    const snap = makeSnapshot();

    // Compare Alpha (440) vs Beta (425)
    const cmp = compareTeams(snap, 't1', 't2')!;
    expect(cmp.totalDiff).toBe(15);
    expect(cmp.weightedDiff).toBe(5);
    expect(cmp.bonusDiff).toBe(10);
    expect(cmp.winsA).toBe(1);
    expect(cmp.winsB).toBe(1);

    // Simulate Beta raising ConcatD from 75 to 81 (beating Alpha's 80 -> steals +30 crown from Alpha!)
    // Beta new score: 425 + (81 - 75)*3 + 30 = 473; Alpha adjusted score: 440 - 30 = 410 -> Beta becomes #1!
    const sim = simulateTeamWhatIf(snap, 't2', { concatd: 81 })!;
    expect(sim.weightedDelta).toBe(18);
    expect(sim.bonusDelta).toBe(30);
    expect(sim.newScore).toBe(473);
    expect(sim.oldRank).toBe(2);
    expect(sim.newRank).toBe(1);
    expect(sim.rankGain).toBe(1);
    expect(sim.stolenCrowns).toHaveLength(1);
    expect(sim.stolenCrowns[0]!.fromTeamKey).toBe('t1');

    // problemSpreadStats
    const spreads = problemSpreadStats(snap.problems);
    expect(spreads).toHaveLength(2);
    expect(spreads[0]!.leaderScore).toBe(80);
    expect(spreads[0]!.subsPerPass).toBe(6.3);
  });

  test('detectSandbagSuspects excludes error submissions and flags only Pass peak_drop / low outliers', () => {
    const snap = makeSnapshot();
    // 1) Make Alpha (t1) hit Runtime Error (0 pts) -> must NOT be shown in sandbag alerts!
    const alphaConcat = snap.problems[0]!.rows.find((r) => r.teamKey === 't1')!;
    alphaConcat.score = 0;
    alphaConcat.status = 'Runtime Error';
    snap.problems[0]!.rows = rankProblemRows(snap.problems[0]!.rows);
    const alphaTotal = snap.total.rows.find((r) => r.teamKey === 't1')!;
    alphaTotal.score = 170;
    snap.total.rows = enrichTotalWithProblems(rankTotalRows(snap.total.rows), snap.problems);

    const errResult = detectSandbagSuspects(snap, [
      {
        teamKey: 't1',
        teamName: 'Alpha',
        totalRank: 2,
        totalScore: 170,
        slug: 'concatd',
        problemTitle: 'ConcatD',
        difficulty: 3,
        currentScore: 0,
        currentStatus: 'Runtime Error',
        peakScore: 88,
        peakEstHid: 87.5,
        peakAt: Date.now(),
        dropPoints: 88,
        weightedDrop: 264,
        reason: 'peak_drop',
      },
    ]);
    expect(errResult.some((s) => s.team.teamKey === 't1')).toBe(false);

    // 2) Now Alpha submits a low Pass (40.0) after having peaked at 88.0 -> MUST be flagged as confirmed!
    alphaConcat.score = 40;
    alphaConcat.status = 'Pass';
    snap.problems[0]!.rows = rankProblemRows(snap.problems[0]!.rows);
    snap.total.rows.find((r) => r.teamKey === 't1')!.score = 290;
    snap.total.rows = enrichTotalWithProblems(rankTotalRows(snap.total.rows), snap.problems);

    const passDrop = detectSandbagSuspects(snap, [
      {
        teamKey: 't1',
        teamName: 'Alpha',
        totalRank: 2,
        totalScore: 290,
        slug: 'concatd',
        problemTitle: 'ConcatD',
        difficulty: 3,
        currentScore: 40,
        currentStatus: 'Pass',
        peakScore: 88,
        peakEstHid: 87.5,
        peakAt: Date.now(),
        dropPoints: 48,
        weightedDrop: 144,
        reason: 'peak_drop',
      },
    ]);
    const hit = passDrop.find((s) => s.team.teamKey === 't1')!;
    expect(hit).toBeDefined();
    expect(hit.confidence).toBe('confirmed');
    expect(hit.items[0]!.reason).toBe('peak_drop');
    expect(hit.estimatedGain).toBe(144);
    expect(hit.estimatedRank).toBe(1);
  });

  test('supports Batch 2 visible_only multi-case summary, wire compaction, outlier tbest, and release diffs', () => {
    // Build a 20-visible-case Batch 2 problem where team A dominates wave 1 (C1-10) and slows on wave 2 (C11-20),
    // and Case 1 has a 5x outlier tbest!
    const vis20 = Array.from({ length: 20 }, (_, i) => ({
      id: `b2tc-${i + 1}`,
      index: i + 1,
      caseId: i + 1,
      tbest: i === 0 ? 2.0 : 10.0,
    }));
    const casesA = vis20.map((tc, i) => ({
      time: i === 0 ? 2.0 : i < 10 ? 10.2 : 16.0,
      ratio: i === 0 ? 1.0 : i < 10 ? 1.02 : 1.6,
    }));
    const casesB = vis20.map((tc, i) => ({
      time: i === 0 ? 10.0 : 11.0,
      ratio: i === 0 ? 5.0 : 1.1,
    }));

    const batch2Pb: ProblemBoard = {
      meta: {
        id: 'pid-b2',
        slug: 'flashattn_v2',
        title: 'FlashAttnV2',
        difficulty: 3,
        batch: 'second',
        scoringScope: 'visible_only',
        cannVersion: '9.1.0',
        totalTestcases: 50,
        visibleTestcases: vis20,
        attemptCount: 50,
        passCount: 40,
        wrongCount: 5,
        failCount: 1,
        submissionCount: 200,
        sourceUrl: 'https://cannjudge.cn/public/ictcompetition/flashattn_v2',
      },
      rows: rankProblemRows([
        {
          rank: 0,
          teamKey: 't1',
          displayId: 1,
          name: 'Alpha',
          submitter: 'devA',
          score: 80.5,
          submittedAt: '2027-01-16T02:00:00.000Z',
          testcases: casesA,
        },
        {
          rank: 0,
          teamKey: 't2',
          displayId: 2,
          name: 'Beta',
          submitter: 'devB',
          score: 87.3,
          submittedAt: '2027-01-16T01:00:00.000Z',
          testcases: casesB,
        },
      ]),
      reportedTotal: 2,
      truncated: false,
      error: null,
      stale: false,
      fetchedAt: Date.parse('2027-01-16T03:00:00.000Z'),
    };

    // 1) visible_only must NOT fabricate est_hid, and must compute batchEffs (2 waves), nearBestCount, worstRatio, and 20-char heat
    const effA = visibleEfficiencyOf(batch2Pb.rows.find((r) => r.teamKey === 't1')!, 50, 'visible_only');
    expect(effA.estHid).toBeNull();
    expect(effA.passCount).toBe(20);
    expect(effA.nearBestCount).toBe(10);
    expect(effA.worstRatio).toBe(1.6);
    expect(effA.batchEffs).toHaveLength(2);
    expect(effA.batchEffs![0]!).toBeGreaterThan(95);
    expect(effA.batchEffs![1]!).toBeCloseTo(62.5, 1);
    expect(effA.heat).toHaveLength(20);
    expect(effA.heat!.slice(0, 10)).toBe('1111111111');
    expect(effA.heat!.slice(10)).toBe('3333333333');

    // 2) Outlier tbest detection on Case 1 (Alpha 2.0us vs Beta 10.0us => 5.0x outlier) + caseLeaderTally
    const leaders = visibleCaseLeaders(batch2Pb);
    expect(leaders[0]!.outlierRatio).toBe(5);
    expect(leaders[0]!.secondFastestTime).toBe(10);
    const tally = caseLeaderTally(leaders);
    expect(tally[0]!.count).toBe(10); // Both Alpha (C1-10) and Beta (C11-20) hold 10 cases each

    // 3) compactSnapshotForWire strips >10 testcases into summary + caseLeaders + casesDeferred=true
    const baseSnap = makeSnapshot();
    const combinedSnap: Snapshot = {
      ...baseSnap,
      problems: [...baseSnap.problems, batch2Pb],
      total: {
        ...baseSnap.total,
        rows: enrichTotalWithProblems(baseSnap.total.rows, [...baseSnap.problems, batch2Pb]),
      },
    };
    const compacted = compactSnapshotForWire(combinedSnap, 10);
    const compactedB1 = compacted.problems.find((p) => p.meta.slug === 'concatd')!;
    const compactedB2 = compacted.problems.find((p) => p.meta.slug === 'flashattn_v2')!;
    expect(compactedB1.casesDeferred).toBeUndefined();
    expect(compactedB1.rows[0]!.testcases).toHaveLength(1);
    expect(compactedB2.casesDeferred).toBe(true);
    expect(compactedB2.rows[0]!.testcases).toHaveLength(0);
    expect(compactedB2.rows[0]!.summary?.heat).toHaveLength(20);
    expect(compactedB2.meta.caseLeaders).toHaveLength(20);
    // visibleEfficiencyOf & visibleCaseLeaders still work seamlessly on compacted board!
    const effAfterCompact = visibleEfficiencyOf(
      compactedB2.rows.find((r) => r.teamKey === 't1')!,
      50,
      'visible_only',
    );
    expect(effAfterCompact.nearBestCount).toBe(10);
    expect(effAfterCompact.estHid).toBeNull();
    expect(visibleCaseLeaders(compactedB2)[0]!.outlierRatio).toBe(5);

    // 4) compareTeams splits first vs second batch diffs cleanly
    const cmp = compareTeams(combinedSnap, 't1', 't2')!;
    expect(cmp.batchDiffs).not.toBeNull();
    expect(cmp.batchDiffs!.first).toBe(15); // Alpha +15 over Beta on Batch 1
    expect(cmp.batchDiffs!.second).toBeLessThan(0); // Beta leads FlashAttnV2

    // 5) diffSnapshots emits a 'release' event when visibleTestcases grows 10 -> 20 without passive-drop spam
    const prev10 = structuredClone(combinedSnap);
    const p10 = prev10.problems.find((p) => p.meta.slug === 'flashattn_v2')!;
    p10.meta.visibleTestcases = vis20.slice(0, 10);
    for (const r of p10.rows) {
      r.testcases = r.testcases.slice(0, 10);
      r.score = 95;
    }
    const relDiffs = diffSnapshots(prev10, combinedSnap, Date.parse('2027-01-15T09:00:30+08:00'));
    expect(relDiffs.some((d) => d.kind === 'release' && d.boardId === 'flashattn_v2')).toBe(true);
    expect(relDiffs.filter((d) => d.kind === 'submit' && d.boardId === 'flashattn_v2')).toHaveLength(0);
  });
});
