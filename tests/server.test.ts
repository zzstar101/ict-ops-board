import { describe, expect, test } from 'bun:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createApi } from '../src/server/app.ts';
import { totalRowsToCsv, problemRowsToCsv } from '../src/server/csv.ts';
import { memoryKV, VisitStats } from '../src/server/visits.ts';
import type { Snapshot } from '../src/shared/types.ts';
import { enrichTotalWithProblems, rankProblemRows, rankTotalRows } from '../src/server/upstream.ts';

function fixtureSnapshot(): Snapshot {
  const pb = {
    meta: {
      id: 'p1',
      slug: 'concatd',
      title: 'ConcatD',
      difficulty: 3,
      cannVersion: '9.1.0',
      totalTestcases: 50,
      visibleTestcases: [{ id: 'tc1', index: 1, caseId: 100, tbest: 3.5 }],
      attemptCount: 100,
      passCount: 80,
      wrongCount: 10,
      failCount: 1,
      submissionCount: 400,
      sourceUrl: 'https://cannjudge.cn/public/ictcompetition/concatd',
    },
    rows: rankProblemRows([
      {
        rank: 1,
        teamKey: 'team-a',
        teamId: 'team-a',
        teamObjectId: 'obj-a',
        displayId: 4871,
        name: '=bakubaku',
        submitter: 'dev1',
        submitterId: 10,
        score: 86.28,
        status: 'Pass',
        submittedAt: '2026-11-25T08:00:00.000Z',
        testcases: [{ time: 3.55, ratio: 1.014 }],
      },
      {
        rank: 2,
        teamKey: 'team-b',
        teamId: 'team-b',
        teamObjectId: 'obj-b',
        displayId: 4872,
        name: 'Beta',
        submitter: 'dev2',
        submitterId: 11,
        score: 80.0,
        status: 'Pass',
        submittedAt: '2026-11-25T07:30:00.000Z',
        testcases: [{ time: 3.85, ratio: 1.1 }],
      },
    ]),
    reportedTotal: 2,
    truncated: false,
    error: null,
    stale: false,
    fetchedAt: Date.parse('2026-11-25T09:00:00.000Z'),
  };
  const totalRows = enrichTotalWithProblems(
    rankTotalRows([
      {
        rank: 1,
        teamKey: 'team-a',
        teamId: 'team-a',
        teamObjectId: 'obj-a',
        displayId: 4871,
        name: '=bakubaku',
        score: 288.84,
        weightedScore: 0,
        leaderBonus: 0,
        leaderCount: 0,
        passCount: 1,
        attemptCount: 1,
        submissionCount: 12,
        latestSubmitAt: null,
        problems: {},
      },
      {
        rank: 2,
        teamKey: 'team-b',
        teamId: 'team-b',
        teamObjectId: 'obj-b',
        displayId: 4872,
        name: 'Beta',
        score: 240.0,
        weightedScore: 0,
        leaderBonus: 0,
        leaderCount: 0,
        passCount: 1,
        attemptCount: 1,
        submissionCount: 18,
        latestSubmitAt: null,
        problems: {},
      },
    ]),
    [pb],
  );
  return {
    contest: {
      id: 'cid',
      slug: 'ictcompetition',
      title: '第十一届华为ICT大赛｜昇腾AI算子开发赛道（决赛）',
      desc: '',
      startTime: '2026-11-01T16:00:00.000Z',
      endTime: '2027-03-04T15:59:00.000Z',
      organizationMode: 'huawei_team',
      scoringRule: 'difficulty_weighted',
      dailyLimit: 50,
      visibleTestcaseCount: 5,
      participantCount: 1692,
      submissionCount: 154728,
      problemCount: 1,
      sourceUrl: 'https://cannjudge.cn/public/ictcompetition',
    },
    generatedAt: '2026-11-25T09:00:00.000Z',
    total: { rows: totalRows, reportedTotal: 1, error: null, stale: false, fetchedAt: Date.parse('2026-11-25T09:00:00.000Z') },
    problems: [pb],
  };
}

