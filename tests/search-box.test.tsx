import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

describe('SearchBox IME composition', () => {
  test('keeps the composition buffer and only publishes the committed text', async () => {
    const win = new Window({ url: 'https://ict.local/' });
    // happy-dom 与 TypeScript DOM lib 不是同一个类型域，测试里按运行时对象挂到全局。
    const g = globalThis as unknown as Record<string, unknown>;
    g.window = win;
    g.document = win.document;
    g.HTMLElement = win.HTMLElement;
    g.HTMLInputElement = win.HTMLInputElement;
    g.Node = win.Node;
    g.Element = win.Element;
    g.InputEvent = win.InputEvent;
    g.Event = win.Event;
    g.navigator = win.navigator;
    g.IS_REACT_ACT_ENVIRONMENT = true;

    const React = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { SearchBox } = await import('../src/web/components/SearchBox.tsx');

    const published: string[] = [];
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Element);

    function Harness({ value }: { value: string }) {
      return (
        <SearchBox
          value={value}
          onValue={(q) => {
            published.push(q);
          }}
          placeholder="搜索队名"
          ariaLabel="搜索队伍"
        />
      );
    }

    await React.act(async () => {
      root.render(<Harness value="" />);
    });

    const input = host.querySelector('input');
    expect(input).toBeInstanceOf(win.HTMLInputElement);
    if (!input) throw new Error('search input missing');
    expect(input.type).toBe('text');
    expect(input.getAttribute('role')).toBe('searchbox');

    const setInputValue = (next: string) => {
      const proto = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value');
      proto?.set?.call(input, next);
    };

    await React.act(async () => {
      input.dispatchEvent(new win.Event('compositionstart', { bubbles: true }));
      setInputValue('zhang');
      input.dispatchEvent(new win.InputEvent('input', { bubbles: true, data: 'zhang', isComposing: true }));
    });

    expect(published).toEqual([]);
    expect(input.value).toBe('zhang');

    await React.act(async () => {
      setInputValue('张');
      input.dispatchEvent(new win.Event('compositionend', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(published).toContain('张');
    expect(input.value).toBe('张');

    await React.act(async () => {
      setInputValue('张三 ');
      input.dispatchEvent(new win.InputEvent('input', { bubbles: true, data: ' ', isComposing: false }));
    });
    expect(published.at(-1)).toBe('张三 ');
    expect(input.value).toBe('张三 ');

    await React.act(async () => {
      root.render(<Harness value="张三" />);
    });
    expect(input.value).toBe('张三 ');

    await React.act(async () => {
      input.dispatchEvent(new win.Event('compositionstart', { bubbles: true }));
      setInputValue('ni');
      input.dispatchEvent(new win.InputEvent('input', { bubbles: true, data: 'ni', isComposing: true }));
      root.render(<Harness value="" />);
    });
    expect(input.value).toBe('ni');

    const escape = new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    input.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(false);
    expect(input.value).toBe('ni');

    await React.act(async () => {
      input.dispatchEvent(new win.Event('compositionend', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const idleEscape = new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await React.act(async () => {
      input.dispatchEvent(idleEscape);
    });
    expect(idleEscape.defaultPrevented).toBe(true);
    expect(published.at(-1)).toBe('');
    expect(input.value).toBe('');

    await React.act(async () => {
      root.unmount();
    });
    await win.close();
  });
});