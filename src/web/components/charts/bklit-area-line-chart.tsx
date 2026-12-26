import { bisector } from 'd3-array';
import { scaleLinear } from 'd3-scale';
import { area as d3Area, curveMonotoneX, line as d3Line } from 'd3-shape';
import { AnimatePresence, motion } from 'motion/react';
import { useId, useMemo, useRef, useState } from 'react';
import { cn } from '../../lib/cn.ts';
import { useChartWidth } from './use-chart-width.ts';

export interface AreaLineSeries {
  id: string;
  label: string;
  color: string;
  values: (number | null)[];
  format?: (v: number) => string;
  fillArea?: boolean;
}

export interface TimelineMarker {
  at: number;
  label: string;
  shortLabel: string;
  color: string;
}

function fmtCompactTick(v: number): string {
  const abs = Math.abs(v);
  if (abs >= 1000) return `${(v / 1000).toFixed(abs >= 10_000 ? 0 : 1)}k`;
  if (abs >= 100) return String(Math.round(v));
  if (abs >= 10) return v.toFixed(1).replace(/\.0$/, '');
  return v.toFixed(2).replace(/\.?0+$/, '');
}

/**
 * Bklit UI 风格 D3 + Motion 交互式折线 / 面积图：
 * - ResizeObserver 1:1 真实容器像素坐标（零留黑、零拉伸、像素级十字准星对齐）
 * - D3 scaleLinear + curveMonotoneX 精确几何路径 + 柔和荧光外晕
 * - 智能边界防裁切浮起 Tooltip + 轻量 Y 轴刻度线
 * - 支持 compact sparkline 模式（用于 Bento 遥测卡）
 */
