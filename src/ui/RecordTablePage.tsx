import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Services } from '../app/services';
import type { RecordRowRecord, RecordTableRecord } from '../domain/types';
import { cellView, formatWithUnit, isDateString, monthDay, sortRows, visibleColumns } from '../records/cells';
import { chartColumns, sumOf } from '../records/totals';
import { knownColor } from './ColorPicker';
import { RecordGrid } from './RecordGrid';
import { RecordRowForm } from './RecordRowForm';
import { useLiveRecords } from './useLiveRecords';

/** The same width at which the app switches to its side navigation (styles.css). */
export const WIDE_QUERY = '(min-width: 768px)';

function wideNow(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(WIDE_QUERY).matches;
}

/** True on a screen at least as wide as the app's desktop breakpoint; follows the window as it is resized. */
export function useWideScreen(): boolean {
  const [wide, setWide] = useState(wideNow);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const m = window.matchMedia(WIDE_QUERY);
    const on = () => setWide(m.matches);
    on();
    if (typeof m.addEventListener === 'function') {
      m.addEventListener('change', on);
      return () => m.removeEventListener('change', on);
    }
    // Safari before 14.
    m.addListener?.(on);
    return () => m.removeListener?.(on);
  }, []);
  return wide;
}

export interface RecordTablePageProps {
  services: Services;
  tableId: string;
  /** A row to open (narrow: its form) or mark (wide: in the grid), e.g. a search hit. */
  focusRowId: string | null;
  onBack: () => void;
}

/** One record table: its total on top, then the rows as cards with a 「+」 (narrow) or as a grid (wide). */
export function RecordTablePage({ services, tableId, focusRowId, onBack }: RecordTablePageProps) {
  const { repo, engine } = services;
  const tables = useLiveRecords(repo, engine, 'record_tables');
  const allRows = useLiveRecords(repo, engine, 'record_rows');
  const table = tables.find((t) => t.id === tableId);
  const rows = useMemo(() => allRows.filter((r) => r.table_id === tableId), [allRows, tableId]);
  const wide = useWideScreen();
  // The phone form: 'new', a row id, or closed. A focused row opens once it has been read.
  const [form, setForm] = useState<string | null>(null);
  const [focusDone, setFocusDone] = useState(focusRowId === null);
  if (!focusDone && !wide && rows.some((r) => r.id === focusRowId)) {
    setFocusDone(true);
    setForm(focusRowId);
  }

  return (
    <div className="record-table-page">
      <div className="record-table-head">
        <button type="button" className="link" aria-label="返回记录表列表" onClick={onBack}>
          ‹ 记录表
        </button>
        {table && <h2 className="record-table-title">{table.name}</h2>}
      </div>
      {table && (
        <>
          <Sum table={table} rows={rows} />
          {visibleColumns(table).length === 0 && <p className="muted empty">这张表还没有列</p>}
          {wide ? (
            <RecordGrid table={table} rows={rows} repo={repo} focusRowId={focusRowId} />
          ) : (
            <>
              <Cards table={table} rows={rows} onOpen={setForm} />
              <button type="button" className="record-fab" aria-label="添加一行" onClick={() => setForm('new')}>
                +
              </button>
            </>
          )}
          {!wide && form !== null && (form === 'new' || rows.some((r) => r.id === form)) && (
            <RecordRowForm
              key={form}
              table={table}
              row={form === 'new' ? null : (rows.find((r) => r.id === form) ?? null)}
              repo={repo}
              onClose={() => setForm(null)}
            />
          )}
        </>
      )}
    </div>
  );
}

function Sum({ table, rows }: { table: RecordTableRecord; rows: RecordRowRecord[] }) {
  const total = sumOf(table, rows);
  const col = chartColumns(table).sum;
  if (total === null || !col) return null;
  return (
    <p className="record-sum">
      合计 <strong>{formatWithUnit(col, total)}</strong>
    </p>
  );
}

/** One card per row: the visible non-empty cells joined with 「·」; a coloured value shows as a small tag. */
function Cards({ table, rows, onOpen }: { table: RecordTableRecord; rows: RecordRowRecord[]; onOpen: (id: string) => void }) {
  const columns = visibleColumns(table);
  const sorted = sortRows(table, rows);
  return (
    <>
      {rows.length === 0 && <p className="muted empty">还没有记录</p>}
      <ul className="record-cards" aria-label="记录">
        {sorted.map((row) => {
          const color = knownColor(row.row_color);
          const parts: ReactNode[] = [];
          for (const col of columns) {
            const view = cellView(col, row);
            if (view.text === '') continue;
            const v = row.cells[col.id];
            const text = col.type === 'date' && !view.raw && isDateString(v) ? monthDay(v) : view.text;
            if (parts.length > 0) parts.push(' · ');
            parts.push(
              view.color || view.raw ? (
                <span key={col.id} className={`rec-tag rec-${view.color ?? 'gray'}${view.raw ? ' rec-raw' : ''}`}>
                  {text}
                </span>
              ) : (
                <span key={col.id}>{text}</span>
              ),
            );
          }
          return (
            <li key={row.id}>
              <button type="button" className={`record-card${color ? ` rec-${color}` : ''}`} onClick={() => onOpen(row.id)}>
                {parts}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
