import { sileo, type SileoOptions } from 'sileo';

const isBrowser = () => typeof window !== 'undefined' && typeof document !== 'undefined';

function resolvedFill(): string {
  if (!isBrowser()) return '#18181c';
  return document.documentElement.classList.contains('dark') ? '#18181c' : '#141417';
}

function baseOpts(opts: SileoOptions): SileoOptions {
  return {
    fill: resolvedFill(),
    roundness: 18,
    duration: 4000,
    ...opts,
  };
}

export const toast = {
  success(title: string, description?: SileoOptions['description'], extra?: Partial<SileoOptions>) {
    if (!isBrowser()) return '';
    return sileo.success(baseOpts({ title, description, ...extra }));
  },
  info(title: string, description?: SileoOptions['description'], extra?: Partial<SileoOptions>) {
    if (!isBrowser()) return '';
    return sileo.info(baseOpts({ title, description, ...extra }));
  },
  warning(title: string, description?: SileoOptions['description'], extra?: Partial<SileoOptions>) {
    if (!isBrowser()) return '';
    return sileo.warning(baseOpts({ title, description, ...extra }));
  },
  error(title: string, description?: SileoOptions['description'], extra?: Partial<SileoOptions>) {
    if (!isBrowser()) return '';
    return sileo.error(baseOpts({ title, description, ...extra }));
  },
  action(
    title: string,
    description: SileoOptions['description'],
    button: NonNullable<SileoOptions['button']>,
    extra?: Partial<SileoOptions>,
  ) {
    if (!isBrowser()) return '';
    return sileo.action(baseOpts({ title, description, button, duration: 5500, ...extra }));
  },
};
