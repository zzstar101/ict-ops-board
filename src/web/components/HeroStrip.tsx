import { fmtHourRange } from '../../shared/cadence.ts';
import { fmtCompact, fmtFullTime, fmtInt, fmtScore } from '../../shared/format.ts';
import { batchScheduleProgress, operatorBatchScheduleLabel } from '../../shared/schedule.ts';
import type { Snapshot } from '../../shared/types.ts';
import { useNow } from '../lib/hooks.ts';
import { LOAD_TIER_META, useSubmissionCadence } from './SubmissionCadencePanel.tsx';

export function HeroStrip({
  snap,
  onOpenTeam,
  onOpenCadence,
  onOpenRules,
}: {
  snap: Snapshot;
  onOpenTeam: (key: string) => void;
  onOpenCadence?: () => void;
  onOpenRules?: () => void;
}) {
  const now = useNow(60_000);
  const { cadence } = useSubmissionCadence(snap);
  const { contest, total, problems } = snap;
  const topTeam = total.rows[0] ?? null;
  const probCount = problems.length;
  const fullPassCount = probCount > 0 ? total.rows.filter((r) => r.passCount >= probCount).length : 0;
  const scoredCount = total.rows.filter((r) => r.score > 0).length;
  const prog = batchScheduleProgress(contest.startTime, contest.endTime, now);
  const cannVer = problems[0]?.meta.cannVersion || '9.1.0';
  const totalWeight = problems.reduce((s, p) => s + p.meta.difficulty, 0);

  return (
    <section className="border-b border-[var(--rule)] bg-[var(--surface)]">
      <div className="mx-auto max-w-[1360px] px-3 pt-3.5 pb-3.5 sm:px-6 sm:pt-7 sm:pb-5">
        <div className="flex flex-wrap items-center justify-between gap-1.5 sm:gap-2">
          <div className="kicker text-[10px] sm:text-[11px]">
            HUAWEI ICT · ASCEND C FINALS · CANN {cannVer}
          </div>
          <div className="num flex items-center gap-2.5 text-[11px] text-[var(--ink-3)] sm:gap-3 sm:text-[11.5px]">
            <span className="hidden sm:inline">总权重 ×{totalWeight} + 榜首奖 +{totalWeight * 10}</span>
            <span className="hidden md:inline" title={prog.dailyLimitLabel}>
              {prog.dailyLimitShort}
            </span>
            {onOpenRules && (
              <button
                type="button"
                onClick={onOpenRules}
                className="cursor-pointer underline decoration-[var(--rule-strong)] underline-offset-4 transition-colors hover:text-[var(--signal)]"
              >
                规则与放点日程
              </button>
            )}
            <a
              href={contest.sourceUrl}
              target="_blank"
              rel="noreferrer"
              className="underline decoration-[var(--rule-strong)] underline-offset-4 transition-colors hover:text-[var(--ink)]"
            >
              官方原页 ↗
            </a>
          </div>
        </div>

        <div className="mt-1.5 flex flex-col justify-between gap-2.5 sm:mt-2 sm:flex-row sm:items-end sm:gap-3">
          <div>
            <h1 className="text-[17px] leading-snug font-semibold tracking-tight text-[var(--ink)] sm:text-2xl">
              {contest.title}
            </h1>
            <p className="mt-1 hidden text-xs text-[var(--ink-2)] sm:block">
              总分 = <span className="num text-[var(--ink)]">Σ(难度系数 × 单题得分) + Σ(单题第 1 名 × 10 × 难度)</span> · 单题分随各用例全场最优 <span className="num text-[var(--ink)]">tbest</span> 动态重算
            </p>
            <p className="mt-0.5 text-[10.5px] text-[var(--ink-3)] sm:mt-1 sm:text-[11px]">
              {operatorBatchScheduleLabel()}
              {prog.phase === 'batch2' && prog.nextBatch2Wave && prog.nextWaveRemainLabel && (
                <span className="num ml-2 text-[var(--ink-2)]">
                  · 下批放点（→{prog.nextBatch2Wave.cumulative}/50）还有{' '}
                  <strong className={prog.nextBatch2Wave.isFinalRush ? 'text-[var(--signal)]' : 'text-[var(--ink)]'}>
                    {prog.nextWaveRemainLabel}
                  </strong>
                </span>
              )}
              {prog.isFinal30MinWindow && (
                <span className="num ml-2 font-semibold text-[var(--signal)]">
                  · ⚠ 终局 50/50 全公开，距 18:00 截榜仅剩 {prog.milestoneRemainLabel}
                </span>
              )}
            </p>
          </div>
          <div
            className="w-full sm:w-72"
            title={`总决赛进度 ${prog.overallPct.toFixed(0)}%（总剩余 ${prog.overallRemainDays} 天，终榜截至 2027-03-04 18:00；${prog.dailyLimitLabel}）`}
          >
            <div className="num flex items-center justify-between text-[11px]">
              <span className="font-medium text-[var(--ink)]">
                {prog.phase === 'ended' ? (
                  '赛事已结束'
                ) : (
                  <>
                    {prog.milestoneLabel}{' '}
                    <strong className={prog.milestoneRemainDays <= 21 ? 'text-[var(--signal)]' : 'text-[var(--ink)]'}>
                      {prog.milestoneRemainLabel}
                    </strong>
                  </>
                )}
              </span>
              <span className={prog.isFinal30MinWindow ? 'font-semibold text-[var(--signal)]' : 'text-[var(--ink-3)]'}>
                {prog.phaseLabel}
              </span>
            </div>
            <div className="relative mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
              <div
                className="h-full bg-[var(--signal)] transition-all"
                style={{ width: `${Math.min(100, Math.max(2, prog.overallPct))}%` }}
              />
              {/* 第一批截榜与第二批 5 次放点刻度 */}
              {prog.batch1EndPct > 2 && prog.batch1EndPct < 98 && (
                <span
                  className="absolute top-0 bottom-0 w-[1.5px] bg-[var(--ink)]/60"
                  style={{ left: `${prog.batch1EndPct}%` }}
                  title="第一批截榜 2026-12-28 23:59"
                />
              )}
              {prog.batch2ReleaseTicks.map((tick) =>
                tick.pct > 2 && tick.pct < 99.5 ? (
                  <span
                    key={tick.wave}
                    className={
                      tick.isFinalRush
                        ? 'absolute top-0 bottom-0 w-[2px] bg-[var(--signal)]'
                        : 'absolute top-0 bottom-0 w-[1.5px] bg-[var(--gold)]/80'
                    }
                    style={{ left: `${tick.pct}%` }}
                    title={`第二批第 ${tick.wave} 波放点：${tick.dateLabel}（累计公开 ${tick.cumulative}/50 用例）`}
                  />
                ) : null,
              )}
            </div>
            <div className="num mt-1 flex justify-between text-[10px] text-[var(--ink-3)]">
              <span>{fmtFullTime(contest.startTime).slice(0, 10)}</span>
              <span className="text-[var(--ink-2)]">一批 12-28</span>
              <span>2027-03-04 18:00</span>
            </div>
          </div>
        </div>

        <div className="mt-3.5 grid grid-cols-2 gap-x-4 gap-y-3 border-t border-[var(--rule)] pt-3 sm:mt-5 sm:gap-x-6 sm:gap-y-4 sm:pt-4 lg:grid-cols-4">
          <div className="min-w-0">
            <div className="text-[11px] text-[var(--ink-2)] sm:text-xs">当前最高总分</div>
            <div className="num mt-0.5 flex items-baseline gap-0.5 text-[22px] font-light tracking-tight text-[var(--ink)] sm:mt-1 sm:gap-1 sm:text-[28px]">
              {topTeam ? (
                <>
                  <span>{Math.floor(topTeam.score).toLocaleString('zh-CN')}</span>
                  <span className="text-sm text-[var(--ink-3)] sm:text-base">.{(topTeam.score % 1).toFixed(2).slice(2)}</span>
                </>
              ) : (
                '—'
              )}
            </div>
            <div className="mt-0.5 truncate text-[11px] text-[var(--ink-2)] sm:text-xs">
              {topTeam ? (
                <button
                  type="button"
                  onClick={() => onOpenTeam(topTeam.teamKey)}
                  className="cursor-pointer font-medium text-[var(--signal)] hover:underline"
                >
                  {topTeam.name}
                </button>
              ) : (
                '暂无'
              )}
              {topTeam && topTeam.leaderBonus > 0 && (
                <span className="num ml-1 hidden text-[11px] text-[var(--ink-3)] sm:inline">含 +{topTeam.leaderBonus} 榜首奖</span>
              )}
            </div>
          </div>

          <div className="min-w-0 border-l border-[var(--rule)] pl-3.5 sm:pl-5">
            <div className="text-[11px] text-[var(--ink-2)] sm:text-xs">上榜 / 报名队伍</div>
            <div className="num mt-0.5 flex items-baseline gap-1 text-[22px] font-light tracking-tight text-[var(--ink)] sm:mt-1 sm:gap-1.5 sm:text-[28px]">
              <span>{fmtInt(total.rows.length)}</span>
              {contest.participantCount > 0 && (
                <span className="text-xs text-[var(--ink-3)] sm:text-sm">/ {fmtInt(contest.participantCount)}</span>
              )}
            </div>
            <div className="num mt-0.5 text-[11px] text-[var(--ink-3)] sm:text-xs">有效得分 {fmtInt(scoredCount)} 队</div>
          </div>

          <div className="min-w-0 border-t border-[var(--rule)] pt-2.5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
            <div className="text-[11px] text-[var(--ink-2)] sm:text-xs">{probCount} 题全通队伍</div>
            <div className="num mt-0.5 flex items-baseline gap-1 text-[22px] font-light tracking-tight text-[var(--ink)] sm:mt-1 sm:gap-1.5 sm:text-[28px]">
              <span>{fmtInt(fullPassCount)}</span>
              <span className="text-xs text-[var(--ink-3)] sm:text-sm">队</span>
            </div>
            <div className="num mt-0.5 text-[11px] text-[var(--ink-3)] sm:text-xs">
              占上榜 {total.rows.length ? ((fullPassCount / total.rows.length) * 100).toFixed(1) : '0.0'}%
            </div>
          </div>

          <div className="min-w-0 border-t border-l border-[var(--rule)] pt-2.5 pl-3.5 sm:pl-5 lg:border-t-0 lg:pt-0">
            <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-[var(--ink-2)] sm:gap-1.5 sm:text-xs">
              <span>累计提交</span>
              {cadence?.currentRatePerMin != null && (
                <button
                  type="button"
                  onClick={onOpenCadence}
                  title={`当前提交频率 ${cadence.currentRatePerMin.toFixed(1)} 次/分（约 ${Math.round(cadence.currentRatePerMin * 60)} 次/小时）· 点击查看 24 小时低波动冲分时段`}
                  className="num inline-flex cursor-pointer items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium transition-opacity hover:opacity-85 sm:text-[10.5px]"
                  style={{
                    color: LOAD_TIER_META[cadence.currentTier].color,
                    backgroundColor: LOAD_TIER_META[cadence.currentTier].bg,
                    borderColor: LOAD_TIER_META[cadence.currentTier].border,
                  }}
                >
                  <span
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: LOAD_TIER_META[cadence.currentTier].color }}
                  />
                  {LOAD_TIER_META[cadence.currentTier].short} · {cadence.currentRatePerMin.toFixed(1)}/分
                </button>
              )}
            </div>
            <div className="num mt-0.5 text-[22px] font-light tracking-tight text-[var(--ink)] sm:mt-1 sm:text-[28px]">
              {fmtCompact(contest.submissionCount)}
            </div>
            <div className="num mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-[var(--ink-3)] sm:text-xs">
              <span className="hidden sm:inline">均 {total.rows.length ? fmtScore(contest.submissionCount / total.rows.length, 0) : '—'} 次/队</span>
              {cadence?.quietWindow ? (
                <button
                  type="button"
                  onClick={onOpenCadence}
                  className="cursor-pointer text-[var(--pass)] underline decoration-[var(--pass)]/40 underline-offset-2 hover:decoration-[var(--pass)]"
                >
                  低谷 {fmtHourRange(cadence.quietWindow.startHour, cadence.quietWindow.endHour)} →
                </button>
              ) : (
                <span className="sm:hidden">均 {total.rows.length ? fmtScore(contest.submissionCount / total.rows.length, 0) : '—'} 次/队</span>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
