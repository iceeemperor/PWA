// Pure display logic for record tables: how a cell shows, the one-line row summary, row order and the "latest record"
// date. A cell whose value does not fit its column (the column was changed on another device) shows its raw text in
// grey; nothing here throws or drops a value.
import { RECORD_COLORS } from '../domain/types';
import type { RecordColor, RecordColumn, RecordRowFields, RecordRowRecord, RecordTableFields } from '../domain/types';
import { deviceTimeZone, isTimeZone, localDateOf } from '../domain/time';

/** The visible columns, in stored order. */
export function visibleColumns(t: RecordTableFields): RecordColumn[] {
  return t.columns.filter((c) => !c.hidden);
}

const MAX_ROUNDABLE = Number.MAX_SAFE_INTEGER / 1e8;

/** Round a total to 8 decimals (decision 10). Used for display, the zero check, the sign and the shares alike. */
export function roundTotal(x: number): number {
  // Above 2^53 / 1e8 a double cannot carry 8 fraction digits (and x * 1e8 may overflow): leave it as it is.
  if (!Number.isFinite(x) || Math.abs(x) >= MAX_ROUNDABLE) return x;
  const r = Math.round(x * 1e8) / 1e8;
  return r === 0 ? 0 : r; // no -0
}

const NUMBER_FORMAT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 8, useGrouping: false });

/** A number as text: at most 8 fraction digits, trailing zeros trimmed, no 0.30000000000000004 tails. */
export function formatNumber(x: number): string {
  return NUMBER_FORMAT.format(roundTotal(x));
}

/** A number with its column's unit before or after. */
export function formatWithUnit(col: RecordColumn, x: number): string {
  const n = formatNumber(x);
  const unit = col.unit ?? '';
  if (unit === '') return n;
  return col.unit_position === 'before' ? `${unit}${n}` : `${n}${unit}`;
}

/** Like formatWithUnit, with a minus sign in front of the unit: −$30. */
export function formatAmount(col: RecordColumn, x: number): string {
  const r = roundTotal(x);
  return r < 0 ? `−${formatWithUnit(col, -r)}` : formatWithUnit(col, r);
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Is this a real calendar date written as YYYY-MM-DD? */
export function isDateString(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = DATE_RE.exec(v);
  if (!m) return false;
  const d = new Date(Date.UTC(2000, Number(m[2]) - 1, Number(m[3])));
  d.setUTCFullYear(Number(m[1]));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

/** 2026-03-05 -> 3月5日 */
export function monthDay(date: string): string {
  return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
}

export interface CellView {
  text: string;
  color: RecordColor | null;
  /** The value's type does not fit the column (or the status is unknown): the raw text, grey. */
  raw: boolean;
  /** A code that is not in the column's code table: the UI offers 添加到代号表. */
  missingCode?: string;
}

export function cellView(col: RecordColumn, row: RecordRowFields): CellView {
  const v = row.cells[col.id];
  const stored = row.cell_colors[col.id];
  // A colour name written by another device that this app does not know counts as no manual colour.
  const manual = RECORD_COLORS.includes(stored) ? stored : null;
  if (v === undefined || v === '') return { text: '', color: manual, raw: false };
  const raw = (): CellView => ({ text: String(v), color: manual ?? 'gray', raw: true });
  switch (col.type) {
    case 'text':
      return typeof v === 'string' ? { text: v, color: manual, raw: false } : raw();
    case 'number':
      return typeof v === 'number' && Number.isFinite(v) ? { text: formatWithUnit(col, v), color: manual, raw: false } : raw();
    case 'date':
      return isDateString(v) ? { text: v, color: manual, raw: false } : raw();
    case 'check':
      return typeof v === 'boolean' ? { text: v ? '是' : '否', color: manual, raw: false } : raw();
    case 'code': {
      if (typeof v !== 'string') return raw();
      const entry = col.legend?.find((l) => l.code === v);
      if (entry) return { text: entry.label === '' ? v : `${v} ${entry.label}`, color: manual, raw: false };
      return { text: v, color: manual ?? 'gray', raw: false, missingCode: v };
    }
    case 'status': {
      const opt = typeof v === 'string' ? col.options?.find((o) => o.id === v) : undefined;
      if (opt) return { text: opt.label, color: manual ?? opt.color, raw: false };
      return { text: '未知状态', color: manual ?? 'gray', raw: true };
    }
    default:
      return raw();
  }
}

export interface RowPart {
  col: RecordColumn;
  view: CellView;
  /** The text to show: the view's text, with a date as 3月5日. */
  text: string;
}

/** The visible non-empty cells of a row, in column order: what a card and the row summary show. */
export function rowParts(t: RecordTableFields, row: RecordRowFields): RowPart[] {
  const parts: RowPart[] = [];
  for (const col of visibleColumns(t)) {
    const view = cellView(col, row);
    if (view.text === '') continue;
    const v = row.cells[col.id];
    parts.push({ col, view, text: col.type === 'date' && !view.raw && typeof v === 'string' ? monthDay(v) : view.text });
  }
  return parts;
}

/** The visible non-empty cells joined with " · "; a date shows as 3月5日. */
export function rowSummary(t: RecordTableFields, row: RecordRowFields): string {
  return rowParts(t, row)
    .map((p) => p.text)
    .join(' · ');
}

/** The sort date column: the first visible date column. */
export function sortDateColumn(t: RecordTableFields): RecordColumn | null {
  return visibleColumns(t).find((c) => c.type === 'date') ?? null;
}

function instant(iso: string): number {
  const n = Date.parse(iso);
  return Number.isNaN(n) ? 0 : n;
}

/** Newest first by the first visible date column, then by created_at; rows without a date come after dated ones. */
export function sortRows<R extends RecordRowRecord>(t: RecordTableFields, rows: R[]): R[] {
  const col = sortDateColumn(t);
  const keyed = rows.map((r) => {
    const d = col ? r.cells[col.id] : undefined;
    return { r, d: isDateString(d) ? d : '', c: instant(r.created_at) };
  });
  keyed.sort((a, b) => {
    if (a.d !== b.d) return a.d < b.d ? 1 : -1;
    if (a.c !== b.c) return b.c - a.c;
    return a.r.id < b.r.id ? 1 : a.r.id > b.r.id ? -1 : 0;
  });
  return keyed.map((k) => k.r);
}

/**
 * The date shown as 最近记录 (decision 7): the latest date in the sort date column; with no date column or no dates in
 * it, the newest row's created_at as a date in `tz` (default: the device's zone). null without rows. The caller passes
 * only the rows that count (not deleted).
 */
export function latestRecordDate(t: RecordTableFields, rows: RecordRowRecord[], tz?: string): string | null {
  if (rows.length === 0) return null;
  const col = sortDateColumn(t);
  if (col) {
    let best: string | null = null;
    for (const r of rows) {
      const d = r.cells[col.id];
      if (isDateString(d) && (best === null || d > best)) best = d;
    }
    if (best !== null) return best;
  }
  let newest = -Infinity;
  for (const r of rows) newest = Math.max(newest, instant(r.created_at));
  const zone = tz !== undefined && isTimeZone(tz) ? tz : isTimeZone(deviceTimeZone()) ? deviceTimeZone() : 'UTC';
  return localDateOf(new Date(Number.isFinite(newest) ? newest : 0), zone);
}

