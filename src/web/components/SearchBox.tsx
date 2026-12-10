import { useEffect, useRef, useState, type CompositionEvent, type KeyboardEvent } from 'react';
import { draftAfterPublish, normalizeSearchQuery } from '../../shared/search-query.ts';
import { cx } from './ui.tsx';

/**
 * 地址栏驱动的搜索框。
 *
 * 不能用 type="search"：规范要求它在每次写入时去掉首尾空白。中文输入法用空格上屏，
 * 浏览器一修剪就会改掉正在组合的内容，composition 被取消，汉字出不来。
 * 另外筛选词会经路由 trim 后写回受控 value；组合期间如果把拼音交回去，同样会打断输入法。
 * 所以这里用 type="text"，组合过程只改本地草稿，compositionend 和非组合输入才提交筛选。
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
    <span className={cx('relative inline-flex', className)}>
      <input
        type="text"
        role="searchbox"
        data-board-search="true"
        value={draft}
        placeholder={placeholder}
        aria-label={ariaLabel}
        className="editorial-input w-full pr-7"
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
          className="absolute inset-y-0 right-0 flex w-8 cursor-pointer items-center justify-center text-[var(--ink-3)] hover:text-[var(--ink)] sm:w-7"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => publish('')}
        >
          <span aria-hidden="true">×</span>
        </button>
      ) : (
        <kbd
          aria-hidden="true"
          className="num pointer-events-none absolute top-1/2 right-2 hidden -translate-y-1/2 rounded border border-[var(--rule)] bg-[var(--surface-muted)] px-1 text-[10px] text-[var(--ink-3)] sm:inline-block"
        >
          /
        </kbd>
      )}
    </span>
  );
}
