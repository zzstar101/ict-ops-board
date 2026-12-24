import { useMemo, useState } from 'react';
import { csvFilename, penaltyTeamsToCsv } from '../../shared/csv.ts';
import { fmtInt, fmtScore, fmtTime, timeAgo } from '../../shared/format.ts';
import { computeCutoffs } from '../../shared/insights.ts';
import type { PenaltiesPayload, PenaltyTeamRecord, Snapshot } from '../../shared/types.ts';
import { downloadCsv, hit } from '../lib/api.ts';
import { useNow } from '../lib/hooks.ts';
import { SearchBox } from './SearchBox.tsx';
import { cx, EmptyState, PenaltyTriggerBadge } from './ui.tsx';

type PenaltyFilter = 'all' | 'vanished' | 'on_board' | 'subs_rollback' | 'problem_rollback';
type PenaltySort = 'peak' | 'before' | 'recent' | 'subs';

function effectivePeakScore(t: PenaltyTeamRecord): number {
  return t.peakTotalScore ?? t.peakWeightedScore ?? t.beforeScore ?? 0;
}

export function PenaltiesBoardPanel({
  snap,
  data,
  loading,
  onOpenTeamHistory,
  onPickProblem,
}: {
  snap: Snapshot;
  data: PenaltiesPayload | undefined;
  loading: boolean;
  onOpenTeamHistory: (teamKey: string) => void;
  onPickProblem: (slug: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<PenaltyFilter>('all');
  const [sortBy, setSortBy] = useState<PenaltySort>('peak');
  const [limit, setLimit] = useState(100);
  const [showAllEvents, setShowAllEvents] = useState(false);
  const now = useNow(30_000);

  const probMetaBySlug = useMemo(
    () => new Map(snap.problems.map((p) => [p.meta.slug, p.meta])),
    [snap.problems],
  );

  const liveCutoffs = useMemo(() => {
    const cs = computeCutoffs(snap.total.rows, [1, 10, 50]);
    return {
      top1: cs[0]?.score ?? null,
      top10: cs[1]?.score ?? null,
      top50: cs[2]?.score ?? null,
    };
  }, [snap.total.rows]);

  const teams = data?.teams ?? [];
  const recentEvents = data?.recentEvents ?? [];

  const filtered = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    let list = teams;
    if (tokens.length) {
      list = list.filter((t) => {
        const hay = `${t.teamName} ${t.displayId ?? ''} ${t.teamKey} ${t.note}`.toLowerCase();
        return tokens.every((tok) => hay.includes(tok));
      });
    }
    if (filter === 'vanished') list = list.filter((t) => !t.currentlyOnBoard);
    else if (filter === 'on_board') list = list.filter((t) => t.currentlyOnBoard);
    else if (filter === 'subs_rollback') list = list.filter((t) => t.triggers.includes('subs_rollback'));
    else if (filter === 'problem_rollback') {
      list = list.filter((t) => t.triggers.includes('problem_removed') || t.triggers.includes('time_rollback'));
    }

    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sortBy === 'peak') {
        return effectivePeakScore(b) - effectivePeakScore(a) || b.lastDetectedAt - a.lastDetectedAt;
      }
      if (sortBy === 'before') {
        return (b.beforeScore ?? -1) - (a.beforeScore ?? -1) || effectivePeakScore(b) - effectivePeakScore(a);
      }
      if (sortBy === 'subs') {
        return b.subsDropped - a.subsDropped || effectivePeakScore(b) - effectivePeakScore(a);
      }
      return b.lastDetectedAt - a.lastDetectedAt || effectivePeakScore(b) - effectivePeakScore(a);
    });
    return sorted;
  }, [teams, query, filter, sortBy]);

  const shown = filtered.slice(0, limit);
  const shownEvents = showAllEvents ? recentEvents : recentEvents.slice(0, 15);
  const probCount = snap.problems.length || 10;

  const exportCsv = () => {
    hit({ k: 'csv', t: 'penalties' });
    downloadCsv(penaltyTeamsToCsv(filtered), csvFilename('penalties', filter === 'all' && !query ? '' : 'filtered'));
  };

  return (
    <div className="space-y-4">
      {/* Objective Header & Reference Strip */}
      <section className="editorial-panel p-3.5 sm:p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-[var(--ink)]">成绩撤销 / 离榜观察榜</h2>
              <span className="num rounded border border-[var(--rule)] bg-[var(--paper)] px-1.5 py-0.5 text-[10.5px] text-[var(--ink-3)]">
                每 {data?.pollIntervalSec ?? 150}s 差分追踪
                {data?.trackedSince ? ` · 账本始于 ${fmtTime(data.trackedSince)}` : ''}
              </span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[var(--ink-2)]">
              基于公开榜单客观差分自动捕捉<strong>整队离榜</strong>（连续无错帧确认）、<strong>累计提交净回退</strong>、<strong>单题记录移除</strong>、<strong>提交时间倒流</strong>及历史峰值账本存量离榜队伍；
              同时保留其<strong>变动前分数</strong>与<strong>历史最高分</strong>，用于评估排除异常撤分后的常规调优上限。
            </p>
          </div>
          <span className="rounded border border-[var(--gold-border)] bg-[var(--gold-soft)] px-2 py-1 text-[11px] text-[var(--gold)]">
            客观数据观测 · 不代表官方违规认定
          </span>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2.5 border-t border-[var(--rule)] pt-3 lg:grid-cols-4">
          <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2">
            <div className="text-[11px] text-[var(--ink-3)]">观测记录队伍</div>
            <div className="num mt-0.5 text-lg font-semibold text-[var(--ink)]">{fmtInt(data?.totalTeams ?? 0)} 队</div>
            <div className="num text-[11px] text-[var(--ink-3)]">
              已离榜 <strong className="text-[var(--signal)]">{fmtInt(data?.vanishedCount ?? 0)}</strong> · 仍在榜{' '}
              {fmtInt(data?.rollbackCount ?? 0)}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2">
            <div className="text-[11px] text-[var(--ink-3)]">撤分/离榜队历史最高</div>
            <div className="num mt-0.5 text-lg font-semibold text-[var(--signal)]">
              {data?.summary.maxPeakScore != null ? fmtScore(data.summary.maxPeakScore) : '—'}
            </div>
            <div className="num text-[11px] text-[var(--ink-3)]">
              峰值中位 {fmtScore(data?.summary.medianPeakScore)}
              {data?.summary.medianBeforeScore != null ? ` · 变动前中位 ${fmtScore(data.summary.medianBeforeScore)}` : ''}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2">
            <div className="text-[11px] text-[var(--ink-3)]">当前在榜梯队参考</div>
            <div className="num mt-0.5 text-lg font-semibold text-[var(--ink)]">{fmtScore(liveCutoffs.top10)}</div>
            <div className="num text-[11px] text-[var(--ink-3)]">
              Top 10 线 · #1 {fmtScore(liveCutoffs.top1)} · T50 {fmtScore(liveCutoffs.top50)}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2">
            <div className="text-[11px] text-[var(--ink-3)]">累计捕捉回退提交</div>
            <div className="num mt-0.5 text-lg font-semibold text-[var(--ink)]">
              {data && data.summary.totalSubsDropped > 0 ? `−${fmtInt(data.summary.totalSubsDropped)}` : '0'}
            </div>
            <div className="num text-[11px] text-[var(--ink-3)]">已记录撤分事件 {fmtInt(recentEvents.length)} 条</div>
          </div>
        </div>
      </section>

      {/* Toolbar */}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-2.5">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <SearchBox
            value={query}
            onValue={(q) => {
              setQuery(q);
              setLimit(100);
            }}
            placeholder="搜索队名 / 队伍 ID"
            className="w-full sm:w-56"
            ariaLabel="搜索撤分离榜队伍"
          />
          <div className="no-scrollbar flex items-center gap-1 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0">
            {(
              [
                ['all', `全部 (${teams.length})`],
                ['vanished', `已离榜 (${data?.vanishedCount ?? 0})`],
                ['on_board', `仍在榜/重交 (${data?.rollbackCount ?? 0})`],
                ['subs_rollback', '提交回退'],
                ['problem_rollback', '单题移除/回滚'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                aria-pressed={filter === k}
                onClick={() => {
                  setFilter(k);
                  setLimit(100);
                }}
                className="editorial-btn shrink-0 px-2.5 py-1 text-xs whitespace-nowrap"
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 sm:justify-end">
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as PenaltySort)}
            aria-label="撤分离榜排序方式"
            className="editorial-input py-1 text-xs"
          >
            <option value="peak">按历史最高分</option>
            <option value="before">按变动前总分</option>
            <option value="recent">按最近观测时间</option>
            <option value="subs">按回退提交数</option>
          </select>
          <button
            type="button"
            disabled={!filtered.length}
            onClick={exportCsv}
            className="editorial-btn px-2.5 py-1 text-xs disabled:opacity-45"
          >
            CSV{filtered.length ? ` (${filtered.length})` : ''}
          </button>
        </div>
      </div>

      {/* Main Leaderboard */}
      <section className="editorial-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--rule)] px-3 py-2 text-xs text-[var(--ink-2)] sm:px-4">
          <span>
            匹配 <strong className="num text-[var(--ink)]">{fmtInt(filtered.length)}</strong> 支队伍
          </span>
          <span className="text-[11px] text-[var(--ink-3)]">点击任意队伍可查看留存的逐题历史峰值与变动轨迹</span>
        </div>

        {loading && !data ? (
          <div className="p-10 text-center text-xs text-[var(--ink-3)]">正在加载撤分 / 离榜观测账本…</div>
        ) : !shown.length ? (
          <EmptyState>
            <div className="font-medium text-[var(--ink-2)]">
              {teams.length === 0 ? '暂未观测到整队离榜或撤分回退记录' : '当前筛选条件下暂无匹配队伍'}
            </div>
            <div className="mx-auto mt-1.5 max-w-lg text-xs text-[var(--ink-3)]">
              {teams.length === 0
                ? '服务端每 150 秒持续比对完整无错快照：一旦捕捉到连续离榜、提交数净回退、单题记录移除或提交时间倒流，将自动记录其变动前分数与历史最高分。'
                : '可清空搜索词或切换上方触发依据筛选查看全部记录。'}
            </div>
          </EmptyState>
        ) : (
          <>
            {/* Mobile Zero-Scroll Cards */}
            <div className="divide-y divide-[var(--rule)] md:hidden">
              {shown.map((t, idx) => {
                const peakVal = t.peakTotalScore ?? t.peakWeightedScore;
                const peakIsWeightedOnly = t.peakTotalScore == null && t.peakWeightedScore != null;
                const dropVsBefore =
                  t.beforeScore != null && t.currentlyOnBoard && t.currentScore != null
                    ? Math.round((t.beforeScore - t.currentScore) * 100) / 100
                    : null;
                return (
                  <div
                    key={t.teamKey}
                    onClick={() => onOpenTeamHistory(t.teamKey)}
                    className="cursor-pointer space-y-1.5 px-3 py-2.5 text-xs transition-colors active:bg-[var(--surface-hover)]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="num text-[11px] font-semibold text-[var(--ink-3)]">#{idx + 1}</span>
                          <span className="truncate text-[13.5px] font-semibold text-[var(--ink)]">{t.teamName}</span>
                          {t.currentlyOnBoard ? (
                            <span className="num rounded border border-[var(--rule-strong)] bg-[var(--surface-muted)] px-1 py-0.5 text-[10px] text-[var(--ink-2)]">
                              在榜 #{t.currentRank}
                            </span>
                          ) : (
                            <span className="rounded border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1 py-0.5 text-[10px] font-semibold text-[var(--signal)]">
                              已离榜
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          {t.triggers.map((tr) => (
                            <PenaltyTriggerBadge key={tr} trigger={tr} />
                          ))}
                          {t.subsDropped > 0 && (
                            <span className="num rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--ink-2)]">
                              提交 −{fmtInt(t.subsDropped)}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="num shrink-0 text-right">
                        <div className="text-[11px] text-[var(--ink-3)]">{peakIsWeightedOnly ? '峰值加权' : '历史最高'}</div>
                        <div className="text-sm font-semibold text-[var(--signal)]">{fmtScore(peakVal)}</div>
                        {t.peakRank != null && <div className="text-[10px] text-[var(--ink-3)]">曾 #{t.peakRank}</div>}
                      </div>
                    </div>

                    <div className="num flex flex-wrap items-center justify-between gap-2 rounded bg-[var(--paper)] px-2.5 py-1.5 text-[11px]">
                      <span>
                        变动前{' '}
                        <strong className="text-[var(--ink)]">
                          {t.beforeScore != null ? fmtScore(t.beforeScore) : '—'}
                        </strong>
                        {t.beforeRank != null && <span className="ml-1 text-[var(--ink-3)]">#{t.beforeRank}</span>}
                      </span>
                      <span>
                        {t.currentlyOnBoard ? (
                          <>
                            现 <strong className="text-[var(--ink)]">{fmtScore(t.currentScore)}</strong>
                            {dropVsBefore != null && dropVsBefore > 0.05 && (
                              <span className="ml-1 text-[var(--signal)]">(−{fmtScore(dropVsBefore)})</span>
                            )}
                          </>
                        ) : (
                          <span className="text-[var(--signal)]">已不在总榜</span>
                        )}
                      </span>
                      <span className="text-[10.5px] text-[var(--ink-3)]">{timeAgo(t.lastDetectedAt, now)}</span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Desktop Table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[920px] border-collapse text-left text-[12.5px]">
                <thead>
                  <tr className="border-b border-[var(--rule)] text-[11px] font-medium text-[var(--ink-3)]">
                    <th className="w-11 py-2.5 pl-4 pr-2">#</th>
                    <th className="py-2.5 px-2">队伍 / 触发依据</th>
                    <th className="py-2.5 px-2 text-right">变动前总分</th>
                    <th className="py-2.5 px-2 text-right">历史最高分</th>
                    <th className="py-2.5 px-2 text-right">当前状态</th>
                    <th className="py-2.5 px-2">涉及算子 / 提交回退</th>
                    <th className="py-2.5 pl-2 pr-4 text-right">观测时间</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((t, idx) => {
                    const peakVal = t.peakTotalScore ?? t.peakWeightedScore;
                    const peakIsWeightedOnly = t.peakTotalScore == null && t.peakWeightedScore != null;
                    const showWeightedSub =
                      t.peakTotalScore != null &&
                      t.peakWeightedScore != null &&
                      t.peakWeightedScore > t.peakTotalScore + 1;
                    const dropVsBefore =
                      t.beforeScore != null && t.currentlyOnBoard && t.currentScore != null
                        ? Math.round((t.beforeScore - t.currentScore) * 100) / 100
                        : null;
                    const slugsToShow =
                      t.affectedSlugs.length > 0 ? t.affectedSlugs : Object.keys(t.beforeProblems);

                    return (
                      <tr
                        key={t.teamKey}
                        onClick={() => onOpenTeamHistory(t.teamKey)}
                        className="cursor-pointer border-b border-[var(--rule)] transition-colors last:border-b-0 hover:bg-[var(--surface-hover)]"
                      >
                        <td className="num py-2.5 pl-4 pr-2 text-xs text-[var(--ink-3)]">{idx + 1}</td>
                        <td className="py-2.5 px-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-[var(--ink)]">{t.teamName}</span>
                            {t.displayId != null && (
                              <span className="num text-[10.5px] text-[var(--ink-3)]">ID {t.displayId}</span>
                            )}
                            {t.triggers.map((tr) => (
                              <PenaltyTriggerBadge key={tr} trigger={tr} />
                            ))}
                            {t.eventCount > 1 && (
                              <span className="num rounded bg-[var(--surface-muted)] px-1 py-0.5 text-[10px] text-[var(--ink-3)]">
                                ×{t.eventCount}
                              </span>
                            )}
                          </div>
                          {t.note && (
                            <div className="mt-0.5 max-w-[380px] truncate text-[11px] text-[var(--ink-3)]" title={t.note}>
                              {t.note}
                            </div>
                          )}
                        </td>

                        <td className="num py-2.5 px-2 text-right">
                          {t.beforeScore != null ? (
                            <>
                              <div className="text-[13.5px] font-semibold text-[var(--ink)]">{fmtScore(t.beforeScore)}</div>
                              <div className="text-[10.5px] text-[var(--ink-3)]">
                                {t.beforeRank != null ? `#${t.beforeRank}` : ''}
                                {t.beforePassCount != null ? `${t.beforeRank != null ? ' · ' : ''}${t.beforePassCount}/${probCount}题` : ''}
                              </div>
                            </>
                          ) : (
                            <div>
                              <div className="text-[var(--ink-3)]">—</div>
                              <div className="text-[10px] text-[var(--ink-3)]">存量回溯</div>
                            </div>
                          )}
                        </td>

                        <td className="num py-2.5 px-2 text-right">
                          <div className="text-[13.5px] font-semibold text-[var(--signal)]">{fmtScore(peakVal)}</div>
                          <div className="text-[10.5px] text-[var(--ink-3)]">
                            {peakIsWeightedOnly
                              ? '逐题峰值加权和'
                              : t.peakRank != null
                                ? `曾第 #${t.peakRank}`
                                : '观测峰值总分'}
                            {showWeightedSub ? ` · 题峰 ${fmtScore(t.peakWeightedScore, 0)}` : ''}
                          </div>
                        </td>

                        <td className="num py-2.5 px-2 text-right">
                          {t.currentlyOnBoard ? (
                            <>
                              <div className="font-medium text-[var(--ink)]">
                                {fmtScore(t.currentScore)}{' '}
                                <span className="text-[11px] font-normal text-[var(--ink-3)]">#{t.currentRank}</span>
                              </div>
                              <div className="text-[10.5px]">
                                {dropVsBefore != null && Math.abs(dropVsBefore) >= 0.05 ? (
                                  <span className={dropVsBefore > 0 ? 'text-[var(--signal)]' : 'text-[var(--pass)]'}>
                                    {dropVsBefore > 0 ? `较变动前 −${fmtScore(dropVsBefore)}` : `已回升 +${fmtScore(-dropVsBefore)}`}
                                  </span>
                                ) : (
                                  <span className="text-[var(--ink-3)]">仍在总榜</span>
                                )}
                              </div>
                            </>
                          ) : (
                            <>
                              <span className="inline-block rounded border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--signal)]">
                                已离榜
                              </span>
                              {t.beforeSubs != null && t.beforeSubs > 0 && (
                                <div className="mt-0.5 text-[10px] text-[var(--ink-3)]">原 {fmtInt(t.beforeSubs)} 提交</div>
                              )}
                            </>
                          )}
                        </td>

                        <td className="py-2.5 px-2">
                          <div className="flex max-w-[260px] flex-wrap items-center gap-1">
                            {t.subsDropped > 0 && (
                              <span className="num rounded border border-[var(--signal-border)] bg-[var(--signal-surface)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--signal)]">
                                提交 −{fmtInt(t.subsDropped)}
                              </span>
                            )}
                            {slugsToShow.slice(0, 4).map((slug) => {
                              const meta = probMetaBySlug.get(slug);
                              const cell = t.beforeProblems[slug];
                              const label = cell?.title ?? meta?.title ?? slug;
                              return (
                                <button
                                  key={slug}
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onPickProblem(slug);
                                  }}
                                  title={cell ? `${label}：变动前/峰值 ${fmtScore(cell.score)} 分` : label}
                                  className="num cursor-pointer rounded border border-[var(--rule)] bg-[var(--paper)] px-1.5 py-0.5 text-[10px] text-[var(--ink-2)] hover:border-[var(--signal)] hover:text-[var(--ink)]"
                                >
                                  {label}
                                  {cell ? ` ${cell.score.toFixed(0)}` : ''}
                                </button>
                              );
                            })}
                            {slugsToShow.length > 4 && (
                              <span className="num text-[10px] text-[var(--ink-3)]">+{slugsToShow.length - 4} 题</span>
                            )}
                          </div>
                        </td>

                        <td className="num py-2.5 pl-2 pr-4 text-right text-[11px] text-[var(--ink-3)]" title={fmtTime(t.lastDetectedAt, true)}>
                          <div>{timeAgo(t.lastDetectedAt, now)}</div>
                          <div className="text-[10px]">{fmtTime(t.lastDetectedAt)}</div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {filtered.length > limit && (
              <div className="border-t border-[var(--rule)] px-4 py-3 text-center">
                <button
                  type="button"
                  onClick={() => setLimit((n) => n + 100)}
                  className="editorial-btn px-4 py-1.5 text-xs"
                >
                  加载更多（已显示 {shown.length} / {filtered.length}）
                </button>
              </div>
            )}
          </>
        )}
      </section>

      {/* Chronological Penalty Event Feed */}
      {recentEvents.length > 0 && (
        <section className="editorial-panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--rule)] px-4 py-2.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-[var(--ink)]">近期撤分 / 离榜事件流水（{recentEvents.length}）</span>
              <span className="text-[11px] text-[var(--ink-3)]">按观测时刻倒序</span>
            </div>
            {recentEvents.length > 15 && (
              <button
                type="button"
                onClick={() => setShowAllEvents((v) => !v)}
                className="cursor-pointer text-[11px] text-[var(--ink-2)] hover:text-[var(--ink)] hover:underline"
              >
                {showAllEvents ? '收起' : `展开全部 ${recentEvents.length} 条`}
              </button>
            )}
          </div>
          <div className="divide-y divide-[var(--rule)]">
            {shownEvents.map((ev) => (
              <div
                key={ev.id}
                onClick={() => onOpenTeamHistory(ev.teamKey)}
                className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs hover:bg-[var(--surface-hover)]"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <PenaltyTriggerBadge trigger={ev.trigger} />
                    <span className="font-semibold text-[var(--ink)]">{ev.teamName}</span>
                    {ev.subsDropped > 0 && (
                      <span className="num rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--signal)]">
                        提交 −{fmtInt(ev.subsDropped)}
                      </span>
                    )}
                  </div>
                  <div className="num text-[11px] text-[var(--ink-2)]">{ev.note}</div>
                </div>
                <div className="num flex shrink-0 items-center gap-2.5 text-[11px]">
                  {ev.beforeScore != null && (
                    <span className="text-[var(--ink-2)]">
                      {fmtScore(ev.beforeScore)} →{' '}
                      <strong className={ev.afterScore == null ? 'text-[var(--signal)]' : 'text-[var(--ink)]'}>
                        {ev.afterScore == null ? '离榜' : fmtScore(ev.afterScore)}
                      </strong>
                    </span>
                  )}
                  <span className="text-[var(--ink-3)]" title={fmtTime(ev.detectedAt, true)}>
                    {timeAgo(ev.detectedAt, now)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
