import { afterEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { ChangeLedger, type SqlDriver } from '../src/server/ledger.ts';
import {
  clearCache,
  configure,
  getJson,
  getSnapshot,
  setFetch,
  type FetchFn,
} from '../src/server/upstream.ts';
import { diffSnapshots } from '../src/shared/insights.ts';
import type { Snapshot } from '../src/shared/types.ts';

const CONTEST_ID = '6a9e2d04bf41025d60f21804';
const realFetch: FetchFn = (input, init) => fetch(input, init);

function jsonRes(body: unknown, status = 200, headers?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...(headers ?? {}) },
  });
}

function makeMockContest(state: {
  subs: Record<string, number>;
  scores: Record<string, number>;
  failRankingIds?: Set<string>;
  failTotal?: boolean;
}) {
  const calls: string[] = [];
  const problems = [
    { _id: 'p1', name: 'concatd', title: 'ConcatD', difficulty: 3, cann_version: '9.1.0', judge_revision: 'r1' },
    { _id: 'p2', name: 'layernormv3', title: 'LayerNormV3', difficulty: 2, cann_version: '9.1.0', judge_revision: 'r1' },
    { _id: 'p3', name: 'padv3grad', title: 'PadV3Grad', difficulty: 2, cann_version: '9.1.0', judge_revision: 'r1' },
  ];

  const mockFetch: FetchFn = async (input) => {
    const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
    const key = u.pathname + u.search;
    calls.push(key);

    if (u.pathname === `/api/contests/${CONTEST_ID}`) {
      return jsonRes({
        _id: CONTEST_ID,
        name: 'ictcompetition',
        title: 'ICT Finals',
        start_time: '2026-11-01T16:00:00.000Z',
        end_time: '2027-03-04T10:00:00.000Z',
        visible_testcase_count: 5,
      });
    }
    if (u.pathname === `/api/problems/contest/${CONTEST_ID}`) {
      return jsonRes(problems);
    }
    if (u.pathname === `/api/submissions/contest/${CONTEST_ID}/stats` && u.searchParams.get('group') === 'summary') {
      const totalSubs = Object.values(state.subs).reduce((a, b) => a + b, 0);
      return jsonRes({ participantCount: 100, submissionCount: totalSubs, problemCount: problems.length });
    }
    if (u.pathname === `/api/submissions/contest/${CONTEST_ID}/stats` && u.searchParams.get('group') === 'problem') {
      return jsonRes(
        problems.map((p) => ({
          problem_id: p._id,
          attemptCount: 20,
          passUserCount: 15,
          wrongCount: 3,
          failCount: 1,
          submissionCount: state.subs[p._id] ?? 100,
        })),
      );
    }
    if (u.pathname === `/api/submissions/contest/${CONTEST_ID}/stats` && !u.searchParams.get('group')) {
      if (state.failTotal) {
        return new Response('429 Too Many Requests', { status: 429, statusText: 'Too Many Requests' });
      }
      const totalScore =
        (state.scores.p1 ?? 80) * 3 +
        30 +
        (state.scores.p2 ?? 70) * 2 +
        20 +
        (state.scores.p3 ?? 60) * 2 +
        20;
      const totalSubs = Object.values(state.subs).reduce((a, b) => a + b, 0);
      return jsonRes([
        {
          team: { _id: 'obj-a', team_id: 'team-a', ID: 101, team_name: 'Alpha' },
          score: totalScore,
          passCount: 3,
          attemptCount: 3,
          submissionCount: totalSubs,
        },
      ]);
    }
    const m = u.pathname.match(/^\/api\/problems\/([^/]+)\/ranking$/);
    if (m) {
      const pid = m[1]!;
      if (state.failRankingIds?.has(pid)) {
        return new Response('<html>429 Too Many Requests</html>', {
          status: 429,
          statusText: 'Too Many Requests',
        });
      }
      return jsonRes({
        total: 1,
        pages: 1,
        current: 1,
        size: 100,
        total_testcase_count: 50,
        testcases: [{ _id: 'tc1', ID: 1, hidden: false, tbest: 3.2 }],
        rows: [
          {
            rank: 1,
            team: { _id: 'obj-a', team_id: 'team-a', ID: 101, team_name: 'Alpha' },
            submitter: { nickname: 'devA' },
            score: state.scores[pid] ?? 80,
            status: 'Pass',
            create_time: `2026-12-23T12:00:${String((state.subs[pid] ?? 0) % 60).padStart(2, '0')}.000Z`,
            result: [{ testcase_id: 'tc1', testcase_status: 'Pass', time: 3.2 }],
          },
        ],
      });
    }
    return new Response('not found', { status: 404 });
  };

  return { mockFetch, calls };
}

