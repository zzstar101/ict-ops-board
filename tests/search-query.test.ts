import { describe, expect, test } from 'bun:test';
import { draftAfterPublish, normalizeSearchQuery, searchQueryParam, SEARCH_QUERY_MAX } from '../src/shared/search-query.ts';
import { searchProblemRows, searchTotalRows } from '../src/shared/insights.ts';
import type { ProblemRow, TotalRow } from '../src/shared/types.ts';

describe('search query normalization', () => {
  test('trims and caps the value stored in the URL', () => {
    expect(normalizeSearchQuery('  张三  ')).toBe('张三');
    expect(normalizeSearchQuery('   ')).toBe('');
    expect(searchQueryParam('   ')).toBeUndefined();
    expect(searchQueryParam(12)).toBeUndefined();
    const long = `${'张'.repeat(SEARCH_QUERY_MAX + 5)}  `;
    expect(normalizeSearchQuery(long)).toHaveLength(SEARCH_QUERY_MAX);
  });

  test('keeps in-progress spaces in the draft so the next word and IME confirm can be typed', () => {
    expect(draftAfterPublish('张三 ').draft).toBe('张三 ');
    expect(draftAfterPublish('张三 ').stored).toBe('张三');
    expect(draftAfterPublish('  你好').draft).toBe('  你好');
    const long = '队'.repeat(SEARCH_QUERY_MAX + 3);
    expect(draftAfterPublish(long).draft).toBe('队'.repeat(SEARCH_QUERY_MAX));
  });
});

describe('CJK search matching', () => {
  test('matches Chinese team names and space-separated tokens', () => {
    const rows = [
      { name: '张三队', displayId: 12, teamId: 'tz' },
      { name: '李四', displayId: 9, teamId: 'tl' },
    ] as TotalRow[];
    expect(searchTotalRows(rows, '张三')).toHaveLength(1);
    expect(searchTotalRows(rows, '张三 12')).toHaveLength(1);
    expect(searchTotalRows(rows, '张三 李四')).toHaveLength(0);
    expect(searchTotalRows(rows, '  张三  ')).toHaveLength(1);

    const problems = [{ name: '张三队', submitter: '小明', displayId: 12, teamId: 'tz' }] as ProblemRow[];
    expect(searchProblemRows(problems, '小明')).toHaveLength(1);
    expect(searchProblemRows(problems, '张三 小明')).toHaveLength(1);
  });
});
