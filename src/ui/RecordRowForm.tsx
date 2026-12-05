import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Repo } from '../data/repo';
import { deviceToday } from '../domain/time';
import type { CellValue, RecordColumn, RecordRowRecord, RecordTableRecord } from '../domain/types';
import { cellView, isDateString, visibleColumns } from '../records/cells';
import { ColorPicker, knownColor } from './ColorPicker';
import { useWriteAttempt, WriteError } from './write-error';

// What a cell's input holds while it is edited: the text of the field, or a check column's on/off.
export type Draft = string | boolean;

const MAX_LEGEND = 100;
const MAX_CODE = 10;
export const MAX_TEXT = 2000;

/** The input's starting value for a stored cell. A value that does not fit the column starts as its text. */
export function draftOf(col: RecordColumn, v: CellValue | undefined): Draft {
  if (col.type === 'check') return v === true;
  return v === undefined ? '' : String(v);
}

/** The value to store for an input's content (null: an empty cell), or why it cannot be stored. */
export function valueOf(col: RecordColumn, d: Draft): { value: CellValue | null } | { error: string } {
  if (col.type === 'check') return { value: d === true };
  const s = typeof d === 'string' ? d : '';
  const t = s.trim();
  if (t === '') return { value: null };
  switch (col.type) {
    case 'number': {
      // Plain decimal digits only: Number() would also take 0x10, 0b11, 1e3.
      if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return { error: `「${col.name}」要填数字` };
      const n = Number(t);
      return Number.isFinite(n) ? { value: n } : { error: `「${col.name}」要填数字` };
    }
    case 'date':
      return isDateString(t) ? { value: t } : { error: `「${col.name}」要填日期` };
    case 'code':
    case 'status':
      return { value: t };
    default:
      return { value: s };
  }
}

/** Whether `code` (not in the column's code table) can be added to it. */
export function canAddCode(col: RecordColumn, code: string): boolean {
  const legend = col.legend ?? [];
  return code !== '' && code.length <= MAX_CODE && legend.length < MAX_LEGEND && !legend.some((l) => l.code === code);
}

/** Adds `code` with an empty meaning to the end of the column's code table (the whole `columns` is replaced). */
export function addCode(repo: Pick<Repo, 'update'>, table: RecordTableRecord, colId: string, code: string) {
  const columns = table.columns.map((c) => (c.id === colId ? { ...c, legend: [...(c.legend ?? []), { code, label: '' }] } : c));
  return repo.update('record_tables', table.id, { columns });
}

export interface RecordRowFormProps {
  table: RecordTableRecord;
  /** The row to edit, or null for a new one. */
  row: RecordRowRecord | null;
  repo: Pick<Repo, 'create' | 'update' | 'remove'>;
  /** After a save or a delete, and when the user closes the form. */
  onClose: () => void;
}

/**
 * The phone form for one row: the visible columns in order. Only 保存 writes; for an existing row it sends only the
 * cells the user changed, so a cell another device changed meanwhile keeps that value. A new row's date columns start
 * at the day the form was opened (also when it is saved after midnight).
 */
