import { useEffect, useState, type RefObject } from 'react';

/**
 * 监听图表容器真实像素宽度，确保 SVG viewBox 1:1 对齐物理像素：
 * - 杜绝固定 viewBox 造成的左右留黑 / 拉伸失真 / X 轴时间戳越界
 * - 保证十字准星、Hover 命中与 Tooltip 像素级精准对齐
 */
export function useChartWidth(ref: RefObject<HTMLElement | null>, fallback: number): number {
  const [width, setWidth] = useState(fallback);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const measure = () => {
      const next = Math.round(el.getBoundingClientRect().width);
      if (next > 24) setWidth(next);
    };

    measure();

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const next = Math.round(entry.contentRect.width);
        if (next > 24) setWidth(next);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);

  return width;
}
