import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { Services } from '../app/services';
import type { RecordRowRecord } from '../domain/types';
import { latestRecordDate, monthDay } from '../records/cells';
import { RecordTablePage } from './RecordTablePage';
import { useLiveRecords } from './useLiveRecords';
import { useWriteAttempt, WriteError } from './write-error';

export interface RecordsTabProps {
  services: Services;
  /** The table (and row) shown; null shows the list. A new `seq` opens it again, also the same one. */
  open: { tableId: string; rowId: string | null; seq: number } | null;
  /** Asks to show a table (from the list) or the list again (null). */
  onOpen: (o: { tableId: string; rowId: string | null } | null) => void;
}

/** 待办 → 记录表: the list of tables, or one table. */
export function RecordsTab({ services, open, onOpen }: RecordsTabProps) {
  // A table just created opens with its settings shown, once: the page reads it when it mounts, and it is cleared as
  // soon as that page is shown (or another table is), so opening the table again later does not show them again.
  const [created, setCreated] = useState<string | null>(null);
  useEffect(() => {
    if (created !== null) setCreated(null);
  }, [open?.tableId, open?.seq]);
  if (open) {
    return (
      <RecordTablePage
        key={`${open.tableId}-${open.seq}`}
        services={services}
        tableId={open.tableId}
        focusRowId={open.rowId}
        startInSettings={created === open.tableId}
        onBack={() => onOpen(null)}
      />
    );
  }
  return (
    <TableList
      services={services}
      onOpen={onOpen}
      onCreated={(id) => {
        setCreated(id);
        onOpen({ tableId: id, rowId: null });
      }}
    />
  );
}

const MAX_NAME = 100;

/**
 * Each table with its row count and 最近记录 (plan decision 7), the latest first; tables without rows come last, newest
 * table first. Only live rows count; a trashed table is not listed (useLiveRecords lists live records only).
 */
function TableList({ services, onOpen, onCreated }: { services: Services; onOpen: RecordsTabProps['onOpen']; onCreated: (id: string) => void }) {
  const { repo, engine } = services;
  const tables = useLiveRecords(repo, engine, 'record_tables');
  const rows = useLiveRecords(repo, engine, 'record_rows');
  const { error, attempt } = useWriteAttempt();
  const [name, setName] = useState('');

  const listed = useMemo(() => {
    const byTable = new Map<string, RecordRowRecord[]>();
    for (const r of rows) {
      const list = byTable.get(r.table_id);
      if (list) list.push(r);
      else byTable.set(r.table_id, [r]);
    }
    const items = tables.map((t) => {
      const own = byTable.get(t.id) ?? [];
      return { t, count: own.length, latest: latestRecordDate(t, own) };
    });
    items.sort((a, b) => {
      if (a.latest !== b.latest) {
        if (a.latest === null) return 1;
        if (b.latest === null) return -1;
        return a.latest < b.latest ? 1 : -1;
      }
      return a.t.created_at < b.t.created_at ? 1 : a.t.created_at > b.t.created_at ? -1 : 0;
    });
    return items;
  }, [tables, rows]);

  async function create(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    let id: string | null = null;
    const ok = await attempt(async () => {
      id = (await repo.create('record_tables', { name: n })).id;
    });
    if (ok && id) {
      setName('');
      onCreated(id);
    }
  }

  return (
    <div className="record-tables">
      {listed.length === 0 && <p className="muted empty">还没有记录表</p>}
      <ul className="record-table-list" aria-label="记录表列表">
        {listed.map(({ t, count, latest }) => (
          <li key={t.id}>
            <button type="button" className="record-table-item" onClick={() => onOpen({ tableId: t.id, rowId: null })}>
              <span className="record-table-name">{t.name}</span>
              <span className="record-table-meta">
                <span>{count} 行</span>
                {latest && <span>最近记录 {monthDay(latest)}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <form className="quick-add record-table-add" onSubmit={create}>
        <input
          className="quick-title"
          placeholder="新记录表的名字"
          aria-label="新记录表的名字"
          maxLength={MAX_NAME}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="primary">
          新建记录表
        </button>
      </form>
      <WriteError error={error} />
    </div>
  );
}
