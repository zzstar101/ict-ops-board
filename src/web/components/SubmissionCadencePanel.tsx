import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { cadenceFromHistoryPoints, fmtHourRange } from '../../shared/cadence.ts';
import { fmtInt, fmtTime, TZ_OFFSET_MS } from '../../shared/format.ts';
import { SCHEDULE_TIMELINE_MARKERS } from '../../shared/schedule.ts';
import type { CadenceBucket, HourlyCadence, LoadTier, Snapshot, SubmissionCadence } from '../../shared/types.ts';
import { fetchHistory } from '../lib/api.ts';
import { cx } from './ui.tsx';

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
    border: 'var(--rule)',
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

type TimelineRange = '24h' | '72h' | '7d';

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
      <section id="cadence" className="editorial-panel scroll-mt-20 p-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[var(--ink)]">评测机提交频率与低波动冲分窗口</h2>
          <span className="num text-[11px] text-[var(--ink-3)]">采样积累中</span>
        </div>
        <div className="rounded-lg border border-dashed border-[var(--rule)] bg-[var(--paper)] px-4 py-6 text-center text-xs text-[var(--ink-3)]">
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

  return (
    <section id="cadence" className="editorial-panel scroll-mt-26 p-3 sm:p-4">
      {/* Header */}
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-[var(--ink)]">评测机提交频率与低波动冲分窗口</h2>
          <span
            className="num inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium"
            style={{ color: curMeta.color, backgroundColor: curMeta.bg, borderColor: curMeta.border }}
          >
            <span className="size-1.5 rounded-full" style={{ backgroundColor: curMeta.color }} />
            {curMeta.label}
          </span>
          {cadence.nextQuietInMin != null && cadence.nextQuietHour != null && (
            <span className="num text-[11px] text-[var(--ink-2)]">
              {cadence.nextQuietInMin === 0 ? (
                <span className="text-[var(--pass)]">当前正处低波动时段</span>
              ) : (
                <>
                  距下个低谷{' '}
                  <strong className="text-[var(--ink)]">
                    {String(cadence.nextQuietHour).padStart(2, '0')}:00
                  </strong>{' '}
                  {fmtWaitDuration(cadence.nextQuietInMin)}
                </>
              )}
            </span>
          )}
        </div>
        <div className="num flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-[var(--ink-3)]">
          <span>
            基于{spanLabel} · {fmtInt(cadence.sampleCount)} 次采样
            {cadence.peakToTroughRatio != null && ` · 峰谷差 ${cadence.peakToTroughRatio.toFixed(1)}×`}
          </span>
          {isWarmingBaseline && (
            <span
              className="rounded border border-[var(--rule)] bg-[var(--paper)] px-1.5 py-0.5 text-[10px] text-[var(--ink-2)]"
              title="当前跨天样本尚不足 5 天（尚未覆盖完整工作日+周末周期），系统正持续 14 天滚动沉淀，满 7 天后基线更稳"
            >
              基线积累中
            </span>
          )}
          <span title="页面前台开启时每分钟自动同步实时负载">更新于 {fmtTime(cadence.updatedAt, true)}</span>
        </div>
      </div>

      {/* 4 KPI Summary Tiles */}
      <div className="mb-4 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">当前提交频率（近 15m）</div>
          <div className="num mt-0.5 flex items-baseline gap-1.5">
            <span className="text-lg font-semibold" style={{ color: curMeta.color }}>
              {cadence.currentRatePerMin != null ? cadence.currentRatePerMin.toFixed(1) : '—'}
            </span>
            <span className="text-[11px] text-[var(--ink-3)]">次/分</span>
          </div>
          <div className="num mt-0.5 text-[10.5px] text-[var(--ink-3)]">
            {cadence.currentRatePerMin != null ? `约 ${fmtInt(Math.round(cadence.currentRatePerMin * 60))} 次/h` : '等待新采样'}
            {cadence.vsBaselinePct != null && (
              <span
                className={cx(
                  'ml-1.5',
                  cadence.vsBaselinePct <= -10
                    ? 'text-[var(--pass)]'
                    : cadence.vsBaselinePct >= 15
                      ? 'text-[var(--signal)]'
                      : 'text-[var(--ink-3)]',
                )}
                title={
                  isWarmingBaseline
                    ? `基于${spanLabel}同时段均值对比（样本满 7 天后参考性更强）`
                    : `与近 14 天内该小时历史均值对比`
                }
              >
                {isWarmingBaseline ? '较近期同时段' : '较平日同时段'}{' '}
                {cadence.vsBaselinePct > 0 ? `+${cadence.vsBaselinePct}%` : `${cadence.vsBaselinePct}%`}
              </span>
            )}
          </div>
        </div>

        <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">近 1 小时 / 近 24 小时</div>
          <div className="num mt-0.5 flex items-baseline gap-1.5">
            <span className="text-lg font-semibold text-[var(--ink)]">
              {cadence.subs1h != null ? fmtInt(cadence.subs1h) : '—'}
            </span>
            <span className="text-[11px] text-[var(--ink-3)]">次 / 1h</span>
          </div>
          <div className="num mt-0.5 text-[10.5px] text-[var(--ink-3)]">
            近 24h {cadence.subs24h != null ? `${fmtInt(cadence.subs24h)} 次` : '统计中'}
            {cadence.rate1hPerMin != null ? ` · 均 ${cadence.rate1hPerMin.toFixed(1)}/分` : ''}
          </div>
        </div>

        <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">最佳低波动窗口（推荐冲分）</div>
          <div className="num mt-0.5 text-lg font-semibold text-[var(--pass)]">
            {cadence.quietWindow ? fmtHourRange(cadence.quietWindow.startHour, cadence.quietWindow.endHour) : '—'}
          </div>
          <div className="num mt-0.5 text-[10.5px] text-[var(--ink-3)]">
            {cadence.quietWindow
              ? `均 ${cadence.quietWindow.avgRate.toFixed(1)} 次/分${quietPctOfPeak != null ? ` · 仅为高峰 ${quietPctOfPeak}%` : ''}`
              : '等待全天采样'}
          </div>
        </div>

        <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] px-3 py-2.5">
          <div className="text-[11px] text-[var(--ink-3)]">最拥挤高峰（慎冲极限分）</div>
          <div className="num mt-0.5 text-lg font-semibold text-[var(--signal)]">
            {cadence.peakWindow ? fmtHourRange(cadence.peakWindow.startHour, cadence.peakWindow.endHour) : '—'}
          </div>
          <div className="num mt-0.5 text-[10.5px] text-[var(--ink-3)]">
            {cadence.peakWindow
              ? `均 ${cadence.peakWindow.avgRate.toFixed(1)} 次/分（${fmtInt(Math.round(cadence.peakWindow.avgRate * 60))}/h）`
              : '等待全天采样'}
          </div>
        </div>
      </div>

      {/* Charts Grid */}
      <div className="grid gap-4 lg:grid-cols-2">
        {/* Left: 24-Hour Circadian Profile */}
        <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-[var(--ink)]">24 小时分时段负载画像（北京时间）</div>
            <div className="num flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="font-medium text-[var(--ink)]">
                {fmtHourRange(activeHour.hour, activeHour.hour + 1)}
              </span>
              {activeHour.hour === cadence.currentHourBj && (
                <span className="rounded bg-[var(--surface-muted)] px-1 py-0.5 text-[10px] text-[var(--ink-2)]">当前</span>
              )}
              {activeHour.avgRate != null ? (
                <>
                  <span style={{ color: activeHourMeta.color }}>
                    {activeHour.avgRate.toFixed(2)} 次/分
                  </span>
                  <span className="text-[var(--ink-3)]">
                    ({fmtInt(Math.round(activeHour.avgRate * 60))}/h
                    {activeHour.minRate != null && activeHour.maxRate != null
                      ? ` · 15m区间 ${activeHour.minRate.toFixed(1)}~${activeHour.maxRate.toFixed(1)}`
                      : ''}
                    {' · '}
                    {fmtObservedDays(activeHour.coveredMin)})
                  </span>
                </>
              ) : (
                <span className="text-[var(--ink-3)]">暂无观测</span>
              )}
            </div>
          </div>

          <HourlyProfileChart
            hourly={cadence.hourly}
            currentHour={cadence.currentHourBj}
            activeHour={activeHourIdx}
            quietThreshold={cadence.quietThreshold}
            busyThreshold={cadence.busyThreshold}
            onSelectHour={setHoverHour}
          />

          <div className="num mt-2 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-[var(--ink-3)]">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <span className="inline-block size-2 rounded-xs bg-[var(--pass)]" />
                低波动 ≤{cadence.quietThreshold.toFixed(1)}/分
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block size-2 rounded-xs bg-[var(--gold)]" />
                适中
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block size-2 rounded-xs bg-[var(--signal)]" />
                高峰 ≥{cadence.busyThreshold.toFixed(1)}/分
              </span>
            </div>
            <span className="sm:hidden">点柱看详情 · 竖线=15m极值</span>
            <span className="hidden sm:inline">细竖线 = 15m 桶极值区间</span>
          </div>
        </div>

        {/* Right: Recent Pulse Timeline */}
        <div className="rounded-lg border border-[var(--rule)] bg-[var(--paper)] p-3.5">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-[var(--ink)]">实时提交频率脉冲</div>
            <div className="flex items-center gap-1">
              {(['24h', '72h', '7d'] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  aria-pressed={range === r}
                  onClick={() => {
                    setRange(r);
                    setHoverIdx(null);
                  }}
                  className="editorial-btn px-2 py-0.5 text-[11px]"
                >
                  近 {r}
                </button>
              ))}
            </div>
          </div>

          <TimelinePulseChart
            buckets={timelineBuckets}
            range={range}
            quietThreshold={cadence.quietThreshold}
            busyThreshold={cadence.busyThreshold}
            hoverIdx={hoverIdx}
            onHoverIdx={setHoverIdx}
          />
        </div>
      </div>

      <p className="mt-3 text-[11px] leading-relaxed text-[var(--ink-3)]">
        统计口径：全赛场 <code className="num">contest.submissionCount</code> 实时增量（含 Pass / WA / TLE / CE 全量评测队列负载），服务端 7×24 每 2 分钟记录一次心跳并滚动保留 14 天。共享评测池在低频窗口排队更短、热抖动更小，更利于刷出稳定极限耗时。
      </p>
    </section>
  );
}

