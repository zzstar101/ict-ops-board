// 搜索词写入地址栏前的归一化。输入框在组合输入期间不能把这个结果回写成 value，
// 否则 trim 会改掉未上屏的拼音缓冲，浏览器会取消 IME composition。

export const SEARCH_QUERY_MAX = 80;

export function normalizeSearchQuery(value: string): string {
  return value.trim().slice(0, SEARCH_QUERY_MAX);
}

/**
 * 提交一次编辑后输入框应显示的草稿。
 * 保留正在输入的首尾空格（空格分词、IME 确认都依赖它）；只有超出上限才截断。
 */
export function draftAfterPublish(raw: string): { draft: string; stored: string } {
  const stored = normalizeSearchQuery(raw);
  const draft = raw.trim().length > stored.length ? stored : raw;
  return { draft, stored };
}

/** 路由 search.q：空白串视为未搜索。 */
export function searchQueryParam(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = normalizeSearchQuery(value);
  return normalized || undefined;
}
