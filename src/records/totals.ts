// Totals and chart data for record tables. Amounts are added as plain numbers and rounded to 8 decimals right after
// the sum (decision 10); the rounded number is what is shown, tested for zero and sign, and used for the shares.
import { RECORD_COLORS } from '../domain/types';
import type { RecordColor, RecordColumn, RecordRowFields, RecordTableFields } from '../domain/types';
import { addDays } from '../domain/time';
import { isDateString, monthDay, roundTotal, visibleColumns } from './cells';

export { roundTotal };

/** The chart settings that still point at a visible column of the right type; a stale one counts as not chosen. */
export function chartColumns(t: RecordTableFields): { sum: RecordColumn | null; group: RecordColumn | null; date: RecordColumn | null } {
  const pick = (id: string | null | undefined, ok: (c: RecordColumn) => boolean): RecordColumn | null => {
    if (!id) return null;
    const c = visibleColumns(t).find((x) => x.id === id);
    return c && ok(c) ? c : null;
  };
  return {
    sum: pick(t.chart.sum_column, (c) => c.type === 'number'),
    group: pick(t.chart.group_column, (c) => c.type === 'code' || c.type === 'status'),
    date: pick(t.chart.date_column, (c) => c.type === 'date'),
  };
}

function amountOf(row: RecordRowFields, col: RecordColumn): number | null {
  const v = row.cells[col.id];
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** The total of the chosen number column (empty and non-number cells do not count); null when none is chosen. */
export function sumOf(t: RecordTableFields, rows: RecordRowFields[]): number | null {
  const { sum } = chartColumns(t);
  if (!sum) return null;
  let total = 0;
  for (const r of rows) {
    const a = amountOf(r, sum);
    if (a !== null) total += a;
  }
  return roundTotal(total);
}

export interface GroupTotal {
  key: string;
  label: string;
  color: RecordColor;
  total: number;
  share: number | null;
}

/** Totals per code or status, biggest first. Zero groups are dropped; share only for positive groups. */
export function groupTotals(t: RecordTableFields, rows: RecordRowFields[]): GroupTotal[] {
  const { sum, group } = chartColumns(t);
  if (!sum || !group) return [];
  const legend = group.legend ?? [];
  const options = group.options ?? [];
  const legendIndex = new Map<string, number>();
  legend.forEach((l, i) => {
    if (!legendIndex.has(l.code)) legendIndex.set(l.code, i);
  });
  const optionById = new Map(options.map((o) => [o.id, o] as const));

  const groups = new Map<string, { label: string; color: RecordColor; total: number }>();
  for (const r of rows) {
    const a = amountOf(r, sum);
    if (a === null) continue;
    const v = r.cells[group.id];
    let key: string;
    let label: string;
    let color: RecordColor;
    if (group.type === 'code' && typeof v === 'string' && v !== '') {
      const i = legendIndex.get(v);
      if (i !== undefined) {
        key = `c:${v}`;
        label = legend[i].label === '' ? v : `${v} ${legend[i].label}`;
        color = RECORD_COLORS[i % RECORD_COLORS.length];
      } else {
        key = `u:${v}`;
        label = `未定义：${v}`;
        color = 'gray';
      }
    } else if (group.type === 'status' && typeof v === 'string' && optionById.has(v)) {
      const o = optionById.get(v)!;
      key = `s:${v}`;
      label = o.label;
      color = o.color;
    } else {
      key = 'none';
      label = '未分类';
      color = 'gray';
    }
    const g = groups.get(key);
    if (g) g.total += a;
    else groups.set(key, { label, color, total: a });
  }

  const list: GroupTotal[] = [];
  let positive = 0;
  for (const [key, g] of groups) {
    const total = roundTotal(g.total);
    if (total === 0) continue;
    if (total > 0) positive += total;
    list.push({ key, label: g.label, color: g.color, total, share: null });
  }
  list.sort((a, b) => b.total - a.total);
  for (const g of list) if (g.total > 0) g.share = g.total / positive;
  return list;
}

/** The Monday (YYYY-MM-DD) of the week that holds `date`. Pure calendar arithmetic. */
function mondayOf(date: string): string {
  const d = new Date(Date.UTC(2000, Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))));
  d.setUTCFullYear(Number(date.slice(0, 4)));
  return addDays(date, -((d.getUTCDay() + 6) % 7));
}

function previousMonth(key: string): string {
  const y = Number(key.slice(0, 4));
  const m = Number(key.slice(5, 7));
  return m === 1 ? `${String(y - 1).padStart(4, '0')}-12` : `${String(y).padStart(4, '0')}-${String(m - 1).padStart(2, '0')}`;
}

/**
 * Totals for `count` periods ending with the one keyed `end` (a Monday for weeks, YYYY-MM for months), oldest first.
 * Periods without records are 0; rows without a valid date are left out.
 */
export function periodTotals(
  t: RecordTableFields,
  rows: RecordRowFields[],
  o: { end: string; count: number },
): { key: string; label: string; total: number }[] {
  const week = t.chart.period === 'week';
  const keys: string[] = [];
  let k = o.end;
  for (let i = 0; i < o.count; i++) {
    keys.push(k);
    k = week ? addDays(k, -7) : previousMonth(k);
  }
  keys.reverse();
  const sums = new Map<string, number>(keys.map((key) => [key, 0]));
  const { sum, date } = chartColumns(t);
  if (sum && date) {
    for (const r of rows) {
      const d = r.cells[date.id];
      if (!isDateString(d)) continue;
      const a = amountOf(r, sum);
      if (a === null) continue;
      const key = week ? mondayOf(d) : d.slice(0, 7);
      const cur = sums.get(key);
      if (cur !== undefined) sums.set(key, cur + a);
    }
  }
  return keys.map((key) => ({
    key,
    label: week ? monthDay(key) : `${Number(key.slice(5, 7))}月`,
    total: roundTotal(sums.get(key) ?? 0),
  }));
}

/** The key of the period that holds `date` (YYYY-MM-DD): its Monday for weeks, YYYY-MM for months. */
export function periodKeyOf(period: 'week' | 'month', date: string): string {
  return period === 'week' ? mondayOf(date) : date.slice(0, 7);
}

/** The key of the period `n` periods before `key` (n ≥ 0). */
export function periodsBefore(period: 'week' | 'month', key: string, n: number): string {
  if (period === 'week') return addDays(key, -7 * n);
  let k = key;
  for (let i = 0; i < n; i++) k = previousMonth(k);
  return k;
}