function tierColor(tier: LoadTier): string {
  if (tier === 'quiet') return 'var(--pass)';
  if (tier === 'busy') return 'var(--signal)';
  if (tier === 'moderate') return 'var(--gold)';
  return 'var(--rule-strong)';
}

function HourlyProfileChart({
  hourly,
  currentHour,
  activeHour,
  quietThreshold,
  busyThreshold,
  onSelectHour,
}: {
  hourly: readonly HourlyCadence[];
  currentHour: number;
  activeHour: number;
  quietThreshold: number;
  busyThreshold: number;
  onSelectHour: (h: number | null) => void;
}) {
  const maxVal = Math.max(
    busyThreshold * 1.15,
    ...hourly.map((h) => Math.max(h.avgRate ?? 0, h.maxRate ?? 0)),
    1,
  );
  const quietBottomPct = Math.min(96, (quietThreshold / maxVal) * 100);
  const busyBottomPct = Math.min(96, (busyThreshold / maxVal) * 100);

  return (
    <div onMouseLeave={() => onSelectHour(null)}>
      <div className="relative flex h-40 items-end gap-1 border-b border-[var(--rule)] pt-3">
        {/* Quiet & Busy threshold reference lines */}
        <div
          className="pointer-events-none absolute right-0 left-0 border-t border-dashed"
          style={{ bottom: `${quietBottomPct}%`, borderColor: 'color-mix(in srgb, var(--pass) 45%, transparent)' }}
        />
        <div
          className="pointer-events-none absolute right-0 left-0 border-t border-dashed"
          style={{ bottom: `${busyBottomPct}%`, borderColor: 'color-mix(in srgb, var(--signal) 42%, transparent)' }}
        />

        {hourly.map((h) => {
          const avgPct = h.avgRate != null ? Math.max(3, (h.avgRate / maxVal) * 100) : 0;
          const minPct = h.minRate != null ? (h.minRate / maxVal) * 100 : null;
          const maxPct = h.maxRate != null ? (h.maxRate / maxVal) * 100 : null;
          const isCur = h.hour === currentHour;
          const isActive = h.hour === activeHour;
          const col = tierColor(h.tier);

          return (
            <button
              key={h.hour}
              type="button"
              onMouseEnter={() => onSelectHour(h.hour)}
              onFocus={() => onSelectHour(h.hour)}
              onClick={() => onSelectHour(h.hour)}
              className="group relative flex h-full flex-1 cursor-pointer flex-col items-center justify-end focus:outline-none"
              aria-label={`${fmtHourRange(h.hour, h.hour + 1)} 平均 ${h.avgRate != null ? `${h.avgRate.toFixed(2)} 次每分` : '暂无数据'}`}
            >
              {/* Subtle column highlight for current or focused hour */}
              {(isCur || isActive) && (
                <div
                  className="pointer-events-none absolute inset-x-0 top-0 bottom-0 rounded-t-[2px]"
                  style={{
                    backgroundColor: isActive ? 'var(--surface-muted)' : 'transparent',
                    boxShadow: isCur ? 'inset 0 0 0 1px var(--ink)' : undefined,
                    opacity: isCur ? 0.25 : 0.7,
                  }}
                />
              )}

              {/* Min-Max vertical whisker */}
              {minPct != null && maxPct != null && maxPct - minPct > 1.5 && (
                <div
                  className="pointer-events-none absolute z-10 w-[1.5px] rounded-full"
                  style={{
                    bottom: `${minPct}%`,
                    height: `${Math.max(1.5, maxPct - minPct)}%`,
                    backgroundColor: 'var(--ink)',
                    opacity: isActive ? 0.65 : 0.28,
                  }}
                />
              )}

              {/* Average Rate Bar */}
              {h.avgRate != null ? (
                <div
                  className="relative z-0 w-full rounded-t-[2px] transition-opacity"
                  style={{
                    height: `${avgPct}%`,
                    backgroundColor: col,
                    opacity: isActive ? 1 : 0.78,
                  }}
                />
              ) : (
                <div className="h-[2px] w-full bg-[var(--rule)]" />
              )}
            </button>
          );
        })}
      </div>

      {/* Hour Axis + Current Hour Dot */}
      <div className="num mt-1 grid grid-cols-24 text-center text-[9.5px] text-[var(--ink-3)]">
        {hourly.map((h) => {
          const isCur = h.hour === currentHour;
          const regularTick = h.hour % 3 === 0 || h.hour === 23;
          const adjacentToCur = Math.abs(h.hour - currentHour) === 1;
          const showTick = isCur || (regularTick && !adjacentToCur);
          return (
            <span
              key={h.hour}
              className={cx('leading-none', isCur && 'font-semibold text-[var(--ink)]')}
              title={isCur ? '当前小时（北京时间）' : undefined}
            >
              {showTick ? String(h.hour).padStart(2, '0') : ''}
            </span>
          );
        })}
      </div>
    </div>
  );
}

