import { TriangleAlert } from 'kubai-icons-react';
import { ArrowRight, ChevronDown } from 'kubai-icons-react/line';
import { useState } from 'react';
import { fmtScore } from '../../shared/format.ts';
import type { SandbagSuspectTeam } from '../../shared/insights.ts';
import { cn } from '../lib/cn.ts';
import { DifficultyBadge } from './ui.tsx';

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
    <section className="rounded-[16px] border border-[var(--signal-border)] bg-[var(--signal-surface)] p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div data-kubai-trigger="" className="flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--signal)]">
            <TriangleAlert size={16} variant="soft" color="#cf3522" trigger="parent" className="shrink-0" />
            明显藏分 / 回撤预警 <span className="num">({suspects.length})</span>
          </span>
          {confirmedCount > 0 && (
            <span className="num rounded-[6px] border border-[var(--signal-border)] bg-[var(--card)] px-1.5 py-[2px] text-[10.5px] font-semibold text-[var(--signal)]">
              高危 {confirmedCount}
            </span>
          )}
          <span className="hidden text-[11.5px] text-[var(--ink-2)] md:inline">
            仅统计仍为 Pass（得分 &gt; 0）的实锤降分回撤与异常低分，已排除报错提交
          </span>
        </div>

        <div className="flex items-center gap-3 text-[12px]">
          {!collapsed && suspects.length > 3 && (
            <button
              type="button"
              onClick={() => setShowAll((v) => !v)}
              className={cn(
                'cursor-pointer text-[var(--ink-2)] hover:text-[var(--ink)] hover:underline',
                suspects.length <= 6 && 'sm:hidden',
              )}
            >
              {showAll ? '收起部分' : `展开全部 ${suspects.length} 队`}
            </button>
          )}
          <button
            type="button"
            onClick={onOpenActivity}
            className="inline-flex cursor-pointer items-center gap-1 font-medium text-[var(--signal)] hover:underline"
          >
            全量追踪
            <ArrowRight size={13} strokeWidth={2} trigger="auto" />
          </button>
          <button
            type="button"
            onClick={toggleCollapse}
            className="inline-flex cursor-pointer items-center gap-0.5 text-[var(--ink-3)] transition-colors hover:text-[var(--ink)]"
          >
            <span>{collapsed ? '展开' : '折叠'}</span>
            <ChevronDown
              size={14}
              strokeWidth={1.9}
              trigger="none"
              className={cn('transition-transform duration-[160ms]', !collapsed && 'rotate-180')}
            />
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {shown.map((s, idx) => {
            const hasPeak = s.items.some((i) => i.reason === 'peak_drop');
            const badgeText = hasPeak ? '实锤降分' : '异常低分';
            return (
              <div
                key={s.team.teamKey}
                onClick={() => onOpenTeamHistory(s.team.teamKey)}
                className={cn(
                  'group flex cursor-pointer flex-col justify-between gap-2 rounded-[10px] border border-[var(--border)] bg-[var(--card)] px-3 py-2.5 transition-[border-color,box-shadow] duration-[120ms] hover:border-[var(--signal)] hover:shadow-[var(--shadow-1)]',
                  !showAll && idx >= 3 && 'hidden sm:flex',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[13px] font-semibold text-[var(--ink)] group-hover:underline">
                        {s.team.name}
                      </span>
                      <span
                        className={cn(
                          'shrink-0 rounded-[5px] border px-1.5 py-[2px] text-[10px] font-semibold leading-none',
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
                    <div className="text-[12px] font-bold text-[var(--signal)]">
                      #{s.team.rank}→估#{s.estimatedRank}
                    </div>
                    {s.rankJump > 0 && (
                      <div className="text-[10.5px] font-semibold text-[var(--pass)]">↑{s.rankJump} 名</div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1 border-t border-[var(--border)] pt-1.5 text-[10.5px]">
                  {s.items.map((it) => (
                    <span
                      key={it.slug}
                      className="num inline-flex items-center gap-1 rounded-[6px] border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[var(--ink-2)]"
                    >
                      <span className="font-medium text-[var(--ink)]">{it.title}</span>
                      <DifficultyBadge difficulty={it.difficulty} compact />
                      {it.reason === 'peak_drop' && it.peakScore != null ? (
                        <span className="text-[var(--signal)]">
                          峰{it.peakScore.toFixed(1)}→{it.currentScore.toFixed(1)}
                        </span>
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
