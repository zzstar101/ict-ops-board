import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { Check, Minus } from 'kubai-icons-react/line';
import type { ComponentPropsWithoutRef } from 'react';
import { cn } from '../../lib/cn.ts';

export interface CheckboxProps extends ComponentPropsWithoutRef<typeof BaseCheckbox.Root> {
  indeterminate?: boolean;
}

export function Checkbox({ className, indeterminate, ...props }: CheckboxProps) {
  return (
    <BaseCheckbox.Root
      indeterminate={indeterminate}
      className={cn(
        'inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-[5px] border border-[var(--rule-strong)] bg-[var(--card)]',
        'transition-[background-color,border-color,transform] duration-[120ms] ease-[var(--ease-out-quart)]',
        'hover:border-[var(--ink-2)] active:scale-95',
        'data-[checked]:border-[var(--ink)] data-[checked]:bg-[var(--ink)] data-[checked]:text-[var(--paper)]',
        'data-[indeterminate]:border-[var(--ink)] data-[indeterminate]:bg-[var(--ink)] data-[indeterminate]:text-[var(--paper)]',
        'disabled:cursor-not-allowed disabled:opacity-45',
        className,
      )}
      {...props}
    >
      <BaseCheckbox.Indicator className="flex items-center justify-center text-current">
        {indeterminate ? (
          <Minus size={11} strokeWidth={2.6} trigger="none" />
        ) : (
          <Check size={11} strokeWidth={2.6} trigger="none" />
        )}
      </BaseCheckbox.Indicator>
    </BaseCheckbox.Root>
  );
}
