import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { csvFilename, problemRowsToCsv } from '../../shared/csv.ts';
import { fmtInt, fmtPct, fmtRatio, fmtScore, fmtTime, fmtUs, toMs } from '../../shared/format.ts';
import {
  caseLeaderTally,
  isPassTestcase,
  problemBatchOf,
  problemScoringScope,
  searchProblemRows,
  visibleCaseLeaders,
  visibleEfficiencyOf,
  type SandbagSuspectProblem,
  type SandbagSuspectTeam,
} from '../../shared/insights.ts';
import type { ProblemBatch, ProblemBoard, ProblemRow, Snapshot } from '../../shared/types.ts';
import { downloadCsv, fetchProblemBoard, hit } from '../lib/api.ts';
import { useStars } from '../lib/stars.ts';
import { SearchBox } from './SearchBox.tsx';
import { BatchBadge, CaseHeatmapStrip, CrownPill, cx, DifficultyBadge, EmptyState, RankMark, StarButton } from './ui.tsx';

type ProbSortKey = 'score' | 'estHid' | 'visEff' | 'hiddenDelta' | 'nearBest' | 'worstRatio' | 'time' | `case:${number}`;

export function shortStatusLabel(status: string | undefined): string {
  if (!status || status === 'Pass') return 'Pass';
  const s = status.toLowerCase();
  if (s.includes('compile')) return 'CE';
  if (s.includes('wrong')) return 'WA';
  if (s.includes('time')) return 'TLE';
  if (s.includes('memory')) return 'MLE';
  if (s.includes('runtime')) return 'RE';
  if (s.includes('skip')) return 'Skip';
  return status.slice(0, 8);
}

const isRowFailed = (r: ProblemRow) => r.score <= 0 || Boolean(r.status && r.status !== 'Pass');

