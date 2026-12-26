import { scaleBand, scaleLinear } from 'd3-scale';
import { AnimatePresence, motion } from 'motion/react';
import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { cn } from '../../lib/cn.ts';
import { useChartWidth } from './use-chart-width.ts';

export interface BklitBarDatum {
  id: string;
  label: string;
  axisLabel?: string;
  value: number;
  secondaryValue?: number;
  minWhisker?: number | null;
  maxWhisker?: number | null;
  color: string;
  secondaryColor?: string;
  highlight?: boolean;
  tooltipTitle?: string;
  tooltipDetail?: ReactNode;
}

export interface BklitThresholdLine {
  value: number;
  color: string;
  label?: string;
}

/**
 * Bklit UI 风格 D3 + Motion 交互式柱状图：
 * - ResizeObserver 1:1 容器像素坐标（柱体与 X 轴标签零错位）
 * - 支持悬停聚焦（其余柱平滑降暗）+ 像素边界防裁切 Tooltip
 * - 支持阈值参考虚线、min-max 竖线须（15m 极值）、叠加双柱（如 PV/UV）
 */
export function BklitBarChart({
  data,
  height = 176,
  maxOverride,
  thresholds = [],
  activeIndex,
  onActiveChange,
  emptyText = '暂无数据',
  className,
}: {
  data: BklitBarDatum[];
  height?: number;
  maxOverride?: number;
  thresholds?: BklitThresholdLine[];
  activeIndex?: number | null;
  onActiveChange?: (index: number | null) => void;
  emptyText?: string;
  className?: string;
}) {
  const uid = useId().replace(/:/g, '');
  const boxRef = useRef<HTMLDivElement>(null);
  const measuredWidth = useChartWidth(boxRef, 560);
  const [internalHover, setInternalHover] = useState<number | null>(null);
  const hovered = activeIndex !== undefined ? activeIndex : internalHover;

  const setHovered = (idx: number | null) => {
    setInternalHover(idx);
    onActiveChange?.(idx);
  };

  const width = Math.max(200, measuredWidth);
  const padL = 4;
  const padR = 4;
  const padT = 14;
  const padB = 4;

  const layout = useMemo(() => {
    if (!data.length) return null;
    const maxData = Math.max(
      1,
      maxOverride ?? 0,
      ...thresholds.map((t) => t.value * 1.1),
      ...data.map((d) => Math.max(d.value, d.secondaryValue ?? 0, d.maxWhisker ?? 0)),
    );
    const xScale = scaleBand<string>()
      .domain(data.map((d) => d.id))
      .range([padL, width - padR])
      .paddingInner(data.length > 36 ? 0.18 : 0.26)
      .paddingOuter(0.05);
    const yScale = scaleLinear()
      .domain([0, maxData])
      .range([height - padB, padT]);

    return { maxData, xScale, yScale };
  }, [data, maxOverride, thresholds, width, height]);

  if (!layout) {
    return (
      <div
        ref={boxRef}
        style={{ height }}
        className={cn(
          'flex items-center justify-center rounded-[12px] border border-dashed border-[var(--border)] bg-[var(--background)]/50 text-[12px] text-[var(--ink-3)]',
          className,
        )}
      >
        {emptyText}
      </div>
    );
  }

  const { xScale, yScale } = layout;
  const bw = Math.max(2, xScale.bandwidth());
  const activeItem = hovered != null ? data[hovered] : null;
  const activeX = activeItem ? (xScale(activeItem.id) ?? 0) + bw / 2 : 0;
  const tipEstW = 164;
  const tooltipX =
    activeX + 12 + tipEstW <= width - 4
      ? activeX + 12
      : Math.max(4, activeX - tipEstW - 12);

  // Deduplicate unique colors for subtle top-to-bottom bar sheen gradients
  const uniqueColors = useMemo(() => [...new Set(data.map((d) => d.color))], [data]);
  const colorIdxMap = useMemo(() => new Map(uniqueColors.map((c, i) => [c, i])), [uniqueColors]);

  return (
    <div
      ref={boxRef}
      className={cn('relative select-none', className)}
      onMouseLeave={() => setHovered(null)}
    >
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="block w-full"
        role="img"
        aria-label="柱状分布图"
      >
        <defs>
          {uniqueColors.map((c, idx) => (
            <linearGradient key={idx} id={`bar-grad-${uid}-${idx}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={c} stopOpacity="1" />
              <stop offset="100%" stopColor={c} stopOpacity="0.62" />
            </linearGradient>
          ))}
        </defs>

        {/* Subtle horizontal guides */}
        {[0.5, 1].map((frac) => {
          const y = padT + frac * (height - padT - padB);
          return (
            <line
              key={frac}
              x1={padL}
              x2={width - padR}
              y1={y}
              y2={y}
              stroke="var(--border)"
              strokeWidth="1"
              strokeDasharray={frac === 1 ? undefined : '2 4'}
              opacity={frac === 1 ? 0.9 : 0.6}
            />
          );
        })}

        {/* Threshold dashed lines */}
        {thresholds.map((t, idx) => {
          const y = yScale(t.value);
          return (
            <line
              key={idx}
              x1={padL}
              x2={width - padR}
              y1={y}
              y2={y}
              stroke={t.color}
              strokeWidth="1"
              strokeDasharray="3 3"
              opacity="0.6"
            />
          );
        })}

        {/* Interactive bars */}
        {data.map((d, idx) => {
          const x = xScale(d.id) ?? 0;
          const barY = yScale(d.value);
          const barH = Math.max(d.value > 0 ? 3 : 1, height - padB - barY);
          const isFocus = hovered === idx;
          const dimmed = hovered != null && !isFocus;
          const gradId = `url(#bar-grad-${uid}-${colorIdxMap.get(d.color) ?? 0})`;
          const radius = Math.min(4, bw / 2);

          return (
            <g
              key={d.id}
              onMouseEnter={() => setHovered(idx)}
              onClick={() => setHovered(idx)}
              className="cursor-pointer"
            >
              {/* Generous invisible hit column */}
              <rect x={x - 1.5} y={padT} width={bw + 3} height={height - padT - padB} fill="transparent" />

              {/* Highlighted slot backdrop */}
              {(isFocus || d.highlight) && (
                <rect
                  x={x - 1.5}
                  y={padT}
                  width={bw + 3}
                  height={height - padT - padB}
                  rx="4"
                  fill={isFocus ? 'var(--flat-face-hover)' : 'var(--flat-face)'}
                />
              )}

              {/* Primary gradient bar */}
              <motion.rect
                x={x}
                width={bw}
                rx={radius}
                fill={gradId}
                initial={{ y: height - padB, height: 0 }}
                animate={{
                  y: barY,
                  height: barH,
                  opacity: dimmed ? 0.28 : isFocus ? 1 : 0.9,
                }}
                transition={{
                  y: { duration: 0.4, delay: Math.min(0.22, idx * 0.007), ease: [0.22, 1, 0.36, 1] },
                  height: { duration: 0.4, delay: Math.min(0.22, idx * 0.007), ease: [0.22, 1, 0.36, 1] },
                  opacity: { duration: 0.14 },
                }}
              />

              {/* Crisp specular cap on focused/tall bar */}
              {d.value > 0 && bw >= 6 && (
                <rect
                  x={x + 1}
                  y={barY}
                  width={Math.max(2, bw - 2)}
                  height="1.5"
                  rx="0.75"
                  fill={d.color}
                  opacity={dimmed ? 0.25 : 0.95}
                />
              )}

              {/* Optional secondary overlay bar (e.g. UV inside PV) */}
              {d.secondaryValue != null && d.secondaryColor && (
                <rect
                  x={x + Math.min(2, bw * 0.15)}
                  y={yScale(d.secondaryValue)}
                  width={Math.max(1.5, bw - Math.min(4, bw * 0.3))}
                  height={Math.max(d.secondaryValue > 0 ? 2 : 0, height - padB - yScale(d.secondaryValue))}
                  rx={Math.min(2, bw / 3)}
                  fill={d.secondaryColor}
                  opacity={dimmed ? 0.45 : 0.95}
                />
              )}

              {/* Optional min-max whisker */}
              {d.minWhisker != null && d.maxWhisker != null && d.maxWhisker > d.minWhisker && (
                <line
                  x1={x + bw / 2}
                  x2={x + bw / 2}
                  y1={yScale(d.maxWhisker)}
                  y2={yScale(d.minWhisker)}
                  stroke="var(--ink)"
                  strokeWidth="1.4"
                  strokeLinecap="round"
                  opacity={isFocus ? 0.85 : 0.35}
                />
              )}
            </g>
          );
        })}
      </svg>

      {/* Pixel-clamped GPU-composited Floating Tooltip */}
      <AnimatePresence>
        {activeItem && activeItem.tooltipDetail && (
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
            className="material-panel pointer-events-none absolute top-1 left-0 z-20 w-[164px] rounded-[11px] px-2.5 py-1.5 text-[11px] backdrop-blur-md will-change-transform"
          >
            {activeItem.tooltipTitle && (
              <div className="num font-semibold text-[var(--ink)]">{activeItem.tooltipTitle}</div>
            )}
            <div className="num mt-0.5 text-[var(--ink-2)]">{activeItem.tooltipDetail}</div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Optional compact X-axis labels */}
      {data.some((d) => d.axisLabel) && (
        <div
          className="num mt-1.5 grid text-center text-[10px] text-[var(--ink-3)]"
          style={{
            gridTemplateColumns: `repeat(${data.length}, minmax(0, 1fr))`,
            paddingLeft: padL,
            paddingRight: padR,
          }}
        >
          {data.map((d, idx) => (
            <span
              key={d.id}
              className={cn(
                'truncate leading-none',
                (d.highlight || hovered === idx) && 'font-semibold text-[var(--ink)]',
              )}
            >
              {d.axisLabel ?? ''}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
