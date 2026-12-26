import { useQuery } from '@tanstack/react-query';
import { ChartBar } from 'kubai-icons-react';
import { Check, ChevronDown } from 'kubai-icons-react/line';
import { useMemo, useState } from 'react';
import { fmtInt, fmtPct, fmtScore, fmtTime, fmtUs } from '../../shared/format.ts';
import { computeCutoffs, scoreHistogram, TIER_RANKS } from '../../shared/insights.ts';
import { SCHEDULE_TIMELINE_MARKERS } from '../../shared/schedule.ts';
import type { HistoryPoint, Snapshot } from '../../shared/types.ts';
import { fetchHistory } from '../lib/api.ts';
import { cn } from '../lib/cn.ts';
import { useStars } from '../lib/stars.ts';
import {
  BklitAreaLineChart,
  BklitBarChart,
  type AreaLineSeries,
  type BklitBarDatum,
  type TimelineMarker,
} from './charts/index.ts';
import { Menu, MenuItem, MenuPopup, MenuTrigger } from './primitives/menu.tsx';
import { NumberTicker } from './primitives/number-ticker.tsx';
import { SegmentedControl, type SegmentedOption } from './primitives/segmented-control.tsx';
import { SubmissionCadencePanel } from './SubmissionCadencePanel.tsx';
import { DifficultyBadge } from './ui.tsx';

type TrendRange = '24h' | '72h' | '7d' | 'all';

const TREND_OPTIONS: SegmentedOption<TrendRange>[] = [
  { value: '24h', label: '近 24h' },
  { value: '72h', label: '近 72h' },
  { value: '7d', label: '近 7d' },
  { value: 'all', label: '全部' },
];

const SCHEDULE_MARKERS: TimelineMarker[] = SCHEDULE_TIMELINE_MARKERS.map((m) => ({
  at: m.at,
  label: m.label,
  shortLabel: m.shortLabel,
  color: m.tone === 'signal' ? 'var(--signal)' : m.tone === 'gold' ? 'var(--primary)' : 'var(--ink-3)',
}));

