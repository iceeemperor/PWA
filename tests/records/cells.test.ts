import { describe, expect, it } from 'vitest';
import type { RecordColumn, RecordRowRecord, RecordTableFields } from '../../src/domain/types';
import { cellView, formatNumber, latestRecordDate, roundTotal, rowParts, rowSummary, sortRows, visibleColumns } from '../../src/records/cells';

const col = (o: Partial<RecordColumn> & Pick<RecordColumn, 'id' | 'type'>): RecordColumn => ({ name: o.id, hidden: false, ...o });
const DATE = col({ id: 'd', type: 'date' });
const CODE = col({ id: 'c', type: 'code', legend: [{ code: '1', label: '乐高' }, { code: '2', label: '食物' }] });
const NUM = col({ id: 'n', type: 'number', unit: '$', unit_position: 'before' });
const STATUS = col({ id: 's', type: 'status', options: [{ id: 'o1', label: '完成', color: 'green' }] });
const CHECK = col({ id: 'k', type: 'check' });
const table = (columns: RecordColumn[]): RecordTableFields => ({
  name: 't',
  columns,
  chart: { sum_column: null, group_column: null, date_column: null, period: 'month' },
});
const row = (cells: RecordRowRecord['cells'], extra: Partial<RecordRowRecord> = {}): RecordRowRecord => ({
  id: 'r', user_id: 'u', created_at: '2026-03-01T00:00:00Z', updated_at: '', rev: 1, deleted_at: null, purged_at: null,
  table_id: 't', cells, cell_colors: {}, row_color: null, ...extra,
});

describe('cellView', () => {
  it('a code cell shows "2 食物"; an unknown code shows the code grey with missingCode', () => {
    expect(cellView(CODE, row({ c: '2' }))).toEqual({ text: '2 食物', color: null, raw: false });
    expect(cellView(CODE, row({ c: '9' }))).toEqual({ text: '9', color: 'gray', raw: false, missingCode: '9' });
  });
  it('a value that does not fit the column type shows raw and grey, and is kept', () => {
    const r = row({ n: '12元' });
    expect(cellView(NUM, r)).toEqual({ text: '12元', color: 'gray', raw: true });
    expect(r.cells.n).toBe('12元');
    expect(cellView(CHECK, row({ k: 'yes' })).raw).toBe(true);
    expect(cellView(DATE, row({ d: '2026-02-30' })).raw).toBe(true);
    expect(cellView(CODE, row({ c: 5 })).raw).toBe(true);
  });
  it('a manual cell colour wins over the status colour', () => {
    expect(cellView(STATUS, row({ s: 'o1' }))).toEqual({ text: '完成', color: 'green', raw: false });
    expect(cellView(STATUS, row({ s: 'o1' }, { cell_colors: { s: 'red' } })).color).toBe('red');
  });
  it('an unknown status id shows 未知状态 raw', () => {
    expect(cellView(STATUS, row({ s: 'gone' }))).toEqual({ text: '未知状态', color: 'gray', raw: true });
  });
  it('numbers show with their unit before or after, and 0.1 + 0.2 shows as 0.3', () => {
    expect(cellView(NUM, row({ n: 0.1 + 0.2 })).text).toBe('$0.3');
    expect(cellView({ ...NUM, unit: '元', unit_position: 'after' }, row({ n: 12 })).text).toBe('12元');
    expect(cellView({ ...NUM, unit: undefined }, row({ n: 0.00000001 })).text).toBe('0.00000001');
    expect(cellView(NUM, row({ n: 1e21 })).raw).toBe(false);
  });
  it('check shows 是/否 and empty cells are empty', () => {
    expect(cellView(CHECK, row({ k: false })).text).toBe('否');
    expect(cellView(CHECK, row({ k: true })).text).toBe('是');
    expect(cellView(NUM, row({}))).toEqual({ text: '', color: null, raw: false });
  });
});

