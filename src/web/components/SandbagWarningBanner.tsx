import { useState } from 'react';
import { fmtScore } from '../../shared/format.ts';
import type { SandbagSuspectTeam } from '../../shared/insights.ts';
import { shortStatusLabel } from './ProblemBoardView.tsx';
import { cx, DifficultyBadge } from './ui.tsx';

const COLLAPSE_KEY = 'ict-ops:sandbag-banner-collapsed:v1';

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false;
  }
}

export function SandbagWarningBanner({
  suspects,
  onOpenTeamHistory,
  onOpenActivity,
}: {
  suspects: SandbagSuspectTeam[];
  onOpenTeamHistory: (teamKey: string) => void;
  onOpenActivity: () => void;
}) {
  const [collapsed, setCollapsed] = useState(() => (typeof window !== 'undefined' ? readCollapsed() : false));
  const [showAll, setShowAll] = useState(false);

  if (!suspects.length) return null;

  const toggleCollapse = () => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const confirmedCount = suspects.filter((s) => s.confidence === 'confirmed').length;
  const shown = showAll ? suspects : suspects.slice(0, 6);

  return (
    <section className="rounded-[10px] border border-[var(--signal-border)] bg-[var(--signal-surface)] px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--signal)]">
            <span className="size-1.5 rounded-full bg-[var(--signal)] pulse-live" />
            明显藏分 / 回撤预警（{suspects.length} 队）
          </span>
          {confirmedCount > 0 && (
            <span className="num rounded border border-[var(--signal-border)] bg-[var(--surface)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--signal)]">
              高危 {confirmedCount}
            </span>
          )}
          <span className="hidden text-[11px] text-[var(--ink-2)] md:inline">
            按 150s 峰值回撤与「曾过题现 0 分 / 异常低分」反推亮牌实力，点击卡片查看行为轨迹
          </span>
        </div>

        <div className="flex items-center gap-2.5 text-[11px]">
          {!collapsed && suspects.length > 6 && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className="cursor-pointer text-[var(--ink-2)] hover:text-[var(--ink)] hover:underline"
            >
              {showAll ? '收起部分' : `展开全部 ${suspects.length} 队`}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenActivity}
            className="cursor-pointer font-medium text-[var(--signal)] hover:underline"
          >
            全量追踪 →
          </button>
          <button
            type="button"
            onClick={toggleCollapse}
            className="cursor-pointer text-[var(--ink-3)] hover:text-[var(--ink)]"
          >
            {collapsed ? '展开' : '折叠'}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((s) => {
            const hasPeak = s.items.some((i) => i.reason === 'peak_drop');
            const hasZero = s.items.some((i) => i.reason === 'passed_now_zero');
            const badgeText = hasPeak ? '实锤峰值回撤' : hasZero ? '曾过题现0分' : '异常低分';
            return (
              <div
                key={s.team.teamKey}
                onClick={() => onOpenTeamHistory(s.team.teamKey)}
                className="group flex cursor-pointer flex-col justify-between gap-1.5 rounded-lg border border-[var(--rule)] bg-[var(--surface)] px-3 py-2 transition-colors hover:border-[var(--signal)]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[13px] font-semibold text-[var(--ink)] group-hover:underline">
                        {s.team.name}
                      </span>
                      <span
                        className={cx(
                          'shrink-0 rounded border px-1 py-0.5 text-[9.5px] font-semibold leading-none',
                          s.confidence === 'confirmed'
                            ? 'border-[var(--signal-border)] bg-[var(--signal-soft)] text-[var(--signal)]'
                            : 'border-[var(--gold-border)] bg-[var(--gold-soft)] text-[var(--gold)]',
                        )}
                      >
                        {badgeText}
                      </span>
                    </div>
                    <div className="num mt-0.5 text-[11px] text-[var(--ink-2)]">
                      现 <span className="text-[var(--ink)]">{fmtScore(s.team.score)}</span>
                      {' → '}
                      估 <strong className="text-[var(--signal)]">{fmtScore(s.estimatedScore)}</strong>
                      <span className="ml-1 text-[10.5px] text-[var(--ink-3)]">(+{fmtScore(s.estimatedGain, 0)})</span>
                    </div>
                  </div>
                  <div className="num shrink-0 text-right">
                    <div className="text-xs font-bold text-[var(--signal)]">
                      #{s.team.rank}→估#{s.estimatedRank}
                    </div>
                    {s.rankJump > 0 && (
                      <div className="text-[10px] font-semibold text-[var(--pass)]">↑{s.rankJump} 名</div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1 border-t border-[var(--rule)] pt-1.5 text-[10.5px]">
                  {s.items.map((it) => (
                    <span
                      key={it.slug}
                      className="num inline-flex items-center gap-1 rounded border border-[var(--rule)] bg-[var(--paper)] px-1.5 py-0.5 text-[var(--ink-2)]"
                    >
                      <span className="font-medium text-[var(--ink)]">{it.title}</span>
                      <DifficultyBadge difficulty={it.difficulty} compact />
                      {it.reason === 'peak_drop' && it.peakScore != null ? (
                        <span className="text-[var(--signal)]">
                          峰{it.peakScore.toFixed(1)}→{it.currentScore > 0 ? it.currentScore.toFixed(1) : shortStatusLabel(it.currentStatus)}
                        </span>
                      ) : it.reason === 'passed_now_zero' ? (
                        <span className="text-[var(--gold)]">现 {shortStatusLabel(it.currentStatus)}</span>
                      ) : (
                        <span className="text-[var(--gold)]">仅 {it.currentScore.toFixed(1)}</span>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
