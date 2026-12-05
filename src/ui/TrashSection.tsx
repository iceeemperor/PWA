import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Services } from '../app/services';
import { isRepeating, occurrences, type Occurrence } from '../calendar/expand';
import { restoreOccurrence } from '../calendar/occurrence-writes';
import { PurgedRecordError } from '../data/repo';
import { journalLine } from '../journal/journal-read';
import { JournalDateTakenError, restoreJournal } from '../journal/journal-writes';
import { firstLine } from '../notes/markdown';
import { rowSummary } from '../records/cells';
import type { EventRecord, OverrideRecord, TableName } from '../domain/types';
import { useLiveRecords } from './useLiveRecords';
import { writeErrorMessage } from './write-error';

const DAY_MS = 86_400_000;
const KEEP_DAYS = 30;

/** Whole days the record stays in the trash: exactly 30 on the day of deletion, never below 0. */
export function daysUntilPurge(deletedAt: string, now: Date): number {
  const t = new Date(deletedAt).getTime();
  if (Number.isNaN(t)) return KEEP_DAYS;
  const elapsed = Math.floor((now.getTime() - t) / DAY_MS);
  // A skewed clock on another device can put deleted_at in the future: never show more than 30.
  return Math.min(KEEP_DAYS, Math.max(0, KEEP_DAYS - elapsed));
}

