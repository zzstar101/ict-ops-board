import { Star as StarLayered, TriangleAlert, Trophy } from 'kubai-icons-react';
import { Clock, Crown, Flame } from 'kubai-icons-react/duotone';
import { ArrowRight, ArrowUpRight, GitCompare } from 'kubai-icons-react/line';
import { motion } from 'motion/react';
import { useMemo } from 'react';
import { fmtHourRange } from '../../shared/cadence.ts';
import { fmtInt } from '../../shared/format.ts';
import type { SandbagSuspectTeam } from '../../shared/insights.ts';
import { batchScheduleProgress } from '../../shared/schedule.ts';
import type { Snapshot } from '../../shared/types.ts';
import { cn } from '../lib/cn.ts';
import { useNow } from '../lib/hooks.ts';
import { useStars } from '../lib/stars.ts';
import { BklitAreaLineChart } from './charts/index.ts';
import { NumberTicker } from './primitives/number-ticker.tsx';
import { LOAD_TIER_META, useSubmissionCadence } from './SubmissionCadencePanel.tsx';

/**
 * 紧凑全宽 Bento 遥测面板（桌面总高 ~148px，比原 565px 垂直堆叠压缩 >70%，让首屏直接呈现 11+ 支队伍）
 */
export function BentoTelemetryDeck({
  snap,
  sandbagSuspects,
  penaltiesCount,
  onOpenTeam,
  onOpenTeamHistory,
  onCompareTeams,
  onOpenCadence,
  onOpenActivity,
  onOpenPenalties,
  onOpenRules,
}: {
  snap: Snapshot;
  sandbagSuspects: SandbagSuspectTeam[];
  penaltiesCount: number;
  onOpenTeam: (key: string) => void;
  onOpenTeamHistory: (key: string) => void;
  onCompareTeams: (keyA: string, keyB: string) => void;
  onOpenCadence: () => void;
  onOpenActivity: () => void;
  onOpenPenalties: () => void;
  onOpenRules: () => void;
}) {
  const now = useNow(60_000);
  const { cadence } = useSubmissionCadence(snap);
  const { keys: starKeys } = useStars();
  const { contest, total, problems } = snap;

  const topTeam = total.rows[0] ?? null;
  const probCount = problems.length;
  const fullPassCount = probCount > 0 ? total.rows.filter((r) => r.passCount >= probCount).length : 0;
  const scoredCount = total.rows.filter((r) => r.score > 0).length;
  const fullPassRate = total.rows.length ? (fullPassCount / total.rows.length) * 100 : 0;
  const prog = batchScheduleProgress(contest.startTime, contest.endTime, now);
  const cannVer = problems[0]?.meta.cannVersion || '9.1.0';
  const totalWeight = problems.reduce((s, p) => s + p.meta.difficulty, 0);

  const rowMap = useMemo(() => new Map(total.rows.map((r) => [r.teamKey, r])), [total.rows]);
  const starredRows = useMemo(
    () => starKeys.map((k) => rowMap.get(k)).filter((r): r is NonNullable<typeof r> => Boolean(r)),
    [starKeys, rowMap],
  );

  // Build real 24h mini sparkline from cadence buckets
  const sparkData = useMemo(() => {
    const buckets = cadence?.recent15m.length ? cadence.recent15m.slice(-36) : (cadence?.recent1h.slice(-24) ?? []);
    if (buckets.length < 2) return null;
    return {
      timestamps: buckets.map((b) => b.at),
      values: buckets.map((b) => b.rate),
    };
  }, [cadence]);

  const curTier = cadence ? LOAD_TIER_META[cadence.currentTier] : null;

  return (
    <section className="space-y-2.5">
      {/* Ultra-slim Contest Context Strip (single line on desktop) */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <h1 className="text-[15px] leading-snug font-semibold text-[var(--ink)] sm:truncate sm:text-[17px]">
            {contest.title}
          </h1>
          <span className="num rounded-[6px] border border-[var(--border)] bg-[var(--card)] px-1.5 py-[1px] text-[11px] text-[var(--ink-2)]">
            CANN {cannVer}
          </span>
          <span className="num hidden text-[11.5px] text-[var(--ink-3)] md:inline">
            权重 ×{totalWeight} · 榜首奖 +{totalWeight * 10} · {prog.dailyLimitShort}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11.5px]">
          <button
            type="button"
            onClick={onOpenRules}
            className="inline-flex cursor-pointer items-center gap-1.5 text-[var(--ink-2)] transition-colors hover:text-[var(--ink)]"
            title={`总决赛进度 ${prog.overallPct.toFixed(0)}%，点击查看两批放点日程与合规红线`}
          >
            <Clock size={13} trigger="auto" className="text-[var(--ink-3)]" />
            <span>
              {prog.phase === 'ended' ? (
                '赛事已结束'
              ) : (
                <>
                  {prog.milestoneLabel}{' '}
                  <strong className={cn('num', prog.milestoneRemainDays <= 21 ? 'text-[var(--signal)]' : 'text-[var(--ink)]')}>
                    {prog.milestoneRemainLabel}
                  </strong>
                </>
              )}
            </span>
            <span className="material-well relative hidden h-1.5 w-20 overflow-hidden rounded-full sm:inline-block">
              <span
                className="block h-full rounded-full bg-[var(--primary)]"
                style={{ width: `${Math.min(100, Math.max(4, prog.overallPct))}%` }}
              />
            </span>
          </button>

          <a
            href={contest.sourceUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-0.5 text-[var(--ink-3)] transition-colors hover:text-[var(--ink)]"
          >
            <span>官方原页</span>
            <ArrowUpRight size={12} strokeWidth={1.9} trigger="auto" />
          </a>
        </div>
      </div>

      {/* 4-Column Asymmetric Bento Telemetry Row */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-12">
        {/* Bento 1: Leader Score */}
        <motion.div
          data-kubai-trigger=""
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, delay: 0, ease: [0.22, 1, 0.36, 1] }}
          className="bento-tile bento-tile-gold flex flex-col justify-between p-3 sm:p-3.5 lg:col-span-3"
        >
          <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium text-[var(--ink-2)]">
            <span className="inline-flex items-center gap-1.5">
              <Trophy size={15} variant="soft" color="#f5b82e" trigger="parent" />
              <span>领跑总分</span>
            </span>
            {topTeam && topTeam.leaderBonus > 0 && (
              <span
                className="num inline-flex items-center gap-0.5 rounded-[6px] border border-[var(--gold-border)] bg-[var(--gold-soft)] px-1.5 py-[1px] text-[10.5px] font-semibold text-[var(--gold)]"
                title={`含 ${topTeam.leaderCount} 道单题榜首加分 +${topTeam.leaderBonus}`}
              >
                <Crown size={11} trigger="none" />+{topTeam.leaderBonus}
              </span>
            )}
          </div>
          <div className="mt-1.5 text-[24px] leading-none font-semibold tracking-tight text-[var(--ink)] sm:text-[28px]">
            {topTeam ? (
              <NumberTicker
                value={topTeam.score}
                format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }}
              />
            ) : (
              '—'
            )}
          </div>
          <div className="mt-1.5 flex items-center justify-between gap-2 text-[12px]">
            {topTeam ? (
              <button
                type="button"
                onClick={() => onOpenTeam(topTeam.teamKey)}
                className="cursor-pointer truncate font-medium text-[var(--ink)] underline decoration-[var(--gold-border)] decoration-2 underline-offset-4 transition-colors hover:text-[var(--gold)] hover:decoration-[var(--primary)]"
              >
                {topTeam.name}
              </button>
            ) : (
              <span className="text-[var(--ink-3)]">—</span>
            )}
            {topTeam && total.rows[1] && (
              <span className="num shrink-0 text-[11px] text-[var(--pass)]">
                领先#2 +{(topTeam.score - total.rows[1].score).toFixed(2)}
              </span>
            )}
          </div>
        </motion.div>

        {/* Bento 2: Teams & Full Pass Progress */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, delay: 0.045, ease: [0.22, 1, 0.36, 1] }}
          className="bento-tile flex flex-col justify-between p-3 sm:p-3.5 lg:col-span-3"
        >
          <div className="flex items-center justify-between text-[11.5px] font-medium text-[var(--ink-2)]">
            <span>上榜 / 全通</span>
            <span className="num text-[11px] text-[var(--pass)]">{fullPassRate.toFixed(1)}% 全通</span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-2">
            <span className="text-[24px] leading-none font-semibold tracking-tight text-[var(--ink)] sm:text-[28px]">
              <NumberTicker value={total.rows.length} />
            </span>
            <span className="num text-[12px] text-[var(--ink-3)]">
              / {fmtInt(contest.participantCount || total.rows.length)}
            </span>
          </div>
          <div className="mt-2 space-y-1">
            <div className="material-well h-1.5 w-full overflow-hidden rounded-full">
              <div
                className="h-full rounded-full bg-[var(--pass)] shadow-[0_0_8px_rgb(56_201_147/0.35)] transition-[width] duration-500"
                style={{ width: `${Math.min(100, fullPassRate)}%` }}
              />
            </div>
            <div className="num flex justify-between text-[10.5px] text-[var(--ink-3)]">
              <span>{probCount}题全通 <strong className="text-[var(--ink-2)]">{fmtInt(fullPassCount)}</strong> 队</span>
              <span>有效 {fmtInt(scoredCount)}</span>
            </div>
          </div>
        </motion.div>

        {/* Bento 3: Submissions + Live Bklit D3 Sparkline */}
        <motion.div
          onClick={onOpenCadence}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, delay: 0.09, ease: [0.22, 1, 0.36, 1] }}
          className="bento-tile group flex cursor-pointer flex-col justify-between p-3 hover:-translate-y-[1px] sm:p-3.5 lg:col-span-3"
        >
          <div className="flex items-center justify-between gap-1 text-[11.5px] font-medium text-[var(--ink-2)]">
            <span>评测机脉搏</span>
            {cadence?.currentRatePerMin != null && curTier ? (
              <span
                className="num inline-flex items-center gap-1 rounded-full border px-1.5 py-[1px] text-[10px] font-medium"
                style={{ color: curTier.color, backgroundColor: curTier.bg, borderColor: curTier.border }}
              >
                <Flame size={10} trigger="none" />
                {cadence.currentRatePerMin.toFixed(1)}/m
              </span>
            ) : (
              <span className="num text-[10.5px] text-[var(--ink-3)]">24h 曲线 →</span>
            )}
          </div>

          <div className="mt-1.5 flex flex-col gap-1.5 sm:mt-1 sm:flex-row sm:items-end sm:justify-between sm:gap-3">
            <div className="shrink-0">
              <div className="flex items-baseline gap-1">
                <span className="text-[22px] leading-none font-semibold tracking-tight text-[var(--ink)] sm:text-[26px]">
                  <NumberTicker
                    value={contest.submissionCount}
                    format={
                      contest.submissionCount >= 100_000
                        ? { notation: 'compact', maximumFractionDigits: 1 }
                        : undefined
                    }
                  />
                </span>
                <span className="text-[11px] text-[var(--ink-3)]">次</span>
              </div>
              <div className="num mt-1 text-[10.5px] text-[var(--ink-3)]">
                {cadence?.quietWindow ? (
                  <span className="text-[var(--pass)] group-hover:underline">
                    低谷 {fmtHourRange(cadence.quietWindow.startHour, cadence.quietWindow.endHour)} →
                  </span>
                ) : (
                  <span>累计提交</span>
                )}
              </div>
            </div>

            <div className="min-h-[34px] min-w-0 w-full sm:w-auto sm:flex-1">
              {sparkData && (
                <BklitAreaLineChart
                  sparkline
                  height={34}
                  timestamps={sparkData.timestamps}
                  series={[
                    {
                      id: 'pulse',
                      label: '频率',
                      color: curTier?.color ?? 'var(--pass)',
                      values: sparkData.values,
                      fillArea: true,
                    },
                  ]}
                />
              )}
            </div>
          </div>
        </motion.div>

        {/* Bento 4: Tactical Radar (Sandbag + Penalties + Starred Quick Dock) */}
        <motion.div
          data-kubai-trigger=""
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, delay: 0.135, ease: [0.22, 1, 0.36, 1] }}
          className={cn(
            'bento-tile flex flex-col justify-between p-3 sm:p-3.5 lg:col-span-3',
            sandbagSuspects.length > 0 && 'bento-tile-signal',
          )}
        >
          <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium text-[var(--ink-2)]">
            <span className="inline-flex items-center gap-1.5">
              {sandbagSuspects.length > 0 ? (
                <TriangleAlert size={14} variant="soft" color="#ef5b5b" trigger="parent" />
              ) : (
                <StarLayered size={14} variant="soft" color="#f5b82e" trigger="parent" />
              )}
              <span>异动预警与关注</span>
            </span>
            <button
              type="button"
              onClick={onOpenActivity}
              className="inline-flex cursor-pointer items-center gap-0.5 text-[11px] text-[var(--ink-3)] transition-colors hover:text-[var(--ink)]"
            >
              <span>全量</span>
              <ArrowRight size={11} strokeWidth={2} trigger="auto" />
            </button>
          </div>

          <div className="mt-1.5 space-y-1.5">
            {/* Top row: Sandbag + Penalties compact badges */}
            <div className="flex flex-wrap items-center gap-1.5">
              {sandbagSuspects.length > 0 ? (
                <button
                  type="button"
                  onClick={() => onOpenTeamHistory(sandbagSuspects[0]!.team.teamKey)}
                  className="num inline-flex max-w-full cursor-pointer items-center gap-1.5 truncate rounded-[7px] border border-[var(--signal-border)] bg-[var(--signal-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--signal)] transition-opacity hover:opacity-85"
                  title="「藏分」指通过后得分大幅低于历史峰值（可能保留了高分版本），点击查看历史回撤"
                >
                  <span className="shrink-0 font-semibold">藏分 {sandbagSuspects.length}</span>
                  <span className="truncate text-[var(--ink)]">{sandbagSuspects[0]!.team.name}</span>
                  <span className="shrink-0">→估#{sandbagSuspects[0]!.estimatedRank}</span>
                </button>
              ) : (
                <span className="num rounded-[7px] border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] text-[var(--pass)]">
                  暂无藏分预警
                </span>
              )}

              {penaltiesCount > 0 && (
                <button
                  type="button"
                  onClick={onOpenPenalties}
                  className="num cursor-pointer rounded-[7px] border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[11px] text-[var(--ink-2)] transition-colors hover:border-[var(--signal)] hover:text-[var(--signal)]"
                >
                  撤分/离榜 {penaltiesCount}
                </button>
              )}
            </div>

            {/* Bottom row: Starred teams compact pills + 1-click PK */}
            {starredRows.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1">
                {starredRows.slice(0, 2).map((r) => (
                  <button
                    key={r.teamKey}
                    type="button"
                    onClick={() => onOpenTeam(r.teamKey)}
                    className="num inline-flex max-w-[116px] cursor-pointer items-center gap-1 truncate rounded-[6px] border border-[var(--gold-border)] bg-[var(--gold-soft)] px-1.5 py-[2px] text-[10.5px] text-[var(--ink)] hover:border-[var(--primary)]"
                  >
                    <span className="font-bold text-[var(--gold)]">#{r.rank}</span>
                    <span className="truncate">{r.name}</span>
                  </button>
                ))}
                {starredRows.length > 2 && (
                  <span className="num text-[10.5px] text-[var(--ink-3)]">+{starredRows.length - 2}</span>
                )}
                {starredRows.length >= 2 && (
                  <button
                    type="button"
                    onClick={() => onCompareTeams(starredRows[0]!.teamKey, starredRows[1]!.teamKey)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-[6px] bg-[var(--primary)] px-1.5 py-[2px] text-[10.5px] font-semibold text-[var(--primary-foreground)] hover:opacity-90"
                  >
                    <GitCompare size={11} strokeWidth={2.2} trigger="none" />
                    <span>PK</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="text-[11px] text-[var(--ink-3)]">
                点星标置顶追踪 · 勾选 2 队可一键 PK
              </div>
            )}
          </div>
        </motion.div>
      </div>
    </section>
  );
}