export function DistributionPanel({
  snap,
  onOpenTeam,
}: {
  snap: Snapshot;
  onOpenTeam: (teamKey: string) => void;
}) {
  const { keys } = useStars();
  const [trendOp, setTrendOp] = useState(() => snap.problems[0]?.meta.slug ?? '');
  const [trendRange, setTrendRange] = useState<TrendRange>('all');
  const rows = snap.total.rows;
  const probCount = snap.problems.length || 10;
  const bins = useMemo(() => scoreHistogram(rows, 18), [rows]);
  const cutoffs = useMemo(() => computeCutoffs(rows, TIER_RANKS), [rows]);

  const historyQuery = useQuery({
    queryKey: ['ict-history'],
    queryFn: fetchHistory,
    staleTime: 30_000,
  });
  const allHistoryPoints = historyQuery.data?.points ?? [];
  const totalArchivePoints = historyQuery.data?.totalPoints ?? allHistoryPoints.length;

  const historyPoints = useMemo(() => {
    if (trendRange === 'all' || !allHistoryPoints.length) return allHistoryPoints;
    const latestAt = allHistoryPoints[allHistoryPoints.length - 1]!.at;
    const hours = trendRange === '24h' ? 24 : trendRange === '72h' ? 72 : 168;
    const cutoff = latestAt - hours * 3_600_000;
    const sliced = allHistoryPoints.filter((p) => p.at >= cutoff);
    return sliced.length >= 2 ? sliced : allHistoryPoints;
  }, [allHistoryPoints, trendRange]);

  const passDist = useMemo(() => {
    const counts = Array.from({ length: probCount + 1 }, (_, k) => ({
      pass: k,
      count: rows.filter((r) => r.passCount === k).length,
    }));
    return counts.reverse();
  }, [rows, probCount]);
  const maxPassCount = Math.max(1, ...passDist.map((d) => d.count));

  const starred = useMemo(() => {
    const map = new Map(rows.map((r) => [r.teamKey, r]));
    return keys.map((k) => map.get(k)).filter((r): r is NonNullable<typeof r> => Boolean(r));
  }, [keys, rows]);

  const activeOpSlug = snap.problems.some((p) => p.meta.slug === trendOp)
    ? trendOp
    : (snap.problems[0]?.meta.slug ?? '');

  const histBars: BklitBarDatum[] = useMemo(() => {
    const highFloor = bins[bins.length - 3]?.from ?? 1500;
    return bins.map((b, i) => ({
      id: `bin-${i}`,
      label: b.label,
      axisLabel: i === 0 ? '0' : i === Math.floor(bins.length / 2) ? String(b.from) : i === bins.length - 1 ? String(b.to) : '',
      value: b.count,
      color: b.from >= highFloor ? 'var(--primary)' : 'var(--ink-3)',
      tooltipTitle: `${b.label} 分`,
      tooltipDetail: `${fmtInt(b.count)} 支队伍`,
    }));
  }, [bins]);

  return (
    <div className="space-y-4">
      {/* Cutoffs Bento Strip */}
      <section className="sb-surface p-4 sm:p-5">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
          <div data-kubai-trigger="" className="flex items-center gap-2">
            <ChartBar size={17} variant="soft" color="#f5b82e" trigger="parent" />
            <h2 className="text-[15px] font-semibold text-[var(--ink)]">总榜关键名次分数线</h2>
          </div>
          <span className="num text-[11.5px] text-[var(--ink-3)]">按有效得分队伍实时计算</span>
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-8">
          {cutoffs.map((c) => (
            <div
              key={c.rank}
              className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/65 px-3 py-2.5 transition-colors hover:border-[var(--rule-strong)]"
            >
              <div className="num text-[11px] font-medium text-[var(--ink-3)]">Top {c.rank}</div>
              <div className="mt-1 text-[17px] font-semibold text-[var(--ink)]">
                {c.score != null ? (
                  <NumberTicker value={c.score} format={{ minimumFractionDigits: 1, maximumFractionDigits: 1 }} />
                ) : (
                  '—'
                )}
              </div>
              <div className="num mt-0.5 text-[10.5px] text-[var(--ink-3)]">{fmtInt(c.countAtOrAbove)} 队达线</div>
            </div>
          ))}
        </div>

        {starred.length > 0 && (
          <div className="mt-4 border-t border-[var(--border)] pt-3">
            <div className="mb-2 text-[12px] font-medium text-[var(--ink-2)]">已关注队伍距各档分数线</div>
            <div className="flex flex-wrap gap-2">
              {starred.map((team) => {
                const next = cutoffs.filter((c) => c.rank < team.rank && c.score != null).slice(-1)[0];
                return (
                  <button
                    key={team.teamKey}
                    type="button"
                    onClick={() => onOpenTeam(team.teamKey)}
                    className="num cursor-pointer rounded-[8px] border border-[var(--border)] bg-[var(--background)] px-2.5 py-1 text-[11.5px] text-[var(--ink)] transition-colors hover:border-[var(--primary)]"
                  >
                    {team.name} (#{team.rank} · {fmtScore(team.score)})
                    {next && next.score != null && (
                      <span className="ml-1.5 text-[var(--primary)]">
                        距 Top {next.rank} 差 {fmtScore(Math.max(0, next.score - team.score))}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Judge Submission Cadence & Low-Jitter Windows */}
      <SubmissionCadencePanel snap={snap} />

      {/* Historical Cutoff & tbest Convergence Trends (Bklit UI D3 + Motion) */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="num text-[12px] text-[var(--ink-2)]">
            历史趋势归档：
            {allHistoryPoints.length > 0 ? (
              <>
                <strong className="text-[var(--ink)]">{fmtInt(totalArchivePoints)}</strong> 个原始点
                {allHistoryPoints.length >= 2 && (
                  <span className="ml-1.5 text-[var(--ink-3)]">
                    （始于 {fmtTime(allHistoryPoints[0]!.at)} · 全赛季持久化留存）
                  </span>
                )}
              </>
            ) : (
              '采样积累中'
            )}
          </div>
          <SegmentedControl
            layoutId="dist-trend-range"
            size="xs"
            value={trendRange}
            onValueChange={setTrendRange}
            options={TREND_OPTIONS}
            ariaLabel="历史趋势时间窗"
          />
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <section className="sb-surface p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h3 className="text-[14px] font-semibold text-[var(--ink)]">分数线历史走势</h3>
                <p className="mt-0.5 text-[11.5px] text-[var(--ink-3)]">悬停拖动十字准星追踪 Top 1 / 10 / 50 / 100 卷涨节奏</p>
              </div>
              <span className="num text-[11px] text-[var(--ink-3)]">
                {historyPoints.length > 0 ? `${historyPoints.length} 点` : '积累中'}
              </span>
            </div>
            <CutoffTrendChart points={historyPoints} />
          </section>

          <section className="sb-surface p-4 sm:p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-[14px] font-semibold text-[var(--ink)]">公开用例最优耗时（tbest）走势</h3>
                <p className="mt-0.5 text-[11.5px] text-[var(--ink-3)]">追踪单题公开测试集最短耗时（μs）逼近硬件极限的速率</p>
              </div>
              <Menu>
                <MenuTrigger
                  aria-label="选择算子查看 tbest 历史曲线"
                  className="material-face inline-flex h-8 cursor-pointer items-center gap-2 rounded-[10px] px-2.5 text-[12px] font-medium text-[var(--ink)] outline-none"
                >
                  <span className="truncate max-w-[160px]">
                    {snap.problems.find((p) => p.meta.slug === activeOpSlug)?.meta.title ?? activeOpSlug}
                  </span>
                  <DifficultyBadge
                    difficulty={snap.problems.find((p) => p.meta.slug === activeOpSlug)?.meta.difficulty ?? 1}
                    compact
                  />
                  <ChevronDown size={13} strokeWidth={2} trigger="none" className="text-[var(--ink-3)]" />
                </MenuTrigger>
                <MenuPopup align="end" className="min-w-[220px]">
                  {snap.problems.map((p) => {
                    const active = p.meta.slug === activeOpSlug;
                    return (
                      <MenuItem
                        key={p.meta.slug}
                        onClick={() => setTrendOp(p.meta.slug)}
                        className={cn('justify-between', active && 'bg-[var(--flat-face)] font-semibold text-[var(--ink)]')}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="w-3.5 shrink-0 text-[var(--primary)]">
                            {active && <Check size={13} strokeWidth={2.3} trigger="none" />}
                          </span>
                          <span className="truncate">{p.meta.title}</span>
                        </span>
                        <DifficultyBadge difficulty={p.meta.difficulty} compact />
                      </MenuItem>
                    );
                  })}
                </MenuPopup>
              </Menu>
            </div>
            <TbestTrendChart points={historyPoints} slug={activeOpSlug} />
          </section>
        </div>
      </div>

      {/* Histogram + Pass Count Distribution */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <section className="sb-surface p-4 sm:p-5">
          <div className="mb-3 flex items-baseline justify-between">
            <h3 className="text-[14px] font-semibold text-[var(--ink)]">总分分布直方图</h3>
            <span className="num text-[12px] text-[var(--ink-3)]">
              有效得分 {fmtInt(rows.filter((r) => r.score > 0).length)} 队（琥珀黄 = 头部梯队）
            </span>
          </div>
          <BklitBarChart data={histBars} height={210} />
        </section>

        <section className="sb-surface p-4 sm:p-5">
          <div className="mb-3 flex items-baseline justify-between">
            <h3 className="text-[14px] font-semibold text-[var(--ink)]">通关题数分布</h3>
            <span className="num text-[12px] text-[var(--ink-3)]">共 {fmtInt(rows.length)} 队</span>
          </div>
          <div className="space-y-2.5">
            {passDist.map((d) => (
              <div key={d.pass} className="flex items-center gap-2.5 text-[12px]">
                <span className="num w-11 shrink-0 text-right text-[var(--ink-2)]">{d.pass} 题</span>
                <div className="material-well h-2.5 flex-1 overflow-hidden rounded-full">
                  <div
                    className={d.pass === probCount ? 'h-full rounded-full bg-[var(--pass)]' : 'h-full rounded-full bg-[var(--ink-3)]'}
                    style={{ width: `${(d.count / maxPassCount) * 100}%` }}
                  />
                </div>
                <span className="num w-20 shrink-0 text-right text-[11.5px] text-[var(--ink-2)]">
                  {fmtInt(d.count)} <span className="text-[var(--ink-3)]">({fmtPct(d.count, rows.length, 0)})</span>
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

function CutoffTrendChart({ points }: { points: HistoryPoint[] }) {
  const timestamps = useMemo(() => points.map((p) => p.at), [points]);
  const series = useMemo<AreaLineSeries[]>(
    () => [
      {
        id: 't1',
        label: 'Top 1',
        color: 'var(--primary)',
        values: points.map((p) => p.cutoffs['1'] ?? null),
        format: (v) => fmtScore(v, 1),
        fillArea: true,
      },
      {
        id: 't10',
        label: 'Top 10',
        color: 'var(--pass)',
        values: points.map((p) => p.cutoffs['10'] ?? null),
        format: (v) => fmtScore(v, 1),
      },
      {
        id: 't50',
        label: 'Top 50',
        color: 'var(--info)',
        values: points.map((p) => p.cutoffs['50'] ?? null),
        format: (v) => fmtScore(v, 1),
      },
      {
        id: 't100',
        label: 'Top 100',
        color: 'var(--signal)',
        values: points.map((p) => p.cutoffs['100'] ?? null),
        format: (v) => fmtScore(v, 1),
      },
    ],
    [points],
  );

  return (
    <BklitAreaLineChart
      timestamps={timestamps}
      series={series}
      markers={SCHEDULE_MARKERS}
      height={200}
      formatX={(ts) => fmtTime(ts)}
      emptyText="服务端每 30 分钟及显著变动时自动采样，积累 ≥2 点后绘制曲线"
    />
  );
}

const CASE_COLORS = [
  'var(--primary)',
  'var(--pass)',
  'var(--info)',
  'var(--signal)',
  '#c084fc',
  '#38bdf8',
  '#fb923c',
  '#a3e635',
  '#f472b6',
  '#94a3b8',
];

function geoMean(vals: number[]): number | null {
  if (!vals.length) return null;
  let logSum = 0;
  for (const v of vals) logSum += Math.log(v);
  return Math.exp(logSum / vals.length);
}

function TbestTrendChart({ points, slug }: { points: HistoryPoint[]; slug: string }) {
  const [waveMode, setWaveMode] = useState<string>('summary');
  const caseCount = Math.max(0, ...points.map((p) => p.problems[slug]?.tbest.length ?? 0));
  const totalWaves = Math.ceil(caseCount / 10);
  const timestamps = useMemo(() => points.map((p) => p.at), [points]);

  const series = useMemo<AreaLineSeries[]>(() => {
    if (caseCount <= 5) {
      return Array.from({ length: caseCount }, (_, i) => ({
        id: `c${i + 1}`,
        label: `C${i + 1}`,
        color: CASE_COLORS[i] ?? 'var(--ink-2)',
        values: points.map((p) => p.problems[slug]?.tbest[i] ?? null),
        format: (v) => fmtUs(v),
        fillArea: i === 0,
      }));
    }

    const waveNum = waveMode === 'summary' ? null : Number(waveMode);
    if (waveNum == null || waveNum > totalWaves) {
      return [
        {
          id: 'geo',
          label: '全公开几何均值',
          color: 'var(--primary)',
          values: points.map((p) => {
            const arr = (p.problems[slug]?.tbest ?? []).filter((v): v is number => v != null && v > 0);
            return geoMean(arr);
          }),
          format: (v) => fmtUs(v),
          fillArea: true,
        },
        {
          id: 'med',
          label: '中位 tbest',
          color: 'var(--pass)',
          values: points.map((p) => {
            const arr = (p.problems[slug]?.tbest ?? [])
              .filter((v): v is number => v != null && v > 0)
              .sort((a, b) => a - b);
            return arr.length ? arr[Math.floor(arr.length / 2)]! : null;
          }),
          format: (v) => fmtUs(v),
        },
        {
          id: 'max',
          label: '最慢用例 tbest',
          color: 'var(--signal)',
          values: points.map((p) => {
            const arr = (p.problems[slug]?.tbest ?? []).filter((v): v is number => v != null && v > 0);
            return arr.length ? Math.max(...arr) : null;
          }),
          format: (v) => fmtUs(v),
        },
      ];
    }

    const start = (waveNum - 1) * 10;
    const end = Math.min(caseCount, start + 10);
    return Array.from({ length: end - start }, (_, k) => {
      const idx = start + k;
      return {
        id: `c${idx + 1}`,
        label: `C${idx + 1}`,
        color: CASE_COLORS[k % CASE_COLORS.length]!,
        values: points.map((p) => p.problems[slug]?.tbest[idx] ?? null),
        format: (v) => fmtUs(v),
      };
    });
  }, [points, slug, caseCount, waveMode, totalWaves]);

  const waveOptions: SegmentedOption<string>[] = [
    { value: 'summary', label: `全公开均值 (${caseCount})` },
    ...Array.from({ length: totalWaves }, (_, i) => {
      const w = i + 1;
      return { value: String(w), label: `C${i * 10 + 1}–${Math.min(caseCount, w * 10)}` };
    }),
  ];

  return (
    <div className="space-y-2.5">
      {caseCount > 5 && (
        <div className="no-scrollbar overflow-x-auto pb-0.5">
          <SegmentedControl
            layoutId="tbest-wave-mode"
            size="xs"
            value={waveMode}
            onValueChange={setWaveMode}
            options={waveOptions}
            ariaLabel="tbest 曲线分批"
          />
        </div>
      )}
      <BklitAreaLineChart
        timestamps={timestamps}
        series={series}
        markers={SCHEDULE_MARKERS}
        height={200}
        formatX={(ts) => fmtTime(ts)}
        emptyText="积累 ≥2 个采样点后绘制公开用例最优耗时收敛曲线"
      />
    </div>
  );
}
