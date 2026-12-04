import { describe, expect, it } from 'vitest';
import type { RecordColumn, RecordRowFields, RecordTableFields } from '../../src/domain/types';
import { chartColumns, groupTotals, periodTotals, roundTotal, sumOf } from '../../src/records/totals';

const col = (o: Partial<RecordColumn> & Pick<RecordColumn, 'id' | 'type'>): RecordColumn => ({ name: o.id, hidden: false, ...o });
const NUM = col({ id: 'n', type: 'number' });
const DATE = col({ id: 'd', type: 'date' });
const legend = (n: number) => Array.from({ length: n }, (_, i) => ({ code: String(i + 1), label: `L${i + 1}` }));
const CODE = col({ id: 'c', type: 'code', legend: [{ code: '1', label: '乐高' }, { code: '2', label: '食物' }] });
const table = (columns: RecordColumn[], chart: Partial<RecordTableFields['chart']> = {}): RecordTableFields => ({
  name: 't',
  columns,
  chart: { sum_column: 'n', group_column: 'c', date_column: 'd', period: 'month', ...chart },
});
const row = (cells: RecordRowFields['cells']): RecordRowFields => ({ table_id: 't', cells, cell_colors: {}, row_color: null });

describe('sumOf', () => {
  it('is null without a sum column, ignores empty and non-number cells, and rounds', () => {
    expect(sumOf(table([NUM], { sum_column: null }), [row({ n: 1 })])).toBeNull();
    expect(sumOf(table([NUM]), [row({ n: 0.1 }), row({ n: 0.2 }), row({}), row({ n: 'x' })])).toBe(0.3);
    expect(roundTotal(0.1 + 0.2 - 0.3)).toBe(0);
  });
});

describe('groupTotals', () => {
  const t = table([NUM, CODE]);
  it('a group of 0.00000001 is drawn and its amount shows 0.00000001, not 0; a group of 0.000000001 rounds to 0 and is dropped', () => {
    const g = groupTotals(t, [row({ c: '1', n: 0.00000001 }), row({ c: '2', n: 0.000000001 })]);
    expect(g.map((x) => x.key)).toEqual(['c:1']);
    expect(g[0].total).toBe(0.00000001);
    expect(String(g[0].total)).toBe('1e-8'); // display goes through formatNumber
    expect(g[0].share).toBe(1);
  });
  it('0.1 + 0.2 − 0.3 in one group is 0 and is dropped; a refund in a positive group only makes it smaller', () => {
    expect(groupTotals(t, [row({ c: '1', n: 0.1 }), row({ c: '1', n: 0.2 }), row({ c: '1', n: -0.3 })])).toEqual([]);
    const g = groupTotals(t, [row({ c: '1', n: 100 }), row({ c: '1', n: -30 })]);
    expect(g).toHaveLength(1);
    expect(g[0].total).toBe(70);
  });
  it('biggest first, shares over positive groups only, negatives listed without share, zero groups dropped', () => {
    const g = groupTotals(t, [
      row({ c: '2', n: 450 }), row({ c: '1', n: 300 }), row({ c: '9', n: -30 }), row({ c: '3', n: 0 }), row({ c: '1' }),
    ]);
    expect(g.map((x) => [x.label, x.total, x.share])).toEqual([
      ['2 食物', 450, 0.6],
      ['1 乐高', 300, 0.4],
      ['未定义：9', -30, null],
    ]);
  });
  it('未定义：9 and 未分类 are grey; colours cycle after 8 codes', () => {
    const t10 = table([NUM, col({ id: 'c', type: 'code', legend: legend(10) })]);
    const rows = [...legend(10).map((l, i) => row({ c: l.code, n: 100 - i })), row({ c: '99', n: 1 }), row({ n: 2 })];
    const g = groupTotals(t10, rows);
    const byLabel = new Map(g.map((x) => [x.label, x.color]));
    expect(byLabel.get('未定义：99')).toBe('gray');
    expect(byLabel.get('未分类')).toBe('gray');
    expect(byLabel.get('1 L1')).toBe('green');
    expect(byLabel.get('8 L8')).toBe('teal');
    expect(byLabel.get('9 L9')).toBe('green');
    expect(byLabel.get('10 L10')).toBe('red');
  });
  it('status columns group by option; unknown ids go to 未分类', () => {
    const S = col({ id: 'c', type: 'status', options: [{ id: 'a', label: '甲', color: 'blue' }] });
    const g = groupTotals(table([NUM, S]), [row({ c: 'a', n: 5 }), row({ c: 'zzz', n: 3 })]);
    expect(g.map((x) => [x.label, x.color])).toEqual([['甲', 'blue'], ['未分类', 'gray']]);
  });
  it('returns [] when nothing is chosen', () => {
    expect(groupTotals(table([NUM, CODE], { group_column: null }), [row({ n: 1 })])).toEqual([]);
  });
});