function sqliteDriver(): SqlDriver {
  const db = new Database(':memory:');
  return {
    exec: (sql, ...params) => {
      db.query(sql).run(...params);
    },
    query: <T extends Record<string, unknown>>(sql: string, ...params: unknown[]) =>
      db.query(sql).all(...(params as any[])) as T[],
  };
}

afterEach(() => {
  setFetch(realFetch);
  configure({ contestId: CONTEST_ID, concurrency: 4, minIntervalMs: 360 });
  clearCache();
});

describe('upstream rate limiting, 429 backoff & incremental refresh', () => {
  test('global pacer enforces concurrency limit and retries 429 cleanly', async () => {
    clearCache();
    configure({ contestId: CONTEST_ID, concurrency: 2, minIntervalMs: 25 });

    let inFlight = 0;
    let maxInFlight = 0;
    let firstUrlAttempts = 0;
    const starts: number[] = [];

    setFetch(async (input) => {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      starts.push(Date.now());
      try {
        await Bun.sleep(15);
        if (u.pathname === '/api/test-0') {
          firstUrlAttempts += 1;
          if (firstUrlAttempts <= 2) {
            return new Response('429', {
              status: 429,
              statusText: 'Too Many Requests',
              headers: { 'Retry-After': '0' },
            });
          }
        }
        return jsonRes({ ok: true, path: u.pathname });
      } finally {
        inFlight -= 1;
      }
    });

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => getJson<{ ok: boolean; path: string }>(`/api/test-${i}`)),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(maxInFlight).toBeLessThanOrEqual(2);
    expect(firstUrlAttempts).toBe(3);
    expect(starts.length).toBeGreaterThanOrEqual(7);
  });

  test('incremental getSnapshot skips unchanged problems, caps per-tick budget, and falls back to prevSnapshot on 429', async () => {
    clearCache();
    configure({ contestId: CONTEST_ID, concurrency: 2, minIntervalMs: 0 });

    const state = {
      subs: { p1: 100, p2: 200, p3: 300 },
      scores: { p1: 80, p2: 70, p3: 60 },
      failRankingIds: new Set<string>(),
      failTotal: false,
    };
    const { mockFetch, calls } = makeMockContest(state);
    setFetch(mockFetch);

    // 1) Initial bootstrap without prevSnapshot: fetches all 3 problems + static meta + 3 stats
    const snap1 = await getSnapshot({ force: true });
    expect(snap1.problems).toHaveLength(3);
    expect(snap1.total.rows[0]!.leaderBonus).toBe(70); // 30 + 20 + 20
    expect(calls.filter((c) => c.includes('/ranking')).length).toBe(3);

    // 2) Idle tick with prevSnapshot: static meta cached, 0 problem rankings fetched (only 3 light requests!)
    calls.length = 0;
    const snap2 = await getSnapshot({ force: true, prevSnapshot: snap1, maxProblemsPerRefresh: 4 });
    expect(calls.filter((c) => c.includes('/ranking'))).toHaveLength(0);
    expect(calls).toHaveLength(3);
    expect(snap2.total.rows[0]!.leaderBonus).toBe(70);

    // 3) Only p2 had a new submission -> fetches ONLY p2's ranking
    calls.length = 0;
    state.subs.p2 = 201;
    state.scores.p2 = 75;
    const snap3 = await getSnapshot({ force: true, prevSnapshot: snap2, maxProblemsPerRefresh: 4 });
    expect(calls.filter((c) => c.includes('/ranking'))).toEqual(['/api/problems/p2/ranking?page=1&size=100']);
    expect(snap3.problems.find((p) => p.meta.id === 'p2')!.rows[0]!.score).toBe(75);
    expect(snap3.total.rows[0]!.weightedScore).toBe(80 * 3 + 75 * 2 + 60 * 2);

    // 4) Both p1 (+5 subs) and p3 (+1 sub) changed, budget = 1 -> fetches p1 now, defers p3 and preserves p3's old count
    calls.length = 0;
    state.subs.p1 = 105;
    state.scores.p1 = 85;
    state.subs.p3 = 301;
    state.scores.p3 = 66;
    const snap4 = await getSnapshot({ force: true, prevSnapshot: snap3, maxProblemsPerRefresh: 1 });
    expect(calls.filter((c) => c.includes('/ranking'))).toEqual(['/api/problems/p1/ranking?page=1&size=100']);
    expect(snap4.problems.find((p) => p.meta.id === 'p3')!.meta.submissionCount).toBe(300);

    // Next tick picks up deferred p3 automatically
    calls.length = 0;
    const snap5 = await getSnapshot({ force: true, prevSnapshot: snap4, maxProblemsPerRefresh: 1 });
    expect(calls.filter((c) => c.includes('/ranking'))).toEqual(['/api/problems/p3/ranking?page=1&size=100']);
    expect(snap5.problems.find((p) => p.meta.id === 'p3')!.rows[0]!.score).toBe(66);

    // 5) Persistent 429 on p1 when p1 changes -> falls back to prevSnapshot rows, NEVER empties rows or breaks leaderBonus!
    calls.length = 0;
    state.subs.p1 = 106;
    state.failRankingIds.add('p1');
    const snap6 = await getSnapshot({ force: true, prevSnapshot: snap5, maxProblemsPerRefresh: 4 });
    const p1After = snap6.problems.find((p) => p.meta.id === 'p1')!;
    expect(p1After.stale).toBe(true);
    expect(p1After.error).toContain('429');
    expect(p1After.rows).toHaveLength(1);
    expect(p1After.rows[0]!.score).toBe(85);
    expect(snap6.total.rows[0]!.leaderBonus).toBe(70);
    expect(Object.keys(snap6.total.rows[0]!.problems)).toHaveLength(3);
  });

  test('long Retry-After in incremental mode fails fast without hanging and preserves cached boards', async () => {
    clearCache();
    configure({ contestId: CONTEST_ID, concurrency: 2, minIntervalMs: 0 });

    const state = {
      subs: { p1: 100, p2: 200, p3: 300 },
      scores: { p1: 80, p2: 70, p3: 60 },
      failRankingIds: new Set<string>(),
      failTotal: false,
    };
    const { mockFetch, calls } = makeMockContest(state);
    setFetch(mockFetch);

    const snap1 = await getSnapshot({ force: true });

    // Now simulate Express 429 with Retry-After: 45 on all ranking calls when p1 & p2 are both dirty
    let rankingHits = 0;
    setFetch(async (input, init) => {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      if (u.pathname.includes('/ranking')) {
        rankingHits += 1;
        return new Response('429', {
          status: 429,
          statusText: 'Too Many Requests',
          headers: { 'Retry-After': '45' },
        });
      }
      return mockFetch(input, init);
    });

    calls.length = 0;
    state.subs.p1 = 101;
    state.subs.p2 = 201;
    const t0 = Date.now();
    const snap2 = await getSnapshot({
      force: true,
      prevSnapshot: snap1,
      maxProblemsPerRefresh: 3,
      maxRateLimitWaitMs: 500,
    });
    const elapsed = Date.now() - t0;

    // Must short-circuit immediately (< 500ms, NOT wait 45s!) and hit upstream only once before cooldown blocks p2
    expect(elapsed).toBeLessThan(1_000);
    expect(rankingHits).toBe(1);
    expect(snap2.problems.every((p) => p.rows.length === 1)).toBe(true);
    expect(snap2.total.rows[0]!.leaderBonus).toBe(70);
  });

  test('ChangeLedger and diffSnapshots ignore empty/errored 429 frames without fake release or submit storms', () => {
    const goodSnap: Snapshot = {
      contest: {
        id: CONTEST_ID,
        slug: 'ictcompetition',
        title: 'ICT',
        desc: '',
        startTime: '2026-11-01T16:00:00.000Z',
        endTime: '2027-03-04T10:00:00.000Z',
        organizationMode: 'huawei_team',
        scoringRule: 'difficulty_weighted',
        dailyLimit: 50,
        visibleTestcaseCount: 5,
        participantCount: 10,
        submissionCount: 50,
        problemCount: 1,
        sourceUrl: 'https://cannjudge.cn/public/ictcompetition',
      },
      generatedAt: '2026-12-23T16:00:00.000Z',
      total: {
        rows: [
          {
            rank: 1,
            teamKey: 't1',
            teamId: 't1',
            teamObjectId: 'o1',
            displayId: 1,
            name: 'Alpha',
            score: 270,
            weightedScore: 240,
            leaderBonus: 30,
            leaderCount: 1,
            passCount: 1,
            attemptCount: 1,
            submissionCount: 10,
            latestSubmitAt: '2026-12-23T15:59:00.000Z',
            problems: { quantupdatescatter: { rank: 1, score: 80, isLeader: true } },
          },
        ],
        reportedTotal: 1,
        error: null,
        stale: false,
        fetchedAt: Date.parse('2026-12-23T16:00:00.000Z'),
      },
      problems: [
        {
          meta: {
            id: 'p1',
            slug: 'quantupdatescatter',
            title: 'QuantUpdateScatter',
            difficulty: 3,
            batch: 'first',
            scoringScope: 'all_50',
            cannVersion: '9.1.0',
            totalTestcases: 50,
            visibleTestcases: [
              { id: 'c1', index: 1, caseId: 1, tbest: 3.1 },
              { id: 'c2', index: 2, caseId: 2, tbest: 3.2 },
              { id: 'c3', index: 3, caseId: 3, tbest: 3.3 },
              { id: 'c4', index: 4, caseId: 4, tbest: 3.4 },
              { id: 'c5', index: 5, caseId: 5, tbest: 3.5 },
            ],
            attemptCount: 10,
            passCount: 10,
            wrongCount: 0,
            failCount: 0,
            submissionCount: 50,
            sourceUrl: 'https://cannjudge.cn/public/ictcompetition/quantupdatescatter',
          },
          rows: [
            {
              rank: 1,
              teamKey: 't1',
              displayId: 1,
              name: 'Alpha',
              submitter: 'dev1',
              score: 80,
              submittedAt: '2026-12-23T15:59:00.000Z',
              testcases: [
                { time: 3.1, ratio: 1 },
                { time: 3.2, ratio: 1 },
                { time: 3.3, ratio: 1 },
                { time: 3.4, ratio: 1 },
                { time: 3.5, ratio: 1 },
              ],
            },
          ],
          reportedTotal: 1,
          truncated: false,
          error: null,
          stale: false,
          fetchedAt: Date.parse('2026-12-23T16:00:00.000Z'),
        },
      ],
    };

    const brokenEmptySnap: Snapshot = {
      ...goodSnap,
      generatedAt: '2026-12-23T16:01:00.000Z',
      total: {
        ...goodSnap.total,
        rows: [{ ...goodSnap.total.rows[0]!, weightedScore: 0, leaderBonus: 0, leaderCount: 0, problems: {} }],
      },
      problems: [
        {
          ...goodSnap.problems[0]!,
          meta: { ...goodSnap.problems[0]!.meta, visibleTestcases: [] },
          rows: [],
          reportedTotal: 0,
          error: 'HTTP 429 Too Many Requests',
          stale: false,
          fetchedAt: 0,
        },
      ],
    };

    // Recovering from empty 429 frame to good frame must produce 0 fake changes or 0->5 releases
    const ledger = new ChangeLedger(sqliteDriver(), 150);
    const diffRes = ledger.recordDiff(brokenEmptySnap, goodSnap, Date.parse('2026-12-23T16:02:00.000Z'));
    expect(diffRes.problemChanges).toBe(0);
    expect(diffRes.totalChanges).toBe(0);

    const liveDiffs = diffSnapshots(brokenEmptySnap, goodSnap, Date.parse('2026-12-23T16:02:00.000Z'));
    expect(liveDiffs.filter((e) => e.kind === 'release')).toHaveLength(0);
    expect(liveDiffs.filter((e) => e.boardId === 'quantupdatescatter')).toHaveLength(0);
  });
});
