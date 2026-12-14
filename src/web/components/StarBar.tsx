import { useMemo } from 'react';
import { fmtInt, fmtScore } from '../../shared/format.ts';
import { nextTierForRow } from '../../shared/insights.ts';
import { dailyTeamQuotaForTime } from '../../shared/schedule.ts';
import type { Snapshot } from '../../shared/types.ts';
import { useStars } from '../lib/stars.ts';
import { CrownPill, cx } from './ui.tsx';

export function StarBar({
  snap,
  onOpenTeam,
  onCompareTeams,
}: {
  snap: Snapshot;
  onOpenTeam: (key: string) => void;
  onCompareTeams?: (keyA: string, keyB: string) => void;
}) {
  const { keys, toggle, clear } = useStars();

  const rowMap = useMemo(() => new Map(snap.total.rows.map((r) => [r.teamKey, r])), [snap.total.rows]);

  const starredRows = useMemo(
    () => keys.map((k) => rowMap.get(k)).filter((r): r is NonNullable<typeof r> => Boolean(r)),
    [keys, rowMap],
  );

  if (!starredRows.length) return null;
  const topScore = snap.total.rows[0]?.score ?? 0;
  const quota = dailyTeamQuotaForTime();

  return (
    <section className="editorial-panel px-4 py-3">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-medium text-[var(--ink-2)]">
          <span className="text-[var(--signal)]">★</span>
          <span>已关注队伍（{starredRows.length}）</span>
          <span className="hidden text-[11px] text-[var(--ink-3)] sm:inline">· 仅保存在本地浏览器，点击查看全题诊断与沙盘</span>
        </div>
        <div className="flex items-center gap-2.5">
          {starredRows.length >= 2 && onCompareTeams && (
            <button
              type="button"
              onClick={() => onCompareTeams(starredRows[0]!.teamKey, starredRows[1]!.teamKey)}
              className="editorial-btn px-2.5 py-0.5 text-[11px]"
              title={`对比 ${starredRows[0]!.name} vs ${starredRows[1]!.name}`}
            >
              ⚔ 关注队伍 PK
            </button>
          )}
          <button
            type="button"
            onClick={clear}
            className="cursor-pointer text-[11px] text-[var(--ink-3)] transition-colors hover:text-[var(--ink)]"
          >
            清空
          </button>
        </div>
      </div>
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {starredRows.map((r) => {
          const tier = nextTierForRow(r, snap.total.rows);
          const gapTop = Math.max(0, topScore - r.score);
          return (
            <div
              key={r.teamKey}
              onClick={() => onOpenTeam(r.teamKey)}
              className="group flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2 transition-colors hover:border-[var(--rule-strong)]"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="num text-xs font-bold text-[var(--signal)]">#{r.rank}</span>
                  <span className="truncate text-[13px] font-semibold text-[var(--ink)] group-hover:underline">
                    {r.name}
                  </span>
                  <CrownPill bonus={r.leaderBonus} count={r.leaderCount} />
                </div>
                <div className="num mt-0.5 text-[11px] text-[var(--ink-3)]">
                  通过 {r.passCount}/{snap.problems.length} · 提交 {fmtInt(r.submissionCount)}
                  {r.todaySubs != null && (
                    <span
                      className={cx(
                        'ml-1',
                        quota.sharedTeamCap && r.todaySubs >= 90
                          ? 'font-semibold text-[var(--signal)]'
                          : quota.sharedTeamCap && r.todaySubs >= 75
                            ? 'font-medium text-[var(--gold)]'
                            : 'text-[var(--ink-2)]',
                      )}
                      title={`北京时间今日已提交 ${r.todaySubs} 次（${quota.label}）`}
                    >
                      · 今日 {r.todaySubs}
                      {quota.sharedTeamCap ? `/${quota.quota}` : ''}
                    </span>
                  )}
                  {tier ? ` · 距 #${tier.targetRank} 差 ${fmtScore(tier.gap)}` : r.rank === 1 ? ' · 当前领跑全场' : ''}
                  {r.rank > 1 && gapTop > 0 && tier?.targetRank !== 1 ? ` · 距榜首 ${fmtScore(gapTop)}` : ''}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="num text-base font-semibold text-[var(--ink)]">{fmtScore(r.score)}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    toggle(r.teamKey);
                  }}
                  aria-label={`取消关注 ${r.name}`}
                  className="cursor-pointer px-1 text-xs text-[var(--ink-3)] hover:text-[var(--ink)]"
                >
                  ✕
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