describe('periodTotals', () => {
  it('weeks start on Monday, months by YYYY-MM, empty periods are 0, rows without a date are left out', () => {
    const rows = [
      row({ d: '2026-03-01', n: 1 }), // Sunday: week of 02-23
      row({ d: '2026-03-02', n: 2 }), // Monday
      row({ d: '2026-03-08', n: 4 }), // Sunday, same week
      row({ d: '2026-03-09', n: 8 }),
      row({ n: 100 }),
    ];
    const w = periodTotals(table([NUM, DATE], { period: 'week' }), rows, { end: '2026-03-09', count: 3 });
    expect(w.map((x) => [x.key, x.total])).toEqual([['2026-02-23', 1], ['2026-03-02', 6], ['2026-03-09', 8]]);
    expect(w[1].label).toBe('3月2日');
    const m = periodTotals(table([NUM, DATE]), [...rows, row({ d: '2025-12-31', n: 5 })], { end: '2026-03', count: 4 });
    expect(m.map((x) => [x.key, x.total])).toEqual([['2025-12', 5], ['2026-01', 0], ['2026-02', 0], ['2026-03', 15]]);
  });
});

describe('chartColumns', () => {
  it('a chart setting that points at a hidden or wrong-type column counts as unset', () => {
    const t = table([{ ...NUM, hidden: true }, col({ id: 'c', type: 'text' }), col({ id: 'd', type: 'number' })]);
    expect(chartColumns(t)).toEqual({ sum: null, group: null, date: null });
    expect(chartColumns(table([NUM, CODE, DATE]))).toEqual({ sum: NUM, group: CODE, date: DATE });
  });
});

describe('performance', () => {
  it('5000 rows: sum, group and period totals together in under 50 ms', () => {
    const t = table([NUM, CODE, DATE], { period: 'week' });
    const rows = Array.from({ length: 5000 }, (_, i) =>
      row({ n: (i % 97) + 0.1, c: String((i % 3) + 1), d: `2026-0${(i % 9) + 1}-${String((i % 28) + 1).padStart(2, '0')}` }),
    );
    const run = (): number => {
      const s = performance.now();
      sumOf(t, rows);
      groupTotals(t, rows);
      periodTotals(t, rows, { end: '2026-09-28', count: 12 });
      return performance.now() - s;
    };
    run();
    const best = Math.min(run(), run(), run());
    expect(best).toBeLessThan(50);
  });
});

describe('edge cases', () => {
  it('a week across a year end and months across a year', () => {
    const rows = [row({ d: '2025-12-29', n: 1 }), row({ d: '2026-01-04', n: 2 }), row({ d: '2026-01-05', n: 4 }), row({ d: '2025-12-31', n: 8 })];
    const w = periodTotals(table([NUM, DATE], { period: 'week' }), rows, { end: '2026-01-05', count: 2 });
    expect(w.map((x) => [x.key, x.total])).toEqual([['2025-12-29', 11], ['2026-01-05', 4]]);
    const m = periodTotals(table([NUM, DATE]), rows, { end: '2026-02', count: 3 });
    expect(m.map((x) => [x.key, x.total, x.label])).toEqual([['2025-12', 9, '12月'], ['2026-01', 6, '1月'], ['2026-02', 0, '2月']]);
  });
  it('duplicate legend codes group under the first entry', () => {
    const dup = col({ id: 'c', type: 'code', legend: [{ code: '1', label: '甲' }, { code: '1', label: '乙' }, { code: '2', label: '丙' }] });
    const g = groupTotals(table([NUM, dup]), [row({ c: '1', n: 5 }), row({ c: '2', n: 3 })]);
    expect(g.map((x) => [x.label, x.color])).toEqual([['1 甲', 'green'], ['2 丙', 'blue']]);
  });
  it('a wrong-type value in a group column goes to 未分类', () => {
    const g = groupTotals(table([NUM, CODE]), [row({ c: 7, n: 2 }), row({ c: true, n: 3 })]);
    expect(g.map((x) => [x.label, x.total])).toEqual([['未分类', 5]]);
  });
  it('a cell of 1e-9 adds nothing visible; huge totals keep finite shares', () => {
    expect(groupTotals(table([NUM, CODE]), [row({ c: '1', n: 1e-9 })])).toEqual([]);
    const g = groupTotals(table([NUM, CODE]), [row({ c: '1', n: 1e301 }), row({ c: '2', n: 1e301 })]);
    expect(g.map((x) => x.share)).toEqual([0.5, 0.5]);
  });
});
