import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { fmtInt, fmtPct, fmtScore, fmtTime, fmtUs } from '../../shared/format.ts';
import { computeCutoffs, scoreHistogram, TIER_RANKS } from '../../shared/insights.ts';
import { SCHEDULE_TIMELINE_MARKERS } from '../../shared/schedule.ts';
import type { HistoryPoint, Snapshot } from '../../shared/types.ts';
import { fetchHistory } from '../lib/api.ts';
import { useStars } from '../lib/stars.ts';
import { SubmissionCadencePanel } from './SubmissionCadencePanel.tsx';
import { cx } from './ui.tsx';

type TrendRange = '24h' | '72h' | '7d' | 'all';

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
  const maxBin = Math.max(1, ...bins.map((b) => b.count));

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

  const activeOpSlug = snap.problems.some((p) => p.meta.slug === trendOp) ? trendOp : (snap.problems[0]?.meta.slug ?? '');

  return (
    <div className="space-y-5">
      {/* Cutoffs Grid */}
      <section className="editorial-panel p-4">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-sm font-semibold text-[var(--ink)]">总榜关键名次分数线</h2>
          <span className="text-xs text-[var(--ink-3)]">按有效得分队伍计算</span>
        </div>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-8">
          {cutoffs.map((c) => (
            <div key={c.rank} className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2.5">
              <div className="num text-[11px] font-medium text-[var(--ink-3)]">Top {c.rank}</div>
              <div className="num mt-1 text-base font-semibold text-[var(--ink)]">{fmtScore(c.score)}</div>
              <div className="num mt-0.5 text-[10.5px] text-[var(--ink-3)]">{fmtInt(c.countAtOrAbove)} 队达线</div>
            </div>
          ))}
        </div>

        {starred.length > 0 && (
          <div className="mt-4 border-t border-[var(--rule)] pt-3">
            <div className="mb-2 text-xs font-medium text-[var(--ink-2)]">已关注队伍距各档分数线</div>
            <div className="flex flex-wrap gap-2">
              {starred.map((team) => {
                const next = cutoffs.filter((c) => c.rank < team.rank && c.score != null).slice(-1)[0];
                return (
                  <button
                    key={team.teamKey}
                    type="button"
                    onClick={() => onOpenTeam(team.teamKey)}
                    className="num cursor-pointer rounded-md border border-[var(--rule)] bg-[var(--surface-muted)] px-2.5 py-1 text-xs text-[var(--ink)] hover:border-[var(--signal)]"
                  >
                    {team.name} (#{team.rank} · {fmtScore(team.score)})
                    {next && next.score != null && (
                      <span className="ml-1.5 text-[var(--signal)]">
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

      {/* Historical Cutoff & tbest Convergence Trends */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="num text-xs text-[var(--ink-2)]">
            历史趋势归档：
            {allHistoryPoints.length > 0 ? (
              <>
                <strong className="text-[var(--ink)]">{fmtInt(totalArchivePoints)}</strong> 个原始点
                {allHistoryPoints.length >= 2 && (
                  <span className="ml-1.5 text-[var(--ink-3)]">
                    （始于 {fmtTime(allHistoryPoints[0]!.at)} · 全赛季 SQLite 持久化留存）
                  </span>
                )}
              </>
            ) : (
              '采样积累中'
            )}
          </div>
          <div className="flex items-center gap-1">
            {(
              [
                ['24h', '近 24h'],
                ['72h', '近 72h'],
                ['7d', '近 7d'],
                ['all', '全部'],
              ] as const
            ).map(([id, lbl]) => (
              <button
                key={id}
                type="button"
                aria-pressed={trendRange === id}
                onClick={() => setTrendRange(id)}
                className="editorial-btn px-2 py-0.5 text-[11px]"
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <section className="editorial-panel p-3 sm:p-4">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[var(--ink)]">分数线历史走势</h3>
                <p className="mt-0.5 text-[11px] text-[var(--ink-3)]">追踪 Top 1 / Top 10 / Top 50 / Top 100 卷涨节奏</p>
              </div>
              <span className="num text-[11px] text-[var(--ink-3)]">
                {historyPoints.length > 0 ? `展示 ${historyPoints.length} 点` : '采样积累中'}
              </span>
            </div>
            <CutoffTrendChart points={historyPoints} />
          </section>

          <section className="editorial-panel p-3 sm:p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[var(--ink)]">公开用例 tbest 收敛走势</h3>
                <p className="mt-0.5 text-[11px] text-[var(--ink-3)]">观察各公开用例最优耗时（μs）是否逼近硬件极限</p>
              </div>
              <select
                value={activeOpSlug}
                onChange={(e) => setTrendOp(e.target.value)}
                className="editorial-input py-1 text-xs"
                aria-label="选择算子查看 tbest 历史曲线"
              >
                {snap.problems.map((p) => (
                  <option key={p.meta.slug} value={p.meta.slug}>
                    {p.meta.title} (×{p.meta.difficulty})
                  </option>
                ))}
              </select>
            </div>
            <TbestTrendChart points={historyPoints} slug={activeOpSlug} />
          </section>
        </div>
      </div>

      {/* Histogram + Pass Count Distribution */}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <section className="editorial-panel p-4">
          <div className="mb-3 flex items-baseline justify-between">
            <h3 className="text-sm font-semibold text-[var(--ink)]">总分分布直方图</h3>
            <span className="num text-xs text-[var(--ink-3)]">有效得分 {rows.filter((r) => r.score > 0).length} 队</span>
          </div>
          <div className="flex h-52 items-end gap-1.5 border-b border-[var(--rule)] pb-2 pt-4">
            {bins.map((b) => {
              const pct = (b.count / maxBin) * 100;
              const isHigh = b.from >= (bins[bins.length - 3]?.from ?? 1500);
              return (
                <div key={b.label} className="group flex h-full flex-1 flex-col items-center justify-end" title={`${b.label} 分：${b.count} 队`}>
                  <span className="num mb-1 text-[10px] text-[var(--ink-3)] opacity-0 transition-opacity group-hover:opacity-100">
                    {b.count}
                  </span>
                  <div
                    className={cx(
                      'w-full rounded-t-[2px] transition-opacity group-hover:opacity-85',
                      isHigh ? 'bg-[var(--signal)]' : 'bg-[var(--ink)]/75',
                    )}
                    style={{ height: `${Math.max(b.count > 0 ? 3 : 0, pct)}%` }}
                  />
                </div>
              );
            })}
          </div>
          <div className="num mt-1.5 flex justify-between text-[10.5px] text-[var(--ink-3)]">
            <span>0</span>
            <span>{bins[Math.floor(bins.length / 2)]?.from ?? ''}</span>
            <span>{bins[bins.length - 1]?.to ?? ''}</span>
          </div>
        </section>

        <section className="editorial-panel p-4">
          <div className="mb-3 flex items-baseline justify-between">
            <h3 className="text-sm font-semibold text-[var(--ink)]">通关题数分布</h3>
            <span className="num text-xs text-[var(--ink-3)]">共 {fmtInt(rows.length)} 队</span>
          </div>
          <div className="space-y-2">
            {passDist.map((d) => (
              <div key={d.pass} className="flex items-center gap-2.5 text-xs">
                <span className="num w-11 shrink-0 text-right text-[var(--ink-2)]">{d.pass} 题</span>
                <div className="h-2.5 flex-1 overflow-hidden rounded-sm bg-[var(--surface-muted)]">
                  <div
                    className={d.pass === probCount ? 'h-full bg-[var(--pass)]' : 'h-full bg-[var(--ink)]/70'}
                    style={{ width: `${(d.count / maxPassCount) * 100}%` }}
                  />
                </div>
                <span className="num w-18 shrink-0 text-right text-[11px] text-[var(--ink-2)]">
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

interface SeriesLine {
  label: string;
  color: string;
  values: (number | null)[];
  format: (v: number) => string;
}

function MultiLineSvg({ points, lines }: { points: HistoryPoint[]; lines: SeriesLine[] }) {
  const allVals = lines.flatMap((l) => l.values).filter((v): v is number => v != null && Number.isFinite(v));
  if (points.length < 2 || !allVals.length) {
    return (
      <div className="flex h-44 flex-col items-center justify-center rounded-lg border border-dashed border-[var(--rule)] bg-[var(--paper)] px-4 text-center text-xs text-[var(--ink-3)]">
        <div>服务端每 30 分钟及发生显著变动时自动落盘采样</div>
        <div className="mt-1 text-[11px]">
          {points.length === 1
            ? `已记录首条基线（${fmtTime(points[0]!.at)}），积累 ≥2 个采样点后自动绘制走势`
            : '待实时服务积累 2 个采样点后自动绘制曲线'}
        </div>
      </div>
    );
  }

  const rawMin = Math.min(...allVals);
  const rawMax = Math.max(...allVals);
  const pad = Math.max((rawMax - rawMin) * 0.1, rawMax * 0.01 || 1);
  const minY = Math.max(0, rawMin - pad);
  const maxY = rawMax + pad;
  const spanY = Math.max(1e-6, maxY - minY);

  const W = 480;
  const H = 156;
  const px = 6;
  const py = 10;
  const tMin = points[0]!.at;
  const tMax = points[points.length - 1]!.at;
  const spanT = Math.max(1, tMax - tMin);

  const toX = (t: number) => px + ((t - tMin) / spanT) * (W - px * 2);
  const toY = (v: number) => H - py - ((v - minY) / spanY) * (H - py * 2);
  const visibleMarkers = SCHEDULE_TIMELINE_MARKERS.filter((m) => m.at > tMin && m.at < tMax);

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-40 w-full overflow-visible" role="img" aria-label="历史走势折线图">
        {[0, 0.5, 1].map((f) => {
          const y = py + f * (H - py * 2);
          return <line key={f} x1={px} x2={W - px} y1={y} y2={y} stroke="var(--rule)" strokeWidth="1" strokeDasharray="2 3" />;
        })}
        {visibleMarkers.map((m) => {
          const x = toX(m.at);
          const col = m.tone === 'signal' ? 'var(--signal)' : m.tone === 'gold' ? 'var(--gold)' : 'var(--ink-3)';
          return (
            <g key={`${m.at}-${m.shortLabel}`}>
              <title>{m.label}</title>
              <line x1={x} x2={x} y1={py} y2={H - py} stroke={col} strokeWidth="1" strokeDasharray="3 2" opacity="0.65" />
              <text x={Math.min(W - 36, Math.max(px + 2, x + 3))} y={py + 9} fontSize="8.5" fill={col} opacity="0.9">
                {m.shortLabel}
              </text>
            </g>
          );
        })}
        {lines.map((line) => {
          const segs: string[] = [];
          line.values.forEach((v, idx) => {
            if (v == null) return;
            const x = toX(points[idx]!.at).toFixed(1);
            const y = toY(v).toFixed(1);
            segs.push(`${segs.length ? 'L' : 'M'}${x},${y}`);
          });
          if (!segs.length) return null;
          return (
            <path
              key={line.label}
              d={segs.join(' ')}
              fill="none"
              stroke={line.color}
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        })}
      </svg>
      <div className="num mt-1 flex justify-between text-[10px] text-[var(--ink-3)]">
        <span>{fmtTime(tMin)}</span>
        <span>{fmtTime(tMax)}</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px]">
        {lines.map((line) => {
          const valid = line.values.filter((v): v is number => v != null);
          const first = valid[0];
          const last = valid[valid.length - 1];
          const delta = first != null && last != null ? last - first : null;
          return (
            <div key={line.label} className="num flex items-center gap-1.5 text-[var(--ink-2)]">
              <span className="inline-block size-2 rounded-full" style={{ backgroundColor: line.color }} />
              <span>{line.label}</span>
              {last != null && <strong className="text-[var(--ink)]">{line.format(last)}</strong>}
              {delta != null && Math.abs(delta) >= 0.005 && (
                <span className="text-[10px] text-[var(--ink-3)]">
                  ({delta > 0 ? `+${delta.toFixed(2)}` : delta.toFixed(2)})
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CutoffTrendChart({ points }: { points: HistoryPoint[] }) {
  const lines: SeriesLine[] = [
    { label: 'Top 1', color: 'var(--signal)', values: points.map((p) => p.cutoffs['1'] ?? null), format: (v) => fmtScore(v, 1) },
    { label: 'Top 10', color: 'var(--ink)', values: points.map((p) => p.cutoffs['10'] ?? null), format: (v) => fmtScore(v, 1) },
    { label: 'Top 50', color: 'var(--gold)', values: points.map((p) => p.cutoffs['50'] ?? null), format: (v) => fmtScore(v, 1) },
    { label: 'Top 100', color: 'var(--pass)', values: points.map((p) => p.cutoffs['100'] ?? null), format: (v) => fmtScore(v, 1) },
  ];
  return <MultiLineSvg points={points} lines={lines} />;
}

const CASE_COLORS = [
  'var(--signal)',
  'var(--ink)',
  'var(--gold)',
  'var(--pass)',
  'var(--ink-3)',
  '#2563eb',
  '#9333ea',
  '#0891b2',
  '#d97706',
  '#db2777',
];

function geoMean(vals: number[]): number | null {
  if (!vals.length) return null;
  let logSum = 0;
  for (const v of vals) logSum += Math.log(v);
  return Math.exp(logSum / vals.length);
}

function TbestTrendChart({ points, slug }: { points: HistoryPoint[]; slug: string }) {
  const [waveMode, setWaveMode] = useState<'summary' | number>('summary');
  const caseCount = Math.max(0, ...points.map((p) => p.problems[slug]?.tbest.length ?? 0));
  const totalWaves = Math.ceil(caseCount / 10);

  if (caseCount <= 5) {
    const lines: SeriesLine[] = Array.from({ length: caseCount }, (_, i) => ({
      label: `C${i + 1}`,
      color: CASE_COLORS[i] ?? 'var(--ink-2)',
      values: points.map((p) => p.problems[slug]?.tbest[i] ?? null),
      format: (v) => fmtUs(v),
    }));
    return <MultiLineSvg points={points} lines={lines} />;
  }

  const effectiveMode = typeof waveMode === 'number' && waveMode > totalWaves ? 'summary' : waveMode;
  let lines: SeriesLine[];
  if (effectiveMode === 'summary') {
    lines = [
      {
        label: '全公开几何均值',
        color: 'var(--signal)',
        values: points.map((p) => {
          const arr = (p.problems[slug]?.tbest ?? []).filter((v): v is number => v != null && v > 0);
          return geoMean(arr);
        }),
        format: (v) => fmtUs(v),
      },
      {
        label: '中位 tbest',
        color: 'var(--ink)',
        values: points.map((p) => {
          const arr = (p.problems[slug]?.tbest ?? []).filter((v): v is number => v != null && v > 0).sort((a, b) => a - b);
          return arr.length ? arr[Math.floor(arr.length / 2)]! : null;
        }),
        format: (v) => fmtUs(v),
      },
      {
        label: '最慢用例 tbest',
        color: 'var(--gold)',
        values: points.map((p) => {
          const arr = (p.problems[slug]?.tbest ?? []).filter((v): v is number => v != null && v > 0);
          return arr.length ? Math.max(...arr) : null;
        }),
        format: (v) => fmtUs(v),
      },
    ];
  } else {
    const start = (effectiveMode - 1) * 10;
    const end = Math.min(caseCount, start + 10);
    lines = Array.from({ length: end - start }, (_, k) => {
      const idx = start + k;
      return {
        label: `C${idx + 1}`,
        color: CASE_COLORS[k % CASE_COLORS.length]!,
        values: points.map((p) => p.problems[slug]?.tbest[idx] ?? null),
        format: (v) => fmtUs(v),
      };
    });
  }

  return (
    <div className="space-y-2">
      <div className="no-scrollbar flex items-center gap-1 overflow-x-auto pb-0.5">
        <button
          type="button"
          aria-pressed={effectiveMode === 'summary'}
          onClick={() => setWaveMode('summary')}
          className="editorial-btn shrink-0 px-2 py-0.5 text-[10.5px]"
        >
          全公开均值 ({caseCount})
        </button>
        {Array.from({ length: totalWaves }, (_, i) => {
          const w = i + 1;
          const s = i * 10 + 1;
          const e = Math.min(caseCount, w * 10);
          return (
            <button
              key={w}
              type="button"
              aria-pressed={effectiveMode === w}
              onClick={() => setWaveMode(w)}
              className="editorial-btn num shrink-0 px-2 py-0.5 text-[10.5px]"
            >
              C{s}–{e}
            </button>
          );
        })}
      </div>
      <MultiLineSvg points={points} lines={lines} />
    </div>
  );
}
