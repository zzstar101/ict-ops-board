import {
  columnVisibilityFeature,
  createColumnHelper,
  rowSelectionFeature,
  tableFeatures,
  useTable,
  type ColumnVisibilityState,
  type RowSelectionState,
} from '@tanstack/react-table';
import { ArrowDown, ArrowUp, ArrowUpRight, Download, RotateCcw } from 'kubai-icons-react/line';
import { motion } from 'motion/react';
import { useCallback, useMemo, useState } from 'react';
import { csvFilename, totalRowsToCsv } from '../../shared/csv.ts';
import { fmtInt, fmtScore, timeAgo, toMs } from '../../shared/format.ts';
import { problemBatchOf, searchTotalRows, type SandbagSuspectTeam } from '../../shared/insights.ts';
import { dailyTeamQuotaForTime } from '../../shared/schedule.ts';
import type { ProblemBatch, ProblemBoard, Snapshot, TotalRow } from '../../shared/types.ts';
import { downloadCsv, hit } from '../lib/api.ts';
import { cn } from '../lib/cn.ts';
import { useIsDesktop } from '../lib/hooks.ts';
import { CHANGE_TTL_MS, changesStore } from '../lib/live.tsx';
import { useStars } from '../lib/stars.ts';
import { toast } from '../lib/toast.ts';
import type { TotalFilterParam } from '../router.tsx';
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
import { CrownPill, EmptyState, RankMark, StarButton } from './ui.tsx';

export type TotalSortKey = 'score' | 'weighted' | 'pass' | 'subs' | 'recent' | `op:${string}`;
export type ViewMode = 'spark' | 'matrix';
type BatchScope = 'all' | ProblemBatch;

const totalTableFeatures = tableFeatures({
  columnVisibilityFeature,
  rowSelectionFeature,
});

const columnHelper = createColumnHelper<typeof totalTableFeatures, TotalRow>();

const HIDEABLE_COLUMN_LABELS: Record<string, string> = {
  spark: '得分轮廓',
  pass: '通过题数',
  subs: '提交次数',
  gap: '距上一档',
};

