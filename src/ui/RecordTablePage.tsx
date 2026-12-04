import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Services } from '../app/services';
import type { RecordRowRecord, RecordTableRecord } from '../domain/types';
import { deviceToday } from '../domain/time';
import { formatAmount, rowParts, sortRows, visibleColumns } from '../records/cells';
import { chartColumns, groupTotals, periodKeyOf, periodsBefore, periodTotals, sumOf } from '../records/totals';
import { BarChart } from './BarChart';
import { knownColor } from './ColorPicker';
import { DonutChart } from './DonutChart';
import { RecordGrid } from './RecordGrid';
import { RecordRowForm } from './RecordRowForm';
import { RecordTableSettings } from './RecordTableSettings';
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
  /** Open the settings straight away (a table just created has no columns yet). */
  startInSettings?: boolean;
  onBack: () => void;
}

/**
 * One record table: its total and charts on top, then the rows as cards with a 「+」 (narrow) or as a grid (wide).
 * 「⋯」 next to the name opens the settings.
 */
export function RecordTablePage({ services, tableId, focusRowId, startInSettings = false, onBack }: RecordTablePageProps) {
  const { repo, engine } = services;
  const tables = useLiveRecords(repo, engine, 'record_tables');
  const allRows = useLiveRecords(repo, engine, 'record_rows');
  const table = tables.find((t) => t.id === tableId);
  const rows = useMemo(() => allRows.filter((r) => r.table_id === tableId), [allRows, tableId]);
  const wide = useWideScreen();
  // The phone form: 'new', a row id, or closed. A focused row opens once it has been read.
  const [form, setForm] = useState<string | null>(null);
  const [focusDone, setFocusDone] = useState(focusRowId === null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [settings, setSettings] = useState(startInSettings);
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
        {table && (
          <>
            <h2 className="record-table-title">{table.name}</h2>
            <button type="button" className="record-table-more" aria-label="表的操作" aria-expanded={menuOpen} onClick={() => setMenuOpen((o) => !o)}>
              ⋯
            </button>
          </>
        )}
      </div>
      {table && menuOpen && (
        <div className="record-table-menu">
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              setSettings(true);
            }}
          >
            设置
          </button>
        </div>
      )}
      {table && (
        <>
          <Sum table={table} rows={rows} />
          <Charts table={table} rows={rows} />
          {visibleColumns(table).length === 0 && (
            <p className="muted empty">
              这张表还没有列{' '}
              <button type="button" className="link" onClick={() => setSettings(true)}>
                设置
              </button>
            </p>
          )}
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
          {/* Once open, the form stays when the screen gets wide (a phone turned), so nothing typed is lost. */}
          {form !== null && (form === 'new' || rows.some((r) => r.id === form)) && (
            <RecordRowForm
              key={form}
              table={table}
              row={form === 'new' ? null : (rows.find((r) => r.id === form) ?? null)}
              repo={repo}
              onClose={() => setForm(null)}
            />
          )}
          {settings && <RecordTableSettings table={table} repo={repo} onClose={() => setSettings(false)} onDeleted={onBack} />}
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
      合计 <strong>{formatAmount(col, total)}</strong>
    </p>
  );
}

/** The donut (with a group column) and the bars (with a date column), under the sum; a stale setting draws nothing. */
function Charts({ table, rows }: { table: RecordTableRecord; rows: RecordRowRecord[] }) {
  const { sum, group, date } = chartColumns(table);
  const groups = useMemo(() => (sum && group ? groupTotals(table, rows) : null), [sum, group, table, rows]);
  if (!sum || (!group && !date)) return null;
  const format = (x: number) => formatAmount(sum, x);
  return (
    <div className="record-charts">
      {groups && <DonutChart groups={groups} format={format} />}
      {date && <Bars key={table.chart.period} table={table} rows={rows} format={format} />}
    </div>
  );
}

/** 12 periods ending with the one that holds today, paged back (and forward again) 12 at a time. */
function Bars({ table, rows, format }: { table: RecordTableRecord; rows: RecordRowRecord[]; format: (x: number) => string }) {
  const [back, setBack] = useState(0);
  const period = table.chart.period;
  const end = periodsBefore(period, periodKeyOf(period, deviceToday()), back * 12);
  const periods = useMemo(() => periodTotals(table, rows, { end, count: 12 }), [table, rows, end]);
  return (
    <BarChart
      periods={periods}
      format={format}
      period={period}
      atLatest={back === 0}
      onOlder={() => setBack((b) => b + 1)}
      onNewer={() => setBack((b) => Math.max(0, b - 1))}
    />
  );
}

/** One card per row: the visible non-empty cells joined with 「·」; a coloured value shows as a small tag. */
function Cards({ table, rows, onOpen }: { table: RecordTableRecord; rows: RecordRowRecord[]; onOpen: (id: string) => void }) {
  const sorted = sortRows(table, rows);
  return (
    <>
      {rows.length === 0 && <p className="muted empty">还没有记录</p>}
      <ul className="record-cards" aria-label="记录">
        {sorted.map((row) => {
          const color = knownColor(row.row_color);
          const parts: ReactNode[] = [];
          for (const { col, view, text } of rowParts(table, row)) {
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
