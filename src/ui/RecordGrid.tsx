import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type MutableRefObject } from 'react';
import type { Repo } from '../data/repo';
import { deviceToday } from '../domain/time';
import type { CellValue, RecordColumn, RecordRowRecord, RecordTableRecord } from '../domain/types';
import { cellView, sortRows, visibleColumns } from '../records/cells';
import { ColorPicker, knownColor } from './ColorPicker';
import { addCode, canAddCode, draftOf, MAX_TEXT, valueOf } from './RecordRowForm';
import { useShownRows } from './useShownRows';
import { useWriteAttempt, WriteError } from './write-error';

export interface RecordGridProps {
  table: RecordTableRecord;
  /** The table's live rows, in any order. */
  rows: RecordRowRecord[];
  repo: Pick<Repo, 'create' | 'update' | 'remove'>;
  /** A row to mark and scroll to (a search hit). */
  focusRowId: string | null;
}

/** One opening of a cell editor. `start` is the editor's text when it opened: only a different text is written. */
interface Editing {
  id: number;
  rowId: string;
  colId: string;
  start: string;
  /** The stored value does not fit the column: edit it as plain text, so a date field does not blank it. */
  asText: boolean;
}

interface Menu {
  rowId: string;
  /** The cell that was right-clicked; null from ⋯. */
  colId: string | null;
  paint: 'cell' | 'row' | null;
}

/** What a row asks of the grid. Kept in a ref the rows share, so a row re-renders only when its own props change. */
interface GridApi {
  startEdit(row: RecordRowRecord, col: RecordColumn): void;
  commit(e: Editing, draft: string): void;
  cancel(e: Editing): void;
  openMenu(m: Menu, trigger: HTMLElement | null): void;
  setCheck(rowId: string, colId: string, checked: boolean): void;
  addCode(colId: string, code: string): void;
}

/** Test hook: told each time a grid row renders. */
export const gridRowRenderProbe: { onRender: ((rowId: string) => void) | null } = { onRender: null };

/**
 * The wide-screen table. A cell edits in place and saves just that cell on Enter or when the field is left (also when
 * the page goes away mid-edit), and only when its text differs from what the editor opened with: a value another
 * device wrote meanwhile, or an odd value that does not fit the column, is never written back by a click and a blur.
 * Escape cancels. Saves run one after another. 「+ 新的一行」 adds a row (date columns set to today) that stays on
 * top while the page is open. The newest 200 rows are shown, 「显示更多」 adds 200 more; a focused row is always shown.
 */