export function BklitAreaLineChart({
  timestamps,
  series,
  markers = [],
  height = 200,
  sparkline = false,
  formatX,
  emptyText = '等待采样数据积累…',
  className,
}: {
  timestamps: number[];
  series: AreaLineSeries[];
  markers?: TimelineMarker[];
  height?: number;
  sparkline?: boolean;
  formatX?: (ts: number) => string;
  emptyText?: string;
  className?: string;
}) {
  const uid = useId().replace(/:/g, '');
  const boxRef = useRef<HTMLDivElement>(null);
  const measuredWidth = useChartWidth(boxRef, sparkline ? 180 : 600);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const allValues = useMemo(
    () =>
      series
        .flatMap((s) => s.values)
        .filter((v): v is number => v != null && Number.isFinite(v)),
    [series],
  );

  const width = Math.max(sparkline ? 80 : 240, measuredWidth);
  const padL = sparkline ? 2 : 42;
  const padR = sparkline ? 2 : 10;
  const padT = sparkline ? 4 : 16;
  const padB = sparkline ? 2 : 10;

  const geometry = useMemo(() => {
    if (timestamps.length < 2 || !allValues.length) return null;
    const tMin = timestamps[0]!;
    const tMax = timestamps[timestamps.length - 1]!;
    const rawMin = Math.min(...allValues);
    const rawMax = Math.max(...allValues);
    const span = rawMax - rawMin;
    const pad = Math.max(span * 0.14, Math.abs(rawMax) * 0.015 || 1);
    const yMin = Math.max(0, rawMin - pad);
    const yMax = rawMax + pad;

    const xScale = scaleLinear()
      .domain([tMin, tMax === tMin ? tMin + 1 : tMax])
      .range([padL, width - padR]);
    const yScale = scaleLinear()
      .domain([yMin, yMax === yMin ? yMin + 1 : yMax])
      .range([height - padB, padT]);

    const lineGen = d3Line<{ x: number; y: number }>()
      .x((d) => d.x)
      .y((d) => d.y)
      .curve(curveMonotoneX);

    const areaGen = d3Area<{ x: number; y: number }>()
      .x((d) => d.x)
      .y0(height - padB)
      .y1((d) => d.y)
      .curve(curveMonotoneX);

    const paths = series.map((s) => {
      const pts: { x: number; y: number; idx: number; v: number }[] = [];
      for (let i = 0; i < timestamps.length; i++) {
        const v = s.values[i];
        if (v == null || !Number.isFinite(v)) continue;
        pts.push({ x: xScale(timestamps[i]!), y: yScale(v), idx: i, v });
      }
      return {
        ...s,
        pts,
        d: pts.length >= 2 ? (lineGen(pts) ?? '') : '',
        areaD: s.fillArea && pts.length >= 2 ? (areaGen(pts) ?? '') : '',
      };
    });

    const yTicks = sparkline
      ? []
      : [0, 0.5, 1].map((frac) => {
          const val = yMax - frac * (yMax - yMin);
          const y = padT + frac * (height - padT - padB);
          return { frac, val, y, label: fmtCompactTick(val) };
        });

    const visMarkers = markers
      .filter((m) => m.at > tMin && m.at < tMax)
      .map((m) => ({ ...m, x: xScale(m.at) }));

    return { tMin, tMax, yMin, yMax, xScale, yScale, paths, yTicks, visMarkers };
  }, [timestamps, series, allValues, markers, width, height, padL, padR, padT, padB, sparkline]);

  if (!geometry) {
    if (sparkline) return <div ref={boxRef} className={cn('h-9 w-full', className)} />;
    return (
      <div
        ref={boxRef}
        style={{ height }}
        className={cn(
          'flex flex-col items-center justify-center rounded-[12px] border border-dashed border-[var(--border)] bg-[var(--background)]/50 px-4 text-center text-[12px] text-[var(--ink-3)]',
          className,
        )}
      >
        {emptyText}
      </div>
    );
  }

  const { xScale, yScale, paths, yTicks, visMarkers, tMin, tMax } = geometry;
  const bisect = bisector<number, number>((d) => d).center;

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (sparkline || !boxRef.current) return;
    const rect = boxRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const localX = Math.max(padL, Math.min(width - padR, e.clientX - rect.left));
    const targetTs = xScale.invert(localX);
    const idx = Math.max(0, Math.min(timestamps.length - 1, bisect(timestamps, targetTs)));
    setHoverIdx(idx);
  };

  const activeTs = hoverIdx != null ? timestamps[hoverIdx]! : null;
  const activeX = activeTs != null ? xScale(activeTs) : null;

  // Pixel-clamped smart tooltip coordinate (never overflows card or hugs edge)
  const tipEstW = 186;
  const tooltipX =
    activeX != null
      ? activeX + 14 + tipEstW <= width - 6
        ? activeX + 14
        : Math.max(padL + 4, activeX - tipEstW - 14)
      : 0;

  return (
    <div className={cn('select-none', className)}>
      <div
        ref={boxRef}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => setHoverIdx(null)}
        className={cn('relative w-full overflow-hidden', !sparkline && 'cursor-crosshair')}
      >
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          className="block w-full"
          role="img"
          aria-label="趋势图表"
        >
          <defs>
            {paths.map((p) =>
              p.fillArea ? (
                <linearGradient key={p.id} id={`bklit-grad-${uid}-${p.id}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={p.color} stopOpacity={sparkline ? 0.36 : 0.28} />
                  <stop offset="65%" stopColor={p.color} stopOpacity={sparkline ? 0.08 : 0.06} />
                  <stop offset="100%" stopColor={p.color} stopOpacity="0" />
                </linearGradient>
              ) : null,
            )}
            <linearGradient id={`bklit-crosshair-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--ink-2)" stopOpacity="0.15" />
              <stop offset="50%" stopColor="var(--ink-2)" stopOpacity="0.55" />
              <stop offset="100%" stopColor="var(--ink-2)" stopOpacity="0.15" />
            </linearGradient>
          </defs>

          {/* Subtle horizontal gridlines + crisp left Y-axis ticks */}
          {!sparkline &&
            yTicks.map((t) => (
              <g key={t.frac}>
                <line
                  x1={padL}
                  x2={width - padR}
                  y1={t.y}
                  y2={t.y}
                  stroke="var(--border)"
                  strokeWidth="1"
                  strokeDasharray={t.frac === 1 ? undefined : '2 4'}
                  opacity={t.frac === 1 ? 0.95 : 0.75}
                />
                <text
                  x={padL - 7}
                  y={t.y + 3.5}
                  textAnchor="end"
                  fontSize="10"
                  fill="var(--ink-3)"
                  className="num"
                >
                  {t.label}
                </text>
              </g>
            ))}

          {/* Schedule milestone vertical markers */}
          {!sparkline &&
            visMarkers.map((m) => (
              <g key={`${m.at}-${m.shortLabel}`}>
                <line
                  x1={m.x}
                  x2={m.x}
                  y1={padT}
                  y2={height - padB}
                  stroke={m.color}
                  strokeWidth="1"
                  strokeDasharray="3 3"
                  opacity="0.5"
                />
                <text
                  x={Math.min(width - 48, Math.max(padL + 4, m.x + 5))}
                  y={padT + 10}
                  fontSize="9.5"
                  fill={m.color}
                  className="num"
                  opacity="0.88"
                >
                  {m.shortLabel}
                </text>
              </g>
            ))}

          {/* Area fills */}
          {paths.map((p) =>
            p.areaD ? (
              <motion.path
                key={`area-${p.id}`}
                d={p.areaD}
                fill={`url(#bklit-grad-${uid}-${p.id})`}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
              />
            ) : null,
          )}

          {/* Soft ambient outer halo for primary filled curves */}
          {paths.map((p) =>
            p.d && (p.fillArea || paths.length === 1) ? (
              <path
                key={`halo-${p.id}`}
                d={p.d}
                fill="none"
                stroke={p.color}
                strokeWidth={sparkline ? 4 : 5}
                strokeLinecap="round"
                strokeLinejoin="round"
                opacity="0.16"
              />
            ) : null,
          )}

          {/* Razor-sharp animated stroke lines */}
          {paths.map((p, i) =>
            p.d ? (
              <motion.path
                key={`line-${p.id}`}
                d={p.d}
                fill="none"
                stroke={p.color}
                strokeWidth={sparkline ? 1.75 : 1.9}
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={{ pathLength: 0.08, opacity: 0.3 }}
                animate={{ pathLength: 1, opacity: 1 }}
                transition={{ duration: 0.5, delay: i * 0.04, ease: [0.22, 1, 0.36, 1] }}
              />
            ) : null,
          )}

          {/* Crosshair scrubber + active glow rings */}
          {!sparkline && activeX != null && hoverIdx != null && (
            <g>
              <line
                x1={activeX}
                x2={activeX}
                y1={padT}
                y2={height - padB}
                stroke={`url(#bklit-crosshair-${uid})`}
                strokeWidth="1.25"
              />
              {paths.map((p) => {
                const v = p.values[hoverIdx];
                if (v == null || !Number.isFinite(v)) return null;
                const cy = yScale(v);
                return (
                  <g key={`dot-${p.id}`}>
                    <circle cx={activeX} cy={cy} r="7.5" fill={p.color} opacity="0.2" />
                    <circle
                      cx={activeX}
                      cy={cy}
                      r="3.4"
                      fill={p.color}
                      stroke="var(--card)"
                      strokeWidth="1.75"
                    />
                  </g>
                );
              })}
            </g>
          )}
        </svg>

        {/* Pixel-clamped GPU-composited Floating Raised Tooltip */}
        <AnimatePresence>
          {!sparkline && hoverIdx != null && activeTs != null && (
            <motion.div
              data-material="raised"
              initial={{ opacity: 0, scale: 0.96, x: tooltipX }}
              animate={{ opacity: 1, scale: 1, x: tooltipX }}
              exit={{ opacity: 0, scale: 0.96 }}
              transition={{
                x: { type: 'spring', stiffness: 540, damping: 40, mass: 0.5 },
                opacity: { duration: 0.12, ease: [0.22, 1, 0.36, 1] },
                scale: { duration: 0.12, ease: [0.22, 1, 0.36, 1] },
              }}
              className="material-panel pointer-events-none absolute top-2 left-0 z-20 w-[184px] rounded-[12px] px-2.5 py-2 text-[11px] backdrop-blur-md will-change-transform"
            >
              <div className="num mb-1.5 flex items-center justify-between border-b border-[var(--border)] pb-1 text-[10.5px] font-medium text-[var(--ink-3)]">
                <span>{formatX ? formatX(activeTs) : new Date(activeTs).toLocaleString('zh-CN')}</span>
              </div>
              <div className="space-y-1">
                {paths.map((p) => {
                  const v = p.values[hoverIdx];
                  if (v == null || !Number.isFinite(v)) return null;
                  return (
                    <div key={p.id} className="flex items-center justify-between gap-2.5">
                      <span className="flex min-w-0 items-center gap-1.5 text-[var(--ink-2)]">
                        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: p.color }} />
                        <span className="truncate">{p.label}</span>
                      </span>
                      <span className="num shrink-0 font-semibold text-[var(--ink)]">
                        {p.format ? p.format(v) : v.toFixed(2)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* X-axis endpoints aligned with chart plot area + interactive legend */}
      {!sparkline && (
        <>
          <div
            className="num mt-1.5 flex justify-between text-[10.5px] text-[var(--ink-3)]"
            style={{ paddingLeft: padL, paddingRight: padR }}
          >
            <span>{formatX ? formatX(tMin) : ''}</span>
            <span>{formatX ? formatX(tMax) : ''}</span>
          </div>
          <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5 text-[11.5px]">
            {series.map((s) => {
              const valid = s.values.filter((v): v is number => v != null && Number.isFinite(v));
              const first = valid[0];
              const last = valid[valid.length - 1];
              const activeVal = hoverIdx != null ? s.values[hoverIdx] : last;
              const delta = first != null && last != null ? last - first : null;
              return (
                <div key={s.id} className="num flex items-center gap-1.5 text-[var(--ink-2)]">
                  <span className="inline-block size-2 rounded-full" style={{ backgroundColor: s.color }} />
                  <span>{s.label}</span>
                  {activeVal != null && (
                    <strong className="text-[var(--ink)]">{s.format ? s.format(activeVal) : activeVal.toFixed(1)}</strong>
                  )}
                  {hoverIdx == null && delta != null && Math.abs(delta) >= 0.005 && (
                    <span
                      className={cn(
                        'text-[10.5px]',
                        delta > 0 ? 'text-[var(--pass)]' : 'text-[var(--ink-3)]',
                      )}
                    >
                      ({delta > 0 ? `+${delta.toFixed(2)}` : delta.toFixed(2)})
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
