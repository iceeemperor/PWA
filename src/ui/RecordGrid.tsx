import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import type { Repo } from '../data/repo';
import { deviceToday } from '../domain/time';
import type { CellValue, RecordColumn, RecordRowRecord, RecordTableRecord } from '../domain/types';
import { cellView, sortRows, visibleColumns } from '../records/cells';
import { ColorPicker, knownColor } from './ColorPicker';
import { addCode, canAddCode, draftOf, MAX_TEXT, valueOf } from './RecordRowForm';
import { useWriteAttempt, WriteError } from './write-error';

export interface RecordGridProps {
  table: RecordTableRecord;
  /** The table's live rows, in any order. */
  rows: RecordRowRecord[];
  repo: Pick<Repo, 'create' | 'update' | 'remove'>;
  /** A row to mark and scroll to (a search hit). */
  focusRowId: string | null;
}

interface Editing {
  rowId: string;
  colId: string;
  draft: string;
}

interface Menu {
  rowId: string;
  /** The cell that was right-clicked; null from ⋯. */
  colId: string | null;
  paint: 'cell' | 'row' | null;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The wide-screen table. A cell edits in place and saves just that cell on Enter or when the field is left; Escape
 * cancels. 「+ 新的一行」 adds a row (date columns set to today) that stays on top while the page is open.
 */
export function RecordGrid({ table, rows, repo, focusRowId }: RecordGridProps) {
  const columns = visibleColumns(table);
  const { error, setError, attempt } = useWriteAttempt();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  // Rows added here, newest first: shown above the sorted rest.
  const [added, setAdded] = useState<string[]>([]);
  const saving = useRef(false);
  // The cell being edited as of now: a blur that comes after Enter or Escape closed the cell must not save again.
  const editingRef = useRef<Editing | null>(editing);
  editingRef.current = editing;
  const scrollTo = useRef(focusRowId);

  const byId = new Map(rows.map((r) => [r.id, r]));
  const top = added.map((id) => byId.get(id)).filter((r): r is RecordRowRecord => r !== undefined);
  const ordered = [...top, ...sortRows(table, rows.filter((r) => !added.includes(r.id)))];

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') setMenu(null);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [menu]);

  async function addRow() {
    const today = deviceToday();
    const cells: Record<string, CellValue> = {};
    for (const c of columns) if (c.type === 'date') cells[c.id] = today;
    let id: string | null = null;
    const ok = await attempt(async () => {
      id = (await repo.create('record_rows', { table_id: table.id, cells })).id;
    });
    if (ok && id) setAdded((prev) => [id!, ...prev]);
  }

  /** Writes one cell when its value changed. Resolves to whether the cell may close. */
  async function saveCell(row: RecordRowRecord, col: RecordColumn, value: CellValue | null): Promise<boolean> {
    if (same(row.cells[col.id], value)) {
      setError(null);
      return true;
    }
    return attempt(() => repo.update('record_rows', row.id, { cells: { [col.id]: value } }));
  }

  function close() {
    editingRef.current = null;
    setEditing(null);
  }

  async function commit(draft: string, e: Editing) {
    const cur = editingRef.current;
    if (saving.current || !cur || cur.rowId !== e.rowId || cur.colId !== e.colId) return;
    const row = byId.get(e.rowId);
    const col = columns.find((c) => c.id === e.colId);
    if (!row || !col) {
      close();
      return;
    }
    const r = valueOf(col, draft);
    if ('error' in r) {
      setError(r.error);
      return;
    }
    saving.current = true;
    const ok = await saveCell(row, col, r.value);
    saving.current = false;
    const now = editingRef.current;
    if (ok && now && now.rowId === e.rowId && now.colId === e.colId) close();
  }

  function onEditorKey(ev: KeyboardEvent<HTMLInputElement | HTMLSelectElement>, e: Editing) {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      void commit(ev.currentTarget.value, { ...e, draft: ev.currentTarget.value });
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      setError(null);
      close();
    }
  }

  function startEdit(row: RecordRowRecord, col: RecordColumn) {
    setError(null);
    const d = draftOf(col, row.cells[col.id]);
    setEditing({ rowId: row.id, colId: col.id, draft: typeof d === 'string' ? d : '' });
  }