export function RecordRowForm({ table, row, repo, onClose }: RecordRowFormProps) {
  const [today] = useState(deviceToday);
  // Each cell's starting value, fixed the first time the cell is shown.
  const initial = useRef<Record<string, Draft>>({});
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [painting, setPainting] = useState(false);
  const { error, setError, attempt } = useWriteAttempt();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const idBase = useId();

  const columns = visibleColumns(table);
  const start = (col: RecordColumn): Draft => {
    if (!(col.id in initial.current)) {
      initial.current[col.id] = row ? draftOf(col, row.cells[col.id]) : col.type === 'date' ? today : draftOf(col, undefined);
    }
    return initial.current[col.id];
  };
  const current = (col: RecordColumn): Draft => drafts[col.id] ?? start(col);
  const changed = (col: RecordColumn): boolean => col.id in drafts && drafts[col.id] !== start(col);
  const dirty = columns.some(changed);

  const set = (col: RecordColumn, d: Draft) => setDrafts((prev) => ({ ...prev, [col.id]: d }));

  const requestClose = () => {
    if (inFlight.current) return;
    if (dirty && !window.confirm('放弃改动？')) return;
    onClose();
  };
  const closeRef = useRef(requestClose);
  closeRef.current = requestClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // An Escape the grid's cell editor or row menu already handled (the form stays open on a wide screen) is theirs.
      if (e.key === 'Escape' && !e.defaultPrevented) closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  async function run(fn: () => Promise<unknown>, close: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const ok = await attempt(fn);
    setBusy(false);
    inFlight.current = false;
    if (ok && close) onClose();
  }

  function save(e: FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    const cells: Record<string, CellValue | null> = {};
    for (const col of columns) {
      // A new row takes every filled cell; an edit only the cells the user changed.
      if (row && !changed(col)) continue;
      const r = valueOf(col, current(col));
      if ('error' in r) {
        setError(r.error);
        return;
      }
      // A new row leaves an untouched check box empty rather than storing 否.
      if (row || (r.value !== null && (col.type !== 'check' || changed(col)))) cells[col.id] = r.value;
    }
    if (row) {
      if (Object.keys(cells).length === 0) {
        onClose();
        return;
      }
      void run(() => repo.update('record_rows', row.id, { cells }), true);
    } else {
      void run(() => repo.create('record_rows', { table_id: table.id, cells: cells as Record<string, CellValue> }), true);
    }
  }

  function field(col: RecordColumn, i: number) {
    const id = `${idBase}-${i}`;
    const value = current(col);
    const text = typeof value === 'string' ? value : '';
    // A stored value that does not fit the column (changed elsewhere) is shown grey until the user changes it.
    const view = row && !changed(col) ? cellView(col, row) : null;
    const rawNote = view?.raw && col.type !== 'text' && col.type !== 'number' && col.type !== 'code' && (
      <span className="rec-tag rec-gray rec-raw">{view.text}</span>
    );
    const label = (
      <label className="record-field-label" htmlFor={id} id={`${id}-label`}>
        {col.name}
      </label>
    );
    switch (col.type) {
      case 'check':
        return (
          <div className="record-field record-field-check" key={col.id}>
            {label}
            <input id={id} type="checkbox" checked={value === true} onChange={(e) => set(col, e.target.checked)} />
            {rawNote}
          </div>
        );
      case 'date':
        return (
          <div className="record-field" key={col.id}>
            {label}
            <input id={id} type="date" value={isDateString(text) ? text : ''} onChange={(e) => set(col, e.target.value)} />
            {rawNote}
          </div>
        );
      case 'status':
        return (
          <div className="record-field" key={col.id}>
            <span className="record-field-label" id={`${id}-label`}>
              {col.name}
            </span>
            <div className="record-choices" role="group" aria-labelledby={`${id}-label`}>
              {(col.options ?? []).map((o) => (
                <button
                  key={o.id}
                  type="button"
                  className={`record-choice rec-${knownColor(o.color) ?? 'gray'}`}
                  aria-pressed={text === o.id}
                  onClick={() => set(col, text === o.id ? '' : o.id)}
                >
                  {o.label}
                </button>
              ))}
            </div>
            {rawNote}
          </div>
        );
      case 'code': {
        const code = text.trim();
        const legend = col.legend ?? [];
        const missing = code !== '' && !view?.raw && !legend.some((l) => l.code === code);
        return (
          <div className="record-field" key={col.id}>
            {label}
            <input id={id} type="text" maxLength={MAX_TEXT} value={text} onChange={(e) => set(col, e.target.value)} />
            {legend.length > 0 && (
              <div className="record-choices" role="group" aria-label={`${col.name}的代号`}>
                {legend.map((l) => (
                  <button key={l.code} type="button" className="record-choice" aria-pressed={code === l.code} onClick={() => set(col, l.code)}>
                    {l.label === '' ? l.code : `${l.code} ${l.label}`}
                  </button>
                ))}
              </div>
            )}
            {missing && (
              <p className="record-missing">
                <span className="rec-tag rec-gray">{code}</span> 不在代号表里
                {canAddCode(col, code) && (
                  <button type="button" className="link" onClick={() => void attempt(() => addCode(repo, table, col.id, code))}>
                    添加到代号表
                  </button>
                )}
              </p>
            )}
          </div>
        );
      }
      default:
        return (
          <div className="record-field" key={col.id}>
            {label}
            <input
              id={id}
              type="text"
              inputMode={col.type === 'number' ? 'decimal' : undefined}
              maxLength={MAX_TEXT}
              className={view?.raw ? 'rec-raw' : undefined}
              value={text}
              onChange={(e) => set(col, e.target.value)}
            />
          </div>
        );
    }
  }

  return (
    <div className="modal-backdrop">
      <form className="event-editor record-form" role="dialog" aria-modal="true" aria-label={row ? '编辑这一行' : '新的一行'} onSubmit={save}>
        {columns.length === 0 && <p className="muted">这张表还没有列</p>}
        {columns.map(field)}
        <WriteError error={error} />
        {row && painting && (
          <ColorPicker
            label="给这一行涂色"
            value={knownColor(row.row_color)}
            onPick={(c) => {
              setPainting(false);
              void attempt(() => repo.update('record_rows', row.id, { row_color: c }));
            }}
          />
        )}
        <div className="editor-actions">
          <button type="submit" className="primary" disabled={busy}>
            保存
          </button>
          <button type="button" onClick={requestClose} disabled={busy}>
            取消
          </button>
          {row && (
            <>
              <button type="button" disabled={busy} aria-expanded={painting} onClick={() => setPainting((p) => !p)}>
                涂色
              </button>
              <button type="button" className="danger" disabled={busy} onClick={() => void run(() => repo.remove('record_rows', row.id), true)}>
                删除
              </button>
            </>
          )}
        </div>
      </form>
    </div>
  );
}
