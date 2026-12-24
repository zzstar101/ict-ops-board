import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { fmtInt, fmtScore, fmtTime, timeAgo } from '../../shared/format.ts';
import { recentActivity, type LiveChange } from '../../shared/insights.ts';
import type { ChangeSignal, PenaltiesPayload, Snapshot } from '../../shared/types.ts';
import { clearUnreadAlerts } from '../lib/alerts.ts';
import { fetchHistory, fetchRecentChanges } from '../lib/api.ts';
import { useNow } from '../lib/hooks.ts';
import { changesStore } from '../lib/live.tsx';
import { useStars } from '../lib/stars.ts';
import type { ActivitySubParam, ActivityWindowParam } from '../router.tsx';
import { PenaltiesBoardPanel } from './PenaltiesBoardPanel.tsx';
import { shortStatusLabel } from './ProblemBoardView.tsx';
import { cx, DifficultyBadge, EmptyState, RankMark, SignalBadge } from './ui.tsx';

const WINDOWS: readonly { id: ActivityWindowParam; label: string; ms: number; hours: number }[] = [
  { id: '1h', label: '近 1 小时', ms: 3600_000, hours: 1 },
  { id: '6h', label: '近 6 小时', ms: 6 * 3600_000, hours: 6 },
  { id: '24h', label: '近 24 小时', ms: 24 * 3600_000, hours: 24 },
  { id: '7d', label: '近 7 天', ms: 7 * 86_400_000, hours: 168 },
] as const;

const SIGNAL_FILTERS: readonly { id: '' | ChangeSignal; label: string }[] = [
  { id: '', label: '全部信号' },
  { id: 'revoked', label: '撤分回滚' },
  { id: 'sandbag', label: '藏分回撤' },
  { id: 'probe', label: '疑似 Probe' },
  { id: 'restore', label: '亮牌恢复' },
  { id: 'hidden_gain', label: '隐藏突破' },
  { id: 'visible_spike', label: '公开冲刺' },
  { id: 'case_drop', label: '新点承压' },
  { id: 'case_adapt', label: '新点适配' },
  { id: 'crown', label: '夺冠' },
  { id: 'pb', label: '刷新峰值' },
] as const;