describe('HTTP API, CSV & MCP integration', () => {
  test('CSV escapes Excel formula injection and emits UTF-8 BOM', () => {
    const snap = fixtureSnapshot();
    const totalCsv = totalRowsToCsv(snap.total.rows, snap.problems);
    expect(totalCsv.startsWith('\ufeff')).toBe(true);
    expect(totalCsv).toContain("'=bakubaku");
    expect(totalCsv).toContain('ConcatD(x3)');

    const probCsv = problemRowsToCsv(snap.problems[0]!);
    expect(probCsv).toContain('visibleEffPct,estHid,hiddenDelta');
    expect(probCsv).toContain('case1_us,case1_ratio');
    expect(probCsv).toContain('3.55,1.014');
  });

  test('health, snapshot, stats auth, and stateless MCP work end-to-end', async () => {
    const snap = fixtureSnapshot();
    const stats = new VisitStats(memoryKV());
    const historyFixture = {
      ok: true as const,
      points: [
        {
          at: Date.parse('2026-11-25T08:00:00.000Z'),
          cutoffs: { '1': 288.84 },
          fullPassCount: 2,
          scoredCount: 2,
          submissionCount: 154728,
          problems: { concatd: { top1: 86.28, top10: null, tbest: [3.5] } },
        },
      ],
      events: [
        {
          id: 'ev-1',
          kind: 'crown' as const,
          boardId: 'concatd',
          boardTitle: 'ConcatD',
          teamKey: 'team-a',
          name: '=bakubaku',
          rank: 1,
          prevRank: 2,
          score: 86.28,
          prevScore: 80.0,
          detail: '夺得榜首',
          detectedAt: Date.parse('2026-11-25T08:30:00.000Z'),
        },
      ],
    };
    const gzBytes = Bun.gzipSync(JSON.stringify(snap)).buffer;
    const teamHistoryFixture = {
      ok: true as const,
      teamKey: 'team-a',
      pollIntervalSec: 150,
      trackedSince: Date.parse('2026-11-25T08:00:00.000Z'),
      peaks: [
        {
          teamKey: 'team-a',
          teamName: '=bakubaku',
          slug: 'concatd',
          problemTitle: 'ConcatD',
          difficulty: 3,
          peakScore: 86.28,
          peakEstHid: 84.9,
          peakVisibleEff: 98.6,
          peakRank: 1,
          peakAt: Date.parse('2026-11-25T08:00:00.000Z'),
          peakSubmittedAt: '2026-11-25T08:00:00.000Z',
          peakSubmitter: 'dev1',
          peakCasesUs: [3.55],
        },
      ],
      totalChanges: [],
      problemChanges: [
        {
          id: 1,
          detectedAt: Date.parse('2026-11-25T08:30:00.000Z'),
          teamKey: 'team-a',
          teamName: '=bakubaku',
          slug: 'concatd',
          problemTitle: 'ConcatD',
          difficulty: 3,
          rank: 1,
          prevRank: 2,
          score: 86.28,
          prevScore: 80,
          visibleEff: 98.6,
          prevVisibleEff: 95.0,
          estHid: 84.9,
          prevEstHid: 78.3,
          submitter: 'dev1',
          status: 'Pass',
          prevStatus: 'Pass',
          submittedAt: '2026-11-25T08:00:00.000Z',
          signal: 'crown' as const,
          signalNote: '80.00 → 86.28 夺得单题榜首',
          subsDelta: 1,
          casesUs: [3.55],
        },
      ],
    };
    const changesFixture = {
      ok: true as const,
      pollIntervalSec: 150,
      trackedSince: Date.parse('2026-11-25T08:00:00.000Z'),
      totalRecorded: 1,
      peakTrackedCount: 2,
      changes: teamHistoryFixture.problemChanges,
      sandbagAlerts: [],
    };
    const opsFixture = {
      pollIntervalSec: 150,
      pushIntervalSec: 30,
      lastCheckedAt: Date.parse('2026-11-25T09:00:00.000Z'),
      lastSnapshotAt: Date.parse('2026-11-25T09:00:00.000Z'),
      lastRefreshMs: 420,
      nextAlarmAt: Date.parse('2026-11-25T09:02:30.000Z'),
      trackedSince: Date.parse('2026-11-25T08:00:00.000Z'),
      problemChangeCount: 1,
      totalChangeCount: 2,
      peakCount: 2,
      historyPointCount: 1,
      changes24h: 1,
      dbSizeBytes: 65536,
      signalBreakdown: [{ name: 'crown', count: 1 }],
    };
    const api = createApi({
      runtime: 'bun',
      pushIntervalMs: 30_000,
      snapshot: async () => ({ snap, via: 'fixture' }),
      snapshotGzip: async () => ({ gz: gzBytes, via: 'fixture-gz' }),
      batchArchive: async (_c, batchId) =>
        batchId === 'batch1'
          ? {
              ok: true as const,
              meta: {
                batchId: 'batch1' as const,
                label: '第一批算子赛终榜归档（2026-12-28 截榜）',
                archivedAt: Date.parse('2026-12-29T00:00:00+08:00'),
                snapshotGeneratedAt: snap.generatedAt,
                teamCount: 2,
                problemCount: 1,
                topTeamName: '=bakubaku',
                topScore: 288.84,
                cutoffs: { '1': 288.84 },
              },
              problems: [{ slug: 'concatd', title: 'ConcatD', difficulty: 3, leaderName: '=bakubaku', leaderScore: 86.28 }],
              rows: [],
            }
          : null,
      history: async () => historyFixture,
      teamHistory: async () => teamHistoryFixture,
      recentChanges: async () => changesFixture,
      opsStats: async () => opsFixture,
      stats: () => ({ backend: stats, key: 'secret-key', ctx: { ua: 'Mozilla/5.0', ip: '1.2.3.4', geo: 'CN' } }),
      mcpSource: {
        getSnapshot: async () => snap,
        getHistory: async () => historyFixture,
        getTeamHistory: async () => teamHistoryFixture,
        getRecentChanges: async () => changesFixture,
        now: () => Date.parse('2026-11-25T09:01:00.000Z'),
      },
    });

    const healthRes = await api.request('/api/health');
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as any;
    expect(health.ok).toBe(true);

    const snapRes = await api.request('/api/snapshot');
    expect(snapRes.status).toBe(200);
    expect(snapRes.headers.get('X-Source')).toBe('fixture');

    const snapGzRes = await api.request('/api/snapshot', { headers: { 'Accept-Encoding': 'gzip' } });
    expect(snapGzRes.status).toBe(200);
    expect(snapGzRes.headers.get('Content-Encoding')).toBe('gzip');
    expect(snapGzRes.headers.get('X-Source')).toBe('fixture-gz');

    const histRes = await api.request('/api/history');
    expect(histRes.status).toBe(200);
    const histBody = (await histRes.json()) as any;
    expect(histBody.ok).toBe(true);
    expect(histBody.points).toHaveLength(1);
    expect(histBody.events).toHaveLength(1);

    const teamHistRes = await api.request('/api/team/team-a/history');
    expect(teamHistRes.status).toBe(200);
    const teamHistBody = (await teamHistRes.json()) as any;
    expect(teamHistBody.ok).toBe(true);
    expect(teamHistBody.pollIntervalSec).toBe(150);
    expect(teamHistBody.peaks).toHaveLength(1);
    expect(teamHistBody.problemChanges).toHaveLength(1);

    const changesRes = await api.request('/api/changes');
    expect(changesRes.status).toBe(200);
    const changesBody = (await changesRes.json()) as any;
    expect(changesBody.ok).toBe(true);
    expect(changesBody.changes).toHaveLength(1);

    const archiveRes = await api.request('/api/archive/batch1');
    expect(archiveRes.status).toBe(200);
    const archiveBody = (await archiveRes.json()) as any;
    expect(archiveBody.ok).toBe(true);
    expect(archiveBody.meta.batchId).toBe('batch1');
    expect((await api.request('/api/archive/unknown')).status).toBe(404);

    // Stats unauthorized returns 404
    const unauth = await api.request('/api/stats');
    expect(unauth.status).toBe(404);

    // Hit + authorized stats
    const hitRes = await api.request('/api/hit', { method: 'POST', body: JSON.stringify({ k: 'pv', r: 'https://github.com' }) });
    expect(hitRes.status).toBe(204);
    const authRes = await api.request('/api/stats', { headers: { Authorization: 'Bearer secret-key' } });
    expect(authRes.status).toBe(200);
    const summary = (await authRes.json()) as any;
    expect(summary.today.pv).toBe(1);
    expect(summary.ops.pollIntervalSec).toBe(150);
    expect(summary.ops.problemChangeCount).toBe(1);
    expect(summary.ops.dbSizeBytes).toBe(65536);
    expect(summary.ops.signalBreakdown).toEqual([{ name: 'crown', count: 1 }]);

    // MCP Client over StreamableHTTP via in-memory fetch
    const customFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      return Promise.resolve(api.fetch(req));
    }) as typeof fetch;
    const transport = new StreamableHTTPClientTransport(new URL('http://localhost/api/mcp'), { fetch: customFetch });
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    await client.connect(transport);
    try {
      const tools = await client.listTools();
      expect(tools.tools.map((t) => t.name).sort()).toEqual([
        'ict_analyze_cutoff',
        'ict_analyze_problem',
        'ict_compare_teams',
        'ict_get_team',
        'ict_list_boards',
        'ict_query_leaderboard',
        'ict_recent_activity',
        'ict_team_history',
      ]);

      const listed = await client.callTool({ name: 'ict_list_boards', arguments: {} });
      const listedData = listed.structuredContent as any;
      expect(listedData.ok).toBe(true);
      expect(listedData.boards).toHaveLength(2);
      expect(listedData.schedule.phase).toBe('batch1');
      expect(listedData.schedule.batch2Releases).toHaveLength(5);
      expect(listedData.boards[1].batch).toBe('first');
      expect(listedData.boards[1].scoringScope).toBe('all_50');

      const teamDiag = await client.callTool({ name: 'ict_get_team', arguments: { team: '4871' } });
      const teamData = teamDiag.structuredContent as any;
      expect(teamData.ok).toBe(true);
      expect(teamData.total.leaderBonus).toBe(30);
      expect(typeof teamData.problems[0].estHid).toBe('number');

      const cmpRes = await client.callTool({ name: 'ict_compare_teams', arguments: { teamA: '4871', teamB: 'Beta' } });
      const cmpData = cmpRes.structuredContent as any;
      expect(cmpData.ok).toBe(true);
      expect(cmpData.summary.totalDiff).toBeCloseTo(48.84, 2);
      expect(typeof cmpData.problems[0].estHidA).toBe('number');
      expect(typeof cmpData.problems[0].estHidDiff).toBe('number');

      const actRes = await client.callTool({ name: 'ict_recent_activity', arguments: { hours: 4 } });
      const actData = actRes.structuredContent as any;
      expect(actData.ok).toBe(true);
      expect(actData.submissions).toHaveLength(2);
      expect(actData.persistedEvents).toHaveLength(1);
      expect(actData.trackedChanges).toHaveLength(1);

      const thRes = await client.callTool({ name: 'ict_team_history', arguments: { team: '4871' } });
      const thData = thRes.structuredContent as any;
      expect(thData.ok).toBe(true);
      expect(thData.peaks).toHaveLength(1);
      expect(thData.problemChanges[0].signal).toBe('crown');
    } finally {
      await client.close();
    }

    // Verify MCP calls were counted in stats
    await Bun.sleep(10);
    const afterMcpRes = await api.request('/api/stats', { headers: { Authorization: 'Bearer secret-key' } });
    expect(afterMcpRes.status).toBe(200);
    const afterMcp = (await afterMcpRes.json()) as any;
    expect(afterMcp.today.mcp).toBeGreaterThanOrEqual(6);
    expect(afterMcp.totals.mcp).toBe(afterMcp.today.mcp);
    const toolNames = (afterMcp.mcpTools as Array<{ name: string; count: number }>).map((x) => x.name);
    expect(toolNames).toContain('ict_list_boards');
    expect(toolNames).toContain('ict_get_team');
    expect(toolNames).toContain('ict_team_history');
  });
});
