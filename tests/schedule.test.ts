import { describe, expect, test } from 'bun:test';
import { OPERATOR_BATCHES, operatorBatchScheduleLabel } from '../src/shared/schedule.ts';

describe('operator problem batches', () => {
  test('first batch ends 2026-12-28 and second batch is 2027-01-05 through 2027-03-04', () => {
    expect(OPERATOR_BATCHES).toEqual([
      { id: 'first', label: '第一批', end: '2026-12-28' },
      { id: 'second', label: '第二批', start: '2027-01-05', end: '2027-03-04' },
    ]);
    expect(operatorBatchScheduleLabel()).toBe('算子题：第一批截至 2026-12-28 · 第二批 2027-01-05 至 2027-03-04');
  });

  test('README states the same batch dates', async () => {
    const readme = await Bun.file(new URL('../README.md', import.meta.url)).text();
    expect(readme).toContain('第一批截至 2026-12-28');
    expect(readme).toContain('第二批为 2027-01-05 至 2027-03-04');
  });
});