/** M月D日 in the device zone. */
function dateText(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

interface Row {
  id: string;
  title: string;
  deletedAt: string;
  goal: boolean;
}

function byNewest(a: Row, b: Row): number {
  return a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : 0;
}

/** M月D日 of a `YYYY-MM-DD` date, as written (no zone). */
function localDateText(date: string): string {
  const m = /^[0-9]{4}-([0-9]{2})-([0-9]{2})$/.exec(date);
  return m ? `${+m[1]}月${+m[2]}日` : date;
}

/**
 * Occurrences cancelled with 仅删除这一次 (live overrides with cancelled set) of live, repeating events, by date. They
 * are not in the trash and never purged on their own, so they have no days left. An occurrence whose date the rule no
 * longer produces is left out: restoring it would show nothing. A trashed event's cancelled occurrences come back
 * with the event, so only the event is listed.
 */
export function cancelledOccurrences(events: EventRecord[], overrides: OverrideRecord[]): Occurrence[] {
  const byId = new Map(events.map((e) => [e.id, e]));
  const out: Occurrence[] = [];
  for (const o of overrides) {
    if (!o.cancelled || o.deleted_at !== null || o.purged_at !== null) continue;
    const e = byId.get(o.event_id);
    if (e === undefined || e.deleted_at !== null || e.purged_at !== null || !isRepeating(e)) continue;
    const found = occurrences(e, overrides, o.occurrence_date, o.occurrence_date)[0];
    if (found?.cancelled) out.push(found);
  }
  return out.sort((a, b) => (a.occurrenceDate < b.occurrenceDate ? -1 : a.occurrenceDate > b.occurrenceDate ? 1 : a.event.id < b.event.id ? -1 : 1));
}

export function TrashSection({ services }: { services: Services }) {
  const { repo, engine } = services;
  const todos = useLiveRecords(repo, engine, 'todos', { trashed: true });
  const events = useLiveRecords(repo, engine, 'events', { trashed: true });
  const notes = useLiveRecords(repo, engine, 'notes', { trashed: true });
  const journal = useLiveRecords(repo, engine, 'journal', { trashed: true });
  const liveEvents = useLiveRecords(repo, engine, 'events');
  const overrides = useLiveRecords(repo, engine, 'event_overrides');
  const recordTables = useLiveRecords(repo, engine, 'record_tables');
  const trashedTables = useLiveRecords(repo, engine, 'record_tables', { trashed: true });
  const recordRows = useLiveRecords(repo, engine, 'record_rows');
  const trashedRows = useLiveRecords(repo, engine, 'record_rows', { trashed: true });
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  /** A journal restore that failed, shown on that entry (the card's top can be far above it). */
  const [dayError, setDayError] = useState<{ id: string; msg: string } | null>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);
  const clearCopied = (): void => {
    clearTimeout(copiedTimer.current);
    setCopied(null);
  };
  const showCopied = (msg: string): void => {
    clearTimeout(copiedTimer.current);
    setCopied(msg);
    copiedTimer.current = setTimeout(() => setCopied(null), 2000);
  };
  const now = new Date();

  const toRow = (r: { id: string; title: string; deleted_at: string | null }, goal: boolean): Row => ({
    id: r.id,
    title: r.title,
    deletedAt: r.deleted_at ?? '',
    goal,
  });
  const todoRows = todos.map((r) => toRow(r, r.kind === 'goal')).sort(byNewest);
  const eventRows = events.map((r) => toRow(r, false)).sort(byNewest);
  const noteTitle = (n: (typeof notes)[number]) => (n.kind === 'memo' ? firstLine(n.body) : n.title.trim() || firstLine(n.body));
  const memoRows = notes.filter((n) => n.kind === 'memo').map((n) => toRow({ ...n, title: noteTitle(n) }, false)).sort(byNewest);
  const noteRows = notes.filter((n) => n.kind === 'note').map((n) => toRow({ ...n, title: noteTitle(n) }, false)).sort(byNewest);
  const journalRows = [...journal].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? -1 : 1));
  const occurrenceRows = cancelledOccurrences(liveEvents, overrides);
  // A trashed table is listed alone, with the rows that come back with it (spec 4.5); rows trashed on their own are
  // listed only while their table is live. Restoring a table leaves its rows as they are.
  const liveTables = new Map(recordTables.map((t) => [t.id, t]));
  const recordRowsOf = new Map<string, number>();
  for (const r of recordRows) recordRowsOf.set(r.table_id, (recordRowsOf.get(r.table_id) ?? 0) + 1);
  const recordItems: { t: 'record_tables' | 'record_rows'; row: Row }[] = [
    ...trashedTables.map((t) => ({
      t: 'record_tables' as const,
      row: toRow({ ...t, title: `${t.name}（含 ${recordRowsOf.get(t.id) ?? 0} 行）` }, false),
    })),
    ...trashedRows.flatMap((r) => {
      const table = liveTables.get(r.table_id);
      if (table === undefined) return [];
      const summary = rowSummary(table, r);
      return [{ t: 'record_rows' as const, row: toRow({ ...r, title: summary === '' ? table.name : `${table.name} · ${summary}` }, false) }];
    }),
  ].sort((a, b) => byNewest(a.row, b.row));

  async function restore(t: TableName, id: string) {
    clearCopied();
    try {
      await repo.restore(t, id);
      setError(null);
    } catch (e) {
      console.error('Restore failed', e);
      setError(e instanceof PurgedRecordError ? '已被永久清除' : writeErrorMessage(e));
    }
  }

  async function restoreDay(id: string) {
    clearCopied();
    try {
      await restoreJournal(repo, id);
      setDayError(null);
    } catch (e) {
      console.error('Restore failed', e);
      setDayError({
        id,
        msg: e instanceof JournalDateTakenError ? e.message : e instanceof PurgedRecordError ? '已被永久清除' : writeErrorMessage(e),
      });
    }
  }

  async function copy(body: string) {
    try {
      await navigator.clipboard.writeText(body);
      showCopied('已复制');
    } catch {
      showCopied('复制失败');
    }
  }

  async function restoreOne(o: Occurrence) {
    clearCopied();
    try {
      await restoreOccurrence(repo, o);
      setError(null);
    } catch (e) {
      console.error('Restore failed', e);
      setError(writeErrorMessage(e));
    }
  }

  return (
    <div className="card trash">
      <h3>回收站</h3>
      <p className="muted">删除的内容在这里保留 30 天，之后永久清除</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {copied && (
        <p className="muted" role="status">
          {copied}
        </p>
      )}
      {todoRows.length === 0 && eventRows.length === 0 && occurrenceRows.length === 0 && journalRows.length === 0 && memoRows.length === 0 && noteRows.length === 0 && recordItems.length === 0 ? (
        <p className="muted">回收站是空的</p>
      ) : (
        <>
          <TrashGroup label="待办" t="todos" rows={todoRows} now={now} onRestore={restore} />
          <TrashGroup label="日历" t="events" rows={eventRows} now={now} onRestore={restore}>
            {occurrenceRows.map((o) => (
              <li key={`${o.event.id}/${o.occurrenceDate}`}>
                <div className="trash-main">
                  <span data-testid="trash-occurrence-title">{`${o.title || '无标题'} · ${localDateText(o.occurrenceDate)}（仅这一次）`}</span>
                </div>
                <button type="button" className="restore" onClick={() => void restoreOne(o)}>
                  恢复
                </button>
              </li>
            ))}
          </TrashGroup>
          <TrashGroup label="备忘" t="notes" rows={memoRows} now={now} onRestore={restore} />
          <TrashGroup label="笔记" t="notes" rows={noteRows} now={now} onRestore={restore} />
          {journalRows.length > 0 && (
            <section>
              <h4>日记</h4>
              <ul className="trash-list">
                {journalRows.map((r) => {
                  const left = daysUntilPurge(r.deleted_at ?? '', now);
                  const expanded = open === r.id;
                  return (
                    <li key={r.id}>
                      <div className="trash-main">
                        <span data-testid="trash-journal-title">{`${r.date} ${journalLine(r.body)}`.trim()}</span>
                        <span className="muted">{left === 0 ? '即将清除' : `还剩 ${left} 天`}</span>
                        {expanded && (
                          <p className="trash-journal-body" data-testid="trash-journal-body">
                            {r.body}
                          </p>
                        )}
                        {dayError?.id === r.id && (
                          <p className="error" role="alert">
                            {dayError.msg}
                          </p>
                        )}
                      </div>
                      <button type="button" aria-expanded={expanded} onClick={() => {
                          clearCopied();
                          setOpen(expanded ? null : r.id);
                        }}>
                        {expanded ? '收起' : '展开'}
                      </button>
                      <button type="button" onClick={() => void copy(r.body)}>
                        复制
                      </button>
                      <button type="button" className="restore" onClick={() => void restoreDay(r.id)}>
                        恢复
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {recordItems.length > 0 && (
            <section>
              <h4>记录表</h4>
              <ul className="trash-list">
                {recordItems.map(({ t, row: r }) => {
                  const left = daysUntilPurge(r.deletedAt, now);
                  return (
                    <li key={r.id}>
                      <div className="trash-main">
                        <span data-testid="trash-record-title">{r.title}</span>
                        <span className="muted">{dateText(r.deletedAt)}</span>
                        <span className="muted">{left === 0 ? '即将清除' : `还剩 ${left} 天`}</span>
                      </div>
                      <button type="button" className="restore" onClick={() => void restore(t, r.id)}>
                        恢复
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function TrashGroup({
  label,
  t,
  rows,
  now,
  onRestore,
  children,
}: {
  label: string;
  t: TableName;
  rows: Row[];
  now: Date;
  onRestore: (t: TableName, id: string) => Promise<void>;
  /** More rows after the records, already rendered as `li`s. */
  children?: ReactNode[];
}) {
  if (rows.length === 0 && (children === undefined || children.length === 0)) return null;
  return (
    <section>
      <h4>{label}</h4>
      <ul className="trash-list">
        {rows.map((r) => {
          const left = daysUntilPurge(r.deletedAt, now);
          return (
            <li key={r.id}>
              <div className="trash-main">
                <span data-testid={`trash-${t === 'todos' ? 'todo' : t === 'notes' ? (label === '备忘' ? 'memo' : 'note') : 'event'}-title`}>{r.title || '无标题'}</span>
                {r.goal && <span className="tag">目标</span>}
                <span className="muted">{dateText(r.deletedAt)}</span>
                <span className="muted">{left === 0 ? '即将清除' : `还剩 ${left} 天`}</span>
              </div>
              <button type="button" className="restore" onClick={() => void onRestore(t, r.id)}>
                恢复
              </button>
            </li>
          );
        })}
        {children}
      </ul>
    </section>
  );
}
