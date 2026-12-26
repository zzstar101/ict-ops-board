import { useQuery } from '@tanstack/react-query';
import { Clock, Flame } from 'kubai-icons-react/duotone';
import { useMemo, useState } from 'react';
import { cadenceFromHistoryPoints, fmtHourRange } from '../../shared/cadence.ts';
import { fmtInt, fmtTime, TZ_OFFSET_MS } from '../../shared/format.ts';
import type { CadenceBucket, HourlyCadence, LoadTier, Snapshot, SubmissionCadence } from '../../shared/types.ts';
import { fetchHistory } from '../lib/api.ts';
import { cn } from '../lib/cn.ts';
import { BklitBarChart, type BklitBarDatum } from './charts/index.ts';
import { NumberTicker } from './primitives/number-ticker.tsx';
import { SegmentedControl, type SegmentedOption } from './primitives/segmented-control.tsx';

export const LOAD_TIER_META: Record<
  LoadTier,
  { label: string; short: string; color: string; bg: string; border: string }
> = {
  quiet: {
    label: '低波动 · 推荐冲分',
    short: '低波动',
    color: 'var(--pass)',
    bg: 'var(--pass-soft)',
    border: 'color-mix(in srgb, var(--pass) 35%, transparent)',
  },
  moderate: {
    label: '负载适中',
    short: '适中',
    color: 'var(--gold)',
    bg: 'var(--gold-soft)',
    border: 'var(--gold-border)',
  },
  busy: {
    label: '高峰拥挤 · 易抖动',
    short: '高峰',
    color: 'var(--signal)',
    bg: 'var(--signal-soft)',
    border: 'var(--signal-border)',
  },
  none: {
    label: '采样积累中',
    short: '采集中',
    color: 'var(--ink-3)',
    bg: 'var(--surface-muted)',
    border: 'var(--border)',
  },
};

export function useSubmissionCadence(snap?: Snapshot | null): {
  cadence: SubmissionCadence | null;
  isLoading: boolean;
} {
  const historyQuery = useQuery({
    queryKey: ['ict-history'],
    queryFn: fetchHistory,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });

  const cadence = useMemo(() => {
    const data = historyQuery.data;
    if (!data) return null;
    if (data.cadence) return data.cadence;
    if (!data.points.length) return null;
    return cadenceFromHistoryPoints(data.points, snap);
  }, [historyQuery.data, snap]);

  return { cadence, isLoading: historyQuery.isLoading };
}

function fmtWaitDuration(min: number): string {
  if (min <= 0) return '当前正处低波动时段';
  if (min < 60) return `约 ${min} 分钟`;
  const h = min / 60;
  return h >= 10 ? `约 ${Math.round(h)} 小时` : `约 ${h.toFixed(1)} 小时`;
}

function fmtObservedDays(coveredMin: number): string {
  if (coveredMin < 60) return `观测 ${coveredMin}m`;
  const days = coveredMin / 60;
  return `观测 ${days >= 10 ? Math.round(days) : days.toFixed(1)} 天`;
}

function fmtClockSlice(startMs: number, endMs: number, showDate: boolean): string {
  const fmt = (ms: number) => {
    const d = new Date(ms + TZ_OFFSET_MS);
    const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
    const da = String(d.getUTCDate()).padStart(2, '0');
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    return showDate ? `${mo}-${da} ${hh}:${mm}` : `${hh}:${mm}`;
  };
  return `${fmt(startMs)}–${fmt(endMs).slice(-5)}`;
}

function tierColor(tier: LoadTier): string {
  if (tier === 'quiet') return 'var(--pass)';
  if (tier === 'busy') return 'var(--signal)';
  if (tier === 'moderate') return 'var(--primary)';
  return 'var(--ink-3)';
}

type TimelineRange = '24h' | '72h' | '7d';

const RANGE_OPTIONS: SegmentedOption<TimelineRange>[] = [
  { value: '24h', label: '近 24h' },
  { value: '72h', label: '近 72h' },
  { value: '7d', label: '近 7d' },
];