export function RecordGrid({ table, rows, repo, focusRowId }: RecordGridProps) {
  const columns = useMemo(() => visibleColumns(table), [table]);
  const { error, setError, attempt } = useWriteAttempt();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  // Rows added here, newest first: shown above the sorted rest.
  const [added, setAdded] = useState<string[]>([]);
  const sessions = useRef(0);
  // Editor openings already saved or cancelled, and those whose save is under way: a later blur or unmount of the
  // same opening writes nothing.
  const finished = useRef(new Set<number>());
  const saving = useRef(new Set<number>());
  // Writes run in order, so a cell saved while another one is still being written is not dropped.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const scrollTo = useRef(focusRowId);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTrigger = useRef<HTMLElement | null>(null);

  const byId = useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const ordered = useMemo(() => {
    const top = added.map((id) => byId.get(id)).filter((r): r is RecordRowRecord => r !== undefined);
    return [...top, ...sortRows(table, rows.filter((r) => !added.includes(r.id)))];
  }, [table, rows, added, byId]);
  const { shown, more } = useShownRows(ordered, focusRowId);

  const write = (fn: () => Promise<unknown>): Promise<boolean> => {
    const run = queue.current.then(() => attempt(fn));
    queue.current = run;
    return run;
  };

  async function addRow() {
    const today = deviceToday();
    const cells: Record<string, CellValue> = {};
    for (const c of columns) if (c.type === 'date') cells[c.id] = today;
    let id: string | null = null;
    const ok = await write(async () => {
      id = (await repo.create('record_rows', { table_id: table.id, cells })).id;
    });
    if (ok && id) setAdded((prev) => [id!, ...prev]);
  }

  const closeSession = (id: number) => setEditing((cur) => (cur?.id === id ? null : cur));

  function commit(e: Editing, draft: string) {
    if (finished.current.has(e.id) || saving.current.has(e.id)) return;
    if (draft === e.start) {
      setError(null);
      closeSession(e.id);
      return;
    }
    const col = table.columns.find((c) => c.id === e.colId);
    if (!col) {
      finished.current.add(e.id);
      closeSession(e.id);
      return;
    }
    const r = valueOf(col, draft);
    if ('error' in r) {
      setError(r.error);
      return;
    }
    saving.current.add(e.id);
    void write(() => repo.update('record_rows', e.rowId, { cells: { [e.colId]: r.value } })).then((ok) => {
      saving.current.delete(e.id);
      if (!ok) return;
      finished.current.add(e.id);
      closeSession(e.id);
    });
  }

  function cancel(e: Editing) {
    finished.current.add(e.id);
    setError(null);
    closeSession(e.id);
  }

  function startEdit(row: RecordRowRecord, col: RecordColumn) {
    setError(null);
    const d = draftOf(col, row.cells[col.id]);
    setEditing({
      id: ++sessions.current,
      rowId: row.id,
      colId: col.id,
      start: typeof d === 'string' ? d : '',
      asText: cellView(col, row).raw,
    });
  }

  function openMenu(m: Menu, trigger: HTMLElement | null) {
    menuTrigger.current = trigger;
    setMenu(m);
  }

  function closeMenu() {
    const trigger = menuTrigger.current;
    setMenu(null);
    if (trigger?.isConnected) trigger.focus();
  }
  const closeMenuRef = useRef(closeMenu);
  closeMenuRef.current = closeMenu;

  const menuKey = menu ? `${menu.rowId}|${menu.colId}|${menu.paint}` : null;
  useEffect(() => {
    if (menuKey === null) return;
    menuRef.current?.querySelector<HTMLElement>('button')?.focus();
    // In the capture phase and prevented, so the phone form's document listener (the form stays open on a wide
    // screen) leaves this Escape alone.
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      closeMenuRef.current();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [menuKey]);

  /** Tab stays inside the menu. */
  function onMenuKey(ev: KeyboardEvent<HTMLDivElement>) {
    if (ev.key !== 'Tab') return;
    const buttons = [...ev.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled])')];
    if (buttons.length === 0) return;
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    if (ev.shiftKey && document.activeElement === first) {
      ev.preventDefault();
      last.focus();
    } else if (!ev.shiftKey && document.activeElement === last) {
      ev.preventDefault();
      first.focus();
    }
  }

  const api = useRef<GridApi>(null!);
  api.current = {
    startEdit,
    commit,
    cancel,
    openMenu,
    setCheck: (rowId, colId, checked) => void write(() => repo.update('record_rows', rowId, { cells: { [colId]: checked } })),
    addCode: (colId, code) => void write(() => addCode(repo, table, colId, code)),
  };

  const menuRow = menu ? byId.get(menu.rowId) : undefined;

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
            {shown.map((row) => (
              <GridRow
                key={row.id}
                row={row}
                columns={columns}
                editing={editing?.rowId === row.id ? editing : null}
                focused={row.id === focusRowId}
                api={api}
                scrollTo={scrollTo}
              />
            ))}
          </tbody>
        </table>
      </div>
      {more && (
        <button type="button" className="link record-more" onClick={more}>
          显示更多
        </button>
      )}
      {menu && menuRow && (
        <div className="modal-backdrop" onClick={closeMenu}>
          <div
            ref={menuRef}
            className="record-menu"
            role="dialog"
            aria-modal="true"
            aria-label="行操作"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={onMenuKey}
          >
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
                    void write(() => repo.remove('record_rows', menuRow.id));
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
                  const paint = menu.paint;
                  closeMenu();
                  void write(() =>
                    paint === 'cell' && colId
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

interface GridRowProps {
  row: RecordRowRecord;
  columns: RecordColumn[];
  /** The open cell editor, when it is in this row. */
  editing: Editing | null;
  /** A search hit: marked, and scrolled to once. */
  focused: boolean;
  api: MutableRefObject<GridApi>;
  scrollTo: MutableRefObject<string | null>;
}

/** One grid row. Memoised: opening an editor, typing or a write elsewhere does not re-render the other rows. */
const GridRow = memo(function GridRow({ row, columns, editing, focused, api, scrollTo }: GridRowProps) {
  gridRowRenderProbe.onRender?.(row.id);
  const rowColor = knownColor(row.row_color);
  const classes = [rowColor ? `rec-${rowColor}` : '', focused ? 'focused' : ''].filter(Boolean).join(' ');

  function cell(col: RecordColumn) {
    const view = cellView(col, row);
    const manual = knownColor(row.cell_colors[col.id]);
    const onContextMenu = (ev: MouseEvent<HTMLTableCellElement>) => {
      ev.preventDefault();
      api.current.openMenu({ rowId: row.id, colId: col.id, paint: null }, ev.currentTarget.querySelector('button, input, select') ?? ev.currentTarget);
    };
    // A manual colour fills the cell; an automatic one (a status, a grey odd value) colours the value's tag.
    const tagColor = manual ? null : view.color;
    const content =
      view.text === '' ? null : tagColor || view.raw ? (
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
            onChange={(ev) => api.current.setCheck(row.id, col.id, ev.target.checked)}
          />
          {view.raw && content}
        </>
      );
    } else if (editing?.colId === col.id) {
      body = (
        <CellEditor
          key={editing.id}
          col={col}
          session={editing}
          onCommit={(e, d) => api.current.commit(e, d)}
          onCancel={(e) => api.current.cancel(e)}
        />
      );
    } else {
      body = (
        <>
          <button
            type="button"
            className="record-cell"
            aria-label={view.text === '' ? `${col.name}（空）` : `${col.name} ${view.text}`}
            onClick={() => api.current.startEdit(row, col)}
          >
            {content}
          </button>
          {view.missingCode !== undefined && canAddCode(col, view.missingCode) && (
            <button type="button" className="link record-add-code" onClick={() => api.current.addCode(col.id, view.missingCode!)}>
              添加到代号表
            </button>
          )}
        </>
      );
    }
    return (
      <td key={col.id} className={manual ? `rec-${manual}` : undefined} onContextMenu={onContextMenu}>
        {body}
      </td>
    );
  }

  return (
    <tr
      className={classes || undefined}
      ref={(el) => {
        if (el && scrollTo.current === row.id) {
          scrollTo.current = null;
          el.scrollIntoView?.({ block: 'center' });
        }
      }}
    >
      {columns.map(cell)}
      <td className="record-grid-actions">
        <button
          type="button"
          aria-label="这一行的操作"
          aria-haspopup="dialog"
          onClick={(ev) => api.current.openMenu({ rowId: row.id, colId: null, paint: null }, ev.currentTarget)}
        >
          ⋯
        </button>
      </td>
    </tr>
  );
});

interface CellEditorProps {
  col: RecordColumn;
  session: Editing;
  onCommit: (e: Editing, draft: string) => void;
  onCancel: (e: Editing) => void;
}

/**
 * The field of the cell being edited. It keeps its own text, so typing re-renders only this field. When it goes away
 * with a changed text and no Enter or blur (the page closed), that text is still saved.
 */
function CellEditor({ col, session, onCommit, onCancel }: CellEditorProps) {
  const [draft, setDraft] = useState(session.start);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  // A status picked with the keyboard (arrow keys change a closed select on Windows) waits for Enter or a blur.
  const keyed = useRef(false);

  useEffect(
    () => () => {
      // Only a changed text: an unchanged one has nothing to save (and StrictMode's trial unmount must not close it).
      if (draftRef.current !== session.start) commitRef.current(session, draftRef.current);
    },
    [session],
  );

  const onKey = (ev: KeyboardEvent<HTMLInputElement | HTMLSelectElement>) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      onCommit(session, ev.currentTarget.value);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      onCancel(session);
    } else {
      keyed.current = true;
    }
  };

  if (col.type === 'status') {
    const known = (col.options ?? []).some((o) => o.id === draft);
    return (
      <select
        aria-label={col.name}
        autoFocus
        value={draft}
        onPointerDown={() => (keyed.current = false)}
        onMouseDown={() => (keyed.current = false)}
        onChange={(ev) => {
          const v = ev.target.value;
          setDraft(v);
          if (!keyed.current) onCommit(session, v);
        }}
        onKeyDown={onKey}
        onBlur={() => onCommit(session, draftRef.current)}
      >
        <option value="">（空）</option>
        {!known && draft !== '' && (
          <option value={draft} disabled>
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
      type={col.type === 'date' && !session.asText ? 'date' : 'text'}
      inputMode={col.type === 'number' ? 'decimal' : undefined}
      maxLength={MAX_TEXT}
      value={draft}
      onChange={(ev) => setDraft(ev.target.value)}
      onKeyDown={onKey}
      onBlur={() => onCommit(session, draftRef.current)}
    />
  );
}
