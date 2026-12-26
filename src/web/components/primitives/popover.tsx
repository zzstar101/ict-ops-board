import { Popover as BasePopover } from '@base-ui/react/popover';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { cn } from '../../lib/cn.ts';

export const Popover = BasePopover.Root;
export const PopoverTrigger = BasePopover.Trigger;

export function PopoverPopup({
  children,
  className,
  side = 'bottom',
  align = 'end',
  sideOffset = 8,
  ...props
}: {
  children: ReactNode;
  className?: string;
  side?: ComponentPropsWithoutRef<typeof BasePopover.Positioner>['side'];
  align?: ComponentPropsWithoutRef<typeof BasePopover.Positioner>['align'];
  sideOffset?: number;
}) {
  return (
    <BasePopover.Portal>
      <BasePopover.Positioner side={side} align={align} sideOffset={sideOffset} className="z-50 outline-none">
        <BasePopover.Popup
          data-material="raised"
          className={cn(
            'material-panel origin-[var(--transform-origin)] rounded-[14px] p-1.5 text-[13px] text-[var(--popover-foreground)] outline-none',
            'transition-[transform,opacity] duration-[160ms] ease-[var(--ease-out-quart)]',
            'data-[starting-style]:scale-96 data-[starting-style]:opacity-0',
            'data-[ending-style]:scale-96 data-[ending-style]:opacity-0 data-[ending-style]:duration-[100ms]',
            className,
          )}
          {...props}
        >
          {children}
        </BasePopover.Popup>
      </BasePopover.Positioner>
    </BasePopover.Portal>
  );
}
