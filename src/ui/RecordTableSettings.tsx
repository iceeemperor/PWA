import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Repo } from '../data/repo';
import {
  MAX_CODE,
  MAX_CODE_LABEL,
  MAX_COLUMN_NAME,
  MAX_COLUMNS,
  MAX_LEGEND,
  MAX_STATUS_LABEL,
  MAX_STATUSES,
  MAX_TABLE_NAME,
  MAX_UNIT,
  MAX_VISIBLE_COLUMNS,
} from '../data/validate-record-fields';
import { RECORD_COLORS } from '../domain/types';
import type { RecordChart, RecordColumn, RecordTableFields, RecordTableRecord } from '../domain/types';
import { chartColumns } from '../records/totals';
import { ColorPicker, knownColor } from './ColorPicker';
import { useWriteAttempt, WriteError } from './write-error';

type ColumnType = RecordColumn['type'];

const TYPE_LABELS: [ColumnType, string][] = [
  ['text', '文字'],
  ['number', '数字'],
  ['date', '日期'],
  ['code', '代号'],
  ['status', '状态'],
  ['check', '勾选'],
];

const NEW_COLUMN = '新的列';
const NEW_STATUS = '新状态';

/** Swaps the item at `i` with the one at `j` (both in range). */
function swap<T>(list: T[], i: number, j: number): T[] {
  const next = [...list];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** Why the drafted settings cannot be saved, in words for the user; null when they can. */
function problemOf(name: string, columns: RecordColumn[]): string | null {
  if (name.trim() === '') return '表名不能是空的';
  for (const c of columns) {
    const seen = new Set<string>();
    for (const l of c.legend ?? []) {
      const code = l.code.trim();
      if (code === '') return `「${c.name}」里有空的代号`;
      if (seen.has(code)) return `「${c.name}」里的代号「${code}」重复了`;
      seen.add(code);
    }
  }
  return null;
}

export interface RecordTableSettingsProps {
  table: RecordTableRecord;
  repo: Pick<Repo, 'update' | 'remove'>;
  /** After a save, and when the user closes the settings. */
  onClose: () => void;
  /** After the table was moved to the trash. */
  onDeleted: () => void;
}

/**
 * A table's settings (design 6.4): its name, its columns (add, delete = hide, restore, remove for good, move, rename,
 * change type, code tables, statuses, units) and the chart settings. Everything is a draft until 保存, which replaces
 * `columns` and `chart` whole (only those that changed are sent). Changing a type never touches the rows; nor does
 * 彻底移除 (decision 9).
 */
export function RecordTableSettings({ table, repo, onClose, onDeleted }: RecordTableSettingsProps) {
  // The table as it was when the settings opened: what 保存 compares with.
  const [start] = useState<RecordTableFields>(() => ({ name: table.name, columns: table.columns, chart: table.chart }));
  const [name, setName] = useState(start.name);
  const [columns, setColumns] = useState<RecordColumn[]>(start.columns);
  const [chart, setChart] = useState<RecordChart>(start.chart);
  const { error, setError, attempt } = useWriteAttempt();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const columnsChanged = JSON.stringify(columns) !== JSON.stringify(start.columns);
  const chartChanged = JSON.stringify(chart) !== JSON.stringify(start.chart);
  const dirty = name !== start.name || columnsChanged || chartChanged;

  const visible = columns.filter((c) => !c.hidden);
  const hidden = columns.filter((c) => c.hidden);
  const visibleFull = visible.length >= MAX_VISIBLE_COLUMNS;
  const allFull = columns.length >= MAX_COLUMNS;

  const requestClose = () => {
    if (inFlight.current) return;
    if (dirty && !window.confirm('放弃改动？')) return;
    onClose();
  };
  const closeRef = useRef(requestClose);
  closeRef.current = requestClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  async function run(fn: () => Promise<unknown>, after: () => void) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const ok = await attempt(fn);
    setBusy(false);
    inFlight.current = false;
    if (ok) after();
  }

  function save(e: FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    const problem = problemOf(name, columns);
    if (problem) {
      setError(problem);
      return;
    }
    if (!dirty) {
      onClose();
      return;
    }
    const fields: Partial<RecordTableFields> = {};
    if (name !== start.name) fields.name = name.trim();
    if (columnsChanged) {
      fields.columns = columns.map((c) => (c.legend ? { ...c, legend: c.legend.map((l) => ({ ...l, code: l.code.trim() })) } : c));
    }
    if (chartChanged) fields.chart = chart;
    void run(() => repo.update('record_tables', table.id, fields), onClose);
  }

  const edit = (id: string, change: (c: RecordColumn) => RecordColumn) => setColumns((cs) => cs.map((c) => (c.id === id ? change(c) : c)));

  /** Moves a visible column past its visible neighbour; deleted columns keep their places. */
  function move(id: string, dir: -1 | 1) {
    setColumns((cs) => {
      const i = cs.findIndex((c) => c.id === id);
      let j = i + dir;
      while (j >= 0 && j < cs.length && cs[j].hidden) j += dir;
      return j >= 0 && j < cs.length ? swap(cs, i, j) : cs;
    });
  }

  function addColumn() {
    setColumns((cs) => [...cs, { id: crypto.randomUUID(), name: NEW_COLUMN, type: 'text', hidden: false }]);
  }

  /** Removes a deleted column's definition only; the rows keep their old values under its id (decision 9). */
  function removeForGood(c: RecordColumn) {
    const msg = `彻底移除『${c.name}』？列的设置会被删除，无法恢复。各行里这一列的旧内容不会再显示，但仍保留在完整备份里。`;
    if (!window.confirm(msg)) return;
    setColumns((cs) => cs.filter((x) => x.id !== c.id));
    // A chart setting naming it would only ever be stale now.
    setChart((ch) => ({
      ...ch,
      sum_column: ch.sum_column === c.id ? null : ch.sum_column,
      group_column: ch.group_column === c.id ? null : ch.group_column,
      date_column: ch.date_column === c.id ? null : ch.date_column,
    }));
  }

  function columnEditor(c: RecordColumn, i: number) {
    return (
      <div key={c.id} className="record-settings-column" role="group" aria-label={`第 ${i + 1} 列`}>
        <div className="record-settings-row">
          <input
            type="text"
            aria-label="列名"
            maxLength={MAX_COLUMN_NAME}
            value={c.name}
            onChange={(e) => {
              const v = e.target.value;
              edit(c.id, (x) => ({ ...x, name: v }));
            }}
          />
          <select
            aria-label="类型"
            value={c.type}
            onChange={(e) => {
              const type = e.target.value as ColumnType;
              edit(c.id, (x) => ({ ...x, type }));
            }}
          >
            {TYPE_LABELS.map(([t, label]) => (
              <option key={t} value={t}>
                {label}
              </option>
            ))}
          </select>
        </div>
        {c.type === 'number' && <UnitEditor column={c} onChange={(x) => edit(c.id, () => x)} />}
        {c.type === 'code' && <CodeEditor column={c} onChange={(x) => edit(c.id, () => x)} />}
        {c.type === 'status' && <StatusEditor column={c} onChange={(x) => edit(c.id, () => x)} />}
        <div className="record-settings-actions">
          <button type="button" aria-label="上移这一列" disabled={i === 0} onClick={() => move(c.id, -1)}>
            ↑
          </button>
          <button type="button" aria-label="下移这一列" disabled={i === visible.length - 1} onClick={() => move(c.id, 1)}>
            ↓
          </button>
          <button type="button" aria-label="删除这一列" onClick={() => edit(c.id, (x) => ({ ...x, hidden: true }))}>
            删除
          </button>
        </div>
      </div>
    );
  }

  const draft: RecordTableFields = { name, columns, chart };
  const valid = chartColumns(draft);
  /** A select for one chart setting; a stale choice (decision 5) shows as 「…（已失效）」 until another is picked. */
  function chartSelect(label: string, key: 'sum_column' | 'group_column' | 'date_column', none: string, ok: (c: RecordColumn) => boolean, current: RecordColumn | null) {
    const id = chart[key];
    const stale = id !== null && current === null;
    return (
      <label className="record-settings-field">
        <span>{label}</span>
        <select value={id ?? ''} onChange={(e) => setChart((ch) => ({ ...ch, [key]: e.target.value === '' ? null : e.target.value }))}>
          <option value="">{none}</option>
          {visible.filter(ok).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
          {stale && <option value={id}>{`${columns.find((c) => c.id === id)?.name ?? ''}（已失效）`}</option>}
        </select>
      </label>
    );
  }

  return (
    <div className="modal-backdrop">
      <form className="event-editor record-settings" role="dialog" aria-modal="true" aria-label="表的设置" onSubmit={save}>
        <label className="record-settings-field">
          <span>表名</span>
          <input type="text" maxLength={MAX_TABLE_NAME} value={name} onChange={(e) => setName(e.target.value)} />
        </label>

        <h3>列</h3>
        {visible.length === 0 && <p className="muted">还没有列</p>}
        {visible.map(columnEditor)}
        <div className="record-settings-add">
          <button type="button" disabled={visibleFull || allFull} onClick={addColumn}>
            增加列
          </button>
          {allFull ? (
            <span className="muted">列太多了（含已删除的列），先彻底移除一些已删除的列</span>
          ) : (
            visibleFull && <span className="muted">已有 {MAX_VISIBLE_COLUMNS} 列，先删掉一列再增加</span>
          )}
        </div>

        {hidden.length > 0 && (
          <>
            <h3>已删除的列</h3>
            {visibleFull && <p className="muted">已有 {MAX_VISIBLE_COLUMNS} 列，先删掉一列再恢复</p>}
            <ul className="record-settings-deleted" aria-label="已删除的列">
              {hidden.map((c) => (
                <li key={c.id}>
                  <span className="record-settings-deleted-name">{c.name}</span>
                  <button type="button" aria-label={`恢复「${c.name}」`} disabled={visibleFull} onClick={() => edit(c.id, (x) => ({ ...x, hidden: false }))}>
                    恢复
                  </button>
                  <button type="button" className="danger" aria-label={`彻底移除「${c.name}」`} onClick={() => removeForGood(c)}>
                    彻底移除
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        <h3>合计和图表</h3>
        {chartSelect('合计哪一列', 'sum_column', '不合计', (c) => c.type === 'number', valid.sum)}
        {chartSelect('按哪一列分类', 'group_column', '不分类', (c) => c.type === 'code' || c.type === 'status', valid.group)}
        {chartSelect('按哪一列看时间', 'date_column', '不看', (c) => c.type === 'date', valid.date)}
        <label className="record-settings-field">
          <span>柱状图按</span>
          <select value={chart.period} onChange={(e) => setChart((ch) => ({ ...ch, period: e.target.value === 'week' ? 'week' : 'month' }))}>
            <option value="week">每周</option>
            <option value="month">每月</option>
          </select>
        </label>

        <WriteError error={error} />
        <div className="editor-actions">
          <button type="submit" className="primary" disabled={busy}>
            保存
          </button>
          <button type="button" onClick={requestClose} disabled={busy}>
            取消
          </button>
          <button type="button" className="danger" disabled={busy} onClick={() => void run(() => repo.remove('record_tables', table.id), onDeleted)}>
            删除这张表
          </button>
        </div>
      </form>
    </div>
  );
}

function UnitEditor({ column, onChange }: { column: RecordColumn; onChange: (c: RecordColumn) => void }) {
  return (
    <div className="record-settings-row">
      <label className="record-settings-field">
        <span>单位</span>
        <input
          type="text"
          maxLength={MAX_UNIT}
          value={column.unit ?? ''}
          onChange={(e) => {
            const { unit: _, ...rest } = column;
            onChange(e.target.value === '' ? rest : { ...column, unit: e.target.value });
          }}
        />
      </label>
      <label className="record-settings-field">
        <span>单位位置</span>
        <select value={column.unit_position ?? 'after'} onChange={(e) => onChange({ ...column, unit_position: e.target.value === 'before' ? 'before' : 'after' })}>
          <option value="before">在前</option>
          <option value="after">在后</option>
        </select>
      </label>
    </div>
  );
}

function CodeEditor({ column, onChange }: { column: RecordColumn; onChange: (c: RecordColumn) => void }) {
  const legend = column.legend ?? [];
  // Codes may be blank or repeated while typed, so each item gets a key that lives only in this draft (never saved);
  // it moves with the item, and so does the focus.
  const nextKey = useRef(0);
  const newKey = () => `k${nextKey.current++}`;
  const [keys, setKeys] = useState<string[]>(() => legend.map(newKey));
  const itemKeys = keys.length === legend.length ? keys : legend.map((_, i) => keys[i] ?? `x${i}`);
  const set = (next: typeof legend, nextKeys: string[]) => {
    setKeys(nextKeys);
    onChange({ ...column, legend: next });
  };
  return (
    <div className="record-settings-sub">
      <ul aria-label="代号表">
        {legend.map((l, i) => (
          <li key={itemKeys[i]}>
            <div className="record-settings-row" role="group" aria-label={`代号 ${i + 1}`}>
              <input
                type="text"
                className="record-settings-code"
                aria-label="代号"
                maxLength={MAX_CODE}
                value={l.code}
                onChange={(e) => set(legend.map((x, j) => (j === i ? { ...x, code: e.target.value } : x)), itemKeys)}
              />
              <input
                type="text"
                aria-label="含义"
                maxLength={MAX_CODE_LABEL}
                value={l.label}
                onChange={(e) => set(legend.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)), itemKeys)}
              />
              <button type="button" aria-label="上移这个代号" disabled={i === 0} onClick={() => set(swap(legend, i, i - 1), swap(itemKeys, i, i - 1))}>
                ↑
              </button>
              <button type="button" aria-label="下移这个代号" disabled={i === legend.length - 1} onClick={() => set(swap(legend, i, i + 1), swap(itemKeys, i, i + 1))}>
                ↓
              </button>
              <button type="button" aria-label="删除这个代号" onClick={() => set(legend.filter((_, j) => j !== i), itemKeys.filter((_, j) => j !== i))}>
                ✕
              </button>
            </div>
          </li>
        ))}
      </ul>
      <button type="button" disabled={legend.length >= MAX_LEGEND} onClick={() => set([...legend, { code: '', label: '' }], [...itemKeys, newKey()])}>
        添加代号
      </button>
    </div>
  );
}

function StatusEditor({ column, onChange }: { column: RecordColumn; onChange: (c: RecordColumn) => void }) {
  const options = column.options ?? [];
  const set = (next: typeof options) => onChange({ ...column, options: next });
  function add() {
    const used = new Set(options.map((o) => o.color));
    const color = RECORD_COLORS.find((c) => !used.has(c)) ?? RECORD_COLORS[options.length % RECORD_COLORS.length];
    set([...options, { id: crypto.randomUUID(), label: NEW_STATUS, color }]);
  }
  return (
    <div className="record-settings-sub">
      <ul aria-label="状态">
        {options.map((o, i) => (
          <li key={o.id}>
            <div className="record-settings-status" role="group" aria-label={`状态 ${i + 1}`}>
              <div className="record-settings-row">
                <input
                  type="text"
                  aria-label="状态名"
                  maxLength={MAX_STATUS_LABEL}
                  value={o.label}
                  onChange={(e) => set(options.map((x) => (x.id === o.id ? { ...x, label: e.target.value } : x)))}
                />
                <button type="button" aria-label="上移这个状态" disabled={i === 0} onClick={() => set(swap(options, i, i - 1))}>
                  ↑
                </button>
                <button type="button" aria-label="下移这个状态" disabled={i === options.length - 1} onClick={() => set(swap(options, i, i + 1))}>
                  ↓
                </button>
                <button type="button" aria-label="删除这个状态" onClick={() => set(options.filter((x) => x.id !== o.id))}>
                  ✕
                </button>
              </div>
              <ColorPicker
                label={`「${o.label}」的颜色`}
                value={knownColor(o.color)}
                noClear
                onPick={(c) => {
                  if (c) set(options.map((x) => (x.id === o.id ? { ...x, color: c } : x)));
                }}
              />
            </div>
          </li>
        ))}
      </ul>
      <button type="button" disabled={options.length >= MAX_STATUSES} onClick={add}>
        添加状态
      </button>
    </div>
  );
}