describe('rowSummary', () => {
  it('rowSummary joins the visible non-empty cells with " · "', () => {
    const t = table([DATE, CODE, NUM, col({ id: 'x', type: 'text', hidden: true }), STATUS]);
    expect(rowSummary(t, row({ d: '2026-03-05', c: '1', n: 300, x: 'hidden' }))).toBe('3月5日 · 1 乐高 · $300');
  });
  it('rowParts gives each shown cell with its column, view and text', () => {
    const t = table([DATE, CODE, NUM, STATUS]);
    const parts = rowParts(t, row({ d: '2026-03-05', n: '12元', s: 'o1' }));
    expect(parts.map((p) => [p.col.id, p.text, p.view.raw, p.view.color])).toEqual([
      ['d', '3月5日', false, null],
      ['n', '12元', true, 'gray'],
      ['s', '完成', false, 'green'],
    ]);
  });
});

describe('sortRows', () => {
  const t = table([DATE]);
  it('rows sort by the first visible date column, newest first, then by created_at; without a date column by created_at', () => {
    const a = row({ d: '2026-03-05' }, { id: 'a', created_at: '2026-01-01T00:00:00Z' });
    const b = row({ d: '2026-03-05' }, { id: 'b', created_at: '2026-01-02T00:00:00Z' });
    const c = row({ d: '2026-04-01' }, { id: 'c', created_at: '2026-01-01T00:00:00Z' });
    const e = row({}, { id: 'e', created_at: '2026-05-01T00:00:00Z' });
    const input = [a, e, b, c];
    expect(sortRows(t, input).map((r) => r.id)).toEqual(['c', 'b', 'a', 'e']);
    expect(input.map((r) => r.id)).toEqual(['a', 'e', 'b', 'c']);
    const noDate = table([CODE, { ...DATE, hidden: true }]);
    expect(sortRows(noDate, input).map((r) => r.id)).toEqual(['e', 'b', 'c', 'a']) // a and c tie on created_at: id descending;
  });
});

describe('latestRecordDate', () => {
  const t = table([DATE]);
  it('uses the latest date of the sort date column', () => {
    expect(latestRecordDate(t, [row({ d: '2026-03-05' }), row({ d: '2026-03-09' }), row({})])).toBe('2026-03-09');
  });
  it('falls back to the newest created_at as a local date', () => {
    const rows = [row({}, { created_at: '2026-03-01T00:00:00Z' }), row({}, { created_at: '2026-03-04T20:00:00Z' })];
    expect(latestRecordDate(t, rows, 'Asia/Shanghai')).toBe('2026-03-05');
    expect(latestRecordDate(table([CODE]), rows, 'UTC')).toBe('2026-03-04');
  });
  it('is null without rows', () => {
    expect(latestRecordDate(t, [])).toBeNull();
  });
});

describe('visibleColumns', () => {
  it('skips hidden columns', () => {
    expect(visibleColumns(table([DATE, { ...CODE, hidden: true }])).map((c) => c.id)).toEqual(['d']);
  });
});

describe('edge cases', () => {
  it('roundTotal leaves huge and large values alone', () => {
    expect(roundTotal(1e301)).toBe(1e301);
    expect(roundTotal(-1e308)).toBe(-1e308);
    expect(roundTotal(1e15 + 0.1)).toBe(1e15 + 0.1);
    expect(roundTotal(0.1 + 0.2)).toBe(0.3);
    expect(formatNumber(1e301)).not.toContain('NaN');
  });
  it('an unknown manual colour counts as none', () => {
    const bad = { cell_colors: { s: 'pink', c: 'pink' } } as unknown as Partial<RecordRowRecord>;
    expect(cellView(STATUS, row({ s: 'o1' }, bad)).color).toBe('green');
    expect(cellView(CODE, row({ c: '1' }, bad)).color).toBeNull();
    expect(cellView(NUM, row({ n: 'x' }, { cell_colors: { n: 'pink' } as never })).color).toBe('gray');
  });
  it('duplicate legend codes: the first one wins', () => {
    const dup = col({ id: 'c', type: 'code', legend: [{ code: '1', label: '甲' }, { code: '1', label: '乙' }] });
    expect(cellView(dup, row({ c: '1' })).text).toBe('1 甲');
  });
  it('a tiny value shows as 0 without a minus sign', () => {
    expect(cellView(col({ id: 'n', type: 'number' }), row({ n: -1e-9 })).text).toBe('0');
  });
});