export function ActivityPanel({
  snap,
  sub,
  win,
  slug,
  onlyStarred,
  penalties,
  penaltiesLoading,
  onSub,
  onWin,
  onSlug,
  onOnlyStarred,
  onOpenTeam,
  onOpenTeamHistory,
  onPickProblem,
}: {
  snap: Snapshot;
  sub: ActivitySubParam;
  win: ActivityWindowParam;
  slug: string;
  onlyStarred: boolean;
  penalties?: PenaltiesPayload;
  penaltiesLoading?: boolean;
  onSub: (s: ActivitySubParam) => void;
  onWin: (w: ActivityWindowParam) => void;
  onSlug: (s: string) => void;
  onOnlyStarred: (v: boolean) => void;
  onOpenTeam: (teamKey: string) => void;
  onOpenTeamHistory: (teamKey: string) => void;
  onPickProblem: (slug: string) => void;
}) {
  const [includeZero, setIncludeZero] = useState(false);
  const [sigFilter, setSigFilter] = useState<'' | ChangeSignal>('');
  const [showAllRadar, setShowAllRadar] = useState(false);
  const { set: starSet } = useStars();
  const liveChanges = changesStore.use();
  const now = useNow(30_000);
  const probCount = snap.problems.length;

  const activeWin = WINDOWS.find((w) => w.id === win) ?? WINDOWS[2]!;
  const windowMs = activeWin.ms;

  const historyQuery = useQuery({
    queryKey: ['ict-history'],
    queryFn: fetchHistory,
    staleTime: 30_000,
  });

  const ledgerQuery = useInfiniteQuery({
    queryKey: ['ict-changes', activeWin.hours, slug, sigFilter],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) =>
      fetchRecentChanges({
        slug,
        signal: sigFilter,
        hours: activeWin.hours,
        limit: 150,
        beforeId: pageParam,
      }),
    getNextPageParam: (lastPage) => (lastPage.hasMore && lastPage.nextBeforeId ? lastPage.nextBeforeId : undefined),
    staleTime: 25_000,
  });

  const firstLedgerPage = ledgerQuery.data?.pages[0];

  useEffect(() => {
    clearUnreadAlerts();
  }, []);

  const items = useMemo(() => {
    const list = recentActivity(snap, windowMs, slug, now, includeZero);
    return (onlyStarred ? list.filter((x) => starSet.has(x.teamKey)) : list).slice(0, 150);
  }, [snap, windowMs, slug, onlyStarred, starSet, now, includeZero]);

  const trackedChanges = useMemo(() => {
    const seen = new Set<number>();
    const raw = [];
    for (const page of ledgerQuery.data?.pages ?? []) {
      for (const c of page.changes) {
        if (seen.has(c.id)) continue;
        seen.add(c.id);
        if (sigFilter === 'sandbag' && !(c.score > 0 && c.status === 'Pass')) continue;
        if (onlyStarred && !starSet.has(c.teamKey)) continue;
        raw.push(c);
      }
    }
    return raw;
  }, [ledgerQuery.data?.pages, sigFilter, onlyStarred, starSet]);

  const sandbagAlerts = useMemo(() => {
    let list = (firstLedgerPage?.sandbagAlerts ?? []).filter(
      (a) => a.currentScore > 0 && a.currentStatus === 'Pass',
    );
    if (slug) list = list.filter((a) => a.slug === slug);
    if (onlyStarred) list = list.filter((a) => starSet.has(a.teamKey));
    return list;
  }, [firstLedgerPage?.sandbagAlerts, slug, onlyStarred, starSet]);

  // 合并本次会话实时推送事件 + 服务端持久化历史异动（按指纹去重并受时间窗/算子/关注过滤）
  const mergedEvents = useMemo(() => {
    const cutoff = now - windowMs;
    const seen = new Set<string>();
    const combined: LiveChange[] = [];
    for (const c of [...liveChanges, ...(historyQuery.data?.events ?? [])]) {
      if (c.detectedAt < cutoff) continue;
      if (slug && c.boardId !== slug) continue;
      if (onlyStarred && c.kind !== 'tbest' && !starSet.has(c.teamKey)) continue;
      const key = `${c.kind}:${c.boardId}:${c.teamKey}:${Math.round(c.score * 100)}:${c.detail ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      combined.push(c);
      if (combined.length >= 30) break;
    }
    return combined.sort((a, b) => b.detectedAt - a.detectedAt);
  }, [liveChanges, historyQuery.data?.events, now, windowMs, slug, onlyStarred, starSet]);

  const shownRadar = showAllRadar ? sandbagAlerts : sandbagAlerts.slice(0, 12);
  const penaltyCount = penalties?.totalTeams ?? 0;

  return (
    <div className="space-y-4">
      {/* Sub-view Switcher: Full Activity Ledger vs Penalties / Off-Board Watchlist */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-[var(--rule)] bg-[var(--surface-muted)] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => onSub('feed')}
            className={cx(
              'cursor-pointer rounded-md px-3 py-1 font-medium transition-colors',
              sub === 'feed' ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs' : 'text-[var(--ink-2)] hover:text-[var(--ink)]',
            )}
          >
            全量行为追踪
          </button>
          <button
            type="button"
            onClick={() => onSub('penalties')}
            className={cx(
              'cursor-pointer rounded-md px-3 py-1 font-medium transition-colors',
              sub === 'penalties' ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs' : 'text-[var(--ink-2)] hover:text-[var(--ink)]',
            )}
          >
            撤分 / 离榜榜
            {penaltyCount > 0 && (
              <span
                className={cx(
                  'num ml-1.5 rounded px-1.5 py-0.5 text-[10px] leading-none',
                  sub === 'penalties'
                    ? 'bg-[var(--signal-soft)] font-semibold text-[var(--signal)]'
                    : 'bg-[var(--paper)] text-[var(--ink-2)]',
                )}
              >
                {penaltyCount}
              </span>
            )}
          </button>
        </div>

        {sub === 'feed' && penaltyCount > 0 && (
          <button
            type="button"
            onClick={() => onSub('penalties')}
            className="num cursor-pointer text-xs text-[var(--signal)] hover:underline"
          >
            查看 {penaltyCount} 支撤分 / 离榜队伍的变动前分数与历史最高分 →
          </button>
        )}
      </div>

      {sub === 'penalties' ? (
        <PenaltiesBoardPanel
          snap={snap}
          data={penalties}
          loading={Boolean(penaltiesLoading)}
          onOpenTeamHistory={onOpenTeamHistory}
          onPickProblem={onPickProblem}
        />
      ) : (
        <>
      {/* Controls */}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-2.5">
        <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap sm:overflow-visible sm:pb-0">
          {WINDOWS.map((w) => (
            <button
              key={w.id}
              type="button"
              aria-pressed={win === w.id}
              onClick={() => onWin(w.id)}
              className="editorial-btn shrink-0 px-2.5 py-1 text-xs whitespace-nowrap"
            >
              {w.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          <select
            value={slug}
            onChange={(e) => onSlug(e.target.value)}
            className="editorial-input min-w-0 flex-1 py-1 text-xs sm:flex-none"
            aria-label="按算子筛选动态"
          >
            <option value="">全部 {probCount} 道算子</option>
            {snap.problems.map((p) => (
              <option key={p.meta.slug} value={p.meta.slug}>
                {p.meta.title} (×{p.meta.difficulty})
              </option>
            ))}
          </select>
          <button
            type="button"
            aria-pressed={onlyStarred}
            onClick={() => onOnlyStarred(!onlyStarred)}
            className="editorial-btn px-2.5 py-1 text-xs"
          >
            仅看关注
          </button>
          <button
            type="button"
            aria-pressed={includeZero}
            onClick={() => setIncludeZero((v) => !v)}
            className="editorial-btn px-2.5 py-1 text-xs"
            title="底部最近提交列表默认仅统计得分 > 0 的有效通过成绩"
          >
            含 0 分尝试
          </button>
        </div>
      </div>

      {/* Sandbag / Pullback / Active-Probing Radar */}
      {sandbagAlerts.length > 0 && (
        <section className="editorial-panel overflow-hidden">
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--rule)] px-4 py-2.5">
            <div>
              <span className="text-xs font-semibold text-[var(--signal)]">
                藏后手 / 异常回撤雷达（{sandbagAlerts.length}）
              </span>
              <span className="ml-2 text-[11px] text-[var(--ink-3)]">
                仅展示仍为有效 Pass（非 CE/WA/RE/TLE 报错）却明显降分回撤的队伍
              </span>
            </div>
            {sandbagAlerts.length > 12 && (
              <button
                type="button"
                onClick={() => setShowAllRadar((v) => !v)}
                className="cursor-pointer text-[11px] text-[var(--ink-2)] hover:text-[var(--ink)] hover:underline"
              >
                {showAllRadar ? '收起' : `展开全部 ${sandbagAlerts.length} 条`}
              </button>
            )}
          </div>
          <div className="grid gap-2 p-3 sm:grid-cols-2 lg:grid-cols-3">
            {shownRadar.map((a) => (
              <div
                key={`${a.teamKey}:${a.slug}`}
                onClick={() => onOpenTeamHistory(a.teamKey)}
                className="flex cursor-pointer items-center justify-between gap-2.5 rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2 text-xs transition-colors hover:border-[var(--signal)]"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <RankMark rank={a.totalRank} />
                    <span className="truncate font-semibold text-[var(--ink)]">{a.teamName}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ink-2)]">
                    <span className="font-medium text-[var(--ink)]">{a.problemTitle}</span>
                    <DifficultyBadge difficulty={a.difficulty} compact />
                    <span className="num rounded border border-[var(--gold-border)] bg-[var(--gold-soft)] px-1 text-[10px] font-medium text-[var(--gold)]">
                      现 {a.currentScore > 0 ? fmtScore(a.currentScore) : shortStatusLabel(a.currentStatus)}
                    </span>
                  </div>
                </div>
                <div className="num shrink-0 text-right">
                  {a.reason === 'peak_drop' && a.peakScore != null ? (
                    <>
                      <div className="text-xs font-semibold text-[var(--signal)]">峰值 {fmtScore(a.peakScore)}</div>
                      <div className="text-[10.5px] text-[var(--ink-3)]">
                        回撤 −{fmtScore(a.dropPoints)}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="text-[11px] font-medium text-[var(--gold)]">曾过题</div>
                      <div className="text-[10px] text-[var(--ink-3)]">当前 0 分</div>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 150s Full-Field Behavior & Intent Ledger */}
      <section className="editorial-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--rule)] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-[var(--ink)]">
              全量行为追踪流水（已显示 {fmtInt(trackedChanges.length)}
              {!onlyStarred && firstLedgerPage?.matchedCount != null && firstLedgerPage.matchedCount > trackedChanges.length
                ? ` / 共 ${fmtInt(firstLedgerPage.matchedCount)}`
                : ''}
              ）
            </span>
            <span className="num text-[11px] text-[var(--ink-3)]">
              每 {firstLedgerPage?.pollIntervalSec ?? 150}s 巡检
              {firstLedgerPage?.trackedSince ? ` · 账本始于 ${fmtTime(firstLedgerPage.trackedSince)}` : ''}
              {firstLedgerPage?.totalRecorded ? ` · 库藏 ${fmtInt(firstLedgerPage.totalRecorded)} 条` : ''}
            </span>
          </div>
          <div className="no-scrollbar flex w-full items-center gap-1 overflow-x-auto pb-0.5 sm:w-auto sm:flex-wrap sm:overflow-visible sm:pb-0">
            {SIGNAL_FILTERS.map((sf) => (
              <button
                key={sf.id || 'all'}
                type="button"
                aria-pressed={sigFilter === sf.id}
                onClick={() => setSigFilter(sf.id)}
                className="editorial-btn shrink-0 px-2 py-1 text-[11px] whitespace-nowrap sm:py-0.5"
              >
                {sf.label}
              </button>
            ))}
          </div>
        </div>
        {!trackedChanges.length ? (
          <div className="px-4 py-8 text-center text-xs text-[var(--ink-3)]">
            {ledgerQuery.isLoading
              ? '正在加载全量行为追踪记录…'
              : '所选时间窗与信号下暂无记录（服务端正在按 150s 节奏持续捕捉每次提交、藏分与 Probe 变动）'}
          </div>
        ) : (
          <div className="divide-y divide-[var(--rule)]">
            {trackedChanges.map((c) => {
              const scoreDelta = c.prevScore != null ? c.score - c.prevScore : null;
              const estDelta = c.estHid != null && c.prevEstHid != null ? c.estHid - c.prevEstHid : null;
              return (
                <div
                  key={c.id}
                  onClick={() => onOpenTeamHistory(c.teamKey)}
                  className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs hover:bg-[var(--surface-hover)]"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <SignalBadge signal={c.signal} />
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onPickProblem(c.slug);
                        }}
                        className="cursor-pointer rounded border border-[var(--rule)] bg-[var(--paper)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink)] hover:border-[var(--signal)]"
                      >
                        {c.problemTitle}
                      </button>
                      <DifficultyBadge difficulty={c.difficulty} compact />
                      <span className="truncate font-semibold text-[var(--ink)]">{c.teamName}</span>
                      {c.submitter && <span className="hidden text-[11px] text-[var(--ink-3)] sm:inline">by {c.submitter}</span>}
                      {c.subsDelta > 0 && (
                        <span className="num rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] text-[var(--ink-2)]">
                          +{c.subsDelta} 提交
                        </span>
                      )}
                    </div>
                    <div className="num text-[11px] text-[var(--ink-2)]">
                      {c.signalNote}
                      {c.estHid != null && (
                        <span className="ml-2 text-[var(--ink-3)]">
                          · est_hid <strong className="text-[var(--ink)]">{fmtScore(c.estHid)}</strong>
                          {estDelta != null && Math.abs(estDelta) >= 0.05 && (
                            <span className={estDelta > 0 ? 'ml-1 text-[var(--pass)]' : 'ml-1 text-[var(--signal)]'}>
                              ({estDelta > 0 ? `+${fmtScore(estDelta)}` : fmtScore(estDelta)})
                            </span>
                          )}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="num flex shrink-0 items-center gap-2.5">
                    <span className="text-[var(--ink-3)]">
                      {c.prevRank != null && c.prevRank !== c.rank ? `#${c.prevRank}→#${c.rank}` : `#${c.rank}`}
                    </span>
                    <span className="font-semibold text-[var(--ink)]">
                      {c.score > 0 ? fmtScore(c.score) : shortStatusLabel(c.status)}
                    </span>
                    {scoreDelta != null && Math.abs(scoreDelta) >= 0.01 && (
                      <span className={scoreDelta > 0 ? 'font-semibold text-[var(--pass)]' : 'font-semibold text-[var(--signal)]'}>
                        {scoreDelta > 0 ? `+${fmtScore(scoreDelta)}` : fmtScore(scoreDelta)}
                      </span>
                    )}
                    <span className="text-[11px] text-[var(--ink-3)]" title={fmtTime(c.detectedAt, true)}>
                      {timeAgo(c.detectedAt, now)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
        {trackedChanges.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--rule)] px-4 py-2.5 text-xs">
            <span className="num text-[11px] text-[var(--ink-3)]">
              当前最远翻至 {fmtTime(trackedChanges[trackedChanges.length - 1]!.detectedAt)}
              {firstLedgerPage?.trackedSince ? `（账本始于 ${fmtTime(firstLedgerPage.trackedSince)}）` : ''}
            </span>
            {ledgerQuery.hasNextPage ? (
              <button
                type="button"
                disabled={ledgerQuery.isFetchingNextPage}
                onClick={() => void ledgerQuery.fetchNextPage()}
                className="editorial-btn px-3 py-1 text-xs"
              >
                {ledgerQuery.isFetchingNextPage ? '加载更早记录中…' : '加载更早 150 条 ↓'}
              </button>
            ) : (
              <span className="num text-[11px] text-[var(--ink-3)]">已加载该筛选窗口全部历史</span>
            )}
          </div>
        )}
      </section>

      {/* Persisted + Live tbest / Crown Event Feed */}
      {mergedEvents.length > 0 && (
        <section className="editorial-panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--rule)] px-4 py-2.5">
            <span className="text-xs font-semibold text-[var(--signal)]">
              ● 放点、破纪录与榜首快讯（{mergedEvents.length}）
            </span>
            <span className="text-[11px] text-[var(--ink-3)]">测试点扩容、tbest 纪录刷新与榜首易主</span>
          </div>
          <div className="divide-y divide-[var(--rule)]">
            {mergedEvents.map((c) => {
              const delta = c.prevScore != null ? c.score - c.prevScore : null;
              const isRelease = c.kind === 'release';
              const isTbest = c.kind === 'tbest';
              const isCrown = c.kind === 'crown';
              return (
                <div
                  key={c.id}
                  onClick={() => (isTbest || isRelease ? onPickProblem(c.boardId) : c.teamKey && onOpenTeamHistory(c.teamKey))}
                  className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs hover:bg-[var(--surface-hover)]"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span
                      className={
                        isRelease
                          ? 'rounded border border-[var(--pass)]/40 bg-[var(--pass-soft)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--pass)]'
                          : isTbest
                            ? 'rounded border border-[var(--gold-border)] bg-[var(--gold-soft)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--gold)]'
                            : isCrown
                              ? 'rounded border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--signal)]'
                              : 'rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[11px] text-[var(--ink-2)]'
                      }
                    >
                      {isRelease ? '📦 放点' : isTbest ? '⚡ tbest' : isCrown ? '👑 易主' : c.boardTitle}
                    </span>
                    <span className="truncate font-medium text-[var(--ink)]">{c.name}</span>
                    {!isTbest && !isRelease && <span className="num text-[var(--ink-3)]">#{c.rank}</span>}
                    {c.detail && <span className="text-[11px] text-[var(--ink-2)]">· {c.detail}</span>}
                  </div>
                  <div className="num flex shrink-0 items-center gap-2">
                    {!isTbest && !isRelease && <span className="font-semibold text-[var(--ink)]">{fmtScore(c.score)}</span>}
                    {!isTbest && !isRelease && delta != null && Math.abs(delta) > 0.005 && (
                      <span className={delta > 0 ? 'font-semibold text-[var(--pass)]' : 'text-[var(--signal)]'}>
                        {delta > 0 ? `+${fmtScore(delta)}` : fmtScore(delta)}
                      </span>
                    )}
                    <span className="text-[11px] text-[var(--ink-3)]" title={fmtTime(c.detectedAt, true)}>
                      {timeAgo(c.detectedAt, now)}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Recent Best-Submission Timeline */}
      <section className="editorial-panel overflow-hidden">
        <div className="flex items-center justify-between border-b border-[var(--rule)] px-4 py-2.5 text-xs text-[var(--ink-2)]">
          <span>
            近期各题{includeZero ? '提交' : '有效成绩'}刷新（共 <strong className="num text-[var(--ink)]">{items.length}</strong> 条）
          </span>
          <span className="hidden text-[11px] text-[var(--ink-3)] sm:inline">按单题最新提交时刻倒序</span>
        </div>
        {!items.length ? (
          <EmptyState>所选时间窗口内暂无成绩刷新记录，可切到更长时间范围查看</EmptyState>
        ) : (
          <div className="divide-y divide-[var(--rule)]">
            {items.map((item) => (
              <div
                key={item.id}
                onClick={() => onOpenTeam(item.teamKey)}
                className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12.5px] hover:bg-[var(--surface-hover)]"
              >
                <div className="flex min-w-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onPickProblem(item.slug);
                    }}
                    className="cursor-pointer rounded border border-[var(--rule)] bg-[var(--paper)] px-2 py-0.5 text-xs font-medium text-[var(--ink)] hover:border-[var(--signal)]"
                  >
                    {item.title}
                  </button>
                  <DifficultyBadge difficulty={item.difficulty} compact />
                  <span className="truncate font-medium text-[var(--ink)]">{item.name}</span>
                  <span className="hidden text-xs text-[var(--ink-3)] sm:inline">by {item.submitter}</span>
                </div>
                <div className="num flex shrink-0 items-center gap-3 text-xs">
                  <span className={item.isLeader ? 'font-bold text-[var(--signal)]' : 'text-[var(--ink-2)]'}>
                    #{item.rank} {item.isLeader ? '👑' : ''}
                  </span>
                  <span className={item.score > 0 ? 'font-semibold text-[var(--ink)]' : 'text-[var(--ink-3)]'}>
                    {fmtScore(item.score)}
                  </span>
                  <span className="text-[11px] text-[var(--ink-3)]" title={fmtTime(item.submittedAt, true)}>
                    {timeAgo(item.atMs, now)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
        </>
      )}
    </div>
  );
}
