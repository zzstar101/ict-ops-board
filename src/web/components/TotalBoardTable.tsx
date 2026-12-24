import { useMemo, useState } from 'react';
import { csvFilename, totalRowsToCsv } from '../../shared/csv.ts';
import { fmtInt, fmtScore, timeAgo, toMs } from '../../shared/format.ts';
import { problemBatchOf, searchTotalRows, type SandbagSuspectTeam } from '../../shared/insights.ts';
import { dailyTeamQuotaForTime } from '../../shared/schedule.ts';
import type { ProblemBatch, ProblemBoard, Snapshot, TotalRow } from '../../shared/types.ts';
import { downloadCsv, hit } from '../lib/api.ts';
import { CHANGE_TTL_MS, changesStore } from '../lib/live.tsx';
import { useStars } from '../lib/stars.ts';
import type { TotalFilterParam } from '../router.tsx';
import { SearchBox } from './SearchBox.tsx';
import { CrownPill, cx, EmptyState, RankMark, StarButton } from './ui.tsx';

export type TotalSortKey = 'score' | 'weighted' | 'pass' | 'subs' | 'recent' | `op:${string}`;
export type ViewMode = 'spark' | 'matrix';
type BatchScope = 'all' | ProblemBatch;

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
  onOpenPenalties?: () => void;
  onPickProblem: (slug: string) => void;
}) {
  const [sortKey, setSortKey] = useState<TotalSortKey>('score');
  const [sortAsc, setSortAsc] = useState(false);
  const [limit, setLimit] = useState(120);
  const [batchScope, setBatchScope] = useState<BatchScope>('all');
  const { set: starSet, toggle } = useStars();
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

  const toggleSort = (key: TotalSortKey) => {
    if (sortKey === key) {
      if (key === 'score') {
        setSortAsc((a) => !a);
      } else if (!sortAsc) {
        setSortAsc(true);
      } else {
        // 第三次点击回到默认总分排序
        setSortKey('score');
        setSortAsc(false);
      }
    } else {
      setSortKey(key);
      // 提交数默认先看降序还是升序？默认降序（最多提交 / 最高分 / 最新提交）
      setSortAsc(false);
    }
    setLimit(120);
  };

  const sortArrow = (key: TotalSortKey) =>
    sortKey === key ? <span className="ml-0.5 text-[var(--signal)]">{sortAsc ? '↑' : '↓'}</span> : null;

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

  const shown = filtered.slice(0, limit);
  const topScore = snap.total.rows[0]?.score ?? 0;
  const isFiltered = Boolean(query || filter !== 'all');
  const isDefaultOrder = sortKey === 'score' && !sortAsc && !isFiltered;

  const exportCsv = () => {
    hit({ k: 'csv', t: 'total' });
    const rowsToExport = isFiltered ? filtered : snap.total.rows;
    const csv = totalRowsToCsv(rowsToExport, snap.problems);
    downloadCsv(csv, csvFilename('total', isFiltered ? 'filtered' : ''));
  };

  return (
    <div className="space-y-3">
      {/* Toolbar */}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-2.5">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <SearchBox
            value={query}
            onValue={(q) => {
              onQuery(q);
              setLimit(120);
            }}
            placeholder="搜索队名 / 队伍 ID（空格多词）"
            className="w-full sm:w-64"
            ariaLabel="搜索队伍"
          />
          <div className="no-scrollbar flex items-center gap-1 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0">
            {(
              [
                ['all', '全部'],
                ['full', `${probCount}题全通`],
                ['leaders', '手握榜首'],
                ...(sandbagSuspects.length > 0 ? ([['sandbag', `藏分预警 (${sandbagSuspects.length})`]] as const) : []),
                ['starred', `已关注${starSet.size ? ` (${starSet.size})` : ''}`],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                aria-pressed={filter === k}
                onClick={() => {
                  onFilter(k);
                  setLimit(120);
                }}
                className="editorial-btn shrink-0 px-2.5 py-1 text-xs whitespace-nowrap"
              >
                {lbl}
              </button>
            ))}
            {onOpenPenalties && (
              <button
                type="button"
                onClick={onOpenPenalties}
                title="查看基于公开榜单差分观测到的撤分 / 离榜队伍（含变动前分数与历史最高分）"
                className="editorial-btn shrink-0 px-2.5 py-1 text-xs whitespace-nowrap text-[var(--signal)]"
              >
                撤分/离榜{penaltiesCount > 0 ? ` (${penaltiesCount})` : ''} ↗
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
          {hasBothBatches && (
            <div className="inline-flex rounded-lg border border-[var(--rule)] bg-[var(--surface-muted)] p-0.5 text-xs">
              {(
                [
                  ['all', `全部 (${snap.problems.length})`],
                  ['first', `第一批 (${firstProblems.length})`],
                  ['second', `第二批 (${secondProblems.length})`],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setBatchScope(k)}
                  className={cx(
                    'cursor-pointer rounded-md px-2 py-1 font-medium transition-colors',
                    activeScope === k ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs' : 'text-[var(--ink-2)] hover:text-[var(--ink)]',
                  )}
                >
                  {lbl}
                </button>
              ))}
            </div>
          )}
          <div className="inline-flex rounded-lg border border-[var(--rule)] bg-[var(--surface-muted)] p-0.5 text-xs">
            <button
              type="button"
              onClick={() => onMode('spark')}
              className={cx(
                'cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors',
                mode === 'spark' ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs' : 'text-[var(--ink-2)] hover:text-[var(--ink)]',
              )}
            >
              轮廓视图
            </button>
            <button
              type="button"
              onClick={() => onMode('matrix')}
              className={cx(
                'cursor-pointer rounded-md px-2.5 py-1 font-medium transition-colors',
                mode === 'matrix' ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs' : 'text-[var(--ink-2)] hover:text-[var(--ink)]',
              )}
            >
              {probCount}题矩阵
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            {mode === 'spark' && (
              <select
                value={sortKey.startsWith('op:') ? 'score' : sortKey}
                onChange={(e) => {
                  const next = e.target.value as TotalSortKey;
                  setSortKey(next);
                  setSortAsc(false);
                  setLimit(120);
                }}
                aria-label="总榜排序方式"
                className="editorial-input py-1 text-xs md:hidden"
              >
                <option value="score">按加权总分</option>
                <option value="weighted">按基础加权</option>
                <option value="pass">按通过题数</option>
                <option value="subs">按提交次数</option>
                <option value="recent">按最近活跃</option>
              </select>
            )}
            <button
              type="button"
              onClick={exportCsv}
              className="editorial-btn px-2.5 py-1 text-xs"
              title={
                isFiltered
                  ? `导出当前筛选出的 ${filtered.length} 支队伍（UTF-8 CSV，支持离线降级）`
                  : `导出完整总榜与全部 ${probCount} 道算子得分（UTF-8 CSV）`
              }
            >
              CSV{isFiltered ? ` (${filtered.length})` : ''}
            </button>
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="editorial-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--rule)] px-3 py-2 text-xs text-[var(--ink-2)] sm:px-4">
          <span>
            共 <strong className="num text-[var(--ink)]">{fmtInt(filtered.length)}</strong> 支队伍
            <span className="hidden sm:inline">
              {mode === 'spark'
                ? ` · 柱条为 ${probCount} 题得分轮廓（红=单题第 1）`
                : ' · 点击算子名可按该题排序，点 ↗ 进单题耗时榜'}
            </span>
          </span>
          <div className="flex items-center gap-2 text-[11px] text-[var(--ink-3)]">
            {sortKey !== 'score' || sortAsc ? (
              <button
                type="button"
                onClick={() => {
                  setSortKey('score');
                  setSortAsc(false);
                }}
                className="cursor-pointer text-[var(--signal)] hover:underline"
              >
                恢复默认排序
              </button>
            ) : (
              <>
                <span className="sm:hidden">点队伍看诊断 · PK · 轨迹</span>
                <span className="hidden sm:inline">点击表头可排序 · 点击队伍开诊断 / 沙盘 / PK</span>
              </>
            )}
          </div>
        </div>

        {!shown.length ? (
          <EmptyState>没有符合条件的队伍</EmptyState>
        ) : (
          <>
            {/* Mobile Card List (spark mode, zero horizontal scroll) */}
            {mode === 'spark' && (
              <div className="divide-y divide-[var(--rule)] md:hidden">
                {shown.map((r, i) => {
                  const prev = i > 0 ? shown[i - 1] : null;
                  const diff = recentDiffs.get(r.teamKey);
                  const starred = starSet.has(r.teamKey);
                  const suspect = suspectMap.get(r.teamKey);
                  const gapLabel =
                    r.rank === 1
                      ? snap.total.rows[1]
                        ? `领先 +${fmtScore(r.score - snap.total.rows[1].score)}`
                        : '领跑'
                      : prev && isDefaultOrder
                        ? `-${fmtScore(Math.max(0, prev.score - r.score))}`
                        : `-${fmtScore(Math.max(0, topScore - r.score))}`;

                  return (
                    <div
                      key={r.teamKey}
                      onClick={() => onOpenTeam(r.teamKey)}
                      className={cx(
                        'cv-row cursor-pointer px-3 py-2.5 transition-colors active:bg-[var(--surface-hover)]',
                        starred && 'bg-[var(--signal-surface)]',
                        diff && 'flash-row',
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
                              <CrownPill bonus={r.leaderBonus} count={r.leaderCount} />
                              {suspect && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    (onOpenTeamHistory ?? onOpenTeam)(r.teamKey);
                                  }}
                                  className="num cursor-pointer rounded border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[var(--signal)]"
                                >
                                  藏分 估#{suspect.estimatedRank}
                                </button>
                              )}
                              {diff && diff.scoreDelta > 0 && (
                                <span className="num rounded bg-[var(--pass-soft)] px-1 py-0.5 text-[10px] font-semibold text-[var(--pass)]">
                                  +{fmtScore(diff.scoreDelta)}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="num shrink-0 text-right">
                          <div className="text-[15px] leading-tight font-semibold text-[var(--ink)]">{fmtScore(r.score)}</div>
                          <div
                            className={cx(
                              'mt-0.5 text-[10.5px]',
                              r.rank === 1 ? 'font-medium text-[var(--signal)]' : 'text-[var(--ink-3)]',
                            )}
                          >
                            {r.leaderBonus > 0 ? `基础 ${fmtScore(r.weightedScore)}` : gapLabel}
                          </div>
                        </div>
                      </div>

                      <div className="mt-1.5 flex items-center justify-between gap-2 pl-7">
                        <Sparkbar row={r} problems={visibleProblems} />
                        <div className="num flex shrink-0 items-center gap-2 text-[11px] text-[var(--ink-3)]">
                          <span className={snap.problems.length > 0 && r.passCount >= snap.problems.length ? 'font-semibold text-[var(--pass)]' : 'text-[var(--ink-2)]'}>
                            {r.passCount}/{snap.problems.length}
                          </span>
                          <span>
                            {fmtInt(r.submissionCount)}提
                            {r.todaySubs != null && r.todaySubs > 0 && (
                              <span
                                className={
                                  quota.sharedTeamCap && r.todaySubs >= 85 ? 'ml-0.5 font-semibold text-[var(--signal)]' : 'ml-0.5 text-[var(--ink-2)]'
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

            <div className={cx('overflow-x-auto', mode === 'spark' && 'hidden md:block')}>
            {mode === 'spark' ? (
              <table className="w-full min-w-[700px] border-collapse text-left text-[13px]">
                <thead>
                  <tr className="border-b border-[var(--rule)] text-[11px] font-medium text-[var(--ink-3)]">
                    <th className="w-10 py-2.5 pl-3 pr-1"></th>
                    <th className="w-14 py-2.5 px-2">名次</th>
                    <th className="py-2.5 px-2">
                      <button type="button" onClick={() => toggleSort('recent')} className="cursor-pointer hover:text-[var(--ink)]">
                        队伍 / 活跃{sortArrow('recent')}
                      </button>
                    </th>
                    <th className="py-2.5 px-2 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button type="button" onClick={() => toggleSort('score')} className="cursor-pointer hover:text-[var(--ink)]">
                          加权总分{sortArrow('score')}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleSort('weighted')}
                          className="cursor-pointer text-[10px] opacity-80 hover:text-[var(--ink)]"
                          title="按不含榜首奖励的基础加权分排序"
                        >
                          (基础{sortArrow('weighted')})
                        </button>
                      </div>
                    </th>
                    <th className="py-2.5 px-3">{probCount} 题得分轮廓</th>
                    <th className="py-2.5 px-2 text-right">
                      <button type="button" onClick={() => toggleSort('pass')} className="cursor-pointer hover:text-[var(--ink)]">
                        通过{sortArrow('pass')}
                      </button>
                    </th>
                    <th className="py-2.5 px-2 text-right">
                      <button type="button" onClick={() => toggleSort('subs')} className="cursor-pointer hover:text-[var(--ink)]">
                        提交{sortArrow('subs')}
                      </button>
                    </th>
                    <th className="py-2.5 pl-2 pr-4 text-right">距上一档</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r, i) => {
                    const prev = i > 0 ? shown[i - 1] : null;
                    const diff = recentDiffs.get(r.teamKey);
                    const starred = starSet.has(r.teamKey);
                    const suspect = suspectMap.get(r.teamKey);
                    const gapLabel =
                      r.rank === 1
                        ? snap.total.rows[1]
                          ? `领先 +${fmtScore(r.score - snap.total.rows[1].score)}`
                          : '领跑'
                        : prev && isDefaultOrder
                          ? `-${fmtScore(Math.max(0, prev.score - r.score))}`
                          : `-${fmtScore(Math.max(0, topScore - r.score))}`;

                    return (
                      <tr
                        key={r.teamKey}
                        onClick={() => onOpenTeam(r.teamKey)}
                        className={cx(
                          'cv-row cursor-pointer border-b border-[var(--rule)] transition-colors last:border-b-0 hover:bg-[var(--surface-hover)]',
                          starred && 'bg-[var(--signal-surface)]',
                          diff && 'flash-row',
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
                            <CrownPill bonus={r.leaderBonus} count={r.leaderCount} />
                            {suspect && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  (onOpenTeamHistory ?? onOpenTeam)(r.teamKey);
                                }}
                                title={`疑似藏分：${suspect.items.map((x) => `${x.title}(${x.peakScore != null ? `峰${x.peakScore.toFixed(1)}` : `现${x.currentStatus}`})`).join('、')} · 估算亮牌 ${fmtScore(suspect.estimatedScore)}（约 #${suspect.estimatedRank}）`}
                                className="num cursor-pointer rounded border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[var(--signal)] hover:underline"
                              >
                                藏分 估#{suspect.estimatedRank}
                              </button>
                            )}
                            {diff && diff.scoreDelta > 0 && (
                              <span className="num rounded bg-[var(--pass-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--pass)]">
                                +{fmtScore(diff.scoreDelta)}
                              </span>
                            )}
                          </div>
                          <div className="num mt-0.5 text-[11px] text-[var(--ink-3)]">
                            {r.displayId != null ? `ID ${r.displayId}` : ''}
                            {r.latestSubmitAt ? `${r.displayId != null ? ' · ' : ''}更新于 ${timeAgo(r.latestSubmitAt)}` : ''}
                          </div>
                        </td>
                        <td className="num py-2.5 px-2 text-right">
                          <div className="text-[14px] font-semibold text-[var(--ink)]">{fmtScore(r.score)}</div>
                          {(r.leaderBonus > 0 || sortKey === 'weighted') && (
                            <div className="text-[10.5px] text-[var(--ink-3)]">基础 {fmtScore(r.weightedScore)}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <Sparkbar row={r} problems={visibleProblems} />
                        </td>
                        <td
                          className="num py-2.5 px-2 text-right"
                          title={r.attemptCount > r.passCount ? `已通过 ${r.passCount} 题 · 已尝试 ${r.attemptCount} 题` : undefined}
                        >
                          <span className={snap.problems.length > 0 && r.passCount >= snap.problems.length ? 'font-semibold text-[var(--pass)]' : 'text-[var(--ink-2)]'}>
                            {r.passCount}/{snap.problems.length}
                          </span>
                          {r.attemptCount > r.passCount && (
                            <div className="text-[10px] text-[var(--ink-3)]">尝 {r.attemptCount}</div>
                          )}
                        </td>
                        <td
                          className="num py-2.5 px-2 text-right text-xs text-[var(--ink-2)]"
                          title={r.todaySubs != null ? `北京时间今日已提交 ${r.todaySubs} 次（${quota.label}）` : undefined}
                        >
                          <div>{fmtInt(r.submissionCount)}</div>
                          {r.todaySubs != null && r.todaySubs > 0 && (
                            <div
                              className={cx(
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
                        </td>
                        <td
                          className={cx(
                            'num py-2.5 pl-2 pr-4 text-right text-xs',
                            r.rank === 1 ? 'font-medium text-[var(--signal)]' : 'text-[var(--ink-3)]',
                          )}
                        >
                          {gapLabel}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <table className="w-full min-w-[1040px] border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-[var(--rule)] text-[10.5px] font-medium text-[var(--ink-3)]">
                    <th className="w-9 bg-[var(--surface)] py-2.5 pl-3 pr-1 sm:sticky sm:left-0 sm:z-10"></th>
                    <th className="sticky left-0 z-10 w-11 bg-[var(--surface)] py-2.5 px-1.5 sm:left-9">#</th>
                    <th className="sticky left-11 z-10 min-w-[116px] border-r border-[var(--rule)] bg-[var(--surface)] py-2.5 px-2 sm:left-20 sm:min-w-[155px]">
                      队伍
                    </th>
                    <th className="py-2.5 px-2 text-right">
                      <button type="button" onClick={() => toggleSort('score')} className="cursor-pointer hover:text-[var(--ink)]">
                        总分{sortArrow('score')}
                      </button>
                    </th>
                    {visibleProblems.map((pb) => {
                      const opSortKey: TotalSortKey = `op:${pb.meta.slug}`;
                      return (
                        <th key={pb.meta.slug} className="py-2 px-1.5 text-center">
                          <div className="inline-flex flex-col items-center">
                            <button
                              type="button"
                              onClick={() => toggleSort(opSortKey)}
                              className="cursor-pointer transition-colors hover:text-[var(--signal)]"
                              title={`按 ${pb.meta.title} 得分排序`}
                            >
                              <div className="max-w-[76px] truncate font-medium text-[var(--ink-2)]">
                                {pb.meta.title}
                                {sortArrow(opSortKey)}
                              </div>
                            </button>
                            <div className="num flex items-center gap-1 text-[10px] text-[var(--ink-3)]">
                              <span>×{pb.meta.difficulty}</span>
                              <button
                                type="button"
                                onClick={() => onPickProblem(pb.meta.slug)}
                                className="cursor-pointer hover:text-[var(--signal)]"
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
                <tbody>
                  {shown.map((r) => {
                    const starred = starSet.has(r.teamKey);
                    const suspect = suspectMap.get(r.teamKey);
                    const stickyBg = starred
                      ? 'bg-[var(--signal-surface)] group-hover:bg-[var(--surface-hover)]'
                      : 'bg-[var(--surface)] group-hover:bg-[var(--surface-hover)]';
                    return (
                      <tr
                        key={r.teamKey}
                        onClick={() => onOpenTeam(r.teamKey)}
                        className={cx(
                          'group cv-row cursor-pointer border-b border-[var(--rule)] transition-colors last:border-b-0 hover:bg-[var(--surface-hover)]',
                          starred && 'bg-[var(--signal-surface)]',
                        )}
                      >
                        <td className={cx('py-2 pl-3 pr-1 transition-colors sm:sticky sm:left-0 sm:z-10', stickyBg)}>
                          <StarButton on={starred} onClick={() => toggle(r.teamKey)} label={r.name} />
                        </td>
                        <td className={cx('sticky left-0 z-10 py-2 px-1.5 transition-colors sm:left-9', stickyBg)}>
                          <RankMark rank={r.rank} />
                        </td>
                        <td
                          className={cx(
                            'sticky left-11 z-10 max-w-[120px] truncate border-r border-[var(--rule)] py-2 px-2 transition-colors sm:left-20 sm:max-w-[190px]',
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
                              className="num ml-1 rounded border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1 py-0.5 text-[9.5px] font-semibold text-[var(--signal)]"
                              title={`疑似藏分 · 估算亮牌 #${suspect.estimatedRank} (${fmtScore(suspect.estimatedScore)})`}
                            >
                              藏分
                            </span>
                          )}
                        </td>
                        <td className="num py-2 px-2 text-right font-semibold text-[var(--ink)]">{fmtScore(r.score)}</td>
                        {visibleProblems.map((pb) => {
                          const cell = r.problems[pb.meta.slug];
                          if (!cell) {
                            return (
                              <td key={pb.meta.slug} className="num py-2 px-1 text-center text-[11px] text-[var(--ink-3)]/55">
                                —
                              </td>
                            );
                          }
                          if (cell.score <= 0) {
                            return (
                              <td key={pb.meta.slug} className="py-2 px-1 text-center">
                                <span
                                  className="num inline-block min-w-[44px] rounded border border-dashed border-[var(--rule)] px-1.5 py-0.5 text-[10.5px] text-[var(--ink-3)]"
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
                                className={cx(
                                  'num inline-block min-w-[44px] rounded px-1.5 py-0.5 text-[11.5px]',
                                  cell.isLeader
                                    ? 'border border-[var(--signal-border)] bg-[var(--signal-soft)] font-bold text-[var(--signal)]'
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
          </>
        )}

        {filtered.length > limit && (
          <div className="border-t border-[var(--rule)] px-4 py-3 text-center">
            <button
              type="button"
              className="editorial-btn px-4 py-1.5 text-xs"
              onClick={() => setLimit((n) => n + 150)}
            >
              加载更多（已显示 {shown.length} / {filtered.length}）
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Sparkbar({ row, problems }: { row: TotalRow; problems: ProblemBoard[] }) {
  const scores = problems.map((p) => row.problems[p.meta.slug]?.score ?? 0);
  const passed = scores.filter((s) => s > 0);
  const avg = passed.length ? passed.reduce((a, b) => a + b, 0) / passed.length : null;
  const compact = problems.length > 12;

  return (
    <div className="flex items-center gap-2.5">
      <div className={cx('flex h-5 items-end', compact ? 'gap-[2px]' : 'gap-[3px]')} aria-label={`${problems.length} 道算子得分柱状轮廓`}>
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
              style={{ height: `${h}px` }}
              title={`${pb.meta.title} (×${pb.meta.difficulty}${curBatch === 'second' ? ' · 二批' : ''}): ${
                cell
                  ? cell.score > 0
                    ? `${fmtScore(cell.score)} 分 · #${cell.rank}${cell.isLeader ? ' 👑榜首' : ''}`
                    : `已尝试未通过${cell.status ? `（${cell.status}）` : ''}`
                  : '暂无提交'
              }`}
              className={cx(
                'block rounded-t-[1.5px] transition-opacity',
                compact ? 'w-[5px]' : 'w-[7px]',
                batchBreak && 'ml-1.5',
                cell?.isLeader
                  ? 'bg-[var(--signal)]'
                  : score >= 78
                    ? 'bg-[var(--ink)]'
                    : score > 0
                      ? 'bg-[var(--rule-strong)]'
                      : 'bg-[var(--rule)]/70',
              )}
            />
          );
        })}
      </div>
      <span className="num text-[11px] text-[var(--ink-3)]">{avg != null ? `均 ${avg.toFixed(1)}` : '—'}</span>
    </div>
  );
}
