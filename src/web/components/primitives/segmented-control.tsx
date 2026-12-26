import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/cn.ts';

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  count?: number;
  title?: string;
}

/**
 * Motion Primitives 风格的共享滑块分段控制器 + Sunbeam 同心圆角（外 12px / padding 3px → 内 9px）
 */
export function SegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  layoutId,
  size = 'sm',
  className,
  ariaLabel,
}: {
  value: T;
  onValueChange: (next: T) => void;
  options: readonly SegmentedOption<T>[];
  layoutId: string;
  size?: 'xs' | 'sm';
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(
        'material-well inline-flex shrink-0 items-center rounded-[12px] p-[3px]',
        className,
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            title={opt.title}
            onClick={() => onValueChange(opt.value)}
            className={cn(
              'relative inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-[9px] font-medium whitespace-nowrap select-none',
              'transition-colors duration-[140ms] ease-[var(--ease-out-quart)]',
              size === 'xs' ? 'h-6 px-2 text-[11.5px]' : 'h-7 px-2.5 text-[12px]',
              active ? 'text-[var(--ink)]' : 'text-[var(--ink-2)] hover:text-[var(--ink)]',
            )}
          >
            {active && (
              <motion.span
                layoutId={layoutId}
                transition={{ type: 'spring', stiffness: 520, damping: 38, mass: 0.7 }}
                className="raised-pill absolute inset-0 rounded-[9px]"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1">
              {opt.label}
              {opt.count != null && opt.count > 0 && (
                <span
                  className={cn(
                    'num text-[10.5px]',
                    active ? 'text-[var(--ink-2)]' : 'text-[var(--ink-3)]',
                  )}
                >
                  {opt.count}
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
