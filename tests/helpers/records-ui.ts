import { vi } from 'vitest';
import type { Services } from '../../src/app/services';
import type { QueuedOp, RecordColumn, RecordRowRecord } from '../../src/domain/types';

// Column ids (lowercase UUIDs, as the validators want) and a shopping table that uses every column type.
export const C_DATE = 'aaaaaaaa-0000-4000-8000-000000000001';
export const C_CODE = 'aaaaaaaa-0000-4000-8000-000000000002';
export const C_AMOUNT = 'aaaaaaaa-0000-4000-8000-000000000003';
export const C_STATUS = 'aaaaaaaa-0000-4000-8000-000000000004';
export const C_NOTE = 'aaaaaaaa-0000-4000-8000-000000000005';
export const C_PAID = 'aaaaaaaa-0000-4000-8000-000000000006';
export const S_DONE = 'bbbbbbbb-0000-4000-8000-000000000001';
export const S_WAIT = 'bbbbbbbb-0000-4000-8000-000000000002';

export const COLUMNS: RecordColumn[] = [
  { id: C_DATE, name: '日期', type: 'date', hidden: false },
  { id: C_CODE, name: '类型', type: 'code', hidden: false, legend: [{ code: '1', label: '乐高' }, { code: '2', label: '食物' }] },
  { id: C_AMOUNT, name: '金额', type: 'number', hidden: false, unit: '$', unit_position: 'before' },
  { id: C_STATUS, name: '状态', type: 'status', hidden: false, options: [{ id: S_DONE, label: '已到', color: 'green' }, { id: S_WAIT, label: '等货', color: 'orange' }] },
  { id: C_NOTE, name: '备注', type: 'text', hidden: false },
  { id: C_PAID, name: '已付', type: 'check', hidden: false },
];

export async function makeTable(s: Services, o: { name?: string; columns?: RecordColumn[]; sum?: string | null } = {}) {
  return s.repo.create('record_tables', {
    name: o.name ?? '购物',
    columns: o.columns ?? COLUMNS,
    chart: { sum_column: o.sum ?? null, group_column: null, date_column: null, period: 'month' },
  });
}

const media = { wide: false, listeners: new Set<() => void>() };

/**
 * The page decides between cards and the grid with matchMedia('(min-width: 768px)'); jsdom has none. Calling this
 * again while a page is shown tells its listeners, like a window resized or a phone turned (wrap it in act()).
 */
export function setWide(wide: boolean) {
  media.wide = wide;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      get matches() {
        return media.wide && query === '(min-width: 768px)';
      },
      media: query,
      onchange: null,
      addEventListener: (_: string, fn: () => void) => media.listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => media.listeners.delete(fn),
      addListener: (fn: () => void) => media.listeners.add(fn),
      removeListener: (fn: () => void) => media.listeners.delete(fn),
      dispatchEvent: () => false,
    })),
  });
  for (const fn of [...media.listeners]) fn();
}

export async function queuedOps(s: Services): Promise<QueuedOp[]> {
  return (await s.db.raw.getAll('queue')) as QueuedOp[];
}

export async function rowsOf(s: Services, tableId: string): Promise<RecordRowRecord[]> {
  return (await s.repo.list('record_rows')).filter((r) => r.table_id === tableId);
}

/**
 * `n` rows with only a date (one day apart from 2020-01-01) and a note 「第{i}行」: row i is the (n - i)th newest.
 * Returned in creation order, so rows[i] is 第{i}行.
 */
export async function manyRows(s: Services, tableId: string, n: number): Promise<RecordRowRecord[]> {
  const out: RecordRowRecord[] = [];
  for (let i = 0; i < n; i++) {
    const date = new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10);
    out.push(await s.repo.create('record_rows', { table_id: tableId, cells: { [C_DATE]: date, [C_NOTE]: `第${i}行` } }));
  }
  return out;
}
