import { useQuery } from '@tanstack/react-query';
import {
  columnVisibilityFeature,
  createColumnHelper,
  rowSelectionFeature,
  tableFeatures,
  useTable,
  type ColumnVisibilityState,
  type RowSelectionState,
} from '@tanstack/react-table';
import { TriangleAlert, Zap } from 'kubai-icons-react';
import { ArrowUpRight, Download, EyeOff, RotateCcw, Star } from 'kubai-icons-react/line';
import { motion } from 'motion/react';
import { useCallback, useMemo, useState } from 'react';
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
import { cn } from '../lib/cn.ts';
import { useIsDesktop } from '../lib/hooks.ts';
import { useStars } from '../lib/stars.ts';
import { toast } from '../lib/toast.ts';
import { Button } from './primitives/button.tsx';
import { Checkbox } from './primitives/checkbox.tsx';
import { NumberTicker } from './primitives/number-ticker.tsx';
import { SegmentedControl, type SegmentedOption } from './primitives/segmented-control.tsx';
import { SearchBox } from './SearchBox.tsx';
import {
  DataTableColumnHeader,
  DataTableFloatingBar,
  DataTableViewOptions,
  type ColumnToggleItem,
  type SortDir,
} from './table/index.ts';
import { BatchBadge, CaseHeatmapStrip, CrownPill, DifficultyBadge, EmptyState, RankMark, StarButton } from './ui.tsx';

type ProbSortKey = 'score' | 'estHid' | 'visEff' | 'hiddenDelta' | 'nearBest' | 'worstRatio' | 'time' | `case:${number}`;

const problemTableFeatures = tableFeatures({
  columnVisibilityFeature,
  rowSelectionFeature,
});

