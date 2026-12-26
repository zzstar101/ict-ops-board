import { Tooltip as BaseTooltip } from '@base-ui/react/tooltip';
import type { ReactElement, ReactNode } from 'react';
import { cn } from '../../lib/cn.ts';

export const TooltipProvider = BaseTooltip.Provider;

export function Tooltip({
  content,
  children,
  side = 'top',
  className,
  disabled = false,
}: {
  content: ReactNode;
  children: ReactElement;
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string;
  disabled?: boolean;
}) {
  if (disabled || !content) return children;
  return (
    <BaseTooltip.Root>
      <BaseTooltip.Trigger render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side={side} sideOffset={7} className="z-50 outline-none">
          <BaseTooltip.Popup
            className={cn(
              'max-w-[280px] origin-[var(--transform-origin)] rounded-[9px] bg-[var(--ink)] px-2.5 py-1.5 text-[11.5px] leading-snug text-[var(--paper)] shadow-[var(--shadow-3)]',
              'transition-[transform,opacity] duration-[120ms] ease-[var(--ease-out-quart)]',
              'data-[starting-style]:scale-95 data-[starting-style]:opacity-0',
              'data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[ending-style]:duration-[80ms]',
              className,
            )}
          >
            {content}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}