function TimelinePulseChart({
  buckets,
  range,
  quietThreshold,
  busyThreshold,
  hoverIdx,
  onHoverIdx,
}: {
  buckets: readonly CadenceBucket[];
  range: TimelineRange;
  quietThreshold: number;
  busyThreshold: number;
  hoverIdx: number | null;
  onHoverIdx: (idx: number | null) => void;
}) {
  if (!buckets.length) {
    return (
      <div className="flex h-44 items-center justify-center text-xs text-[var(--ink-3)]">
        该时间窗暂无足够采样点
      </div>
    );
  }

  const maxRate = Math.max(busyThreshold * 1.15, ...buckets.map((b) => b.rate), 1);
  const quietBottomPct = Math.min(96, (quietThreshold / maxRate) * 100);
  const busyBottomPct = Math.min(96, (busyThreshold / maxRate) * 100);
  const active = hoverIdx != null && buckets[hoverIdx] ? buckets[hoverIdx]! : buckets[buckets.length - 1]!;
  const activeMeta = LOAD_TIER_META[active.tier];
  const showDate = range !== '24h';
  const tStart = buckets[0]!.at;
  const tEnd = buckets[buckets.length - 1]!.endAt;
  const tSpan = Math.max(1, tEnd - tStart);
  const pulseMarkers = SCHEDULE_TIMELINE_MARKERS.filter((m) => m.at > tStart && m.at < tEnd);

  return (
    <div onMouseLeave={() => onHoverIdx(null)}>
      <div className="num mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--ink-2)]">
        <span>
          {fmtClockSlice(active.at, active.endAt, true)}
          {hoverIdx == null && <span className="ml-1 text-[var(--ink-3)]">(最新)</span>}
        </span>
        <span className="flex items-center gap-1.5">
          <strong style={{ color: activeMeta.color }}>{active.rate.toFixed(1)} 次/分</strong>
          <span className="text-[var(--ink-3)]">· {fmtInt(active.subs)} 次提交</span>
          <span
            className="rounded px-1 py-0.5 text-[10px]"
            style={{ color: activeMeta.color, backgroundColor: activeMeta.bg }}
          >
            {activeMeta.short}
          </span>
        </span>
      </div>

      <div className="relative flex h-[132px] items-end gap-[2px] border-b border-[var(--rule)] pt-2">
        <div
          className="pointer-events-none absolute right-0 left-0 border-t border-dashed"
          style={{ bottom: `${quietBottomPct}%`, borderColor: 'color-mix(in srgb, var(--pass) 45%, transparent)' }}
        />
        <div
          className="pointer-events-none absolute right-0 left-0 border-t border-dashed"
          style={{ bottom: `${busyBottomPct}%`, borderColor: 'color-mix(in srgb, var(--signal) 42%, transparent)' }}
        />
        {pulseMarkers.map((m) => {
          const leftPct = Math.min(97, Math.max(2, ((m.at - tStart) / tSpan) * 100));
          const col = m.tone === 'signal' ? 'var(--signal)' : 'var(--gold)';
          return (
            <div
              key={`${m.at}-${m.shortLabel}`}
              className="pointer-events-none absolute top-0 bottom-0 z-10 border-l border-dashed"
              style={{ left: `${leftPct}%`, borderColor: col }}
              title={m.label}
            >
              <span
                className="num absolute top-0 left-1 rounded bg-[var(--paper)]/90 px-1 text-[9px] font-semibold whitespace-nowrap"
                style={{ color: col }}
              >
                {m.shortLabel}
              </span>
            </div>
          );
        })}

        {buckets.map((b, idx) => {
          const pct = Math.max(3, (b.rate / maxRate) * 100);
          const isActive = idx === (hoverIdx ?? buckets.length - 1);
          return (
            <button
              key={b.at}
              type="button"
              onMouseEnter={() => onHoverIdx(idx)}
              onFocus={() => onHoverIdx(idx)}
              onClick={() => onHoverIdx(idx)}
              className="flex h-full flex-1 cursor-pointer items-end focus:outline-none"
              aria-label={`${fmtClockSlice(b.at, b.endAt, showDate)} ${b.rate.toFixed(1)} 次每分`}
            >
              <div
                className="w-full rounded-t-[1.5px] transition-opacity"
                style={{
                  height: `${pct}%`,
                  backgroundColor: tierColor(b.tier),
                  opacity: isActive ? 1 : 0.74,
                }}
              />
            </button>
          );
        })}
      </div>

      <div className="num mt-1 flex justify-between text-[10px] text-[var(--ink-3)]">
        <span>{fmtTime(buckets[0]!.at)}</span>
        <span>{fmtTime(buckets[Math.floor(buckets.length / 2)]!.at)}</span>
        <span>{fmtTime(buckets[buckets.length - 1]!.endAt)}</span>
      </div>
    </div>
  );
}