export function TotalBoardTable({
  snap,
  query,
  filter,
  mode,
  sandbagSuspects = [],
  penaltiesCount = 0,
  onQuery,
  onFilter,
  onMode,
  onOpenTeam,
  onOpenTeamHistory,
  onCompareTeams,
  onOpenPenalties,
  onPickProblem,
}: {
  snap: Snapshot;
  query: string;
  filter: TotalFilterParam;
  mode: ViewMode;
  sandbagSuspects?: SandbagSuspectTeam[];
  penaltiesCount?: number;
  onQuery: (q: string) => void;
  onFilter: (f: TotalFilterParam) => void;
  onMode: (m: ViewMode) => void;
  onOpenTeam: (teamKey: string) => void;
  onOpenTeamHistory?: (teamKey: string) => void;
  onCompareTeams?: (keyA: string, keyB: string) => void;
  onOpenPenalties?: () => void;
  onPickProblem: (slug: string) => void;
}) {
  const [sortKey, setSortKey] = useState<TotalSortKey>('score');
  const [sortAsc, setSortAsc] = useState(false);
  const [limit, setLimit] = useState(60);
  const [batchScope, setBatchScope] = useState<BatchScope>('all');
  const [columnVisibility, setColumnVisibility] = useState<ColumnVisibilityState>({});
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const isDesktop = useIsDesktop();

  const { set: starSet, toggle, addMany, removeMany } = useStars();
  const changes = changesStore.use();
  const quota = dailyTeamQuotaForTime();

  const firstProblems = useMemo(() => snap.problems.filter((p) => problemBatchOf(p.meta) === 'first'), [snap.problems]);
  const secondProblems = useMemo(() => snap.problems.filter((p) => problemBatchOf(p.meta) === 'second'), [snap.problems]);
  const hasBothBatches = firstProblems.length > 0 && secondProblems.length > 0;
  const activeScope: BatchScope = hasBothBatches ? batchScope : 'all';
  const visibleProblems = useMemo(
    () => (activeScope === 'first' ? firstProblems : activeScope === 'second' ? secondProblems : snap.problems),
    [activeScope, firstProblems, secondProblems, snap.problems],
  );
  const probCount = visibleProblems.length;

  const suspectMap = useMemo(
    () => new Map(sandbagSuspects.map((s) => [s.team.teamKey, s])),
    [sandbagSuspects],
  );

  const setSort = useCallback((key: TotalSortKey, asc: boolean) => {
    setSortKey(key);
    setSortAsc(asc);
    setLimit(120);
  }, []);

  const resetSort = useCallback(() => {
    setSortKey('score');
    setSortAsc(false);
  }, []);

  const toggleSort = useCallback(
    (key: TotalSortKey) => {
      if (sortKey === key) {
        if (key === 'score') {
          setSortAsc((a) => !a);
        } else if (!sortAsc) {
          setSortAsc(true);
        } else {
          setSortKey('score');
          setSortAsc(false);
        }
      } else {
        setSortKey(key);
        setSortAsc(false);
      }
      setLimit(120);
    },
    [sortKey, sortAsc],
  );

  const sortDirOf = useCallback(
    (key: TotalSortKey): SortDir => (sortKey === key ? (sortAsc ? 'asc' : 'desc') : false),
    [sortKey, sortAsc],
  );

  const recentDiffs = useMemo(() => {
    const now = Date.now();
    const map = new Map<string, { scoreDelta: number; rankDelta: number }>();
    for (const c of changes) {
      if (c.boardId !== 'total' || c.kind === 'tbest' || now - c.detectedAt > CHANGE_TTL_MS) continue;
      if (map.has(c.teamKey)) continue;
      map.set(c.teamKey, {
        scoreDelta: c.prevScore != null ? c.score - c.prevScore : c.score,
        rankDelta: c.prevRank != null ? c.prevRank - c.rank : 0,
      });
    }
    return map;
  }, [changes]);

  const filtered = useMemo(() => {
    let rows = searchTotalRows(snap.total.rows, query);
    if (filter === 'full') {
      rows = rows.filter((r) => {
        if (activeScope === 'all') return snap.problems.length > 0 && r.passCount >= snap.problems.length;
        return visibleProblems.length > 0 && visibleProblems.every((p) => (r.problems[p.meta.slug]?.score ?? 0) > 0);
      });
    } else if (filter === 'leaders') rows = rows.filter((r) => r.leaderCount > 0);
    else if (filter === 'sandbag') rows = rows.filter((r) => suspectMap.has(r.teamKey));
    else if (filter === 'starred') rows = rows.filter((r) => starSet.has(r.teamKey));

    if (sortKey === 'score' && !sortAsc) return rows;

    const dir = sortAsc ? 1 : -1;
    const sorted = [...rows];
    sorted.sort((a, b) => {
      if (sortKey === 'score') return (a.score - b.score) * dir || a.rank - b.rank;
      if (sortKey === 'weighted') return (a.weightedScore - b.weightedScore) * dir || a.rank - b.rank;
      if (sortKey === 'pass') return (a.passCount - b.passCount) * dir || b.score - a.score;
      if (sortKey === 'subs') return (a.submissionCount - b.submissionCount) * dir || a.rank - b.rank;
      if (sortKey === 'recent') {
        const ta = toMs(a.latestSubmitAt) ?? 0;
        const tb = toMs(b.latestSubmitAt) ?? 0;
        return (ta - tb) * dir || a.rank - b.rank;
      }
      if (sortKey.startsWith('op:')) {
        const slug = sortKey.slice(3);
        const sa = a.problems[slug]?.score ?? -1;
        const sb = b.problems[slug]?.score ?? -1;
        if (sa === -1 && sb === -1) return a.rank - b.rank;
        if (sa === -1) return 1;
        if (sb === -1) return -1;
        return (sa - sb) * dir || a.rank - b.rank;
      }
      return a.rank - b.rank;
    });
    return sorted;
  }, [snap.total.rows, snap.problems.length, visibleProblems, activeScope, query, filter, starSet, suspectMap, sortKey, sortAsc]);

  const shown = useMemo(() => filtered.slice(0, limit), [filtered, limit]);
  const topScore = snap.total.rows[0]?.score ?? 0;
  const secondScore = snap.total.rows[1]?.score ?? null;
  const isFiltered = Boolean(query || filter !== 'all');
  const isDefaultOrder = sortKey === 'score' && !sortAsc && !isFiltered;

  const rowMap = useMemo(() => new Map(snap.total.rows.map((r) => [r.teamKey, r])), [snap.total.rows]);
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

  const hideColumn = useCallback((id: string) => {
    setColumnVisibility((prev) => ({ ...prev, [id]: false }));
  }, []);

  const columns = useMemo(
    () =>
      columnHelper.columns([
        columnHelper.display({
          id: 'select',
          enableHiding: false,
          header: ({ table }) => (
            <div className="flex items-center justify-center" onClick={(e) => e.stopPropagation()}>
              <Checkbox
                aria-label="全选当前页队伍"
                checked={table.getIsAllRowsSelected()}
                indeterminate={table.getIsSomeRowsSelected() && !table.getIsAllRowsSelected()}
                onCheckedChange={(checked) => table.toggleAllRowsSelected(Boolean(checked))}
              />
            </div>
          ),
          cell: ({ row }) => (
            <div className="flex items-center justify-center" onClick={(e) => e.stopPropagation()}>
              <Checkbox
                aria-label={`选择 ${row.original.name}`}
                checked={row.getIsSelected()}
                onCheckedChange={(checked) => row.toggleSelected(Boolean(checked))}
              />
            </div>
          ),
        }),
        columnHelper.display({
          id: 'star',
          enableHiding: false,
          header: () => null,
          cell: ({ row }) => {
            const r = row.original;
            return <StarButton on={starSet.has(r.teamKey)} onClick={() => toggle(r.teamKey)} label={r.name} />;
          },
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
          header: () => (
            <DataTableColumnHeader
              title="队伍 / 最近活跃"
              sorted={sortDirOf('recent')}
              onSortDesc={() => setSort('recent', false)}
              onSortAsc={() => setSort('recent', true)}
              onClearSort={resetSort}
            />
          ),
          cell: ({ row }) => {
            const r = row.original;
            const diff = recentDiffs.get(r.teamKey);
            const suspect = suspectMap.get(r.teamKey);
            return (
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium text-[var(--ink)]">{r.name}</span>
                  <CrownPill bonus={r.leaderBonus} count={r.leaderCount} />
                  {suspect && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        (onOpenTeamHistory ?? onOpenTeam)(r.teamKey);
                      }}
                      title={`疑似藏分：${suspect.items
                        .map((x) => `${x.title}(${x.peakScore != null ? `峰${x.peakScore.toFixed(1)}` : `现${x.currentStatus}`})`)
                        .join('、')} · 估算亮牌 ${fmtScore(suspect.estimatedScore)}（约 #${suspect.estimatedRank}）`}
                      className="num cursor-pointer rounded-[5px] border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1.5 py-[2px] text-[10px] font-semibold leading-none text-[var(--signal)] hover:underline"
                    >
                      藏分 估#{suspect.estimatedRank}
                    </button>
                  )}
                  {diff && diff.scoreDelta > 0 && (
                    <span className="num rounded-[5px] bg-[var(--pass-soft)] px-1.5 py-[2px] text-[10px] font-semibold text-[var(--pass)]">
                      +{fmtScore(diff.scoreDelta)}
                    </span>
                  )}
                </div>
                <div className="num mt-0.5 text-[11px] text-[var(--ink-3)]">
                  {r.displayId != null ? `ID ${r.displayId}` : ''}
                  {r.latestSubmitAt ? `${r.displayId != null ? ' · ' : ''}更新于 ${timeAgo(r.latestSubmitAt)}` : ''}
                </div>
              </div>
            );
          },
        }),
        columnHelper.accessor('score', {
          id: 'score',
          enableHiding: false,
          header: () => (
            <div className="flex items-center justify-end gap-2">
              <DataTableColumnHeader
                title="加权总分"
                align="right"
                sorted={sortDirOf('score')}
                onSortDesc={() => setSort('score', false)}
                onSortAsc={() => setSort('score', true)}
                onClearSort={resetSort}
              />
              <button
                type="button"
                onClick={() => toggleSort('weighted')}
                className={cn(
                  'num cursor-pointer rounded-[5px] px-1 py-0.5 text-[10.5px] transition-colors hover:bg-[var(--flat-face)] hover:text-[var(--ink)]',
                  sortKey === 'weighted' ? 'font-semibold text-[var(--ink)]' : 'text-[var(--ink-3)]',
                )}
                title="按不含榜首奖励的基础加权分排序"
              >
                基础{sortKey === 'weighted' ? (sortAsc ? '↑' : '↓') : ''}
              </button>
            </div>
          ),
          cell: ({ row }) => {
            const r = row.original;
            return (
              <div className="num text-right">
                <div className="text-[14px] font-semibold text-[var(--ink)]">{fmtScore(r.score)}</div>
                {(r.leaderBonus > 0 || sortKey === 'weighted') && (
                  <div className="text-[10.5px] text-[var(--ink-3)]">基础 {fmtScore(r.weightedScore)}</div>
                )}
              </div>
            );
          },
        }),
        columnHelper.display({
          id: 'spark',
          header: () => (
            <span className="text-[11.5px] font-medium text-[var(--ink-2)]">{probCount} 题得分轮廓</span>
          ),
          cell: ({ row }) => <Sparkbar row={row.original} problems={visibleProblems} />,
        }),
        columnHelper.accessor('passCount', {
          id: 'pass',
          header: () => (
            <DataTableColumnHeader
              title="通过"
              align="right"
              canHide
              sorted={sortDirOf('pass')}
              onSortDesc={() => setSort('pass', false)}
              onSortAsc={() => setSort('pass', true)}
              onClearSort={resetSort}
              onHide={() => hideColumn('pass')}
            />
          ),
          cell: ({ row }) => {
            const r = row.original;
            const full = snap.problems.length > 0 && r.passCount >= snap.problems.length;
            return (
              <div
                className="num text-right"
                title={r.attemptCount > r.passCount ? `已通过 ${r.passCount} 题 · 已尝试 ${r.attemptCount} 题` : undefined}
              >
                <span className={full ? 'font-semibold text-[var(--pass)]' : 'text-[var(--ink-2)]'}>
                  {r.passCount}/{snap.problems.length}
                </span>
                {r.attemptCount > r.passCount && (
                  <div className="text-[10px] text-[var(--ink-3)]">尝 {r.attemptCount}</div>
                )}
              </div>
            );
          },
        }),
        columnHelper.accessor('submissionCount', {
          id: 'subs',
          header: () => (
            <DataTableColumnHeader
              title="提交"
              align="right"
              canHide
              sorted={sortDirOf('subs')}
              onSortDesc={() => setSort('subs', false)}
              onSortAsc={() => setSort('subs', true)}
              onClearSort={resetSort}
              onHide={() => hideColumn('subs')}
            />
          ),
          cell: ({ row }) => {
            const r = row.original;
            return (
              <div
                className="num text-right text-[12px] text-[var(--ink-2)]"
                title={r.todaySubs != null ? `北京时间今日已提交 ${r.todaySubs} 次（${quota.label}）` : undefined}
              >
                <div>{fmtInt(r.submissionCount)}</div>
                {r.todaySubs != null && r.todaySubs > 0 && (
                  <div
                    className={cn(
                      'text-[10px]',
                      quota.sharedTeamCap && r.todaySubs >= 90
                        ? 'font-semibold text-[var(--signal)]'
                        : quota.sharedTeamCap && r.todaySubs >= 75
                          ? 'text-[var(--gold)]'
                          : 'text-[var(--ink-3)]',
                    )}
                  >
                    今 {r.todaySubs}
                    {quota.sharedTeamCap ? `/${quota.quota}` : ''}
                  </div>
                )}
              </div>
            );
          },
        }),
        columnHelper.display({
          id: 'gap',
          header: () => <div className="text-right text-[11.5px] font-medium text-[var(--ink-2)]">距上一档</div>,
          cell: ({ row }) => {
            const r = row.original;
            const prev = row.index > 0 ? shown[row.index - 1] : null;
            const gapLabel =
              r.rank === 1
                ? secondScore != null
                  ? `领先 +${fmtScore(r.score - secondScore)}`
                  : '领跑'
                : prev && isDefaultOrder
                  ? `-${fmtScore(Math.max(0, prev.score - r.score))}`
                  : `-${fmtScore(Math.max(0, topScore - r.score))}`;
            return (
              <div
                className={cn(
                  'num text-right text-[12px]',
                  r.rank === 1 ? 'font-semibold text-[var(--gold)]' : 'text-[var(--ink-3)]',
                )}
              >
                {gapLabel}
              </div>
            );
          },
        }),
      ]),
    [
      starSet,
      toggle,
      sortDirOf,
      setSort,
      resetSort,
      toggleSort,
      sortKey,
      sortAsc,
      recentDiffs,
      suspectMap,
      onOpenTeamHistory,
      onOpenTeam,
      probCount,
      visibleProblems,
      snap.problems.length,
      quota,
      hideColumn,
      shown,
      secondScore,
      isDefaultOrder,
      topScore,
    ],
  );

  const table = useTable({
    features: totalTableFeatures,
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

  const viewColumns: ColumnToggleItem[] = useMemo(
    () =>
      Object.entries(HIDEABLE_COLUMN_LABELS).map(([id, label]) => ({
        id,
        label,
        visible: columnVisibility[id] !== false,
        onToggle: (next) => setColumnVisibility((prev) => ({ ...prev, [id]: next })),
      })),
    [columnVisibility],
  );

  const exportCsv = (rowsToExport?: TotalRow[], suffix?: string) => {
    hit({ k: 'csv', t: 'total' });
    const list = rowsToExport ?? (isFiltered ? filtered : snap.total.rows);
    const csv = totalRowsToCsv(list, snap.problems);
    const filename = csvFilename('total', suffix ?? (isFiltered ? 'filtered' : ''));
    downloadCsv(csv, filename);
    toast.success('已导出总榜 CSV', `共 ${fmtInt(list.length)} 支队伍 → ${filename}`);
  };

  const handleBatchStar = () => {
    if (!selectedKeys.length) return;
    if (allSelectedStarred) {
      const n = removeMany(selectedKeys);
      toast.info(`已取消关注 ${n} 支队伍`);
    } else {
      const n = addMany(selectedKeys);
      toast.success(`已关注 ${n} 支队伍`, '已在顶部关注栏置顶并开启实时对比');
    }
  };

  const handleBatchCompare = () => {
    if (selectedRows.length !== 2 || !onCompareTeams) return;
    onCompareTeams(selectedRows[0]!.teamKey, selectedRows[1]!.teamKey);
    clearSelection();
  };

  const filterOptions: SegmentedOption<TotalFilterParam>[] = [
    { value: 'all', label: '全部' },
    { value: 'full', label: `${probCount}题全通` },
    { value: 'leaders', label: '手握榜首' },
    ...(sandbagSuspects.length > 0
      ? [{ value: 'sandbag' as const, label: '藏分预警', count: sandbagSuspects.length }]
      : []),
    { value: 'starred', label: '已关注', count: starSet.size },
  ];

  const batchOptions: SegmentedOption<BatchScope>[] = [
    { value: 'all', label: '全部', count: snap.problems.length },
    { value: 'first', label: '第一批', count: firstProblems.length },
    { value: 'second', label: '第二批', count: secondProblems.length },
  ];

  const viewOptions: SegmentedOption<ViewMode>[] = [
    { value: 'spark', label: '轮廓视图' },
    { value: 'matrix', label: `${probCount}题矩阵` },
  ];

  return (
    <div className="space-y-3">
      {/* Unified Precision Table Workbench */}
      <div className="sb-surface overflow-hidden">
        {/* Integrated Toolbar Header */}
        <div className="flex flex-col gap-2.5 border-b border-[var(--border)] bg-[var(--background)]/40 px-3 py-2.5 sm:px-4 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between">
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <SearchBox
              value={query}
              onValue={(q) => {
                onQuery(q);
                setLimit(120);
              }}
              placeholder="筛选当前榜单队伍…"
              className="w-full sm:w-56"
              ariaLabel="筛选队伍"
            />

            <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:overflow-visible sm:pb-0">
              <SegmentedControl
                layoutId="total-filter-pill"
                value={filter}
                onValueChange={(next) => {
                  onFilter(next);
                  setLimit(120);
                }}
                options={filterOptions}
                ariaLabel="总榜筛选"
              />
              {onOpenPenalties && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onOpenPenalties}
                  title="查看基于公开榜单差分观测到的撤分 / 离榜队伍（含变动前分数与历史最高分）"
                  className="hidden text-[var(--signal)] hover:bg-[var(--signal-soft)] hover:text-[var(--signal)] sm:inline-flex"
                >
                  <span>撤分/离榜</span>
                  {penaltiesCount > 0 && <span className="num text-[11px]">({penaltiesCount})</span>}
                  <ArrowUpRight size={14} strokeWidth={1.9} trigger="auto" />
                </Button>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 lg:justify-end">
            <div className="flex flex-wrap items-center gap-2">
              <span className="num hidden items-center gap-1 rounded-[7px] border border-[var(--border)] bg-[var(--card)]/70 px-2 py-1 text-[11px] text-[var(--ink-3)] xl:inline-flex">
                <strong className="font-semibold text-[var(--ink)]">
                  <NumberTicker value={filtered.length} />
                </strong>
                <span>队</span>
              </span>
              {(sortKey !== 'score' || sortAsc) && (
                <button
                  type="button"
                  onClick={resetSort}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-[8px] border border-[var(--border)] bg-[var(--card)] px-2 py-1 text-[11.5px] font-medium text-[var(--ink-2)] transition-colors hover:text-[var(--ink)]"
                >
                  <RotateCcw size={12} strokeWidth={2} trigger="auto" />
                  <span>重置排序</span>
                </button>
              )}
              {hasBothBatches && (
                <SegmentedControl
                  layoutId="total-batch-pill"
                  value={activeScope}
                  onValueChange={setBatchScope}
                  options={batchOptions}
                  ariaLabel="题目批次范围"
                />
              )}
              <SegmentedControl
                layoutId="total-view-pill"
                value={mode}
                onValueChange={onMode}
                options={viewOptions}
                ariaLabel="总榜视图模式"
              />
            </div>

            <div className="flex items-center gap-1.5">
              {mode === 'spark' && (
                <>
                  <select
                    value={sortKey.startsWith('op:') ? 'score' : sortKey}
                    onChange={(e) => {
                      const next = e.target.value as TotalSortKey;
                      setSortKey(next);
                      setSortAsc(false);
                      setLimit(120);
                    }}
                    aria-label="总榜排序方式"
                    className="editorial-input h-8 py-1 text-[12px] md:hidden"
                  >
                    <option value="score">按加权总分</option>
                    <option value="weighted">按基础加权</option>
                    <option value="pass">按通过题数</option>
                    <option value="subs">按提交次数</option>
                    <option value="recent">按最近活跃</option>
                  </select>
                  <div className="hidden md:block">
                    <DataTableViewOptions
                      columns={viewColumns}
                      onReset={() => setColumnVisibility({})}
                    />
                  </div>
                </>
              )}

              {onOpenPenalties && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onOpenPenalties}
                  title="查看撤分 / 离榜队伍"
                  className="px-2 text-[var(--signal)] hover:bg-[var(--signal-soft)] hover:text-[var(--signal)] sm:hidden"
                >
                  <span>撤分/离榜</span>
                  <ArrowUpRight size={13} strokeWidth={1.9} trigger="auto" />
                </Button>
              )}

              <Button
                variant="default"
                size="sm"
                onClick={() => exportCsv()}
                title={
                  isFiltered
                    ? `导出当前筛选出的 ${filtered.length} 支队伍（UTF-8 CSV）`
                    : `导出完整总榜与全部 ${probCount} 道算子得分（UTF-8 CSV）`
                }
              >
                <Download size={14} strokeWidth={1.85} variant="line-duo" trigger="auto" />
                <span>CSV{isFiltered ? ` (${filtered.length})` : ''}</span>
              </Button>
            </div>
          </div>
        </div>

        {!shown.length ? (
          <EmptyState>没有符合条件的队伍</EmptyState>
        ) : (
          <motion.div
            key={mode}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
          >
            {/* Mobile Card List (spark mode, zero horizontal scroll; unmounted on desktop) */}
            {!isDesktop && mode === 'spark' && (
              <div className="divide-y divide-[var(--border)]">
                {shown.map((r, i) => {
                  const prev = i > 0 ? shown[i - 1] : null;
                  const diff = recentDiffs.get(r.teamKey);
                  const starred = starSet.has(r.teamKey);
                  const selected = Boolean(rowSelection[r.teamKey]);
                  const suspect = suspectMap.get(r.teamKey);
                  const gapLabel =
                    r.rank === 1
                      ? secondScore != null
                        ? `领先 +${fmtScore(r.score - secondScore)}`
                        : '领跑'
                      : prev && isDefaultOrder
                        ? `-${fmtScore(Math.max(0, prev.score - r.score))}`
                        : `-${fmtScore(Math.max(0, topScore - r.score))}`;

                  return (
                    <div
                      key={r.teamKey}
                      onClick={() => onOpenTeam(r.teamKey)}
                      className={cn(
                        'cv-row cursor-pointer px-3 py-3 transition-colors active:bg-[var(--surface-hover)]',
                        selected && 'bg-[var(--gold-soft)]/55',
                        !selected && starred && 'bg-[var(--signal-surface)]/75',
                        diff && 'flash-row',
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
                              <CrownPill bonus={r.leaderBonus} count={r.leaderCount} />
                              {suspect && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    (onOpenTeamHistory ?? onOpenTeam)(r.teamKey);
                                  }}
                                  className="num cursor-pointer rounded-[5px] border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1.5 py-[2px] text-[10px] font-semibold leading-none text-[var(--signal)]"
                                >
                                  藏分 估#{suspect.estimatedRank}
                                </button>
                              )}
                              {diff && diff.scoreDelta > 0 && (
                                <span className="num rounded-[5px] bg-[var(--pass-soft)] px-1 py-[2px] text-[10px] font-semibold text-[var(--pass)]">
                                  +{fmtScore(diff.scoreDelta)}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="num shrink-0 text-right">
                          <div className="text-[15px] leading-tight font-semibold text-[var(--ink)]">
                            {fmtScore(r.score)}
                          </div>
                          <div
                            className={cn(
                              'mt-0.5 text-[10.5px]',
                              r.rank === 1 ? 'font-semibold text-[var(--gold)]' : 'text-[var(--ink-3)]',
                            )}
                          >
                            {r.leaderBonus > 0 ? `基础 ${fmtScore(r.weightedScore)}` : gapLabel}
                          </div>
                        </div>
                      </div>

                      <div className="mt-2 flex items-center justify-between gap-2 pl-7">
                        <Sparkbar row={r} problems={visibleProblems} hideAvgOnMobile />
                        <div className="num flex shrink-0 items-center gap-1.5 text-[11px] text-[var(--ink-3)]">
                          <span
                            className={
                              snap.problems.length > 0 && r.passCount >= snap.problems.length
                                ? 'font-semibold text-[var(--pass)]'
                                : 'text-[var(--ink-2)]'
                            }
                          >
                            {r.passCount}/{snap.problems.length}
                          </span>
                          <span>
                            {fmtInt(r.submissionCount)}提
                            {r.todaySubs != null && r.todaySubs > 0 && (
                              <span
                                className={
                                  quota.sharedTeamCap && r.todaySubs >= 85
                                    ? 'ml-0.5 font-semibold text-[var(--signal)]'
                                    : 'ml-0.5 text-[var(--ink-2)]'
                                }
                              >
                                (+{r.todaySubs})
                              </span>
                            )}
                          </span>
                          {r.latestSubmitAt && <span>{timeAgo(r.latestSubmitAt)}</span>}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Desktop Table (or Matrix on any width): Spark (TanStack Table v9) or Matrix */}
            {(isDesktop || mode === 'matrix') && (
            <div className="overflow-x-auto">
              {mode === 'spark' ? (
                <table className="w-full min-w-[760px] border-collapse text-left text-[13px]">
                  <thead>
                    {table.getHeaderGroups().map((hg) => (
                      <tr key={hg.id} className="border-b border-[var(--border)] bg-[var(--background)]/40">
                        {hg.headers.map((header) => {
                          const id = header.column.id;
                          return (
                            <th
                              key={header.id}
                              className={cn(
                                'py-2.5 font-medium',
                                id === 'select' && 'w-10 pl-3.5 pr-1',
                                id === 'star' && 'w-8 px-0.5',
                                id === 'rank' && 'w-14 px-2',
                                id === 'team' && 'px-2',
                                id === 'score' && 'px-2 text-right',
                                id === 'spark' && 'px-3',
                                id === 'pass' && 'px-2 text-right',
                                id === 'subs' && 'px-2 text-right',
                                id === 'gap' && 'pl-2 pr-4 text-right',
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
                      const diff = recentDiffs.get(r.teamKey);
                      const starred = starSet.has(r.teamKey);
                      const selected = row.getIsSelected();
                      return (
                        <tr
                          key={row.id}
                          onClick={() => onOpenTeam(r.teamKey)}
                          className={cn(
                            'cv-row group cursor-pointer border-b border-[var(--border-subtle)] transition-colors duration-[100ms] last:border-b-0 hover:bg-[var(--surface-hover)]',
                            r.rank === 1 && !selected && !starred && 'bg-gradient-to-r from-[var(--primary)]/[0.045] via-transparent to-transparent',
                            selected && 'bg-[var(--gold-soft)]/50 hover:bg-[var(--gold-soft)]/70',
                            !selected && starred && 'bg-[var(--signal-surface)]/70',
                            diff && 'flash-row',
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
                                  id === 'spark' && 'px-3',
                                  id === 'pass' && 'px-2',
                                  id === 'subs' && 'px-2',
                                  id === 'gap' && 'pl-2 pr-4',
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
              ) : (
                <table className="w-full min-w-[1060px] border-collapse text-left text-[12.5px]">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--background)]/40 text-[11px] font-medium text-[var(--ink-3)]">
                      <th className="w-9 bg-[var(--card)] py-2.5 pl-3 pr-1 sm:sticky sm:left-0 sm:z-10">
                        <div className="flex items-center justify-center">
                          <Checkbox
                            aria-label="全选当前页队伍"
                            checked={table.getIsAllRowsSelected()}
                            indeterminate={table.getIsSomeRowsSelected() && !table.getIsAllRowsSelected()}
                            onCheckedChange={(c) => table.toggleAllRowsSelected(Boolean(c))}
                          />
                        </div>
                      </th>
                      <th className="w-8 bg-[var(--card)] py-2.5 px-0.5 sm:sticky sm:left-9 sm:z-10"></th>
                      <th className="sticky left-0 z-10 w-12 bg-[var(--card)] py-2.5 px-1.5 sm:left-[68px]">#</th>
                      <th className="sticky left-12 z-10 min-w-[122px] border-r border-[var(--border)] bg-[var(--card)] py-2.5 px-2 sm:left-[116px] sm:min-w-[162px]">
                        队伍
                      </th>
                      <th className="py-2.5 px-2 text-right">
                        <button
                          type="button"
                          onClick={() => toggleSort('score')}
                          className="inline-flex cursor-pointer items-center gap-0.5 font-medium text-[var(--ink-2)] hover:text-[var(--ink)]"
                        >
                          <span>总分</span>
                          {sortKey === 'score' &&
                            (sortAsc ? (
                              <ArrowUp size={12} strokeWidth={2} trigger="none" />
                            ) : (
                              <ArrowDown size={12} strokeWidth={2} trigger="none" />
                            ))}
                        </button>
                      </th>
                      {visibleProblems.map((pb) => {
                        const opSortKey: TotalSortKey = `op:${pb.meta.slug}`;
                        const active = sortKey === opSortKey;
                        return (
                          <th key={pb.meta.slug} className="py-2 px-1.5 text-center">
                            <div className="inline-flex flex-col items-center">
                              <button
                                type="button"
                                onClick={() => toggleSort(opSortKey)}
                                className={cn(
                                  'inline-flex cursor-pointer items-center gap-0.5 rounded-[5px] px-1 py-0.5 transition-colors hover:bg-[var(--flat-face)] hover:text-[var(--ink)]',
                                  active ? 'font-semibold text-[var(--ink)]' : 'font-medium text-[var(--ink-2)]',
                                )}
                                title={`按 ${pb.meta.title} 得分排序`}
                              >
                                <span className="max-w-[76px] truncate">{pb.meta.title}</span>
                                {active &&
                                  (sortAsc ? (
                                    <ArrowUp size={11} strokeWidth={2} trigger="none" />
                                  ) : (
                                    <ArrowDown size={11} strokeWidth={2} trigger="none" />
                                  ))}
                              </button>
                              <div className="num flex items-center gap-1 text-[10px] text-[var(--ink-3)]">
                                <span>×{pb.meta.difficulty}</span>
                                <button
                                  type="button"
                                  onClick={() => onPickProblem(pb.meta.slug)}
                                  className="cursor-pointer hover:text-[var(--ink)]"
                                  title={`进入 ${pb.meta.title} 单题耗时榜`}
                                >
                                  ↗
                                </button>
                              </div>
                            </div>
                          </th>
                        );
                      })}
                    </tr>
                  </thead>
                  <tbody data-kubai-still="">
                    {shown.map((r) => {
                      const starred = starSet.has(r.teamKey);
                      const selected = Boolean(rowSelection[r.teamKey]);
                      const suspect = suspectMap.get(r.teamKey);
                      const stickyBg = selected
                        ? 'bg-[var(--gold-soft)]/50 group-hover:bg-[var(--gold-soft)]/70'
                        : starred
                          ? 'bg-[var(--signal-surface)] group-hover:bg-[var(--surface-hover)]'
                          : 'bg-[var(--card)] group-hover:bg-[var(--surface-hover)]';
                      return (
                        <tr
                          key={r.teamKey}
                          onClick={() => onOpenTeam(r.teamKey)}
                          className={cn(
                            'group cv-row cursor-pointer border-b border-[var(--border)]/80 transition-colors last:border-b-0 hover:bg-[var(--surface-hover)]',
                            selected && 'bg-[var(--gold-soft)]/45',
                            !selected && starred && 'bg-[var(--signal-surface)]/70',
                          )}
                        >
                          <td
                            className={cn('py-2 pl-3 pr-1 transition-colors sm:sticky sm:left-0 sm:z-10', stickyBg)}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="flex items-center justify-center">
                              <Checkbox
                                aria-label={`选择 ${r.name}`}
                                checked={selected}
                                onCheckedChange={(c) => toggleKeySelected(r.teamKey, Boolean(c))}
                              />
                            </div>
                          </td>
                          <td className={cn('py-2 px-0.5 transition-colors sm:sticky sm:left-9 sm:z-10', stickyBg)}>
                            <StarButton on={starred} onClick={() => toggle(r.teamKey)} label={r.name} />
                          </td>
                          <td className={cn('sticky left-0 z-10 py-2 px-1.5 transition-colors sm:left-[68px]', stickyBg)}>
                            <RankMark rank={r.rank} />
                          </td>
                          <td
                            className={cn(
                              'sticky left-12 z-10 max-w-[126px] truncate border-r border-[var(--border)] py-2 px-2 transition-colors sm:left-[116px] sm:max-w-[190px]',
                              stickyBg,
                            )}
                          >
                            <span className="font-medium text-[var(--ink)]">{r.name}</span>
                            {r.leaderBonus > 0 && (
                              <span className="ml-1.5">
                                <CrownPill bonus={r.leaderBonus} />
                              </span>
                            )}
                            {suspect && (
                              <span
                                className="num ml-1 rounded-[5px] border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1 py-0.5 text-[9.5px] font-semibold text-[var(--signal)]"
                                title={`疑似藏分 · 估算亮牌 #${suspect.estimatedRank} (${fmtScore(suspect.estimatedScore)})`}
                              >
                                藏分
                              </span>
                            )}
                          </td>
                          <td className="num py-2 px-2 text-right font-semibold text-[var(--ink)]">
                            {fmtScore(r.score)}
                          </td>
                          {visibleProblems.map((pb) => {
                            const cell = r.problems[pb.meta.slug];
                            if (!cell) {
                              return (
                                <td key={pb.meta.slug} className="num py-2 px-1 text-center text-[11px] text-[var(--ink-3)]/50">
                                  —
                                </td>
                              );
                            }
                            if (cell.score <= 0) {
                              return (
                                <td key={pb.meta.slug} className="py-2 px-1 text-center">
                                  <span
                                    className="num inline-block min-w-[46px] rounded-[6px] border border-dashed border-[var(--border)] px-1.5 py-0.5 text-[10.5px] text-[var(--ink-3)]"
                                    title={`${pb.meta.title}: 已尝试未通过${cell.status ? `（${cell.status}）` : '（0 分）'}`}
                                  >
                                    未过
                                  </span>
                                </td>
                              );
                            }
                            return (
                              <td key={pb.meta.slug} className="py-2 px-1 text-center">
                                <span
                                  className={cn(
                                    'num inline-block min-w-[46px] rounded-[6px] px-1.5 py-0.5 text-[11.5px]',
                                    cell.isLeader
                                      ? 'bg-[var(--primary)] font-bold text-[var(--primary-foreground)] shadow-[var(--shadow-1)]'
                                      : cell.score >= 80
                                        ? 'bg-[var(--surface-muted)] font-semibold text-[var(--ink)]'
                                        : 'text-[var(--ink-2)]',
                                  )}
                                  title={`${pb.meta.title}: ${fmtScore(cell.score)} 分（单题 #${cell.rank}，加权 ${fmtScore(cell.score * pb.meta.difficulty)}）`}
                                >
                                  {cell.score.toFixed(1)}
                                </span>
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
            )}
          </motion.div>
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

function Sparkbar({
  row,
  problems,
  hideAvgOnMobile = false,
}: {
  row: TotalRow;
  problems: ProblemBoard[];
  hideAvgOnMobile?: boolean;
}) {
  const scores = problems.map((p) => row.problems[p.meta.slug]?.score ?? 0);
  const passed = scores.filter((s) => s > 0);
  const avg = passed.length ? passed.reduce((a, b) => a + b, 0) / passed.length : null;
  const compact = problems.length > 12;

  return (
    <div className="flex items-center gap-2.5">
      <div
        className={cn('flex h-5 items-end', compact ? 'gap-[2px]' : 'gap-[3px]')}
        aria-label={`${problems.length} 道算子得分柱状轮廓`}
      >
        {problems.map((pb, idx) => {
          const cell = row.problems[pb.meta.slug];
          const score = cell?.score ?? 0;
          const h = score > 0 ? Math.max(3, Math.round((Math.min(100, score) / 100) * 20)) : 2;
          const prevBatch = idx > 0 ? problemBatchOf(problems[idx - 1]!.meta) : null;
          const curBatch = problemBatchOf(pb.meta);
          const batchBreak = prevBatch != null && prevBatch !== curBatch;
          return (
            <span
              key={pb.meta.slug}
              title={`${pb.meta.title} (×${pb.meta.difficulty}${curBatch === 'second' ? ' · 二批' : ''}): ${
                cell
                  ? cell.score > 0
                    ? `${fmtScore(cell.score)} 分 · #${cell.rank}${cell.isLeader ? ' · 单题第1' : ''}`
                    : `已尝试未通过${cell.status ? `（${cell.status}）` : ''}`
                  : '暂无提交'
              }`}
              className={cn(
                'relative flex h-5 items-end overflow-hidden rounded-[2px] bg-[var(--flat-face)]',
                compact ? 'w-[5px]' : 'w-[7px]',
                batchBreak && 'ml-1.5',
              )}
            >
              <span
                style={{ height: `${h}px` }}
                className={cn(
                  'block w-full rounded-t-[2px] transition-opacity',
                  cell?.isLeader
                    ? 'bg-[var(--primary)] shadow-[0_0_6px_rgb(245_184_46/0.45)]'
                    : score >= 78
                      ? 'bg-[var(--ink)]/85'
                      : score > 0
                        ? 'bg-[var(--ink-3)]/70'
                        : 'bg-transparent',
                )}
              />
            </span>
          );
        })}
      </div>
      <span className={cn('num text-[11px] whitespace-nowrap text-[var(--ink-3)]', hideAvgOnMobile && 'hidden sm:inline')}>
        {avg != null ? `均 ${avg.toFixed(1)}` : '—'}
      </span>
    </div>
  );
}
