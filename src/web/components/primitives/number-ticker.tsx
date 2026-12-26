import NumberFlow, { type Format } from '@number-flow/react';
import { cn } from '../../lib/cn.ts';

const supportsNumberFlow =
  typeof window !== 'undefined' && typeof customElements !== 'undefined';

export function NumberTicker({
  value,
  format,
  prefix,
  suffix,
  locales = 'zh-CN',
  className,
}: {
  value: number;
  format?: Format;
  prefix?: string;
  suffix?: string;
  locales?: string;
  className?: string;
}) {
  if (!Number.isFinite(value)) {
    return <span className={className}>—</span>;
  }

  if (!supportsNumberFlow) {
    const formatted = new Intl.NumberFormat(locales, format).format(value);
    return (
      <span className={cn('num-sans', className)}>
        {prefix}
        {formatted}
        {suffix}
      </span>
    );
  }

  return (
    <NumberFlow
      value={value}
      locales={locales}
      format={format}
      prefix={prefix}
      suffix={suffix}
      respectMotionPreference
      transformTiming={{ duration: 480, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
      spinTiming={{ duration: 480, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
      opacityTiming={{ duration: 240, easing: 'ease-out' }}
      className={cn('num-sans', className)}
    />
  );
}
