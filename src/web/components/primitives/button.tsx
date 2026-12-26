import { Button as BaseButton } from '@base-ui/react/button';
import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '../../lib/cn.ts';

export type ButtonVariant = 'default' | 'primary' | 'solid' | 'ghost' | 'outline' | 'danger';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'icon';

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  default: 'material-face text-[var(--ink-2)] hover:text-[var(--ink)]',
  primary: 'material-face-primary font-semibold text-[var(--primary-foreground)]',
  solid:
    'border border-[var(--ink)] bg-[var(--ink)] text-[var(--paper)] hover:opacity-92',
  ghost:
    'border border-transparent bg-transparent text-[var(--ink-2)] hover:bg-[var(--flat-face)] hover:text-[var(--ink)]',
  outline:
    'border border-[var(--border)] bg-[var(--card)] text-[var(--ink-2)] shadow-[var(--shadow-1)] hover:border-[var(--rule-strong)] hover:text-[var(--ink)]',
  danger:
    'border border-[var(--signal-border)] bg-[var(--signal-soft)] text-[var(--signal)] hover:bg-[var(--signal)] hover:text-white',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'h-7 gap-1.5 rounded-[8px] px-2.5 text-[12px]',
  sm: 'h-8 gap-1.5 rounded-[10px] px-3 text-[12.5px]',
  md: 'h-9 gap-2 rounded-[10px] px-3.5 text-[13px]',
  icon: 'size-8 rounded-[10px] p-0',
};

export interface ButtonProps extends ComponentPropsWithoutRef<typeof BaseButton> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  active?: boolean;
}

export function Button({
  variant = 'default',
  size = 'sm',
  active = false,
  className,
  ...props
}: ButtonProps) {
  return (
    <BaseButton
      data-active={active ? 'true' : undefined}
      className={cn(
        'inline-flex shrink-0 cursor-pointer items-center justify-center font-medium whitespace-nowrap select-none',
        'transition-[background-color,color,border-color,transform,opacity,box-shadow] duration-[120ms] ease-[var(--ease-out-quart)]',
        'active:not-disabled:scale-[0.975] disabled:pointer-events-none disabled:opacity-45',
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        active && 'border-[var(--ink)] bg-[var(--ink)] text-[var(--paper)] hover:text-[var(--paper)]',
        className,
      )}
      {...props}
    />
  );
}