export function SubmissionCadencePanel({
  snap,
  cadence: provided,
}: {
  snap: Snapshot;
  cadence?: SubmissionCadence | null;
}) {
  const queried = useSubmissionCadence(provided === undefined ? snap : null);
  const cadence = provided !== undefined ? provided : queried.cadence;
  const [range, setRange] = useState<TimelineRange>('24h');
  const [hoverHour, setHoverHour] = useState<number | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const timelineBuckets = useMemo<CadenceBucket[]>(() => {
    if (!cadence) return [];
    if (range === '24h') {
      return cadence.recent15m.length >= 4 ? cadence.recent15m : cadence.recent1h.slice(-24);
    }
    const cutoff = (cadence.updatedAt || Date.now()) - (range === '72h' ? 72 : 168) * 3_600_000;
    return cadence.recent1h.filter((b) => b.endAt >= cutoff);
  }, [cadence, range]);

  if (!cadence || cadence.sampleCount < 2) {
    return (
      <section id="cadence" className="sb-surface scroll-mt-20 p-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-[14.5px] font-semibold text-[var(--ink)]">评测机提交频率与低波动冲分窗口</h2>
          <span className="num text-[11px] text-[var(--ink-3)]">采样积累中</span>
        </div>
        <div className="rounded-[12px] border border-dashed border-[var(--border)] bg-[var(--background)]/50 px-4 py-6 text-center text-[12px] text-[var(--ink-3)]">
          服务端每 2 分钟自动记录全赛场提交计数心跳，积累至少 2 个采样点后即展示 24 小时负载画像与低波动推荐时段。
        </div>
      </section>
    );
  }

  const curMeta = LOAD_TIER_META[cadence.currentTier];
  const activeHourIdx = hoverHour ?? cadence.currentHourBj;
  const activeHour: HourlyCadence = cadence.hourly[activeHourIdx] ?? cadence.hourly[0]!;
  const activeHourMeta = LOAD_TIER_META[activeHour.tier];
  const quietPctOfPeak =
    cadence.quietWindow && cadence.peakWindow && cadence.peakWindow.avgRate > 0
      ? Math.round((cadence.quietWindow.avgRate / cadence.peakWindow.avgRate) * 100)
      : null;

  const spanLabel =
    cadence.spanHours >= 24
      ? `近 ${(cadence.spanHours / 24).toFixed(1)} 天`
      : `近 ${Math.max(1, Math.round(cadence.spanHours))} 小时`;
  const isWarmingBaseline = cadence.spanHours < 120;

  const hourlyBars: BklitBarDatum[] = cadence.hourly.map((h) => {
    const isCur = h.hour === cadence.currentHourBj;
    const regularTick = h.hour % 3 === 0 || h.hour === 23;
    const adjacentToCur = Math.abs(h.hour - cadence.currentHourBj) === 1;
    const showTick = isCur || (regularTick && !adjacentToCur);
    return {
      id: `h-${h.hour}`,
      label: fmtHourRange(h.hour, h.hour + 1),
      axisLabel: showTick ? String(h.hour).padStart(2, '0') : '',
      value: h.avgRate ?? 0,
      minWhisker: h.minRate,
      maxWhisker: h.maxRate,
      color: tierColor(h.tier),
      highlight: isCur,
      tooltipTitle: `${fmtHourRange(h.hour, h.hour + 1)}${isCur ? ' · 当前' : ''}`,
      tooltipDetail:
        h.avgRate != null
          ? `${h.avgRate.toFixed(2)} 次/分 (${fmtInt(Math.round(h.avgRate * 60))}/h)`
          : '暂无观测',
    };
  });

  const pulseBars: BklitBarDatum[] = timelineBuckets.map((b, i) => ({
    id: `p-${b.at}-${i}`,
    label: fmtClockSlice(b.at, b.endAt, range !== '24h'),
    value: b.rate,
    color: tierColor(b.tier),
    tooltipTitle: fmtClockSlice(b.at, b.endAt, true),
    tooltipDetail: `${b.rate.toFixed(1)} 次/分 · ${fmtInt(b.subs)} 次提交`,
  }));

  const activeBucket =
    hoverIdx != null && timelineBuckets[hoverIdx]
      ? timelineBuckets[hoverIdx]!
      : timelineBuckets[timelineBuckets.length - 1];
  const activeBucketMeta = activeBucket ? LOAD_TIER_META[activeBucket.tier] : LOAD_TIER_META.none;

  return (
    <section id="cadence" className="sb-surface scroll-mt-24 p-4 sm:p-5">
      {/* Header */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <h2 className="inline-flex items-center gap-2 text-[15px] font-semibold text-[var(--ink)]">
            <Flame size={16} trigger="none" className="text-[var(--primary)]" />
            <span>评测机提交频率与低波动冲分窗口</span>
          </h2>
          <span
            className="num inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium"
            style={{ color: curMeta.color, backgroundColor: curMeta.bg, borderColor: curMeta.border }}
          >
            <span className="size-1.5 rounded-full" style={{ backgroundColor: curMeta.color }} />
            {curMeta.label}
          </span>
          {cadence.nextQuietInMin != null && cadence.nextQuietHour != null && (
            <span className="num inline-flex items-center gap-1 text-[11.5px] text-[var(--ink-2)]">
              <Clock size={12} trigger="none" className="text-[var(--ink-3)]" />
              {cadence.nextQuietInMin === 0 ? (
                <span className="text-[var(--pass)]">当前正处低波动时段</span>
              ) : (
                <>
                  距下个低谷{' '}
                  <strong className="text-[var(--ink)]">{String(cadence.nextQuietHour).padStart(2, '0')}:00</strong>{' '}
                  {fmtWaitDuration(cadence.nextQuietInMin)}
                </>
              )}
            </span>
          )}
        </div>

        <div className="num flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[var(--ink-3)]">
          <span>
            {spanLabel} · {fmtInt(cadence.sampleCount)} 次采样
            {cadence.peakToTroughRatio != null && ` · 峰谷 ${cadence.peakToTroughRatio.toFixed(1)}×`}
          </span>
          {isWarmingBaseline && (
            <span className="rounded-[5px] border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[10px] text-[var(--ink-2)]">
              基线积累中
            </span>
          )}
          <span>更新 {fmtTime(cadence.updatedAt, true)}</span>
        </div>
      </div>

      {/* 4 Bento Summary KPIs */}
      <div className="mb-4 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/60 p-3">
          <div className="text-[11.5px] text-[var(--ink-3)]">当前频率（近 15m）</div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-[22px] font-semibold" style={{ color: curMeta.color }}>
              {cadence.currentRatePerMin != null ? (
                <NumberTicker value={cadence.currentRatePerMin} format={{ minimumFractionDigits: 1, maximumFractionDigits: 1 }} />
              ) : (
                '—'
              )}
            </span>
            <span className="num text-[11px] text-[var(--ink-3)]">次/分</span>
          </div>
          <div className="num mt-1 text-[11px] text-[var(--ink-3)]">
            {cadence.currentRatePerMin != null ? `约 ${fmtInt(Math.round(cadence.currentRatePerMin * 60))}/h` : '等待采样'}
            {cadence.vsBaselinePct != null && (
              <span
                className={cn(
                  'ml-1.5 font-medium',
                  cadence.vsBaselinePct <= -10
                    ? 'text-[var(--pass)]'
                    : cadence.vsBaselinePct >= 15
                      ? 'text-[var(--signal)]'
                      : 'text-[var(--ink-2)]',
                )}
              >
                {cadence.vsBaselinePct > 0 ? `+${cadence.vsBaselinePct}%` : `${cadence.vsBaselinePct}%`}
              </span>
            )}
          </div>
        </div>

        <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/60 p-3">
          <div className="text-[11.5px] text-[var(--ink-3)]">近 1 小时提交</div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-[22px] font-semibold text-[var(--ink)]">
              {cadence.subs1h != null ? <NumberTicker value={cadence.subs1h} /> : '—'}
            </span>
            <span className="num text-[11px] text-[var(--ink-3)]">次</span>
          </div>
          <div className="num mt-1 text-[11px] text-[var(--ink-3)]">
            近 24h {cadence.subs24h != null ? fmtInt(cadence.subs24h) : '—'}
            {cadence.rate1hPerMin != null ? ` · 均 ${cadence.rate1hPerMin.toFixed(1)}/分` : ''}
          </div>
        </div>

        <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/60 p-3">
          <div className="text-[11.5px] text-[var(--ink-3)]">最佳低波动冲分窗口</div>
          <div className="num mt-1 text-[20px] font-semibold text-[var(--pass)]">
            {cadence.quietWindow ? fmtHourRange(cadence.quietWindow.startHour, cadence.quietWindow.endHour) : '—'}
          </div>
          <div className="num mt-1 text-[11px] text-[var(--ink-3)]">
            {cadence.quietWindow
              ? `均 ${cadence.quietWindow.avgRate.toFixed(1)}/分${quietPctOfPeak != null ? ` · 仅为高峰 ${quietPctOfPeak}%` : ''}`
              : '等待全天采样'}
          </div>
        </div>

        <div className="rounded-[12px] border border-[var(--border)] bg-[var(--background)]/60 p-3">
          <div className="text-[11.5px] text-[var(--ink-3)]">最拥挤高峰（慎冲极限分）</div>
          <div className="num mt-1 text-[20px] font-semibold text-[var(--signal)]">
            {cadence.peakWindow ? fmtHourRange(cadence.peakWindow.startHour, cadence.peakWindow.endHour) : '—'}
          </div>
          <div className="num mt-1 text-[11px] text-[var(--ink-3)]">
            {cadence.peakWindow
              ? `均 ${cadence.peakWindow.avgRate.toFixed(1)}/分 (${fmtInt(Math.round(cadence.peakWindow.avgRate * 60))}/h)`
              : '等待全天采样'}
          </div>
        </div>
      </div>

      {/* Bklit UI D3 Interactive Charts Grid */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* Left: 24-Hour Circadian Profile */}
        <div className="rounded-[14px] border border-[var(--border)] bg-[var(--background)]/55 p-3.5 sm:p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[13px] font-semibold text-[var(--ink)]">24 小时分时段负载画像</div>
            <div className="num flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="font-semibold text-[var(--ink)]">
                {fmtHourRange(activeHour.hour, activeHour.hour + 1)}
              </span>
              {activeHour.avgRate != null ? (
                <>
                  <span style={{ color: activeHourMeta.color }}>{activeHour.avgRate.toFixed(2)} 次/分</span>
                  <span className="text-[var(--ink-3)]">· {fmtObservedDays(activeHour.coveredMin)}</span>
                </>
              ) : (
                <span className="text-[var(--ink-3)]">暂无观测</span>
              )}
            </div>
          </div>

          <BklitBarChart
            data={hourlyBars}
            height={172}
            thresholds={[
              { value: cadence.quietThreshold, color: 'var(--pass)' },
              { value: cadence.busyThreshold, color: 'var(--signal)' },
            ]}
            activeIndex={hoverHour}
            onActiveChange={setHoverHour}
          />

          <div className="num mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[var(--ink-3)]">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <span className="inline-block size-2 rounded-xs bg-[var(--pass)]" />
                低波动 ≤{cadence.quietThreshold.toFixed(1)}/分
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block size-2 rounded-xs bg-[var(--primary)]" />
                适中
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block size-2 rounded-xs bg-[var(--signal)]" />
                高峰 ≥{cadence.busyThreshold.toFixed(1)}/分
              </span>
            </div>
            <span>竖须 = 15m 极值区间</span>
          </div>
        </div>

        {/* Right: Recent Pulse Timeline */}
        <div className="rounded-[14px] border border-[var(--border)] bg-[var(--background)]/55 p-3.5 sm:p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[13px] font-semibold text-[var(--ink)]">实时提交频率脉冲</div>
            <SegmentedControl
              layoutId="cadence-pulse-range"
              size="xs"
              value={range}
              onValueChange={(next) => {
                setRange(next);
                setHoverIdx(null);
              }}
              options={RANGE_OPTIONS}
              ariaLabel="脉冲时间范围"
            />
          </div>

          {activeBucket && (
            <div className="num mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-2)]">
              <span>
                {fmtClockSlice(activeBucket.at, activeBucket.endAt, true)}
                {hoverIdx == null && <span className="ml-1 text-[var(--ink-3)]">(最新)</span>}
              </span>
              <span className="flex items-center gap-1.5">
                <strong style={{ color: activeBucketMeta.color }}>{activeBucket.rate.toFixed(1)} 次/分</strong>
                <span className="text-[var(--ink-3)]">· {fmtInt(activeBucket.subs)} 次</span>
              </span>
            </div>
          )}

          <BklitBarChart
            data={pulseBars}
            height={146}
            thresholds={[
              { value: cadence.quietThreshold, color: 'var(--pass)' },
              { value: cadence.busyThreshold, color: 'var(--signal)' },
            ]}
            activeIndex={hoverIdx}
            onActiveChange={setHoverIdx}
            emptyText="该时间窗暂无足够采样点"
          />

          {timelineBuckets.length > 0 && (
            <div className="num mt-1.5 flex justify-between text-[10.5px] text-[var(--ink-3)]">
              <span>{fmtTime(timelineBuckets[0]!.at)}</span>
              <span>{fmtTime(timelineBuckets[Math.floor(timelineBuckets.length / 2)]!.at)}</span>
              <span>{fmtTime(timelineBuckets[timelineBuckets.length - 1]!.endAt)}</span>
            </div>
          )}
        </div>
      </div>

      <p className="mt-3 text-[11px] leading-relaxed text-[var(--ink-3)]">
        统计口径：全赛场 <code className="num">contest.submissionCount</code> 实时增量（含全量评测队列负载），服务端 7×24 每 2 分钟记录心跳并滚动保留 14 天。
      </p>
    </section>
  );
}
