import { Award, Trophy } from 'kubai-icons-react';
import { Flame } from 'kubai-icons-react/duotone';
import { motion } from 'motion/react';
import { useMemo } from 'react';
import { fmtInt, fmtPct, fmtScore } from '../../shared/format.ts';
import { nearSweepTeams, operatorBattles, problemSpreadStats } from '../../shared/insights.ts';
import type { Snapshot } from '../../shared/types.ts';
import { NumberTicker } from './primitives/number-ticker.tsx';
import { BatchBadge, CrownPill, DifficultyBadge, RankMark } from './ui.tsx';

export function AnalysisPanel({
  snap,
  onOpenTeam,
  onPickProblem,
}: {
  snap: Snapshot;
  onOpenTeam: (teamKey: string) => void;
  onPickProblem: (slug: string) => void;
}) {
  const probCount = snap.problems.length;
  const battles = useMemo(() => operatorBattles(snap.problems), [snap.problems]);
  const spreads = useMemo(() => problemSpreadStats(snap.problems), [snap.problems]);
  const crownHolders = useMemo(
    () =>
      snap.total.rows
        .filter((r) => r.leaderCount > 0)
        .sort((a, b) => b.leaderBonus - a.leaderBonus || b.leaderCount - a.leaderCount || b.score - a.score),
    [snap.total.rows],
  );
  const nearSweep = useMemo(() => nearSweepTeams(snap, Math.max(1, probCount - 2)).slice(0, 30), [snap, probCount]);

  const closestBattle = useMemo(
    () =>
      battles
        .filter((b) => b.leadMargin != null)
        .sort((a, b) => (a.leadMargin ?? 999) - (b.leadMargin ?? 999))[0] ?? null,
    [battles],
  );
  const hardestOp = useMemo(
    () => [...spreads].sort((a, b) => (b.subsPerPass ?? 0) - (a.subsPerPass ?? 0))[0] ?? null,
    [spreads],
  );

  return (
    <div className="space-y-4">
      {/* Top 4 Bento Insight Tiles */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <motion.div
          data-kubai-trigger=""
          initial={{ opacity: 0, y: 9 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, delay: 0, ease: [0.22, 1, 0.36, 1] }}
          className="bento-tile bento-tile-gold p-3.5"
        >
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--ink-2)]">
            <Trophy size={15} variant="soft" color="#f5b82e" trigger="parent" />
            <span>榜首瓜分格局</span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 text-[24px] font-semibold text-[var(--ink)]">
            <NumberTicker value={crownHolders.length} />
            <span className="text-[12.5px] font-normal text-[var(--ink-3)]">队分占 {probCount} 冠</span>
          </div>
          <div className="mt-1 truncate text-[11.5px] text-[var(--ink-3)]">
            {crownHolders[0] ? `领跑：${crownHolders[0].name} (+${crownHolders[0].leaderBonus})` : '—'}
          </div>
        </motion.div>

        <motion.div
          onClick={() => closestBattle && onPickProblem(closestBattle.slug)}
          initial={{ opacity: 0, y: 9 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, delay: 0.045, ease: [0.22, 1, 0.36, 1] }}
          className="bento-tile cursor-pointer p-3.5 hover:-translate-y-[1px]"
        >
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--ink-2)]">
            <Flame size={14} trigger="none" className="text-[var(--signal)]" />
            <span>最胶着冠亚争夺</span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 text-[24px] font-semibold text-[var(--signal)]">
            {closestBattle?.leadMargin != null ? (
              <NumberTicker value={closestBattle.leadMargin} prefix="+" format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }} />
            ) : (
              '—'
            )}
          </div>
          <div className="num mt-1 truncate text-[11.5px] text-[var(--ink-2)]">
            {closestBattle ? `${closestBattle.title} (×${closestBattle.difficulty})` : '—'}
          </div>
        </motion.div>

        <motion.div
          onClick={() => hardestOp && onPickProblem(hardestOp.slug)}
          initial={{ opacity: 0, y: 9 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, delay: 0.09, ease: [0.22, 1, 0.36, 1] }}
          className="bento-tile cursor-pointer p-3.5 hover:-translate-y-[1px]"
        >
          <div className="text-[11.5px] font-medium text-[var(--ink-2)]">最高调优代价算子</div>
          <div className="mt-1.5 flex items-baseline gap-1 text-[24px] font-semibold text-[var(--primary)]">
            {hardestOp?.subsPerPass != null ? (
              <>
                <NumberTicker value={hardestOp.subsPerPass} format={{ minimumFractionDigits: 1, maximumFractionDigits: 1 }} />
                <span className="text-[12.5px] font-normal text-[var(--ink-3)]">次 / 过题队</span>
              </>
            ) : (
              '—'
            )}
          </div>
          <div className="num mt-1 truncate text-[11.5px] text-[var(--ink-2)]">
            {hardestOp ? `${hardestOp.title} · 平均过题提交` : '—'}
          </div>
        </motion.div>

        <motion.div
          data-kubai-trigger=""
          initial={{ opacity: 0, y: 9 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, delay: 0.135, ease: [0.22, 1, 0.36, 1] }}
          className="bento-tile p-3.5"
        >
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--ink-2)]">
            <Award size={15} variant="soft" color="#38c993" trigger="parent" />
            <span>冲刺全通梯队</span>
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5 text-[24px] font-semibold text-[var(--pass)]">
            <NumberTicker value={nearSweep.length} />
            <span className="text-[12.5px] font-normal text-[var(--ink-3)]">队差 1–2 题</span>
          </div>
          <div className="mt-1 text-[11.5px] text-[var(--ink-3)]">突破缺口即跃升总榜</div>
        </motion.div>
      </div>

      {/* Operator Crown Battle Table */}
      <section className="sb-surface overflow-hidden">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] bg-[var(--background)]/45 px-4 py-3">
          <div>
            <h2 className="text-[14.5px] font-semibold text-[var(--ink)]">{probCount} 题榜首争夺与权重总览</h2>
            <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">
              每道算子第 1 名独享 <span className="num text-[var(--gold)]">+10 × 难度</span> 奖励；「距满分余量」越大说明多 shape 泛化提升空间越大。
            </p>
          </div>
          <span className="num text-[11.5px] text-[var(--ink-3)]">点击算子进单题耗时榜</span>
        </div>

        {/* Mobile Cards */}
        <div className="divide-y divide-[var(--border)] md:hidden">
          {battles.map((b) => (
            <div key={b.slug} className="space-y-2 px-3 py-3 text-[12px]">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onPickProblem(b.slug)}
                    className="cursor-pointer truncate text-[13.5px] font-semibold text-[var(--ink)] hover:text-[var(--primary)]"
                  >
                    {b.title}
                  </button>
                  <DifficultyBadge difficulty={b.difficulty} compact />
                  {b.batch === 'second' && <BatchBadge batch="second" />}
                </div>
                <span className="num shrink-0 text-[11px] text-[var(--ink-3)]">
                  T10 <strong className="text-[var(--ink-2)]">{fmtScore(b.top10Cutoff)}</strong> · {fmtPct(b.passCount, b.attemptCount)}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-[9px] border border-[var(--border)] bg-[var(--background)]/60 px-2.5 py-1.5">
                  <div className="text-[10px] text-[var(--ink-3)]">当前榜首 #1</div>
                  {b.leader ? (
                    <button
                      type="button"
                      onClick={() => onOpenTeam(b.leader!.teamKey)}
                      className="mt-0.5 flex w-full cursor-pointer items-baseline justify-between gap-1 text-left"
                    >
                      <span className="truncate font-medium text-[var(--ink)]">{b.leader.name}</span>
                      <span className="num shrink-0 font-semibold text-[var(--primary)]">{fmtScore(b.leader.score)}</span>
                    </button>
                  ) : (
                    <div className="mt-0.5 text-[var(--ink-3)]">—</div>
                  )}
                </div>
                <div className="rounded-[9px] border border-[var(--border)] bg-[var(--background)]/60 px-2.5 py-1.5">
                  <div className="flex items-center justify-between text-[10px] text-[var(--ink-3)]">
                    <span>紧随 #2</span>
                    {b.leadMargin != null && (
                      <span className={b.leadMargin <= 1.5 ? 'num font-semibold text-[var(--signal)]' : 'num'}>
                        +{fmtScore(b.leadMargin)}
                      </span>
                    )}
                  </div>
                  {b.runnerUp ? (
                    <button
                      type="button"
                      onClick={() => onOpenTeam(b.runnerUp!.teamKey)}
                      className="mt-0.5 flex w-full cursor-pointer items-baseline justify-between gap-1 text-left text-[var(--ink-2)]"
                    >
                      <span className="truncate">{b.runnerUp.name}</span>
                      <span className="num shrink-0 text-[var(--ink-3)]">{fmtScore(b.runnerUp.score)}</span>
                    </button>
                  ) : (
                    <div className="mt-0.5 text-[var(--ink-3)]">—</div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Desktop Table */}
        <div className="hidden overflow-x-auto md:block">
          <table className="w-full min-w-[880px] border-collapse text-left text-[12.5px]">
            <thead>
              <tr className="border-b border-[var(--border)] bg-[var(--background)]/35 text-[11px] font-medium text-[var(--ink-3)]">
                <th className="py-2.5 pl-4 pr-2">算子题目</th>
                <th className="py-2.5 px-2">权重 / 榜首奖</th>
                <th className="py-2.5 px-2">当前榜首 (#1)</th>
                <th className="py-2.5 px-2">紧随其后 (#2)</th>
                <th className="py-2.5 px-2 text-right">领先分差</th>
                <th className="py-2.5 px-2 text-right">距满分余量</th>
                <th className="py-2.5 px-2 text-right">Top 10 线</th>
                <th className="py-2.5 px-2 text-right">通过率</th>
                <th className="py-2.5 pl-2 pr-4 text-right">提交数</th>
              </tr>
            </thead>
            <tbody data-kubai-still="">
              {battles.map((b) => (
                <tr key={b.slug} className="border-b border-[var(--border)]/80 last:border-b-0 hover:bg-[var(--surface-hover)]">
                  <td className="py-2.5 pl-4 pr-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onPickProblem(b.slug)}
                        className="cursor-pointer font-semibold text-[var(--ink)] hover:text-[var(--primary)] hover:underline"
                      >
                        {b.title}
                      </button>
                      {b.batch === 'second' && (
                        <>
                          <BatchBadge batch="second" />
                          <span className="num text-[10px] text-[var(--ink-3)]">
                            {b.visibleCount}/{b.totalTestcases}点
                          </span>
                        </>
                      )}
                      {b.maxOutlierRatio != null && b.maxOutlierRatio >= 3 && (
                        <span className="num rounded-[5px] border border-[var(--gold-border)] bg-[var(--gold-soft)] px-1.5 py-[1px] text-[10px] font-medium text-[var(--gold)]">
                          离群 C{b.outlierCaseIndex} {b.maxOutlierRatio.toFixed(1)}×
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="py-2.5 px-2">
                    <DifficultyBadge difficulty={b.difficulty} />
                  </td>
                  <td className="py-2.5 px-2">
                    {b.leader ? (
                      <button
                        type="button"
                        onClick={() => onOpenTeam(b.leader!.teamKey)}
                        className="cursor-pointer text-left hover:underline"
                      >
                        <span className="font-medium text-[var(--ink)]">{b.leader.name}</span>
                        <span className="num ml-1.5 font-semibold text-[var(--primary)]">{fmtScore(b.leader.score)}</span>
                      </button>
                    ) : (
                      <span className="text-[var(--ink-3)]">—</span>
                    )}
                  </td>
                  <td className="py-2.5 px-2">
                    {b.runnerUp ? (
                      <button
                        type="button"
                        onClick={() => onOpenTeam(b.runnerUp!.teamKey)}
                        className="cursor-pointer text-left text-[var(--ink-2)] hover:text-[var(--ink)] hover:underline"
                      >
                        <span>{b.runnerUp.name}</span>
                        <span className="num ml-1.5 text-[var(--ink-3)]">{fmtScore(b.runnerUp.score)}</span>
                      </button>
                    ) : (
                      <span className="text-[var(--ink-3)]">—</span>
                    )}
                  </td>
                  <td className="num py-2.5 px-2 text-right">
                    {b.leadMargin != null ? (
                      <span className={b.leadMargin <= 1.5 ? 'font-semibold text-[var(--signal)]' : 'text-[var(--ink-2)]'}>
                        +{fmtScore(b.leadMargin)}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="num py-2.5 px-2 text-right">
                    {b.headroomTo100 != null ? (
                      <span className={b.headroomTo100 >= 20 ? 'font-medium text-[var(--gold)]' : 'text-[var(--ink-2)]'}>
                        {fmtScore(b.headroomTo100)}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="num py-2.5 px-2 text-right text-[var(--ink-2)]">{fmtScore(b.top10Cutoff)}</td>
                  <td className="num py-2.5 px-2 text-right text-[var(--ink-2)]">{fmtPct(b.passCount, b.attemptCount)}</td>
                  <td className="num py-2.5 pl-2 pr-4 text-right text-[var(--ink-3)]">{fmtInt(b.submissionCount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Quantile Spread Strip */}
      <section className="sb-surface overflow-hidden">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--border)] bg-[var(--background)]/45 px-4 py-3">
          <div>
            <h3 className="text-[14px] font-semibold text-[var(--ink)]">单题分数分布（P25–中位–P75）</h3>
            <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">
              灰段 <span className="num text-[var(--ink-2)]">后 25% → 中位 → 前 25%</span> · 绿线{' '}
              <span className="num text-[var(--pass)]">Top 10</span> · 金点{' '}
              <span className="num text-[var(--primary)]">#1 榜首</span>
            </p>
          </div>
          <span className="num text-[11px] text-[var(--ink-3)]">0 — 100 分刻度</span>
        </div>
        <div className="divide-y divide-[var(--border)]/80">
          {spreads.map((s) => {
            const p75 = s.p75Score ?? 0;
            const med = s.medianScore ?? 0;
            const p25 = s.p25Score ?? 0;
            const t10 = s.top10Score ?? 0;
            const top1 = s.leaderScore ?? 0;
            return (
              <div
                key={s.slug}
                onClick={() => onPickProblem(s.slug)}
                className="flex cursor-pointer flex-col gap-2 px-4 py-3 transition-colors hover:bg-[var(--surface-hover)] md:flex-row md:items-center md:gap-5"
              >
                <div className="flex items-center justify-between gap-2 md:w-56 md:shrink-0">
                  <span className="truncate text-[13px] font-medium text-[var(--ink)]">{s.title}</span>
                  <DifficultyBadge difficulty={s.difficulty} compact />
                </div>

                <div
                  className="relative h-5 flex-1"
                  title={`${s.title}：P75 ${fmtScore(s.p75Score)} · 中位 ${fmtScore(s.medianScore)} · P25 ${fmtScore(s.p25Score)} · Top10 ${fmtScore(s.top10Score)} · #1 ${fmtScore(s.leaderScore)}`}
                >
                  <div className="absolute top-1/2 right-0 left-0 h-[2px] -translate-y-1/2 rounded-full bg-[var(--border)]" />
                  {s.p75Score != null && s.p25Score != null && (
                    <div
                      className="absolute top-1/2 h-2 -translate-y-1/2 rounded-full bg-[var(--ink-3)]/45"
                      style={{ left: `${Math.min(100, p75)}%`, width: `${Math.max(1, p25 - p75)}%` }}
                    />
                  )}
                  {s.medianScore != null && (
                    <span
                      className="absolute top-1/2 h-3.5 w-[2px] -translate-y-1/2 rounded-full bg-[var(--ink)]"
                      style={{ left: `${Math.min(100, med)}%` }}
                    />
                  )}
                  {s.top10Score != null && (
                    <span
                      className="absolute top-1/2 h-3.5 w-[2px] -translate-y-1/2 rounded-full bg-[var(--pass)]"
                      style={{ left: `${Math.min(100, t10)}%` }}
                    />
                  )}
                  {s.leaderScore != null && (
                    <span
                      className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--primary)] ring-2 ring-[var(--card)]"
                      style={{ left: `${Math.min(100, top1)}%` }}
                    />
                  )}
                </div>

                <div className="num flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] whitespace-nowrap text-[var(--ink-2)] md:w-[390px] md:shrink-0 md:justify-end">
                  <span>
                    中位 <strong className="text-[var(--ink)]">{fmtScore(s.medianScore, 1)}</strong>
                  </span>
                  <span>
                    #1−T10 <strong className="text-[var(--ink)]">{s.spreadTop10 != null ? `+${s.spreadTop10.toFixed(1)}` : '—'}</strong>
                  </span>
                  <span>
                    过题均提{' '}
                    <strong className={s.subsPerPass != null && s.subsPerPass >= 35 ? 'text-[var(--signal)]' : 'text-[var(--ink)]'}>
                      {s.subsPerPass != null ? `${s.subsPerPass.toFixed(1)}次` : '—'}
                    </strong>
                  </span>
                  <span className="text-[var(--ink-3)]">未过 {fmtInt(s.wrongCount + s.failCount)} 队</span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Bottom 2-col: Crown Holders + Near-Sweep */}
      <div className="grid gap-4 lg:grid-cols-2">
        <section className="sb-surface overflow-hidden">
          <div className="border-b border-[var(--border)] bg-[var(--background)]/45 px-4 py-3">
            <h3 className="text-[14px] font-semibold text-[var(--ink)]">榜首奖励归属榜</h3>
            <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">共 {crownHolders.length} 支队伍瓜分 {probCount} 道题的榜首加分</p>
          </div>
          <div className="divide-y divide-[var(--border)]/80">
            {crownHolders.map((t) => {
              const ledOps = snap.problems.filter((p) => t.problems[p.meta.slug]?.isLeader);
              return (
                <div
                  key={t.teamKey}
                  onClick={() => onOpenTeam(t.teamKey)}
                  className="flex cursor-pointer items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-[var(--surface-hover)]"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <RankMark rank={t.rank} />
                      <span className="truncate text-[13.5px] font-semibold text-[var(--ink)]">{t.name}</span>
                      <CrownPill bonus={t.leaderBonus} count={t.leaderCount} />
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5 pl-9">
                      {ledOps.map((p) => (
                        <span
                          key={p.meta.slug}
                          className="num rounded-[6px] border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[10.5px] text-[var(--ink-2)]"
                        >
                          {p.meta.title} ×{p.meta.difficulty}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="num shrink-0 text-right">
                    <div className="text-[14.5px] font-semibold text-[var(--ink)]">{fmtScore(t.score)}</div>
                    <div className="text-[10.5px] text-[var(--ink-3)]">基础 {fmtScore(t.weightedScore)}</div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="sb-surface overflow-hidden">
          <div className="border-b border-[var(--border)] bg-[var(--background)]/45 px-4 py-3">
            <h3 className="text-[14px] font-semibold text-[var(--ink)]">冲刺 {probCount} 题全通观察</h3>
            <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">
              已过 {Math.max(1, probCount - 2)}–{Math.max(1, probCount - 1)} 题、仅差 1–2 道即可全通的前 30 支队伍
            </p>
          </div>
          <div className="max-h-[440px] divide-y divide-[var(--border)]/80 overflow-y-auto">
            {nearSweep.length === 0 ? (
              <div className="p-8 text-center text-[12px] text-[var(--ink-3)]">暂无差 1–2 题全通队伍</div>
            ) : (
              nearSweep.map(({ team, missingSlugs }) => (
                <div
                  key={team.teamKey}
                  onClick={() => onOpenTeam(team.teamKey)}
                  className="flex cursor-pointer items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-[var(--surface-hover)]"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <RankMark rank={team.rank} />
                      <span className="truncate text-[13px] font-medium text-[var(--ink)]">{team.name}</span>
                      <span className="num text-[11px] text-[var(--ink-3)]">
                        {team.passCount}/{probCount}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1 pl-9 text-[10.5px] text-[var(--ink-2)]">
                      <span className="text-[var(--ink-3)]">待破：</span>
                      {missingSlugs.map((m) => (
                        <span
                          key={m.slug}
                          className={
                            m.attempted
                              ? 'num rounded-[5px] border border-dashed border-[var(--gold-border)] bg-[var(--gold-soft)]/50 px-1.5 py-0.5 text-[var(--gold)]'
                              : 'num rounded-[5px] border border-[var(--border)] px-1.5 py-0.5'
                          }
                        >
                          {m.title} ×{m.difficulty}
                          {m.attempted ? ' · 0分' : ''}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="num shrink-0 text-[13.5px] font-semibold text-[var(--ink)]">{fmtScore(team.score)}</div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