export function ProblemBoardView({
  snap,
  slug,
  query,
  sandbagSuspects = [],
  onPickProblem,
  onQuery,
  onOpenTeam,
  onOpenTeamHistory,
}: {
  snap: Snapshot;
  slug: string;
  query: string;
  sandbagSuspects?: SandbagSuspectTeam[];
  onPickProblem: (slug: string) => void;
  onQuery: (q: string) => void;
  onOpenTeam: (teamKey: string) => void;
  onOpenTeamHistory?: (teamKey: string) => void;
}) {
  const [limit, setLimit] = useState(100);
  const [hideFailed, setHideFailed] = useState(false);
  const [onlyStarred, setOnlyStarred] = useState(false);
  const [sortKey, setSortKey] = useState<ProbSortKey>('score');
  const [sortAsc, setSortAsc] = useState(false);
  const [batchFilter, setBatchFilter] = useState<'all' | ProblemBatch>('all');
  const [caseWave, setCaseWave] = useState(1);
  const { set: starSet, toggle } = useStars();

  const firstProblems = useMemo(() => snap.problems.filter((p) => problemBatchOf(p.meta) === 'first'), [snap.problems]);
  const secondProblems = useMemo(() => snap.problems.filter((p) => problemBatchOf(p.meta) === 'second'), [snap.problems]);
  const hasBothBatches = firstProblems.length > 0 && secondProblems.length > 0;
  const selectorProblems = useMemo(
    () =>
      !hasBothBatches || batchFilter === 'all'
        ? snap.problems
        : batchFilter === 'first'
          ? firstProblems
          : secondProblems,
    [hasBothBatches, batchFilter, snap.problems, firstProblems, secondProblems],
  );

  const baseBoard: ProblemBoard | undefined = useMemo(
    () => snap.problems.find((p) => p.meta.slug === slug) ?? snap.problems[0],
    [snap.problems, slug],
  );

  // 多用例延迟模式（>10 个公开用例）：进入单题后按需拉取未裁剪的全量用例明细，同时立即展示主快照热力摘要
  const fullBoardQuery = useQuery({
    queryKey: ['ict-problem-board', baseBoard?.meta.slug, baseBoard?.fetchedAt],
    queryFn: () => fetchProblemBoard(baseBoard!.meta.slug),
    enabled: Boolean(baseBoard?.casesDeferred && baseBoard.meta.slug),
    staleTime: 25_000,
  });

  const board: ProblemBoard | undefined = fullBoardQuery.data ?? baseBoard;
  const scoringScope = board ? problemScoringScope(board.meta) : 'all_50';
  const isMultiCase = (board?.meta.visibleTestcases.length ?? 0) > 5;
  const totalWaves = board ? Math.max(1, Math.ceil(board.meta.visibleTestcases.length / 10)) : 1;
  const activeWave = Math.min(caseWave, totalWaves);

  const failedCount = useMemo(() => (board ? board.rows.filter(isRowFailed).length : 0), [board]);
  const caseLeaders = useMemo(() => (board ? visibleCaseLeaders(board) : []), [board]);
  const leaderTally = useMemo(() => (isMultiCase ? caseLeaderTally(caseLeaders).slice(0, 6) : []), [isMultiCase, caseLeaders]);
  const outlierCases = useMemo(
    () => caseLeaders.filter((cl) => cl.outlierRatio != null && cl.outlierRatio >= 3),
    [caseLeaders],
  );

  const opSandbagMap = useMemo(() => {
    const map = new Map<string, { team: SandbagSuspectTeam; item: SandbagSuspectProblem }>();
    if (!board) return map;
    for (const s of sandbagSuspects) {
      const hit = s.items.find((i) => i.slug === board.meta.slug);
      if (hit) map.set(s.team.teamKey, { team: s, item: hit });
    }
    return map;
  }, [board, sandbagSuspects]);

  const effMap = useMemo(() => {
    const map = new Map<string, ReturnType<typeof visibleEfficiencyOf>>();
    if (!board) return map;
    const scope = problemScoringScope(board.meta);
    for (const r of board.rows) map.set(r.teamKey, visibleEfficiencyOf(r, board.meta.totalTestcases, scope));
    return map;
  }, [board]);

  const toggleSort = (key: ProbSortKey) => {
    if (sortKey === key) {
      if (key === 'score') {
        setSortAsc((a) => !a);
      } else if (key.startsWith('case:')) {
        if (sortAsc) setSortAsc(false);
        else {
          setSortKey('score');
          setSortAsc(false);
        }
      } else if (!sortAsc) {
        setSortAsc(true);
      } else {
        setSortKey('score');
        setSortAsc(false);
      }
    } else {
      setSortKey(key);
      // Case 耗时默认升序（最快排最前），其余默认降序
      setSortAsc(key.startsWith('case:'));
    }
    setLimit(100);
  };

  const sortArrow = (key: ProbSortKey) =>
    sortKey === key ? <span className="ml-0.5 text-[var(--signal)]">{sortAsc ? '↑' : '↓'}</span> : null;

  const filtered = useMemo(() => {
    if (!board) return [];
    let rows = searchProblemRows(board.rows, query);
    if (hideFailed) rows = rows.filter((r) => !isRowFailed(r));
    if (onlyStarred) rows = rows.filter((r) => starSet.has(r.teamKey));
    if (sortKey === 'score' && !sortAsc) return rows;

    const dir = sortAsc ? 1 : -1;
    const sorted = [...rows];
    sorted.sort((a, b) => {
      if (sortKey === 'score') return (a.score - b.score) * dir || a.rank - b.rank;
      if (sortKey === 'estHid') {
        const ha = effMap.get(a.teamKey)?.estHid ?? null;
        const hb = effMap.get(b.teamKey)?.estHid ?? null;
        if (ha == null && hb == null) return a.rank - b.rank;
        if (ha == null) return 1;
        if (hb == null) return -1;
        return (ha - hb) * dir || a.rank - b.rank;
      }
      if (sortKey === 'visEff') {
        const ea = effMap.get(a.teamKey)?.visibleEffPct ?? null;
        const eb = effMap.get(b.teamKey)?.visibleEffPct ?? null;
        if (ea == null && eb == null) return a.rank - b.rank;
        if (ea == null) return 1;
        if (eb == null) return -1;
        return (ea - eb) * dir || a.rank - b.rank;
      }
      if (sortKey === 'hiddenDelta') {
        const da = effMap.get(a.teamKey)?.hiddenDelta ?? null;
        const db = effMap.get(b.teamKey)?.hiddenDelta ?? null;
        if (da == null && db == null) return a.rank - b.rank;
        if (da == null) return 1;
        if (db == null) return -1;
        return (da - db) * dir || a.rank - b.rank;
      }
      if (sortKey === 'nearBest') {
        const na = effMap.get(a.teamKey)?.nearBestCount ?? -1;
        const nb = effMap.get(b.teamKey)?.nearBestCount ?? -1;
        return (na - nb) * dir || a.rank - b.rank;
      }
      if (sortKey === 'worstRatio') {
        const wa = effMap.get(a.teamKey)?.worstRatio ?? null;
        const wb = effMap.get(b.teamKey)?.worstRatio ?? null;
        if (wa == null && wb == null) return a.rank - b.rank;
        if (wa == null) return 1;
        if (wb == null) return -1;
        return (wa - wb) * dir || a.rank - b.rank;
      }
      if (sortKey === 'time') {
        const ta = toMs(a.submittedAt) ?? 0;
        const tb = toMs(b.submittedAt) ?? 0;
        return (ta - tb) * dir || a.rank - b.rank;
      }
      if (sortKey.startsWith('case:')) {
        const idx = Number(sortKey.slice(5));
        const ma = a.testcases[idx];
        const mb = b.testcases[idx];
        const ta = isPassTestcase(ma) ? ma!.time! : null;
        const tb = isPassTestcase(mb) ? mb!.time! : null;
        if (ta == null && tb == null) return a.rank - b.rank;
        if (ta == null) return 1;
        if (tb == null) return -1;
        return (ta - tb) * dir || a.rank - b.rank;
      }
      return a.rank - b.rank;
    });
    return sorted;
  }, [board, query, hideFailed, onlyStarred, starSet, sortKey, sortAsc, effMap]);

  if (!board) return <EmptyState>暂无算子题目数据</EmptyState>;

  const shown = filtered.slice(0, limit);
  const { meta } = board;
  const visible = meta.visibleTestcases;
  const leader = board.rows[0] && board.rows[0].score > 0 ? board.rows[0] : null;
  const isFiltered = Boolean(query || hideFailed || onlyStarred);

  const exportCsv = () => {
    hit({ k: 'csv', t: meta.slug });
    const rowsToExport = isFiltered ? filtered : board.rows;
    const csv = problemRowsToCsv(board, rowsToExport);
    downloadCsv(csv, csvFilename(meta.slug, isFiltered ? 'filtered' : ''));
  };

  return (
    <div className="space-y-4">
      {hasBothBatches && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border border-[var(--rule)] bg-[var(--surface-muted)] p-0.5 text-xs">
            {(
              [
                ['all', `全部算子 (${snap.problems.length})`],
                ['first', `第一批 (${firstProblems.length})`],
                ['second', `第二批 (${secondProblems.length})`],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setBatchFilter(k)}
                className={cx(
                  'cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors',
                  batchFilter === k ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs' : 'text-[var(--ink-2)] hover:text-[var(--ink)]',
                )}
              >
                {lbl}
              </button>
            ))}
          </div>
          <span className="text-[11px] text-[var(--ink-3)]">一批：固定公开 5/50 点全量判分 · 二批：分批公开仅已公开点判分</span>
        </div>
      )}

      {/* Operator Selector Strip (horizontal swipe on mobile, 5-col grid on desktop) */}
      <div className="no-scrollbar flex snap-x gap-2 overflow-x-auto pb-1 sm:grid sm:grid-cols-5 sm:overflow-visible sm:pb-0">
        {selectorProblems.map((pb) => {
          const active = pb.meta.slug === board.meta.slug;
          const top = pb.rows[0];
          const passPct = pb.meta.attemptCount ? Math.min(100, (pb.meta.passCount / pb.meta.attemptCount) * 100) : 0;
          const pbBatch = problemBatchOf(pb.meta);
          return (
            <button
              key={pb.meta.slug}
              type="button"
              onClick={() => {
                onPickProblem(pb.meta.slug);
                setLimit(100);
                setSortKey('score');
                setSortAsc(false);
                setCaseWave(1);
              }}
              className={cx(
                'w-[136px] shrink-0 snap-start cursor-pointer rounded-lg border px-2.5 py-2 text-left transition-colors sm:w-auto sm:px-3',
                active
                  ? 'border-[var(--signal)] bg-[var(--surface)] shadow-[inset_0_0_0_1px_var(--signal)]'
                  : 'border-[var(--rule)] bg-[var(--surface)] hover:border-[var(--rule-strong)]',
              )}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="truncate text-xs font-semibold text-[var(--ink)]">{pb.meta.title}</span>
                <div className="flex shrink-0 items-center gap-1">
                  {hasBothBatches && <BatchBadge batch={pbBatch} />}
                  <DifficultyBadge difficulty={pb.meta.difficulty} compact />
                </div>
              </div>
              <div className="mt-1.5 h-[3px] w-full overflow-hidden rounded-full bg-[var(--surface-muted)] sm:mt-2">
                <div
                  className={active ? 'h-full bg-[var(--signal)]' : 'h-full bg-[var(--ink-2)]'}
                  style={{ width: `${passPct}%` }}
                />
              </div>
              <div className="num mt-1 flex items-center justify-between text-[10.5px] text-[var(--ink-3)] sm:mt-1.5">
                <span className="text-[var(--ink-2)]">{top && top.score > 0 ? fmtScore(top.score) : '—'}</span>
                <span>{fmtInt(pb.reportedTotal || pb.rows.length)} 队</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Selected Problem Editorial Header */}
      <div className="editorial-panel px-3 py-3 sm:px-4 sm:py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold tracking-tight text-[var(--ink)]">{meta.title}</h2>
              <DifficultyBadge difficulty={meta.difficulty} />
              <BatchBadge batch={problemBatchOf(meta)} />
              <span className="num text-xs text-[var(--ink-3)]">
                公开 {visible.length} / 共 {meta.totalTestcases} 用例
                {scoringScope === 'visible_only' ? '（仅公开点判分）' : '（全 50 点判分）'} · CANN {meta.cannVersion || '9.1.0'}
              </span>
            </div>
            <div className="num mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--ink-2)]">
              <span>
                榜首{' '}
                {leader ? (
                  <button
                    type="button"
                    onClick={() => onOpenTeam(leader.teamKey)}
                    className="cursor-pointer font-semibold text-[var(--ink)] hover:text-[var(--signal)] hover:underline"
                  >
                    {leader.name} ({fmtScore(leader.score)})
                  </button>
                ) : (
                  <strong className="text-[var(--ink)]">—</strong>
                )}
              </span>
              <span>
                通过率 <strong className="text-[var(--ink)]">{fmtPct(meta.passCount, meta.attemptCount)}</strong>（{fmtInt(meta.passCount)} / {fmtInt(meta.attemptCount)}）
              </span>
              <span>
                提交 <strong className="text-[var(--ink)]">{fmtInt(meta.submissionCount)}</strong> 次
                {meta.passCount > 0 && (
                  <span className="ml-1 text-[var(--ink-3)]">
                    (均 {(meta.submissionCount / meta.passCount).toFixed(1)} 次/通过队)
                  </span>
                )}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={meta.sourceUrl}
              target="_blank"
              rel="noreferrer"
              onClick={() => hit({ k: 'out', t: meta.slug })}
              className="editorial-btn px-2.5 py-1 text-xs"
            >
              原题页 ↗
            </a>
            <button
              type="button"
              onClick={exportCsv}
              className="editorial-btn px-2.5 py-1 text-xs"
              title={isFiltered ? `导出当前筛选出的 ${filtered.length} 条记录 CSV` : '导出该题完整榜单 CSV'}
            >
              CSV{isFiltered ? ` (${filtered.length})` : ''}
            </button>
          </div>
        </div>

        {/* 公开用例 tbest 持有者溯源条（≤5 用例直铺 5 列；>5 用例按 10 用例分批切换 + 持有数排行 + 离群提醒） */}
        {caseLeaders.some((c) => c.holders.length > 0) && (
          <div className="mt-3 space-y-2 border-t border-[var(--rule)] pt-3">
            {isMultiCase && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="no-scrollbar flex items-center gap-1 overflow-x-auto pb-0.5">
                  {Array.from({ length: totalWaves }, (_, i) => {
                    const w = i + 1;
                    const s = i * 10 + 1;
                    const e = Math.min(visible.length, w * 10);
                    return (
                      <button
                        key={w}
                        type="button"
                        aria-pressed={activeWave === w}
                        onClick={() => setCaseWave(w)}
                        className="editorial-btn num shrink-0 px-2 py-0.5 text-[10.5px]"
                      >
                        第 {w} 批 (C{s}–{e})
                      </button>
                    );
                  })}
                </div>
                {leaderTally.length > 0 && (
                  <div className="num flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--ink-3)]">
                    <span>tbest 垄断：</span>
                    {leaderTally.map((t) => (
                      <button
                        key={t.teamKey}
                        type="button"
                        onClick={() => onOpenTeam(t.teamKey)}
                        className="cursor-pointer rounded border border-[var(--rule)] bg-[var(--paper)] px-1.5 py-0.5 text-[var(--ink-2)] hover:border-[var(--signal)] hover:text-[var(--ink)]"
                      >
                        {t.name} <strong className="text-[var(--signal)]">{t.count}</strong>/{visible.length}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {outlierCases.length > 0 && (
              <div className="num flex flex-wrap items-center gap-1.5 rounded-md border border-[var(--gold-border)] bg-[var(--gold-soft)]/70 px-2.5 py-1 text-[11px] text-[var(--gold)]">
                <span className="font-semibold">⚡ 离群 tbest 观测：</span>
                {outlierCases.slice(0, 6).map((cl) => (
                  <span key={cl.id} title={`Case ${cl.index} 最快 ${fmtUs(cl.fastestTime)} vs 次快 ${fmtUs(cl.secondFastestTime)}（断层 ${cl.outlierRatio?.toFixed(1)}×）；属客观统计离群，若后续复核变动将触发该题分数回弹`}>
                    C{cl.index} ({cl.outlierRatio?.toFixed(1)}×)
                  </span>
                ))}
                <span className="text-[10.5px] opacity-85">· 最快远低于次快（≥3×），若后续核查变动将引起全场分数重算</span>
              </div>
            )}

            <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-0.5 sm:grid sm:grid-cols-5 sm:overflow-visible sm:pb-0">
              {(isMultiCase
                ? caseLeaders.slice((activeWave - 1) * 10, activeWave * 10)
                : caseLeaders
              ).map((cl) => {
                const idx = cl.index - 1;
                const first = cl.holders[0];
                const sortId: ProbSortKey = `case:${idx}`;
                const activeSort = sortKey === sortId;
                const isOutlier = cl.outlierRatio != null && cl.outlierRatio >= 3;
                return (
                  <div
                    key={cl.id}
                    className={cx(
                      'w-[144px] shrink-0 rounded-md border px-2.5 py-1.5 text-[11px] transition-colors sm:w-auto',
                      activeSort
                        ? 'border-[var(--signal)] bg-[var(--signal-surface)]'
                        : isOutlier
                          ? 'border-[var(--gold-border)] bg-[var(--gold-soft)]/35'
                          : 'border-[var(--rule)] bg-[var(--paper)]',
                    )}
                  >
                    <div className="num flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={() => toggleSort(sortId)}
                        className="cursor-pointer font-semibold text-[var(--ink-2)] hover:text-[var(--signal)]"
                        title={`点击按 Case ${cl.index} 实测耗时排序${isOutlier ? `（次快/最快=${cl.outlierRatio?.toFixed(1)}×）` : ''}`}
                      >
                        Case {cl.index}
                        {sortArrow(sortId)}
                      </button>
                      <span className={isOutlier ? 'font-semibold text-[var(--gold)]' : 'text-[var(--pass)]'}>
                        {fmtUs(cl.tbest ?? cl.fastestTime)}
                      </span>
                    </div>
                    {first ? (
                      <div className="mt-0.5 flex items-center justify-between gap-1 truncate">
                        <button
                          type="button"
                          onClick={() => onOpenTeam(first.teamKey)}
                          className="cursor-pointer truncate text-[var(--ink)] hover:text-[var(--signal)] hover:underline"
                          title={`Case ${cl.index} 有效最快：${cl.holders.map((h) => `${h.name} (#${h.rank}, ${fmtUs(h.time)})`).join('、')}${cl.secondFastestTime != null ? ` · 次快 ${fmtUs(cl.secondFastestTime)}` : ''}`}
                        >
                          {first.name}
                        </button>
                        <span className="num shrink-0 text-[10px] text-[var(--ink-3)]">
                          #{first.rank}
                          {cl.holders.length > 1 ? ` +${cl.holders.length - 1}` : ''}
                        </span>
                      </div>
                    ) : (
                      <div className="mt-0.5 text-[var(--ink-3)]">暂无通过记录</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Problem-specific Sandbag Warning Callout */}
      {opSandbagMap.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--signal-border)] bg-[var(--signal-surface)] px-3.5 py-2 text-xs">
          <span className="font-semibold text-[var(--signal)]">⚠ 本题藏分预警（{opSandbagMap.size} 队）：</span>
          {[...opSandbagMap.values()].slice(0, 8).map(({ team, item }) => (
            <button
              key={team.team.teamKey}
              type="button"
              onClick={() => (onOpenTeamHistory ?? onOpenTeam)(team.team.teamKey)}
              className="num cursor-pointer rounded border border-[var(--signal-border)] bg-[var(--surface)] px-2 py-0.5 text-[11px] text-[var(--ink)] hover:border-[var(--signal)]"
            >
              <span className="font-semibold">{team.team.name}</span>
              <span className="ml-1 text-[var(--signal)]">
                {item.peakScore != null
                  ? `峰${item.peakScore.toFixed(1)}→${item.currentScore.toFixed(1)}`
                  : `仅 ${item.currentScore.toFixed(1)}`}
              </span>
              <span className="ml-1 text-[var(--ink-3)]">估总#{team.estimatedRank}</span>
            </button>
          ))}
        </div>
      )}

      {/* Search & Filter Bar */}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <SearchBox
            value={query}
            onValue={(q) => {
              onQuery(q);
              setLimit(100);
            }}
            placeholder="搜索队名 / 提交者昵称 / ID"
            className="w-full sm:w-64"
            ariaLabel="搜索单题排行榜"
          />
          <div className="flex flex-wrap items-center gap-1.5">
            {failedCount > 0 && (
              <button
                type="button"
                aria-pressed={hideFailed}
                onClick={() => {
                  setHideFailed((v) => !v);
                  setLimit(100);
                }}
                className="editorial-btn px-2.5 py-1 text-xs"
              >
                隐藏未过 ({failedCount})
              </button>
            )}
            <button
              type="button"
              aria-pressed={onlyStarred}
              onClick={() => {
                setOnlyStarred((v) => !v);
                setLimit(100);
              }}
              className="editorial-btn px-2.5 py-1 text-xs"
            >
              仅看关注{starSet.size ? ` (${starSet.size})` : ''}
            </button>
            <select
              value={sortKey}
              onChange={(e) => {
                const next = e.target.value as ProbSortKey;
                setSortKey(next);
                setSortAsc(next.startsWith('case:'));
                setLimit(100);
              }}
              aria-label="单题排序方式"
              className="editorial-input py-1 text-xs md:hidden"
            >
              <option value="score">按得分排序</option>
              {scoringScope === 'all_50' ? (
                <>
                  <option value="estHid">按 est_hid</option>
                  <option value="visEff">按公开均分</option>
                  <option value="hiddenDelta">按暗测偏差</option>
                </>
              ) : (
                <>
                  <option value="nearBest">按近最优用例数</option>
                  <option value="worstRatio">按最慢短板倍率</option>
                  <option value="visEff">按公开均分</option>
                </>
              )}
              <option value="time">按最新提交</option>
              {!isMultiCase &&
                visible.map((tc, idx) => (
                  <option key={tc.id} value={`case:${idx}`}>
                    按 Case {tc.index} 最快
                  </option>
                ))}
            </select>
          </div>
        </div>
        <div className="num flex items-center gap-2 text-xs text-[var(--ink-3)]">
          {sortKey !== 'score' || sortAsc ? (
            <button
              type="button"
              onClick={() => {
                setSortKey('score');
                setSortAsc(false);
              }}
              className="cursor-pointer text-[var(--signal)] hover:underline"
            >
              恢复默认得分排序
            </button>
          ) : scoringScope === 'visible_only' ? (
            <span className="hidden sm:inline">
              仅对已公开 {visible.length}/{meta.totalTestcases} 用例实时判分 · 热力条：
              <span className="text-[var(--pass)]">绿≤1.05×</span> / 灰≤1.3× /{' '}
              <span className="text-[var(--gold)]">黄≤2.0×</span> /{' '}
              <span className="text-[var(--signal)]">红&gt;2.0×</span>（点队名展开全部用例）
            </span>
          ) : (
            <span className="hidden sm:inline">
              est_hid = ({meta.totalTestcases}×得分 − {visible.length}×公开) / {Math.max(1, meta.totalTestcases - visible.length)} · 有效 Pass ≤1.05×{' '}
              <span className="text-[var(--pass)]">绿标</span>
            </span>
          )}
        </div>
      </div>

      {/* Problem Ranking Table */}
      <div className="editorial-panel overflow-hidden">
        {board.error &&
          (!board.stale || board.rows.length === 0 || Date.now() - board.fetchedAt >= 180_000) && (
            <div
              className="border-b border-[var(--rule)] bg-[var(--gold-soft)] px-4 py-2 text-xs text-[var(--gold)]"
              title={board.error}
            >
              {board.stale && board.rows.length > 0
                ? `上游接口暂时限流波动，当前展示 ${Math.max(1, Math.round((Date.now() - board.fetchedAt) / 60_000))} 分钟前完整缓存，稍后自动恢复同步`
                : `该题抓取失败：${board.error}`}
            </div>
          )}
        {board.truncated && (
          <div className="border-b border-[var(--rule)] bg-[var(--surface-muted)] px-4 py-2 text-xs text-[var(--ink-2)]">
            该题上榜队伍共 <span className="num font-semibold text-[var(--ink)]">{fmtInt(board.reportedTotal)}</span> 支，当前已拉取前{' '}
            <span className="num font-semibold text-[var(--ink)]">{fmtInt(board.rows.length)}</span> 名。
          </div>
        )}
        {!shown.length ? (
          <EmptyState>没有找到匹配的记录</EmptyState>
        ) : (
          <>
            {/* Mobile Zero-Horizontal-Scroll Cards */}
            <div className="divide-y divide-[var(--rule)] md:hidden">
              {shown.map((r) => {
                const starred = starSet.has(r.teamKey);
                const eff = effMap.get(r.teamKey) ?? visibleEfficiencyOf(r, meta.totalTestcases);
                const failed = isRowFailed(r);
                const opSuspect = opSandbagMap.get(r.teamKey);
                const estGap =
                  eff.estHid != null && eff.visibleEffPct != null
                    ? Math.round((eff.estHid - eff.visibleEffPct) * 10) / 10
                    : eff.hiddenDelta;
                return (
                  <div
                    key={`${r.teamKey}-${r.rank}`}
                    onClick={() => onOpenTeam(r.teamKey)}
                    className={cx(
                      'cv-row cursor-pointer px-3 py-2.5 transition-colors active:bg-[var(--surface-hover)]',
                      starred && 'bg-[var(--signal-surface)]',
                      failed && !starred && 'opacity-75',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-1.5">
                        <div className="pt-0.5">
                          <StarButton on={starred} onClick={() => toggle(r.teamKey)} label={r.name} />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <RankMark rank={r.rank} />
                            <span className="truncate text-[13.5px] font-semibold text-[var(--ink)]">{r.name}</span>
                            {r.rank === 1 && r.score > 0 && <CrownPill bonus={meta.difficulty * 10} />}
                            {r.status && r.status !== 'Pass' && (
                              <span className="num rounded border border-[var(--rule-strong)] bg-[var(--surface-muted)] px-1 py-0.5 text-[10px] font-medium text-[var(--ink-2)]">
                                {shortStatusLabel(r.status)}
                              </span>
                            )}
                            {opSuspect && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  (onOpenTeamHistory ?? onOpenTeam)(r.teamKey);
                                }}
                                className="num cursor-pointer rounded border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--signal)]"
                              >
                                {opSuspect.item.peakScore != null
                                  ? `藏分 峰${opSuspect.item.peakScore.toFixed(1)}`
                                  : `藏分 估#${opSuspect.team.estimatedRank}`}
                              </button>
                            )}
                          </div>
                          <div className="num mt-0.5 flex flex-wrap items-center gap-x-2 text-[10.5px] text-[var(--ink-3)]">
                            {r.submitter && <span>{r.submitter}</span>}
                            <span>{fmtTime(r.submittedAt)}</span>
                          </div>
                        </div>
                      </div>
                      <div className="num shrink-0 text-right">
                        <div className={cx('text-[15px] leading-tight font-semibold', failed ? 'text-[var(--ink-3)]' : 'text-[var(--ink)]')}>
                          {fmtScore(r.score)}
                        </div>
                        <div className="mt-0.5 text-[10px] text-[var(--ink-3)]">加权 {fmtScore(r.score * meta.difficulty)}</div>
                      </div>
                    </div>

                    {/* Key derived metrics strip */}
                    <div className="num mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-7 text-[11px] text-[var(--ink-2)]">
                      {scoringScope === 'all_50' ? (
                        <span>
                          est_hid{' '}
                          <strong className={eff.estHid != null ? 'text-[var(--ink)]' : 'text-[var(--ink-3)]'}>
                            {fmtScore(eff.estHid)}
                          </strong>
                          {estGap != null && (
                            <span
                              className={cx(
                                'ml-1 text-[10.5px]',
                                estGap >= -8 ? 'text-[var(--pass)]' : estGap <= -18 ? 'text-[var(--signal)]' : 'text-[var(--ink-3)]',
                              )}
                            >
                              ({estGap > 0 ? `+${estGap.toFixed(1)}` : estGap.toFixed(1)})
                            </span>
                          )}
                        </span>
                      ) : (
                        <span>
                          近最优 <strong className="text-[var(--pass)]">{eff.nearBestCount}</strong>/{visible.length}
                          {eff.worstRatio != null && (
                            <span className="ml-2 text-[var(--ink-3)]">
                              最慢 C{eff.worstCaseIndex} {fmtRatio(eff.worstRatio)}
                            </span>
                          )}
                        </span>
                      )}
                      <span>
                        公开 <strong className="text-[var(--ink)]">{eff.visibleEffPct != null ? eff.visibleEffPct.toFixed(1) : '—'}</strong>
                        {eff.avgRatio != null && <span className="ml-1 text-[var(--ink-3)]">{fmtRatio(eff.avgRatio)}</span>}
                      </span>
                    </div>

                    {/* Public testcases: ≤5 show 5 compact boxes; >5 show compact heatmap strip + per-wave scores */}
                    {visible.length > 0 &&
                      (isMultiCase ? (
                        <div className="mt-2 space-y-1 pl-7">
                          <CaseHeatmapStrip heat={eff.heat} total={visible.length} />
                          {eff.batchEffs && eff.batchEffs.length > 1 && (
                            <div className="num flex flex-wrap gap-1.5 text-[10px] text-[var(--ink-3)]">
                              {eff.batchEffs.map((be, bi) => (
                                <span key={bi}>
                                  B{bi + 1}: <strong className="text-[var(--ink-2)]">{be != null ? be.toFixed(1) : '—'}</strong>
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="mt-2 grid grid-cols-5 gap-1">
                          {visible.map((tc, idx) => {
                            const m = r.testcases[idx];
                            const pass = isPassTestcase(m);
                            const nearBest = pass && m?.ratio != null && m.ratio > 0 && m.ratio <= 1.05;
                            const slow = pass && m?.ratio != null && m.ratio >= 2.0;
                            return (
                              <div
                                key={tc.id}
                                className="num rounded border border-[var(--rule)] bg-[var(--paper)] px-1 py-1 text-center leading-tight"
                              >
                                <div className="text-[9px] text-[var(--ink-3)]">C{tc.index}</div>
                                {pass ? (
                                  <>
                                    <div className="mt-0.5 truncate text-[10.5px] font-medium text-[var(--ink)]">
                                      {fmtUs(m?.time).replace(' μs', 'μs')}
                                    </div>
                                    <div
                                      className={cx(
                                        'text-[9.5px]',
                                        nearBest
                                          ? 'font-semibold text-[var(--pass)]'
                                          : slow
                                            ? 'text-[var(--signal)]'
                                            : 'text-[var(--ink-3)]',
                                      )}
                                    >
                                      {fmtRatio(m?.ratio)}
                                    </div>
                                  </>
                                ) : (
                                  <div className="mt-1 text-[10px] text-[var(--ink-3)]">
                                    {m?.status ? shortStatusLabel(m.status) : '—'}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                  </div>
                );
              })}
            </div>

            <div className="hidden overflow-x-auto md:block">
            <table className={cx('w-full border-collapse text-left text-[12.5px]', isMultiCase ? 'min-w-[820px]' : 'min-w-[980px]')}>
              <thead>
                <tr className="border-b border-[var(--rule)] text-[11px] font-medium text-[var(--ink-3)]">
                  <th className="w-10 py-2.5 pl-3 pr-1"></th>
                  <th className="w-14 py-2.5 px-2">名次</th>
                  <th className="py-2.5 px-2">队伍 / 最新提交者</th>
                  <th className="py-2.5 px-2 text-right">
                    <button type="button" onClick={() => toggleSort('score')} className="cursor-pointer hover:text-[var(--ink)]">
                      得分{sortArrow('score')}
                    </button>
                  </th>
                  {scoringScope === 'all_50' ? (
                    <th
                      className="py-2.5 px-2 text-right"
                      title={`反推隐藏 ${Math.max(0, meta.totalTestcases - visible.length)} 用例均分 est_hid = (${meta.totalTestcases}×得分 − ${visible.length}×公开均分) / ${Math.max(1, meta.totalTestcases - visible.length)}；下方为相对公开均分的落差`}
                    >
                      <button type="button" onClick={() => toggleSort('estHid')} className="cursor-pointer text-[var(--ink-2)] hover:text-[var(--signal)]">
                        est_hid{sortArrow('estHid')}
                      </button>
                      <div>
                        <button
                          type="button"
                          onClick={() => toggleSort('hiddenDelta')}
                          className="num cursor-pointer text-[10px] font-normal text-[var(--ink-3)] hover:text-[var(--ink)]"
                        >
                          偏差{sortArrow('hiddenDelta')}
                        </button>
                      </div>
                    </th>
                  ) : (
                    <th className="py-2.5 px-2 text-right" title="已公开用例中达到 ≤1.05× 最优的数量与最慢短板倍率">
                      <button type="button" onClick={() => toggleSort('nearBest')} className="cursor-pointer text-[var(--ink-2)] hover:text-[var(--signal)]">
                        近最优{sortArrow('nearBest')}
                      </button>
                      <div>
                        <button
                          type="button"
                          onClick={() => toggleSort('worstRatio')}
                          className="num cursor-pointer text-[10px] font-normal text-[var(--ink-3)] hover:text-[var(--ink)]"
                        >
                          最慢倍率{sortArrow('worstRatio')}
                        </button>
                      </div>
                    </th>
                  )}
                  <th
                    className="py-2.5 px-2 text-right"
                    title={`公开 ${visible.length} 用例均分 avg(100×tbest/t) 及平均耗时倍率`}
                  >
                    <button type="button" onClick={() => toggleSort('visEff')} className="cursor-pointer text-[var(--ink-2)] hover:text-[var(--ink)]">
                      公开均分{sortArrow('visEff')}
                    </button>
                    <div className="num text-[10px] font-normal text-[var(--ink-3)]">均倍率</div>
                  </th>
                  {isMultiCase ? (
                    <th className="py-2.5 px-3">
                      <span>公开 {visible.length} 用例热力概览</span>
                      <div className="num text-[10px] font-normal text-[var(--ink-3)]">
                        每 10 点分块 · 点击行展开全部耗时
                      </div>
                    </th>
                  ) : (
                    visible.map((tc, idx) => {
                      const key: ProbSortKey = `case:${idx}`;
                      return (
                        <th key={tc.id} className="py-2 px-2 text-right">
                          <button
                            type="button"
                            onClick={() => toggleSort(key)}
                            className="cursor-pointer text-[var(--ink-2)] hover:text-[var(--signal)]"
                            title={`按 Case ${tc.index} 有效耗时排序`}
                          >
                            Case {tc.index}
                            {sortArrow(key)}
                          </button>
                          <div className="num text-[10px] font-normal text-[var(--ink-3)]">
                            best {tc.tbest != null ? fmtUs(tc.tbest) : '—'}
                          </div>
                        </th>
                      );
                    })
                  )}
                  <th className="py-2.5 pl-2 pr-4 text-right">
                    <button type="button" onClick={() => toggleSort('time')} className="cursor-pointer hover:text-[var(--ink)]">
                      提交时间{sortArrow('time')}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => {
                  const starred = starSet.has(r.teamKey);
                  const eff = effMap.get(r.teamKey) ?? visibleEfficiencyOf(r, meta.totalTestcases);
                  const failed = isRowFailed(r);
                  const opSuspect = opSandbagMap.get(r.teamKey);
                  const estGap =
                    eff.estHid != null && eff.visibleEffPct != null
                      ? Math.round((eff.estHid - eff.visibleEffPct) * 10) / 10
                      : eff.hiddenDelta;
                  return (
                    <tr
                      key={`${r.teamKey}-${r.rank}`}
                      onClick={() => onOpenTeam(r.teamKey)}
                      className={cx(
                        'cv-row cursor-pointer border-b border-[var(--rule)] transition-colors last:border-b-0 hover:bg-[var(--surface-hover)]',
                        starred && 'bg-[var(--signal-surface)]',
                        failed && !starred && 'opacity-75',
                      )}
                    >
                      <td className="py-2.5 pl-3 pr-1">
                        <StarButton on={starred} onClick={() => toggle(r.teamKey)} label={r.name} />
                      </td>
                      <td className="py-2.5 px-2">
                        <RankMark rank={r.rank} />
                      </td>
                      <td className="py-2.5 px-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-[var(--ink)]">{r.name}</span>
                          {r.rank === 1 && r.score > 0 && <CrownPill bonus={meta.difficulty * 10} />}
                          {r.status && r.status !== 'Pass' && (
                            <span
                              className="num rounded border border-[var(--rule-strong)] bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-2)]"
                              title={r.status}
                            >
                              {shortStatusLabel(r.status)}
                            </span>
                          )}
                          {opSuspect && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                (onOpenTeamHistory ?? onOpenTeam)(r.teamKey);
                              }}
                              className="num cursor-pointer rounded border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--signal)] hover:underline"
                            >
                              {opSuspect.item.peakScore != null
                                ? `藏分 峰${opSuspect.item.peakScore.toFixed(1)}`
                                : `藏分 估总#${opSuspect.team.estimatedRank}`}
                            </button>
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--ink-3)]">
                          {r.submitter}
                          {r.displayId != null && <span className="num ml-1.5">· ID {r.displayId}</span>}
                        </div>
                      </td>
                      <td className="num py-2.5 px-2 text-right">
                        <div className={cx('text-[13.5px] font-semibold', failed ? 'text-[var(--ink-3)]' : 'text-[var(--ink)]')}>
                          {fmtScore(r.score)}
                        </div>
                        <div className="text-[10.5px] text-[var(--ink-3)]">加权 {fmtScore(r.score * meta.difficulty)}</div>
                      </td>
                      {scoringScope === 'all_50' ? (
                        <td
                          className="num py-2.5 px-2 text-right"
                          title={
                            eff.estHid != null
                              ? `估算隐藏 ${Math.max(0, meta.totalTestcases - visible.length)} 用例均分 ${fmtScore(eff.estHid)}（相对公开均分 ${eff.visibleEffPct?.toFixed(1)} 落差 ${estGap != null ? `${estGap > 0 ? '+' : ''}${estGap.toFixed(1)}` : '—'}）`
                              : '仅对全通过公开用例的有效提交估算 est_hid'
                          }
                        >
                          <div className={cx('text-[12.5px] font-semibold', eff.estHid != null ? 'text-[var(--ink)]' : 'text-[var(--ink-3)]')}>
                            {fmtScore(eff.estHid)}
                          </div>
                          <div
                            className={cx(
                              'text-[10.5px]',
                              estGap == null
                                ? 'text-[var(--ink-3)]'
                                : estGap >= -8
                                  ? 'text-[var(--pass)]'
                                  : estGap <= -18
                                    ? 'text-[var(--signal)]/85'
                                    : 'text-[var(--ink-3)]',
                            )}
                          >
                            {estGap != null ? `${estGap > 0 ? '+' : ''}${estGap.toFixed(1)}` : '—'}
                          </div>
                        </td>
                      ) : (
                        <td className="num py-2.5 px-2 text-right">
                          <div className="text-[12.5px] font-semibold text-[var(--pass)]">
                            {eff.passCount > 0 ? `${eff.nearBestCount}/${visible.length}` : '—'}
                          </div>
                          <div
                            className={cx(
                              'text-[10.5px]',
                              eff.worstRatio != null && eff.worstRatio >= 2
                                ? 'text-[var(--signal)]'
                                : 'text-[var(--ink-3)]',
                            )}
                          >
                            {eff.worstRatio != null ? `C${eff.worstCaseIndex} ${fmtRatio(eff.worstRatio)}` : '—'}
                          </div>
                        </td>
                      )}
                      <td className="num py-2.5 px-2 text-right" title={`公开 ${visible.length} 用例均分 avg(100×tbest/t) 及平均耗时倍率`}>
                        <div className="text-[12px] text-[var(--ink-2)]">
                          {eff.visibleEffPct != null ? eff.visibleEffPct.toFixed(1) : '—'}
                        </div>
                        <div className="text-[10.5px] text-[var(--ink-3)]">{fmtRatio(eff.avgRatio)}</div>
                      </td>
                      {isMultiCase ? (
                        <td className="py-2.5 px-3">
                          <div className="space-y-1">
                            <CaseHeatmapStrip heat={eff.heat} total={visible.length} />
                            {eff.batchEffs && eff.batchEffs.length > 1 && (
                              <div className="num flex flex-wrap gap-x-2 text-[10px] text-[var(--ink-3)]">
                                {eff.batchEffs.map((be, bi) => (
                                  <span key={bi}>
                                    B{bi + 1}{' '}
                                    <strong
                                      className={
                                        be != null && bi === eff.batchEffs!.length - 1 && eff.batchEffs![0] != null && eff.batchEffs![0]! - be >= 15
                                          ? 'text-[var(--signal)]'
                                          : 'text-[var(--ink-2)]'
                                      }
                                    >
                                      {be != null ? be.toFixed(0) : '—'}
                                    </strong>
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        </td>
                      ) : (
                        visible.map((tc, idx) => {
                          const m = r.testcases[idx];
                          const pass = isPassTestcase(m);
                          if (!pass) {
                            const stLbl = m?.status ? shortStatusLabel(m.status) : '—';
                            return (
                              <td key={tc.id} className="num py-2.5 px-2 text-right" title={m?.status || '未通过'}>
                                <div className="text-[11px] text-[var(--ink-3)]">{stLbl}</div>
                                <div className="text-[10px] text-[var(--ink-3)]/70">
                                  {m?.time != null && m.time > 0 ? fmtUs(m.time) : '—'}
                                </div>
                              </td>
                            );
                          }
                          const nearBest = m?.ratio != null && m.ratio > 0 && m.ratio <= 1.05;
                          const slow = m?.ratio != null && m.ratio >= 2.0;
                          return (
                            <td key={tc.id} className="num py-2.5 px-2 text-right">
                              <div className="text-[12px] text-[var(--ink)]">{fmtUs(m?.time)}</div>
                              <div
                                className={cx(
                                  'text-[10.5px]',
                                  nearBest
                                    ? 'font-semibold text-[var(--pass)]'
                                    : slow
                                      ? 'text-[var(--signal)]/80'
                                      : 'text-[var(--ink-3)]',
                                )}
                              >
                                {fmtRatio(m?.ratio)}
                              </div>
                            </td>
                          );
                        })
                      )}
                      <td className="num py-2.5 pl-2 pr-4 text-right text-xs text-[var(--ink-2)]">
                        {fmtTime(r.submittedAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          </>
        )}

        {filtered.length > limit && (
          <div className="border-t border-[var(--rule)] px-4 py-3 text-center">
            <button type="button" className="editorial-btn px-4 py-1.5 text-xs" onClick={() => setLimit((n) => n + 150)}>
              加载更多（已显示 {shown.length} / {filtered.length}）
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
