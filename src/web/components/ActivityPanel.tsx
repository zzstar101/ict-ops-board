import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { fmtScore, fmtTime, timeAgo } from '../../shared/format.ts';
import { recentActivity, type LiveChange } from '../../shared/insights.ts';
import type { Snapshot } from '../../shared/types.ts';
import { clearUnreadAlerts } from '../lib/alerts.ts';
import { fetchHistory } from '../lib/api.ts';
import { useNow } from '../lib/hooks.ts';
import { changesStore } from '../lib/live.tsx';
import { useStars } from '../lib/stars.ts';
import type { ActivityWindowParam } from '../router.tsx';
import { DifficultyBadge, EmptyState } from './ui.tsx';

const WINDOWS: readonly { id: ActivityWindowParam; label: string; ms: number }[] = [
  { id: '1h', label: '近 1 小时', ms: 3600_000 },
  { id: '6h', label: '近 6 小时', ms: 6 * 3600_000 },
  { id: '24h', label: '近 24 小时', ms: 24 * 3600_000 },
  { id: '7d', label: '近 7 天', ms: 7 * 86_400_000 },
] as const;

export function ActivityPanel({
  snap,
  win,
  slug,
  onlyStarred,
  onWin,
  onSlug,
  onOnlyStarred,
  onOpenTeam,
  onPickProblem,
}: {
  snap: Snapshot;
  win: ActivityWindowParam;
  slug: string;
  onlyStarred: boolean;
  onWin: (w: ActivityWindowParam) => void;
  onSlug: (s: string) => void;
  onOnlyStarred: (v: boolean) => void;
  onOpenTeam: (teamKey: string) => void;
  onPickProblem: (slug: string) => void;
}) {
  const [includeZero, setIncludeZero] = useState(false);
  const { set: starSet } = useStars();
  const liveChanges = changesStore.use();
  const now = useNow(30_000);
  const probCount = snap.problems.length;

  const historyQuery = useQuery({
    queryKey: ['ict-history'],
    queryFn: fetchHistory,
    staleTime: 30_000,
  });

  useEffect(() => {
    clearUnreadAlerts();
  }, []);

  const windowMs = WINDOWS.find((w) => w.id === win)?.ms ?? 24 * 3600_000;

  const items = useMemo(() => {
    const list = recentActivity(snap, windowMs, slug, now, includeZero);
    return (onlyStarred ? list.filter((x) => starSet.has(x.teamKey)) : list).slice(0, 150);
  }, [snap, windowMs, slug, onlyStarred, starSet, now, includeZero]);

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
      if (combined.length >= 40) break;
    }
    return combined.sort((a, b) => b.detectedAt - a.detectedAt);
  }, [liveChanges, historyQuery.data?.events, now, windowMs, slug, onlyStarred, starSet]);

  return (
    <div className="space-y-4">
      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {WINDOWS.map((w) => (
            <button
              key={w.id}
              type="button"
              aria-pressed={win === w.id}
              onClick={() => onWin(w.id)}
              className="editorial-btn px-2.5 py-1 text-xs"
            >
              {w.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={slug}
            onChange={(e) => onSlug(e.target.value)}
            className="editorial-input py-1 text-xs"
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
            title="默认仅统计得分 > 0 的有效通过成绩"
          >
            含 0 分尝试
          </button>
        </div>
      </div>

      {/* Persisted + Live Event Feed (tbest shifts, crown changes & top submissions) */}
      {mergedEvents.length > 0 && (
        <section className="editorial-panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--rule)] px-4 py-2.5">
            <span className="text-xs font-semibold text-[var(--signal)]">
              ● 全站破纪录与榜首异动（{mergedEvents.length}）
            </span>
            <span className="text-[11px] text-[var(--ink-3)]">合并服务端持久化记录与实时推送，已过滤 tbest 被动掉分噪音</span>
          </div>
          <div className="divide-y divide-[var(--rule)]">
            {mergedEvents.map((c) => {
              const delta = c.prevScore != null ? c.score - c.prevScore : null;
              const isTbest = c.kind === 'tbest';
              const isCrown = c.kind === 'crown';
              return (
                <div
                  key={c.id}
                  onClick={() => (isTbest ? onPickProblem(c.boardId) : c.teamKey && onOpenTeam(c.teamKey))}
                  className="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-4 py-2 text-xs hover:bg-[var(--surface-hover)]"
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span
                      className={
                        isTbest
                          ? 'rounded border border-[var(--gold-border)] bg-[var(--gold-soft)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--gold)]'
                          : isCrown
                            ? 'rounded border border-[var(--signal-border)] bg-[var(--signal-soft)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--signal)]'
                            : 'rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[11px] text-[var(--ink-2)]'
                      }
                    >
                      {isTbest ? '⚡ tbest' : isCrown ? '👑 易主' : c.boardTitle}
                    </span>
                    <span className="truncate font-medium text-[var(--ink)]">{c.name}</span>
                    {!isTbest && <span className="num text-[var(--ink-3)]">#{c.rank}</span>}
                    {c.detail && <span className="text-[11px] text-[var(--ink-2)]">· {c.detail}</span>}
                  </div>
                  <div className="num flex shrink-0 items-center gap-2">
                    {!isTbest && <span className="font-semibold text-[var(--ink)]">{fmtScore(c.score)}</span>}
                    {!isTbest && delta != null && Math.abs(delta) > 0.005 && (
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
    </div>
  );
}