const columnHelper = createColumnHelper<typeof problemTableFeatures, ProblemRow>();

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
  onCompareTeams,
}: {
  snap: Snapshot;
  slug: string;
  query: string;
  sandbagSuspects?: SandbagSuspectTeam[];
  onPickProblem: (slug: string) => void;
  onQuery: (q: string) => void;
  onOpenTeam: (teamKey: string) => void;
  onOpenTeamHistory?: (teamKey: string) => void;
  onCompareTeams?: (keyA: string, keyB: string) => void;
}) {
  const [limit, setLimit] = useState(60);
  const [hideFailed, setHideFailed] = useState(false);
  const [onlyStarred, setOnlyStarred] = useState(false);
  const [sortKey, setSortKey] = useState<ProbSortKey>('score');
  const [sortAsc, setSortAsc] = useState(false);
  const [batchFilter, setBatchFilter] = useState<'all' | ProblemBatch>('all');
  const [caseWave, setCaseWave] = useState(1);
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibilityState>({});
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const isDesktop = useIsDesktop();

  const { set: starSet, toggle, addMany, removeMany } = useStars();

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

  // 多用例延迟模式（>10 个公开用例）：进入单题后按需拉取未裁剪的全量用例明细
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
      const found = s.items.find((i) => i.slug === board.meta.slug);
      if (found) map.set(s.team.teamKey, { team: s, item: found });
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

  const setSort = useCallback((key: ProbSortKey, asc: boolean) => {
    setSortKey(key);
    setSortAsc(asc);
    setLimit(100);
  }, []);

  const resetSort = useCallback(() => {
    setSortKey('score');
    setSortAsc(false);
  }, []);

  const toggleSort = useCallback(
    (key: ProbSortKey) => {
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
        setSortAsc(key.startsWith('case:'));
      }
      setLimit(100);
    },
    [sortKey, sortAsc],
  );

  const sortDirOf = useCallback(
    (key: ProbSortKey): SortDir => (sortKey === key ? (sortAsc ? 'asc' : 'desc') : false),
    [sortKey, sortAsc],
  );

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

  const shown = useMemo(() => filtered.slice(0, limit), [filtered, limit]);
  const meta = board?.meta;
  const visible = useMemo(() => meta?.visibleTestcases ?? [], [meta]);

  const rowMap = useMemo(() => new Map((board?.rows ?? []).map((r) => [r.teamKey, r])), [board?.rows]);
  const selectedKeys = useMemo(
    () => Object.keys(rowSelection).filter((k) => rowSelection[k] && rowMap.has(k)),
    [rowSelection, rowMap],
  );
  const selectedRows = useMemo(
    () => selectedKeys.map((k) => rowMap.get(k)!).filter(Boolean),
    [selectedKeys, rowMap],
  );
  const allSelectedStarred = selectedKeys.length > 0 && selectedKeys.every((k) => starSet.has(k));

  const clearSelection = useCallback(() => setRowSelection({}), []);
  const hideColumn = useCallback((id: string) => {
    setColumnVisibility((prev) => ({ ...prev, [id]: false }));
  }, []);
  const toggleKeySelected = useCallback((teamKey: string, checked?: boolean) => {
    setRowSelection((prev) => {
      const nextVal = checked ?? !prev[teamKey];
      if (!nextVal) {
        const { [teamKey]: _, ...rest } = prev;
        return rest;
      }
      return { ...prev, [teamKey]: true };
    });
  }, []);

  const columns = useMemo(() => {
    if (!meta) return [];
    const baseCols = [
      columnHelper.display({
        id: 'select',
        enableHiding: false,
        header: ({ table }) => (
          <div className="flex items-center justify-center" onClick={(e) => e.stopPropagation()}>
            <Checkbox
              aria-label="全选当前页队伍"
              checked={table.getIsAllRowsSelected()}
              indeterminate={table.getIsSomeRowsSelected() && !table.getIsAllRowsSelected()}
              onCheckedChange={(c) => table.toggleAllRowsSelected(Boolean(c))}
            />
          </div>
        ),
        cell: ({ row }) => (
          <div className="flex items-center justify-center" onClick={(e) => e.stopPropagation()}>
            <Checkbox
              aria-label={`选择 ${row.original.name}`}
              checked={row.getIsSelected()}
              onCheckedChange={(c) => row.toggleSelected(Boolean(c))}
            />
          </div>
        ),
      }),
      columnHelper.display({
        id: 'star',
        enableHiding: false,
        header: () => null,
        cell: ({ row }) => (
          <StarButton on={starSet.has(row.original.teamKey)} onClick={() => toggle(row.original.teamKey)} label={row.original.name} />
        ),
      }),
      columnHelper.accessor('rank', {
        id: 'rank',
        enableHiding: false,
        header: () => <span className="text-[11.5px] font-medium text-[var(--ink-3)]">名次</span>,
        cell: ({ row }) => <RankMark rank={row.original.rank} />,
      }),
      columnHelper.accessor('name', {
        id: 'team',
        enableHiding: false,
        header: () => <span className="text-[11.5px] font-medium text-[var(--ink-2)]">队伍 / 最新提交者</span>,
        cell: ({ row }) => {
          const r = row.original;
          const opSuspect = opSandbagMap.get(r.teamKey);
          return (
            <div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-medium text-[var(--ink)]">{r.name}</span>
                {r.rank === 1 && r.score > 0 && <CrownPill bonus={meta.difficulty * 10} />}
                {r.status && r.status !== 'Pass' && (
                  <span
                    className="num rounded-[5px] border border-[var(--border)] bg-[var(--surface-muted)] px-1.5 py-[2px] text-[10px] font-medium text-[var(--ink-2)]"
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
                    className="num cursor-pointer rounded-[5px] border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1.5 py-[2px] text-[10px] font-semibold text-[var(--signal)] hover:underline"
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
            </div>
          );
        },
      }),
      columnHelper.accessor('score', {
        id: 'score',
        enableHiding: false,
        header: () => (
          <DataTableColumnHeader
            title="得分"
            align="right"
            sorted={sortDirOf('score')}
            onSortDesc={() => setSort('score', false)}
            onSortAsc={() => setSort('score', true)}
            onClearSort={resetSort}
          />
        ),
        cell: ({ row }) => {
          const r = row.original;
          const failed = isRowFailed(r);
          return (
            <div className="num text-right">
              <div className={cn('text-[13.5px] font-semibold', failed ? 'text-[var(--ink-3)]' : 'text-[var(--ink)]')}>
                {fmtScore(r.score)}
              </div>
              <div className="text-[10.5px] text-[var(--ink-3)]">加权 {fmtScore(r.score * meta.difficulty)}</div>
            </div>
          );
        },
      }),
      columnHelper.display({
        id: 'derived',
        header: () =>
          scoringScope === 'all_50' ? (
            <DataTableColumnHeader
              title="est_hid"
              align="right"
              canHide
              sorted={sortDirOf('estHid')}
              tooltip={`反推隐藏 ${Math.max(0, meta.totalTestcases - visible.length)} 用例均分 est_hid`}
              onSortDesc={() => setSort('estHid', false)}
              onSortAsc={() => setSort('estHid', true)}
              onClearSort={resetSort}
              onHide={() => hideColumn('derived')}
              subtitle={
                <button
                  type="button"
                  onClick={() => toggleSort('hiddenDelta')}
                  className={cn(
                    'num cursor-pointer text-[10px] transition-colors hover:text-[var(--ink)]',
                    sortKey === 'hiddenDelta' ? 'font-semibold text-[var(--ink)]' : 'text-[var(--ink-3)]',
                  )}
                >
                  偏差{sortKey === 'hiddenDelta' ? (sortAsc ? '↑' : '↓') : ''}
                </button>
              }
            />
          ) : (
            <DataTableColumnHeader
              title="近最优"
              align="right"
              canHide
              sorted={sortDirOf('nearBest')}
              tooltip="已公开用例中达到 ≤1.05× 最优的数量与最慢短板倍率"
              onSortDesc={() => setSort('nearBest', false)}
              onSortAsc={() => setSort('nearBest', true)}
              onClearSort={resetSort}
              onHide={() => hideColumn('derived')}
              subtitle={
                <button
                  type="button"
                  onClick={() => toggleSort('worstRatio')}
                  className={cn(
                    'num cursor-pointer text-[10px] transition-colors hover:text-[var(--ink)]',
                    sortKey === 'worstRatio' ? 'font-semibold text-[var(--ink)]' : 'text-[var(--ink-3)]',
                  )}
                >
                  最慢倍率{sortKey === 'worstRatio' ? (sortAsc ? '↑' : '↓') : ''}
                </button>
              }
            />
          ),
        cell: ({ row }) => {
          const r = row.original;
          const eff = effMap.get(r.teamKey) ?? visibleEfficiencyOf(r, meta.totalTestcases);
          const estGap =
            eff.estHid != null && eff.visibleEffPct != null
              ? Math.round((eff.estHid - eff.visibleEffPct) * 10) / 10
              : eff.hiddenDelta;
          if (scoringScope === 'all_50') {
            return (
              <div
                className="num text-right"
                title={
                  eff.estHid != null
                    ? `估算隐藏 ${Math.max(0, meta.totalTestcases - visible.length)} 用例均分 ${fmtScore(eff.estHid)}（相对公开均分 ${eff.visibleEffPct?.toFixed(1)} 落差 ${estGap != null ? `${estGap > 0 ? '+' : ''}${estGap.toFixed(1)}` : '—'}）`
                    : '仅对全通过公开用例的有效提交估算 est_hid'
                }
              >
                <div className={cn('text-[12.5px] font-semibold', eff.estHid != null ? 'text-[var(--ink)]' : 'text-[var(--ink-3)]')}>
                  {fmtScore(eff.estHid)}
                </div>
                <div
                  className={cn(
                    'text-[10.5px]',
                    estGap == null
                      ? 'text-[var(--ink-3)]'
                      : estGap >= -8
                        ? 'text-[var(--pass)]'
                        : estGap <= -18
                          ? 'text-[var(--signal)]'
                          : 'text-[var(--ink-3)]',
                  )}
                >
                  {estGap != null ? `${estGap > 0 ? '+' : ''}${estGap.toFixed(1)}` : '—'}
                </div>
              </div>
            );
          }
          return (
            <div className="num text-right">
              <div className="text-[12.5px] font-semibold text-[var(--pass)]">
                {eff.passCount > 0 ? `${eff.nearBestCount}/${visible.length}` : '—'}
              </div>
              <div
                className={cn(
                  'text-[10.5px]',
                  eff.worstRatio != null && eff.worstRatio >= 2 ? 'text-[var(--signal)]' : 'text-[var(--ink-3)]',
                )}
              >
                {eff.worstRatio != null ? `C${eff.worstCaseIndex} ${fmtRatio(eff.worstRatio)}` : '—'}
              </div>
            </div>
          );
        },
      }),
      columnHelper.display({
        id: 'visEff',
        header: () => (
          <DataTableColumnHeader
            title="公开均分"
            align="right"
            canHide
            sorted={sortDirOf('visEff')}
            tooltip={`公开 ${visible.length} 用例均分 avg(100×tbest/t) 及平均耗时倍率`}
            onSortDesc={() => setSort('visEff', false)}
            onSortAsc={() => setSort('visEff', true)}
            onClearSort={resetSort}
            onHide={() => hideColumn('visEff')}
            subtitle={<span className="num text-[10px] font-normal text-[var(--ink-3)]">均倍率</span>}
          />
        ),
        cell: ({ row }) => {
          const eff = effMap.get(row.original.teamKey) ?? visibleEfficiencyOf(row.original, meta.totalTestcases);
          return (
            <div className="num text-right">
              <div className="text-[12px] text-[var(--ink-2)]">
                {eff.visibleEffPct != null ? eff.visibleEffPct.toFixed(1) : '—'}
              </div>
              <div className="text-[10.5px] text-[var(--ink-3)]">{fmtRatio(eff.avgRatio)}</div>
            </div>
          );
        },
      }),
    ];

    const caseCols = isMultiCase
      ? [
          columnHelper.display({
            id: 'heatmap',
            enableHiding: false,
            header: () => (
              <div>
                <span className="text-[11.5px] font-medium text-[var(--ink-2)]">公开 {visible.length} 用例热力概览</span>
                <div className="num text-[10px] font-normal text-[var(--ink-3)]">每 10 点分块 · 点击行展开全部耗时</div>
              </div>
            ),
            cell: ({ row }) => {
              const eff = effMap.get(row.original.teamKey) ?? visibleEfficiencyOf(row.original, meta.totalTestcases);
              return (
                <div className="space-y-1">
                  <CaseHeatmapStrip heat={eff.heat} total={visible.length} />
                  {eff.batchEffs && eff.batchEffs.length > 1 && (
                    <div className="num flex flex-wrap gap-x-2 text-[10px] text-[var(--ink-3)]">
                      {eff.batchEffs.map((be, bi) => (
                        <span key={bi}>
                          B{bi + 1}{' '}
                          <strong
                            className={
                              be != null &&
                              bi === eff.batchEffs!.length - 1 &&
                              eff.batchEffs![0] != null &&
                              eff.batchEffs![0]! - be >= 15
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
              );
            },
          }),
        ]
      : visible.map((tc, idx) => {
          const key: ProbSortKey = `case:${idx}`;
          return columnHelper.display({
            id: `case_${idx}`,
            enableHiding: false,
            header: () => (
              <DataTableColumnHeader
                title={`Case ${tc.index}`}
                align="right"
                sorted={sortDirOf(key)}
                tooltip={`按 Case ${tc.index} 有效耗时排序`}
                onToggleSort={() => toggleSort(key)}
                subtitle={
                  <span className="num text-[10px] font-normal text-[var(--ink-3)]">
                    best {tc.tbest != null ? fmtUs(tc.tbest) : '—'}
                  </span>
                }
              />
            ),
            cell: ({ row }) => {
              const m = row.original.testcases[idx];
              const pass = isPassTestcase(m);
              if (!pass) {
                const stLbl = m?.status ? shortStatusLabel(m.status) : '—';
                return (
                  <div className="num text-right" title={m?.status || '未通过'}>
                    <div className="text-[11px] text-[var(--ink-3)]">{stLbl}</div>
                    <div className="text-[10px] text-[var(--ink-3)]/70">
                      {m?.time != null && m.time > 0 ? fmtUs(m.time) : '—'}
                    </div>
                  </div>
                );
              }
              const nearBest = m?.ratio != null && m.ratio > 0 && m.ratio <= 1.05;
              const slow = m?.ratio != null && m.ratio >= 2.0;
              return (
                <div className="num text-right">
                  <div className="text-[12px] text-[var(--ink)]">{fmtUs(m?.time)}</div>
                  <div
                    className={cn(
                      'text-[10.5px]',
                      nearBest
                        ? 'font-semibold text-[var(--pass)]'
                        : slow
                          ? 'text-[var(--signal)]'
                          : 'text-[var(--ink-3)]',
                    )}
                  >
                    {fmtRatio(m?.ratio)}
                  </div>
                </div>
              );
            },
          });
        });

    const tailCol = columnHelper.accessor('submittedAt', {
      id: 'time',
      header: () => (
        <DataTableColumnHeader
          title="提交时间"
          align="right"
          canHide
          sorted={sortDirOf('time')}
          onSortDesc={() => setSort('time', false)}
          onSortAsc={() => setSort('time', true)}
          onClearSort={resetSort}
          onHide={() => hideColumn('time')}
        />
      ),
      cell: ({ row }) => <div className="num text-right text-[12px] text-[var(--ink-2)]">{fmtTime(row.original.submittedAt)}</div>,
    });

    return columnHelper.columns([...baseCols, ...caseCols, tailCol]);
  }, [
    meta,
    visible,
    isMultiCase,
    scoringScope,
    starSet,
    toggle,
    opSandbagMap,
    onOpenTeamHistory,
    onOpenTeam,
    sortDirOf,
    setSort,
    resetSort,
    toggleSort,
    sortKey,
    sortAsc,
    effMap,
    hideColumn,
  ]);

  const table = useTable({
    features: problemTableFeatures,
    data: shown,
    columns,
    getRowId: (row) => row.teamKey,
    enableRowSelection: true,
    state: {
      columnVisibility,
      rowSelection,
    },
    onColumnVisibilityChange: setColumnVisibility,
    onRowSelectionChange: setRowSelection,
  });

  if (!board || !meta) return <EmptyState>暂无算子题目数据</EmptyState>;

  const leader = board.rows[0] && board.rows[0].score > 0 ? board.rows[0] : null;
  const isFiltered = Boolean(query || hideFailed || onlyStarred);

  const viewColumns: ColumnToggleItem[] = [
    {
      id: 'derived',
      label: scoringScope === 'all_50' ? 'est_hid / 偏差' : '近最优 / 最慢倍率',
      visible: columnVisibility.derived !== false,
      onToggle: (next) => setColumnVisibility((prev) => ({ ...prev, derived: next })),
    },
    {
      id: 'visEff',
      label: '公开均分 / 均倍率',
      visible: columnVisibility.visEff !== false,
      onToggle: (next) => setColumnVisibility((prev) => ({ ...prev, visEff: next })),
    },
    {
      id: 'time',
      label: '提交时间',
      visible: columnVisibility.time !== false,
      onToggle: (next) => setColumnVisibility((prev) => ({ ...prev, time: next })),
    },
  ];

  const exportCsv = (rowsToExport?: ProblemRow[], suffix?: string) => {
    hit({ k: 'csv', t: meta.slug });
    const list = rowsToExport ?? (isFiltered ? filtered : board.rows);
    const csv = problemRowsToCsv(board, list);
    const filename = csvFilename(meta.slug, suffix ?? (isFiltered ? 'filtered' : ''));
    downloadCsv(csv, filename);
    toast.success(`已导出 ${meta.title} CSV`, `共 ${fmtInt(list.length)} 条记录 → ${filename}`);
  };

  const handleBatchStar = () => {
    if (!selectedKeys.length) return;
    if (allSelectedStarred) {
      const n = removeMany(selectedKeys);
      toast.info(`已取消关注 ${n} 支队伍`);
    } else {
      const n = addMany(selectedKeys);
      toast.success(`已关注 ${n} 支队伍`, '可在总榜顶部关注栏持续跟踪');
    }
  };

  const handleBatchCompare = () => {
    if (selectedRows.length !== 2 || !onCompareTeams) return;
    onCompareTeams(selectedRows[0]!.teamKey, selectedRows[1]!.teamKey);
    clearSelection();
  };

  const batchOptions: SegmentedOption<'all' | ProblemBatch>[] = [
    { value: 'all', label: '全部算子', count: snap.problems.length },
    { value: 'first', label: '第一批', count: firstProblems.length },
    { value: 'second', label: '第二批', count: secondProblems.length },
  ];

  const waveOptions: SegmentedOption<string>[] = Array.from({ length: totalWaves }, (_, i) => {
    const w = i + 1;
    const s = i * 10 + 1;
    const e = Math.min(visible.length, w * 10);
    return { value: String(w), label: `第 ${w} 批 (C${s}–${e})` };
  });

  return (
    <div className="space-y-4">
      {hasBothBatches && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl
            layoutId="problem-batch-pill"
            value={batchFilter}
            onValueChange={setBatchFilter}
            options={batchOptions}
            ariaLabel="单题批次筛选"
          />
          <span className="text-[11.5px] text-[var(--ink-3)]">
            一批：固定公开 5/50 点全量判分 · 二批：分批公开仅已公开点判分
          </span>
        </div>
      )}

      {/* Operator Selector Cards */}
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
                setRowSelection({});
              }}
              className={cn(
                'relative w-[144px] shrink-0 snap-start cursor-pointer overflow-hidden rounded-[12px] border px-3 py-2.5 text-left sm:w-auto',
                'transition-[border-color,background-color,box-shadow,transform] duration-[120ms] ease-[var(--ease-out-quart)] active:scale-[0.985]',
                active
                  ? 'border-[var(--ink)] bg-[var(--card)] shadow-[var(--shadow-2)]'
                  : 'border-[var(--border)] bg-[var(--card)]/75 hover:border-[var(--rule-strong)] hover:bg-[var(--card)]',
              )}
            >
              {active && (
                <motion.span
                  layoutId="problem-card-indicator"
                  transition={{ type: 'spring', stiffness: 500, damping: 38, mass: 0.7 }}
                  className="absolute inset-x-0 top-0 h-[3px] bg-[var(--primary)]"
                  aria-hidden
                />
              )}
              <div className="flex items-center justify-between gap-1.5">
                <span className="truncate text-[12.5px] font-semibold text-[var(--ink)]">{pb.meta.title}</span>
                <div className="flex shrink-0 items-center gap-1">
                  {hasBothBatches && <BatchBadge batch={pbBatch} />}
                  <DifficultyBadge difficulty={pb.meta.difficulty} compact />
                </div>
              </div>
              <div className="material-well mt-2 h-1 w-full overflow-hidden rounded-full">
                <div
                  className={cn('h-full rounded-full', active ? 'bg-[var(--ink)]' : 'bg-[var(--ink-3)]')}
                  style={{ width: `${passPct}%` }}
                />
              </div>
              <div className="num mt-1.5 flex items-center justify-between text-[11px] text-[var(--ink-3)]">
                <span className={active ? 'font-semibold text-[var(--ink)]' : 'text-[var(--ink-2)]'}>
                  {top && top.score > 0 ? fmtScore(top.score) : '—'}
                </span>
                <span>{fmtInt(pb.reportedTotal || pb.rows.length)} 队</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Selected Problem Telemetry Header */}
      <motion.div
        key={meta.slug}
        initial={{ opacity: 0, y: 5 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
        className="sb-surface p-3.5 sm:p-4"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[17px] font-semibold text-[var(--ink)]">{meta.title}</h2>
              <DifficultyBadge difficulty={meta.difficulty} />
              <BatchBadge batch={problemBatchOf(meta)} />
              <span className="num text-[12px] text-[var(--ink-3)]">
                公开 {visible.length}/{meta.totalTestcases} 用例
                {scoringScope === 'visible_only' ? '（仅公开点判分）' : '（全 50 点判分）'} · CANN {meta.cannVersion || '9.1.0'}
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-[var(--ink-2)]">
              <span>
                榜首{' '}
                {leader ? (
                  <button
                    type="button"
                    onClick={() => onOpenTeam(leader.teamKey)}
                    className="cursor-pointer font-semibold text-[var(--ink)] underline decoration-[var(--primary)] decoration-2 underline-offset-4 hover:text-[var(--signal)]"
                  >
                    {leader.name}{' '}
                    <span className="num">
                      (<NumberTicker value={leader.score} format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }} />)
                    </span>
                  </button>
                ) : (
                  <strong className="text-[var(--ink)]">—</strong>
                )}
              </span>
              <span className="num">
                通过率 <strong className="text-[var(--ink)]">{fmtPct(meta.passCount, meta.attemptCount)}</strong>（
                <NumberTicker value={meta.passCount} /> / {fmtInt(meta.attemptCount)}）
              </span>
              <span className="num">
                提交 <strong className="text-[var(--ink)]"><NumberTicker value={meta.submissionCount} /></strong> 次
                {meta.passCount > 0 && (
                  <span className="ml-1 text-[var(--ink-3)]">
                    (均 {(meta.submissionCount / meta.passCount).toFixed(1)} 次/通过队)
                  </span>
                )}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <a
              href={meta.sourceUrl}
              target="_blank"
              rel="noreferrer"
              onClick={() => hit({ k: 'out', t: meta.slug })}
              className="material-face inline-flex h-8 items-center gap-1 rounded-[10px] px-2.5 text-[12px] font-medium text-[var(--ink-2)] transition-colors hover:text-[var(--ink)]"
            >
              <span>原题页</span>
              <ArrowUpRight size={14} strokeWidth={1.9} trigger="auto" />
            </a>
            <Button
              variant="default"
              size="sm"
              onClick={() => exportCsv()}
              title={isFiltered ? `导出当前筛选出的 ${filtered.length} 条记录 CSV` : '导出该题完整榜单 CSV'}
            >
              <Download size={14} strokeWidth={1.85} variant="line-duo" trigger="auto" />
              <span>CSV{isFiltered ? ` (${filtered.length})` : ''}</span>
            </Button>
          </div>
        </div>

        {/* Public Testcase tbest Holders Strip */}
        {caseLeaders.some((c) => c.holders.length > 0) && (
          <div className="mt-3.5 space-y-2.5 border-t border-[var(--border)] pt-3.5">
            {isMultiCase && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="no-scrollbar overflow-x-auto pb-0.5">
                  <SegmentedControl
                    layoutId="problem-wave-pill"
                    size="xs"
                    value={String(activeWave)}
                    onValueChange={(v) => setCaseWave(Number(v))}
                    options={waveOptions}
                    ariaLabel="用例批次"
                  />
                </div>
                {leaderTally.length > 0 && (
                  <div className="num flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ink-3)]">
                    <span>tbest 垄断：</span>
                    {leaderTally.map((t) => (
                      <button
                        key={t.teamKey}
                        type="button"
                        onClick={() => onOpenTeam(t.teamKey)}
                        className="cursor-pointer rounded-[6px] border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[var(--ink-2)] transition-colors hover:border-[var(--ink)] hover:text-[var(--ink)]"
                      >
                        {t.name} <strong className="text-[var(--gold)]">{t.count}</strong>/{visible.length}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {outlierCases.length > 0 && (
              <div data-kubai-trigger="" className="num flex flex-wrap items-center gap-1.5 rounded-[10px] border border-[var(--gold-border)] bg-[var(--gold-soft)]/70 px-3 py-1.5 text-[11.5px] text-[var(--gold)]">
                <Zap size={15} variant="soft" color="#f5b82e" trigger="parent" className="shrink-0" />
                <span className="font-semibold">离群 tbest 观测：</span>
                {outlierCases.slice(0, 6).map((cl) => (
                  <span
                    key={cl.id}
                    title={`Case ${cl.index} 最快 ${fmtUs(cl.fastestTime)} vs 次快 ${fmtUs(cl.secondFastestTime)}（断层 ${cl.outlierRatio?.toFixed(1)}×）；属客观统计离群，若后续复核变动将触发该题分数回弹`}
                  >
                    C{cl.index} ({cl.outlierRatio?.toFixed(1)}×)
                  </span>
                ))}
                <span className="text-[11px] opacity-85">· 最快远低于次快（≥3×），复核变动会触发全场重算</span>
              </div>
            )}

            <div className="no-scrollbar flex gap-2 overflow-x-auto pb-0.5 sm:grid sm:grid-cols-5 sm:overflow-visible sm:pb-0">
              {(isMultiCase ? caseLeaders.slice((activeWave - 1) * 10, activeWave * 10) : caseLeaders).map((cl) => {
                const idx = cl.index - 1;
                const first = cl.holders[0];
                const sortId: ProbSortKey = `case:${idx}`;
                const activeSort = sortKey === sortId;
                const isOutlier = cl.outlierRatio != null && cl.outlierRatio >= 3;
                return (
                  <div
                    key={cl.id}
                    className={cn(
                      'w-[152px] shrink-0 rounded-[10px] border px-2.5 py-2 text-[11.5px] transition-colors sm:w-auto',
                      activeSort
                        ? 'border-[var(--ink)] bg-[var(--surface-muted)] shadow-[var(--shadow-1)]'
                        : isOutlier
                          ? 'border-[var(--gold-border)] bg-[var(--gold-soft)]/35'
                          : 'border-[var(--border)] bg-[var(--background)]',
                    )}
                  >
                    <div className="num flex items-center justify-between gap-1">
                      <button
                        type="button"
                        onClick={() => toggleSort(sortId)}
                        className="cursor-pointer font-semibold text-[var(--ink-2)] hover:text-[var(--ink)]"
                        title={`点击按 Case ${cl.index} 实测耗时排序${isOutlier ? `（次快/最快=${cl.outlierRatio?.toFixed(1)}×）` : ''}`}
                      >
                        Case {cl.index}
                        {activeSort ? (sortAsc ? ' ↑' : ' ↓') : ''}
                      </button>
                      <span className={isOutlier ? 'font-semibold text-[var(--gold)]' : 'font-medium text-[var(--pass)]'}>
                        {fmtUs(cl.tbest ?? cl.fastestTime)}
                      </span>
                    </div>
                    {first ? (
                      <div className="mt-1 flex items-center justify-between gap-1 truncate">
                        <button
                          type="button"
                          onClick={() => onOpenTeam(first.teamKey)}
                          className="cursor-pointer truncate font-medium text-[var(--ink)] hover:underline"
                          title={`Case ${cl.index} 有效最快：${cl.holders
                            .map((h) => `${h.name} (#${h.rank}, ${fmtUs(h.time)})`)
                            .join('、')}${cl.secondFastestTime != null ? ` · 次快 ${fmtUs(cl.secondFastestTime)}` : ''}`}
                        >
                          {first.name}
                        </button>
                        <span className="num shrink-0 text-[10.5px] text-[var(--ink-3)]">
                          #{first.rank}
                          {cl.holders.length > 1 ? ` +${cl.holders.length - 1}` : ''}
                        </span>
                      </div>
                    ) : (
                      <div className="mt-1 text-[var(--ink-3)]">暂无通过记录</div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </motion.div>

      {/* Problem-specific Sandbag Warning Callout */}
      {opSandbagMap.size > 0 && (
        <div data-kubai-trigger="" className="flex flex-wrap items-center gap-2 rounded-[12px] border border-[var(--signal-border)] bg-[var(--signal-surface)] px-3.5 py-2.5 text-[12px]">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--signal)]">
            <TriangleAlert size={15} variant="soft" color="#ef5b5b" trigger="parent" />
            本题藏分预警（{opSandbagMap.size} 队）：
          </span>
          {[...opSandbagMap.values()].slice(0, 8).map(({ team, item }) => (
            <button
              key={team.team.teamKey}
              type="button"
              onClick={() => (onOpenTeamHistory ?? onOpenTeam)(team.team.teamKey)}
              className="num cursor-pointer rounded-[7px] border border-[var(--signal-border)] bg-[var(--card)] px-2 py-0.5 text-[11px] text-[var(--ink)] transition-colors hover:border-[var(--signal)]"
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

      {/* tablecn Search & Filter Toolbar */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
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
              <Button
                variant="default"
                size="sm"
                active={hideFailed}
                aria-pressed={hideFailed}
                onClick={() => {
                  setHideFailed((v) => !v);
                  setLimit(100);
                }}
              >
                <EyeOff size={14} strokeWidth={1.85} variant="line-duo" trigger="auto" />
                <span>隐藏未过 ({failedCount})</span>
              </Button>
            )}
            <Button
              variant="default"
              size="sm"
              active={onlyStarred}
              aria-pressed={onlyStarred}
              onClick={() => {
                setOnlyStarred((v) => !v);
                setLimit(100);
              }}
            >
              <Star size={14} strokeWidth={1.85} variant={onlyStarred ? 'fill' : 'line-duo'} trigger="auto" />
              <span>仅看关注{starSet.size ? ` (${starSet.size})` : ''}</span>
            </Button>
            <select
              value={sortKey}
              onChange={(e) => {
                const next = e.target.value as ProbSortKey;
                setSortKey(next);
                setSortAsc(next.startsWith('case:'));
                setLimit(100);
              }}
              aria-label="单题排序方式"
              className="editorial-input h-8 py-1 text-[12px] md:hidden"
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

        <div className="flex items-center gap-2">
          {sortKey !== 'score' || sortAsc ? (
            <button
              type="button"
              onClick={resetSort}
              className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-medium text-[var(--ink)] hover:underline"
            >
              <RotateCcw size={12} strokeWidth={2} trigger="auto" />
              <span>恢复默认排序</span>
            </button>
          ) : (
            <span className="num hidden text-[11.5px] text-[var(--ink-3)] xl:inline">
              {scoringScope === 'visible_only' ? (
                <>
                  仅公开 {visible.length}/{meta.totalTestcases} 点实时判分 ·{' '}
                  <span className="text-[var(--pass)]">绿≤1.05×</span> / 灰≤1.3× /{' '}
                  <span className="text-[var(--gold)]">黄≤2.0×</span> /{' '}
                  <span className="text-[var(--signal)]">红&gt;2.0×</span>
                </>
              ) : (
                <>
                  est_hid = ({meta.totalTestcases}×得分 − {visible.length}×公开) /{' '}
                  {Math.max(1, meta.totalTestcases - visible.length)} · ≤1.05×{' '}
                  <span className="text-[var(--pass)]">绿标</span>
                </>
              )}
            </span>
          )}
          <div className="hidden md:block">
            <DataTableViewOptions columns={viewColumns} onReset={() => setColumnVisibility({})} />
          </div>
        </div>
      </div>

      {/* Problem Ranking Table */}
      <div className="sb-surface overflow-hidden">
        {board.error && (!board.stale || board.rows.length === 0 || Date.now() - board.fetchedAt >= 180_000) && (
          <div
            className="border-b border-[var(--border)] bg-[var(--gold-soft)] px-4 py-2 text-[12px] text-[var(--gold)]"
            title={board.error}
          >
            {board.stale && board.rows.length > 0
              ? `上游接口暂时限流波动，当前展示 ${Math.max(1, Math.round((Date.now() - board.fetchedAt) / 60_000))} 分钟前完整缓存，稍后自动恢复同步`
              : `该题抓取失败：${board.error}`}
          </div>
        )}
        {board.truncated && (
          <div className="border-b border-[var(--border)] bg-[var(--surface-muted)] px-4 py-2 text-[12px] text-[var(--ink-2)]">
            该题上榜队伍共 <span className="num font-semibold text-[var(--ink)]">{fmtInt(board.reportedTotal)}</span> 支，当前已拉取前{' '}
            <span className="num font-semibold text-[var(--ink)]">{fmtInt(board.rows.length)}</span> 名。
          </div>
        )}

        {!shown.length ? (
          <EmptyState>没有找到匹配的记录</EmptyState>
        ) : !isDesktop ? (
            /* Mobile Zero-Horizontal-Scroll Cards (unmounted on desktop) */
            <div className="divide-y divide-[var(--border)]">
              {shown.map((r) => {
                const starred = starSet.has(r.teamKey);
                const selected = Boolean(rowSelection[r.teamKey]);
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
                    className={cn(
                      'cv-row cursor-pointer px-3 py-3 transition-colors active:bg-[var(--surface-hover)]',
                      selected && 'bg-[var(--gold-soft)]/50',
                      !selected && starred && 'bg-[var(--signal-surface)]/75',
                      failed && !starred && !selected && 'opacity-75',
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-2">
                        <div className="flex items-center gap-1 pt-0.5" onClick={(e) => e.stopPropagation()}>
                          <Checkbox
                            aria-label={`选择 ${r.name}`}
                            checked={selected}
                            onCheckedChange={(c) => toggleKeySelected(r.teamKey, Boolean(c))}
                          />
                          <StarButton on={starred} onClick={() => toggle(r.teamKey)} label={r.name} />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <RankMark rank={r.rank} />
                            <span className="truncate text-[13.5px] font-semibold text-[var(--ink)]">{r.name}</span>
                            {r.rank === 1 && r.score > 0 && <CrownPill bonus={meta.difficulty * 10} />}
                            {r.status && r.status !== 'Pass' && (
                              <span className="num rounded-[5px] border border-[var(--border)] bg-[var(--surface-muted)] px-1 py-0.5 text-[10px] font-medium text-[var(--ink-2)]">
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
                                className="num cursor-pointer rounded-[5px] border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1.5 py-[2px] text-[10px] font-semibold text-[var(--signal)]"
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
                        <div className={cn('text-[15px] leading-tight font-semibold', failed ? 'text-[var(--ink-3)]' : 'text-[var(--ink)]')}>
                          {fmtScore(r.score)}
                        </div>
                        <div className="mt-0.5 text-[10px] text-[var(--ink-3)]">加权 {fmtScore(r.score * meta.difficulty)}</div>
                      </div>
                    </div>

                    <div className="num mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 pl-12 text-[11px] text-[var(--ink-2)]">
                      {scoringScope === 'all_50' ? (
                        <span>
                          est_hid{' '}
                          <strong className={eff.estHid != null ? 'text-[var(--ink)]' : 'text-[var(--ink-3)]'}>
                            {fmtScore(eff.estHid)}
                          </strong>
                          {estGap != null && (
                            <span
                              className={cn(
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

                    {visible.length > 0 &&
                      (isMultiCase ? (
                        <div className="mt-2 space-y-1 pl-12">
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
                                className="num rounded-[7px] border border-[var(--border)] bg-[var(--background)] px-1 py-1 text-center leading-tight"
                              >
                                <div className="text-[9.5px] text-[var(--ink-3)]">C{tc.index}</div>
                                {pass ? (
                                  <>
                                    <div className="mt-0.5 truncate text-[10.5px] font-medium text-[var(--ink)]">
                                      {fmtUs(m?.time).replace(' μs', 'μs')}
                                    </div>
                                    <div
                                      className={cn(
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
        ) : (
            /* Desktop TanStack Table v9 (unmounted on mobile) */
            <div className="overflow-x-auto">
              <table className={cn('w-full border-collapse text-left text-[12.5px]', isMultiCase ? 'min-w-[840px]' : 'min-w-[1000px]')}>
                <thead>
                  {table.getHeaderGroups().map((hg) => (
                    <tr key={hg.id} className="border-b border-[var(--border)] bg-[var(--background)]/40">
                      {hg.headers.map((header) => {
                        const id = header.column.id;
                        return (
                          <th
                            key={header.id}
                            className={cn(
                              'py-2.5 align-top font-medium',
                              id === 'select' && 'w-10 pl-3.5 pr-1 align-middle',
                              id === 'star' && 'w-8 px-0.5 align-middle',
                              id === 'rank' && 'w-14 px-2 align-middle',
                              id === 'team' && 'px-2 align-middle',
                              id === 'score' && 'px-2 text-right',
                              id === 'derived' && 'px-2 text-right',
                              id === 'visEff' && 'px-2 text-right',
                              id === 'heatmap' && 'px-3',
                              id.startsWith('case_') && 'px-2 text-right',
                              id === 'time' && 'pl-2 pr-4 text-right',
                            )}
                          >
                            {header.isPlaceholder ? null : <table.FlexRender header={header} />}
                          </th>
                        );
                      })}
                    </tr>
                  ))}
                </thead>
                <tbody data-kubai-still="">
                  {table.getRowModel().rows.map((row) => {
                    const r = row.original;
                    const starred = starSet.has(r.teamKey);
                    const selected = row.getIsSelected();
                    const failed = isRowFailed(r);
                    return (
                      <tr
                        key={`${row.id}-${r.rank}`}
                        onClick={() => onOpenTeam(r.teamKey)}
                        className={cn(
                          'cv-row cursor-pointer border-b border-[var(--border)]/80 transition-colors duration-[100ms] last:border-b-0 hover:bg-[var(--surface-hover)]',
                          selected && 'bg-[var(--gold-soft)]/50 hover:bg-[var(--gold-soft)]/70',
                          !selected && starred && 'bg-[var(--signal-surface)]/70',
                          failed && !starred && !selected && 'opacity-75',
                        )}
                      >
                        {row.getAllCells().map((cell) => {
                          if (!cell.column.getIsVisible()) return null;
                          const id = cell.column.id;
                          return (
                            <td
                              key={cell.id}
                              className={cn(
                                'py-2.5 align-middle',
                                id === 'select' && 'pl-3.5 pr-1',
                                id === 'star' && 'px-0.5',
                                id === 'rank' && 'px-2',
                                id === 'team' && 'px-2',
                                id === 'score' && 'px-2',
                                id === 'derived' && 'px-2',
                                id === 'visEff' && 'px-2',
                                id === 'heatmap' && 'px-3',
                                id.startsWith('case_') && 'px-2',
                                id === 'time' && 'pl-2 pr-4',
                              )}
                            >
                              <table.FlexRender cell={cell} />
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
        )}

        {filtered.length > limit && (
          <div className="border-t border-[var(--border)] px-4 py-3 text-center">
            <Button variant="default" size="sm" onClick={() => setLimit((n) => n + 150)}>
              加载更多（已显示 {shown.length} / {filtered.length}）
            </Button>
          </div>
        )}
      </div>

      {/* tablecn Floating Bulk Action Bar */}
      <DataTableFloatingBar
        selectedCount={selectedKeys.length}
        allStarred={allSelectedStarred}
        canCompare={selectedRows.length === 2 && Boolean(onCompareTeams)}
        onCompare={handleBatchCompare}
        onToggleStar={handleBatchStar}
        onExportCsv={() => exportCsv(selectedRows, 'selected')}
        onClear={clearSelection}
      />
    </div>
  );
}
