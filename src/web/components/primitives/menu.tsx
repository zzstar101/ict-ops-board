import { Menu as BaseMenu } from '@base-ui/react/menu';
import { Check } from 'kubai-icons-react/line';
import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { cn } from '../../lib/cn.ts';

export const Menu = BaseMenu.Root;
export const MenuTrigger = BaseMenu.Trigger;
export const MenuGroup = BaseMenu.Group;

export function MenuPopup({
  children,
  className,
  side = 'bottom',
  align = 'end',
  sideOffset = 8,
}: {
  children: ReactNode;
  className?: string;
  side?: ComponentPropsWithoutRef<typeof BaseMenu.Positioner>['side'];
  align?: ComponentPropsWithoutRef<typeof BaseMenu.Positioner>['align'];
  sideOffset?: number;
}) {
  return (
    <BaseMenu.Portal>
      <BaseMenu.Positioner side={side} align={align} sideOffset={sideOffset} className="z-50 outline-none">
        <BaseMenu.Popup
          data-material="raised"
          className={cn(
            'material-panel min-w-[168px] origin-[var(--transform-origin)] rounded-[14px] p-1.5 text-[12.5px] text-[var(--popover-foreground)] outline-none',
            'transition-[transform,opacity] duration-[160ms] ease-[var(--ease-out-quart)]',
            'data-[starting-style]:scale-96 data-[starting-style]:opacity-0',
            'data-[ending-style]:scale-96 data-[ending-style]:opacity-0 data-[ending-style]:duration-[100ms]',
            className,
          )}
        >
          {children}
        </BaseMenu.Popup>
      </BaseMenu.Positioner>
    </BaseMenu.Portal>
  );
}

export function MenuGroupLabel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <BaseMenu.GroupLabel
      className={cn('px-2.5 py-1.5 text-[11px] font-medium text-[var(--ink-3)] select-none', className)}
    >
      {children}
    </BaseMenu.GroupLabel>
  );
}

export function MenuItem({
  className,
  ...props
}: ComponentPropsWithoutRef<typeof BaseMenu.Item>) {
  return (
    <BaseMenu.Item
      className={cn(
        'flex cursor-pointer items-center gap-2 rounded-[8px] px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--ink-2)] outline-none select-none',
        'transition-[background-color,color] duration-[100ms]',
        'data-[highlighted]:bg-[var(--flat-face-hover)] data-[highlighted]:text-[var(--ink)]',
        'data-[disabled]:pointer-events-none data-[disabled]:opacity-40',
        className,
      )}
      {...props}
    />
  );
}

export function MenuCheckboxItem({
  children,
  className,
  ...props
}: ComponentPropsWithoutRef<typeof BaseMenu.CheckboxItem>) {
  return (
    <BaseMenu.CheckboxItem
      className={cn(
        'flex cursor-pointer items-center justify-between gap-3 rounded-[8px] px-2.5 py-1.5 text-[12.5px] font-medium text-[var(--ink-2)] outline-none select-none',
        'transition-[background-color,color] duration-[100ms]',
        'data-[highlighted]:bg-[var(--flat-face-hover)] data-[highlighted]:text-[var(--ink)]',
        'data-[checked]:text-[var(--ink)]',
        className,
      )}
      {...props}
    >
      <span className="truncate">{children}</span>
      <span className="flex size-4 shrink-0 items-center justify-center rounded-[5px] border border-[var(--border)] bg-[var(--card)]">
        <BaseMenu.CheckboxItemIndicator>
          <Check size={11} strokeWidth={2.5} trigger="none" className="text-[var(--ink)]" />
        </BaseMenu.CheckboxItemIndicator>
      </span>
    </BaseMenu.CheckboxItem>
  );
}

export function MenuSeparator({ className }: { className?: string }) {
  return <BaseMenu.Separator className={cn('my-1 h-px bg-[var(--border)]', className)} />;
}
