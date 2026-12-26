import { Search, X } from 'kubai-icons-react/line';
import { useEffect, useRef, useState, type CompositionEvent, type KeyboardEvent } from 'react';
import { draftAfterPublish, normalizeSearchQuery } from '../../shared/search-query.ts';
import { cn } from '../lib/cn.ts';

/**
 * 地址栏驱动的搜索框（完整保留中文 IME 组合输入保护 + Kubai Line 图标）。
 */
export function SearchBox({
  value,
  onValue,
  placeholder,
  ariaLabel,
  className,
}: {
  value: string;
  onValue: (value: string) => void;
  placeholder: string;
  ariaLabel: string;
  className?: string;
}) {
  const [draft, setDraft] = useState(value);
  const composing = useRef(false);
  const echoed = useRef(normalizeSearchQuery(value));

  useEffect(() => {
    if (composing.current) return;
    const stored = normalizeSearchQuery(value);
    if (stored === echoed.current) return;
    echoed.current = stored;
    setDraft(value);
  }, [value]);

  const publish = (raw: string) => {
    const next = draftAfterPublish(raw);
    setDraft(next.draft);
    echoed.current = next.stored;
    onValue(raw);
  };

  const imeKey = (e: KeyboardEvent<HTMLInputElement>) =>
    composing.current || e.nativeEvent.isComposing || e.keyCode === 229;

  return (
    <span className={cn('relative inline-flex items-center', className)}>
      <Search
        size={14}
        strokeWidth={1.9}
        trigger="none"
        className="pointer-events-none absolute left-2.5 text-[var(--ink-3)]"
      />
      <input
        type="text"
        role="searchbox"
        data-board-search="true"
        value={draft}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className="editorial-input h-8 w-full pl-8 pr-8 text-[13px]"
        enterKeyHint="search"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={(e: CompositionEvent<HTMLInputElement>) => {
          composing.current = false;
          const el = e.currentTarget;
          publish(el.value);
          // Safari 有时在 compositionend 之后才把汉字写进 value。
          queueMicrotask(() => {
            if (!composing.current) publish(el.value);
          });
        }}
        onChange={(e) => {
          const raw = e.currentTarget.value;
          const native = e.nativeEvent;
          if (composing.current || (native instanceof InputEvent && native.isComposing)) {
            setDraft(raw);
            return;
          }
          publish(raw);
        }}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (imeKey(e)) return;
          if (e.key === 'Escape') {
            if (!draft) return;
            e.preventDefault();
            publish('');
            return;
          }
          if (e.key === 'Enter') publish(e.currentTarget.value);
        }}
      />
      {draft ? (
        <button
          type="button"
          aria-label="清除搜索"
          className="absolute inset-y-0 right-0 flex w-8 cursor-pointer items-center justify-center text-[var(--ink-3)] transition-colors hover:text-[var(--ink)] sm:w-7"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => publish('')}
        >
          <X size={14} strokeWidth={2} trigger="auto" />
        </button>
      ) : (
        <kbd
          aria-hidden="true"
          className="num pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 rounded-[5px] border border-[var(--border)] bg-[var(--surface-muted)] px-1.5 py-[1px] text-[10px] text-[var(--ink-3)] sm:inline-block"
        >
          /
        </kbd>
      )}
    </span>
  );
}
