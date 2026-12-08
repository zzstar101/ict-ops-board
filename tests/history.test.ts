import { describe, expect, test } from 'bun:test';
import {
  appendHistoryPoint,
  computeSnapshotDigest,
  extractHistoryPoint,
  mergeHistoryEvents,
} from '../src/shared/history.ts';
import type { PersistedEvent, Snapshot } from '../src/shared/types.ts';

function sampleSnap(): Snapshot {
  return {
    contest: {
      id: 'cid',
      slug: 'ictcompetition',
      title: 'Test',
      desc: '',
      startTime: '2026-11-01T16:00:00.000Z',
      endTime: '2027-03-04T15:59:00.000Z',
      organizationMode: 'huawei_team',
      scoringRule: 'difficulty_weighted',
      dailyLimit: 50,
      visibleTestcaseCount: 5,
      participantCount: 100,
      submissionCount: 500,
      problemCount: 1,
      sourceUrl: 'https://cannjudge.cn/public/ictcompetition',
    },
    generatedAt: '2026-12-08T01:00:00.000Z',
    total: {
      rows: [
        {
          rank: 1,
          teamKey: 'a',
          teamId: 'a',
          teamObjectId: 'a',
          displayId: 1,
          name: 'Alpha',
          score: 300,
          weightedScore: 270,
          leaderBonus: 30,
          leaderCount: 1,
          passCount: 1,
          attemptCount: 1,
          submissionCount: 10,
          latestSubmitAt: '2026-12-08T00:50:00.000Z',
          problems: { concatd: { rank: 1, score: 90, isLeader: true } },
        },
      ],
      reportedTotal: 1,
      error: null,
      stale: false,
      fetchedAt: 1000,
    },
    problems: [
      {
        meta: {
          id: 'p1',
          slug: 'concatd',
          title: 'ConcatD',
          difficulty: 3,
          cannVersion: '9.1.0',
          totalTestcases: 50,
          visibleTestcases: [{ id: 'tc1', index: 1, caseId: 1, tbest: 3.5 }],
          attemptCount: 10,
          passCount: 5,
          wrongCount: 2,
          failCount: 1,
          submissionCount: 50,
          sourceUrl: 'https://cannjudge.cn/public/ictcompetition/concatd',
        },
        rows: [
          {
            rank: 1,
            teamKey: 'a',
            displayId: 1,
            name: 'Alpha',
            submitter: 'dev',
            score: 90,
            submittedAt: '2026-12-08T00:50:00.000Z',
            testcases: [{ time: 3.5, ratio: 1.0 }],
          },
        ],
        reportedTotal: 1,
        truncated: false,
        error: null,
        stale: false,
        fetchedAt: 1000,
      },
    ],
  };
}

describe('snapshot digest & history persistence helpers', () => {
  test('computeSnapshotDigest ignores volatile timestamps but changes on real data edits', () => {
    const a = sampleSnap();
    const b = structuredClone(a);
    b.generatedAt = '2026-12-08T02:00:00.000Z';
    b.total.fetchedAt = 999999;
    b.push = { intervalMs: 30_000, clients: 42 };
    expect(computeSnapshotDigest(a)).toBe(computeSnapshotDigest(b));

    const c = structuredClone(a);
    c.problems[0]!.meta.visibleTestcases[0]!.tbest = 3.45;
    expect(computeSnapshotDigest(c)).not.toBe(computeSnapshotDigest(a));
  });

  test('appendHistoryPoint enforces interval while recording significant shifts immediately after cooldown', () => {
    const snap = sampleSnap();
    const t0 = Date.parse('2026-12-08T08:00:00+08:00');
    let pts = appendHistoryPoint([], extractHistoryPoint(snap, t0));
    expect(pts).toHaveLength(1);

    // 5 minutes later, no shift -> skipped
    pts = appendHistoryPoint(pts, extractHistoryPoint(snap, t0 + 5 * 60_000));
    expect(pts).toHaveLength(1);

    // 12 minutes later with tbest shift -> recorded
    const shifted = structuredClone(snap);
    shifted.problems[0]!.meta.visibleTestcases[0]!.tbest = 3.4;
    pts = appendHistoryPoint(pts, extractHistoryPoint(shifted, t0 + 12 * 60_000));
    expect(pts).toHaveLength(2);

    // 35 minutes later without shift -> recorded
    pts = appendHistoryPoint(pts, extractHistoryPoint(shifted, t0 + 47 * 60_000));
    expect(pts).toHaveLength(3);
  });

  test('mergeHistoryEvents retains crown/tbest/top30 submits, dedupes, and drops expired events', () => {
    const now = Date.parse('2026-12-08T12:00:00Z');
    const old: PersistedEvent[] = [
      {
        id: 'old-expired',
        kind: 'crown',
        boardId: 'concatd',
        boardTitle: 'ConcatD',
        teamKey: 'x',
        name: 'Old',
        rank: 1,
        prevRank: 2,
        score: 80,
        prevScore: 79,
        detectedAt: now - 8 * 86_400_000,
      },
    ];
    const incoming: PersistedEvent[] = [
      {
        id: 'crown-1',
        kind: 'crown',
        boardId: 'concatd',
        boardTitle: 'ConcatD',
        teamKey: 'a',
        name: 'Alpha',
        rank: 1,
        prevRank: 2,
        score: 90,
        prevScore: 88,
        detail: '反超 Beta',
        detectedAt: now - 1000,
      },
      {
        id: 'low-submit',
        kind: 'submit',
        boardId: 'concatd',
        boardTitle: 'ConcatD',
        teamKey: 'z',
        name: 'Tail',
        rank: 120,
        prevRank: 130,
        score: 40,
        prevScore: 30,
        detectedAt: now - 500,
      },
    ];
    const merged = mergeHistoryEvents(old, incoming, { now });
    expect(merged).toHaveLength(1);
    expect(merged[0]!.id).toBe('crown-1');
  });
});