  function editor(col: RecordColumn, e: Editing) {
    const change = (draft: string) => setEditing({ ...e, draft });
    if (col.type === 'status') {
      const known = (col.options ?? []).some((o) => o.id === e.draft);
      return (
        <select
          aria-label={col.name}
          autoFocus
          value={e.draft}
          onChange={(ev) => void commit(ev.target.value, { ...e, draft: ev.target.value })}
          onKeyDown={(ev) => onEditorKey(ev, e)}
          onBlur={close}
        >
          <option value="">（空）</option>
          {!known && e.draft !== '' && (
            <option value={e.draft} disabled>
              未知状态
            </option>
          )}
          {(col.options ?? []).map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      );
    }
    return (
      <input
        aria-label={col.name}
        autoFocus
        type={col.type === 'date' ? 'date' : 'text'}
        inputMode={col.type === 'number' ? 'decimal' : undefined}
        maxLength={MAX_TEXT}
        value={e.draft}
        onChange={(ev) => change(ev.target.value)}
        onKeyDown={(ev) => onEditorKey(ev, e)}
        onBlur={(ev) => void commit(ev.currentTarget.value, { ...e, draft: ev.currentTarget.value })}
      />
    );
  }

  function cell(row: RecordRowRecord, col: RecordColumn) {
    const view = cellView(col, row);
    const manual = knownColor(row.cell_colors[col.id]);
    const isEditing = editing?.rowId === row.id && editing.colId === col.id;
    const openMenu = (ev: MouseEvent) => {
      ev.preventDefault();
      setMenu({ rowId: row.id, colId: col.id, paint: null });
    };
    // A manual colour fills the cell; an automatic one (a status, a grey odd value) colours the value's tag.
    const tagColor = manual ? null : view.color;
    const content = view.text === '' ? null : tagColor || view.raw ? (
      <span className={`rec-tag rec-${tagColor ?? 'gray'}${view.raw ? ' rec-raw' : ''}`}>{view.text}</span>
    ) : (
      view.text
    );
    let body;
    if (col.type === 'check') {
      body = (
        <>
          <input
            type="checkbox"
            aria-label={col.name}
            checked={row.cells[col.id] === true}
            onChange={(ev) => void saveCell(row, col, ev.target.checked)}
          />
          {view.raw && content}
        </>
      );
    } else if (isEditing) {
      body = editor(col, editing);
    } else {
      body = (
        <>
          <button type="button" className="record-cell" aria-label={col.name} onClick={() => startEdit(row, col)}>
            {content}
          </button>
          {view.missingCode !== undefined && canAddCode(col, view.missingCode) && (
            <button type="button" className="link record-add-code" onClick={() => void attempt(() => addCode(repo, table, col.id, view.missingCode!))}>
              添加到代号表
            </button>
          )}
        </>
      );
    }
    return (
      <td key={col.id} className={manual ? `rec-${manual}` : undefined} onContextMenu={openMenu}>
        {body}
      </td>
    );
  }

  const menuRow = menu ? byId.get(menu.rowId) : undefined;
  const closeMenu = () => setMenu(null);

  return (
    <div className="record-grid-wrap">
      <button type="button" className="record-add-row" onClick={() => void addRow()}>
        + 新的一行
      </button>
      <WriteError error={error} />
      <div className="record-grid-scroll">
        <table className="record-grid" aria-label={table.name}>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.id} scope="col">
                  {c.name}
                </th>
              ))}
              <th scope="col" className="record-grid-actions" />
            </tr>
          </thead>
          <tbody>
            {ordered.map((row) => {
              const rowColor = knownColor(row.row_color);
              const classes = [rowColor ? `rec-${rowColor}` : '', row.id === focusRowId ? 'focused' : ''].filter(Boolean).join(' ');
              return (
                <tr
                  key={row.id}
                  className={classes || undefined}
                  ref={(el) => {
                    if (el && scrollTo.current === row.id) {
                      scrollTo.current = null;
                      el.scrollIntoView?.({ block: 'center' });
                    }
                  }}
                >
                  {columns.map((c) => cell(row, c))}
                  <td className="record-grid-actions">
                    <button type="button" aria-label="这一行的操作" onClick={() => setMenu({ rowId: row.id, colId: null, paint: null })}>
                      ⋯
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {menu && menuRow && (
        <div className="modal-backdrop" onClick={closeMenu}>
          <div className="record-menu" role="dialog" aria-label="行操作" onClick={(e) => e.stopPropagation()}>
            {menu.paint === null ? (
              <>
                {menu.colId !== null && (
                  <button type="button" onClick={() => setMenu({ ...menu, paint: 'cell' })}>
                    给这一格涂色
                  </button>
                )}
                <button type="button" onClick={() => setMenu({ ...menu, paint: 'row' })}>
                  给这一行涂色
                </button>
                <button
                  type="button"
                  className="danger"
                  onClick={() => {
                    closeMenu();
                    void attempt(() => repo.remove('record_rows', menuRow.id));
                  }}
                >
                  删除这一行
                </button>
              </>
            ) : (
              <ColorPicker
                label={menu.paint === 'cell' ? '给这一格涂色' : '给这一行涂色'}
                value={menu.paint === 'cell' && menu.colId ? knownColor(menuRow.cell_colors[menu.colId]) : knownColor(menuRow.row_color)}
                onPick={(c) => {
                  const colId = menu.colId;
                  closeMenu();
                  void attempt(() =>
                    menu.paint === 'cell' && colId
                      ? repo.update('record_rows', menuRow.id, { cell_colors: { [colId]: c } })
                      : repo.update('record_rows', menuRow.id, { row_color: c }),
                  );
                }}
              />
            )}
            <button type="button" onClick={closeMenu}>
              取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
