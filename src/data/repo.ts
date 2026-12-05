import type { IDBPTransaction } from 'idb';
import { newId as defaultNewId, isUuid } from '../domain/ids';
import { isNetworkLikeMessage } from '../domain/network-errors';
import { TABLES } from '../domain/types';
import { contentKeys, defaultsOf, editedValue } from '../domain/tables';
import type {
  ChangesOf,
  CommonFields,
  EventFields,
  NewFields,
  JournalFields,
  NoteFields,
  OpKind,
  OverrideFields,
  QueuedOp,
  RecordOf,
  RecordRowFields,
  RecordTableFields,
  TableName,
  TodoFields,
} from '../domain/types';
import type { LocalDb } from './local-db';
import { validateEventFields } from './validate-event-fields';
import { validateJournalFields } from './validate-journal-fields';
import { validateNoteFields } from './validate-note-fields';
import { InvalidRecordError, validateTodoFields } from './validate-fields';
import { validateOverrideFields } from './validate-override-fields';
import { validateRecordRowFields, validateRecordTableFields } from './validate-record-fields';
import { searchRecords, type SearchOptions, type SearchResult, type SearchTextCache } from '../search/search';

export { InvalidRecordError };

/** The record is in the trash, and trashed records cannot be edited (restore it first). */
export class TrashedRecordError extends Error {
  constructor(message = 'The record is in the trash') {
    super(message);
    this.name = 'TrashedRecordError';
  }
}

/** The record was purged: only a tombstone is left, and it cannot be edited, deleted or restored. */
export class PurgedRecordError extends Error {
  constructor(message = 'The record was purged') {
    super(message);
    this.name = 'PurgedRecordError';
  }
}

/** A record with the given id is already in the local database (live, trashed or a tombstone). Nothing was written. */
export class RecordExistsError extends Error {
  constructor(message = 'A record with this id already exists') {
    super(message);
    this.name = 'RecordExistsError';
  }
}

/** There is no record with this id in the local database. */
export class RecordNotFoundError extends Error {
  constructor(message = 'No such record') {
    super(message);
    this.name = 'RecordNotFoundError';
  }
}

/** The local storage refused the write (for example, no space left). Nothing was saved or queued. */
export class LocalWriteError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'LocalWriteError';
  }
}

export interface RepoDeps {
  userId: () => string;
  now?: () => Date;
  newId?: () => string;
}

export type { SearchGroup, SearchHit, SearchOptions, SearchResult } from '../search/search';

/**
 * Tables whose records the caller may give an id: an override's id is derived from (event, date) (plan decision 3), a
 * journal entry's from (user, date) (src/journal/journal-id.ts).
 */
const GIVEN_ID_TABLES: readonly TableName[] = ['event_overrides', 'journal'];

export interface CreateOptions {
  /**
   * The new record's id instead of a fresh one; only for GIVEN_ID_TABLES, event_overrides and journal (any other
   * table throws). It must be a UUID and not already be in the local database (RecordExistsError), and must be
   * lowercase: turning an existing record into the wanted one is the caller's update.
   */
  id?: string;
}

export interface UpdateOptions {
  /**
   * The rev the edit was made on, when that is older than the stored one (an editor opened on an older version).
   * The queued op's base_rev is the smaller of this and the stored rev; absent, it is the stored rev.
   */
  baseRev?: number;
}

export interface Repo {
  create<T extends TableName>(t: T, f: NewFields<T>, o?: CreateOptions): Promise<RecordOf<T>>;
  /**
   * Edits the given fields. A trashed record or a tombstone cannot be edited. A MERGED_FIELDS field (a record row's
   * `cells`, `cell_colors`) is merged by key: the record keeps the keys the edit does not name, a null removes one, and
   * the queued op carries only the edit's keys.
   */
  update<T extends TableName>(t: T, id: string, changes: ChangesOf<T>, o?: UpdateOptions): Promise<RecordOf<T>>;
  /** Moves the record to the trash. Already trashed: nothing happens. */
  remove(t: TableName, id: string): Promise<void>;
  /** Takes the record out of the trash. Not trashed: nothing happens. A tombstone cannot be restored. */
  restore(t: TableName, id: string): Promise<void>;
  /** The record, trashed or not; a tombstone counts as missing. */
  get<T extends TableName>(t: T, id: string): Promise<RecordOf<T> | undefined>;
  /** Live records, or with `trashed: true` the trashed ones. Tombstones are never listed. No particular order. */
  list<T extends TableName>(t: T, o?: { trashed?: boolean }): Promise<RecordOf<T>[]>;
  /** Queued ops still waiting to be uploaded (failed ones excluded). */
  pendingCount(): Promise<number>;
  failedOps(): Promise<QueuedOp[]>;
  /**
   * Puts failed ops back in the queue (clears `failed`), in one transaction; seq order and every other field stay.
   * With `onlyNetworkLike`, only ops whose failure reason reads like a lost connection. Returns how many.
   * Retrying an op the server really refused is harmless: the next sync marks it failed again.
   */
  retryFailed(o?: { onlyNetworkLike?: boolean }): Promise<number>;
  /**
   * Throws away one failed op, in one transaction. If no other pending or failed op is left for the same record, the
   * local copy goes too, so the next full pull brings the server's version back. With `resetCursor`, the sync cursor is
   * set to 0 in the same transaction. Throws when the op is missing or
   * still pending (not failed). The caller resets the sync cursor and syncs.
   */
  discardFailed(seq: number, o?: { resetCursor?: boolean }): Promise<void>;
  /**
   * Called after every successful write, with the table whose records changed (null when only the queue did:
   * retryFailed). Optional for the listener's sake: a stand-in Repo may call it without one, which means "unknown".
   * Returns the unsubscribe function.
   */
  onChange(fn: (table?: TableName | null) => void): () => void;
  search(q: string, o?: SearchOptions): Promise<SearchResult>;
}

const QUEUE = 'queue';

// Per-table rules. Content fields (the keys of TABLE_DEFAULTS) are the ones the client may write; everything
// else on a record (`CommonFields`) is set by the repo or by the server. A later table adds its own entry here.
interface TableSpec {
  defaults(): Record<string, unknown>;
  /**
   * Checks a whole record's content: a new record (`changed` absent), or a stored one with an edit applied (`changed`
   * is the edit's keys).
   */
  validate(fields: Record<string, unknown>, changed?: ReadonlySet<string>): void;
}

const SPECS: Record<TableName, TableSpec> = {
  todos: {
    defaults: () => defaultsOf('todos') as unknown as Record<string, unknown>,
    validate: (f) => validateTodoFields(f as Partial<TodoFields>),
  },
  notes: {
    defaults: () => defaultsOf('notes') as unknown as Record<string, unknown>,
    validate: (f) => validateNoteFields(f as unknown as NoteFields),
  },
  journal: {
    defaults: () => defaultsOf('journal') as unknown as Record<string, unknown>,
    validate: (f) => validateJournalFields(f as unknown as JournalFields),
  },
  events: {
    defaults: () => defaultsOf('events') as unknown as Record<string, unknown>,
    validate: (f, changed) => validateEventFields(f as unknown as EventFields, { changed }),
  },
  event_overrides: {
    defaults: () => defaultsOf('event_overrides') as unknown as Record<string, unknown>,
    validate: (f) => validateOverrideFields(f as unknown as OverrideFields),
  },
  record_tables: {
    defaults: () => defaultsOf('record_tables') as unknown as Record<string, unknown>,
    validate: (f) => validateRecordTableFields(f as unknown as RecordTableFields),
  },
  record_rows: {
    defaults: () => defaultsOf('record_rows') as unknown as Record<string, unknown>,
    validate: (f) => validateRecordRowFields(f as unknown as RecordRowFields),
  },
};

/** Only the table's content fields, and only the ones that are set. */
function contentOf(t: TableName, input: object): Record<string, unknown> {
  const given = input as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of contentKeys(t)) {
    if (given[key] !== undefined) out[key] = given[key];
  }
  return out;
}

type StoredRecord = CommonFields & Record<string, unknown>;

// The one place where the table-agnostic stored shape becomes the caller's table-specific type.
// Every record in a table's store was written by this repo (or the sync engine) in that table's shape.
const typed = <T extends TableName>(r: StoredRecord): RecordOf<T> => r as unknown as RecordOf<T>;

type WriteTx = IDBPTransaction<unknown, string[], 'readwrite'>;

// Thrown from inside a write when the record's state or its merged content forbids it. Not storage failures, so
// `write` passes them through.
const STATE_ERRORS = [TrashedRecordError, PurgedRecordError, RecordNotFoundError, RecordExistsError, InvalidRecordError];

export function createRepo(db: LocalDb, deps: RepoDeps): Repo {
  const now = deps.now ?? (() => new Date());
  const makeId = deps.newId ?? defaultNewId;
  const listeners = new Set<(table: TableName | null) => void>();
  // The normalized text of each searched record, kept while its rev is the same (plan decision 7).
  const searchCache: SearchTextCache = new Map();

  function notify(table: TableName | null): void {
    for (const fn of [...listeners]) {
      // The write already succeeded; a broken listener must not turn it into a failure.
      try {
        fn(table);
      } catch (e) {
        console.error('Repo onChange listener failed', e);
      }
    }
  }

  /**
   * Runs `body` in one transaction over the table and the queue, so a record write
   * and its queue entry are saved together or not at all. `changed: false` marks a
   * no-op: nothing was written, so listeners are not told.
   */
  async function write<R>(t: TableName, body: (tx: WriteTx) => Promise<{ result: R; changed: boolean }>): Promise<R> {
    let tx: WriteTx;
    try {
      tx = db.raw.transaction([t, QUEUE], 'readwrite');
    } catch (cause) {
      throw new LocalWriteError('Could not save to local storage', { cause });
    }
    // Failures are reported through the awaits below; this keeps the same rejection from also being "unhandled".
    tx.done.catch(() => {});

    let out: { result: R; changed: boolean };
    try {
      out = await body(tx);
      await tx.done;
    } catch (e) {
      try {
        tx.abort();
      } catch {
        // already finished or aborted
      }
      await tx.done.catch(() => {});
      if (STATE_ERRORS.some((C) => e instanceof C)) throw e;
      throw new LocalWriteError('Could not save to local storage', { cause: e });
    }
    if (out.changed) notify(t);
    return out.result;
  }

  /** The stored record behind an edit, or the error that says why it cannot be edited. */
  async function load(tx: WriteTx, t: TableName, id: string): Promise<StoredRecord> {
    const current: StoredRecord | undefined = await tx.objectStore(t).get(id);
    if (!current) throw new RecordNotFoundError(`No ${t} record with id ${id}`);
    if (current.purged_at !== null) throw new PurgedRecordError(`The ${t} record ${id} was purged`);
    return current;
  }

  function enqueue(tx: WriteTx, t: TableName, id: string, kind: OpKind, base_rev: number | null, fields: Record<string, unknown>) {
    const op: Omit<QueuedOp, 'seq'> = { op_id: makeId(), table: t, id, kind, base_rev, fields, failed: null };
    return tx.objectStore(QUEUE).add(op);
  }

  async function setTrashed(t: TableName, id: string, trashed: boolean): Promise<void> {
    return write(t, async (tx) => {
      const current = await load(tx, t, id);
      // Already in the wanted state; the server keeps the original `deleted_at` in that case too.
      if ((current.deleted_at !== null) === trashed) return { result: undefined, changed: false };
      const ts = now().toISOString();
      await tx.objectStore(t).put({ ...current, deleted_at: trashed ? ts : null, updated_at: ts });
      await enqueue(tx, t, id, trashed ? 'delete' : 'restore', current.rev, {});
      return { result: undefined, changed: true };
    });
  }

  return {
    async create<T extends TableName>(t: T, f: NewFields<T>, o?: CreateOptions): Promise<RecordOf<T>> {
      if (o?.id !== undefined) {
        if (!GIVEN_ID_TABLES.includes(t)) throw new Error(`A given id is not allowed for ${t}`);
        if (typeof o.id !== 'string' || !isUuid(o.id)) throw new InvalidRecordError('id must be a UUID');
        // Ids are compared as text everywhere, so there is one spelling: lowercase.
        if (o.id !== o.id.toLowerCase()) throw new InvalidRecordError('id must be lowercase');
      }
      const given = contentOf(t, f);
      const content = { ...SPECS[t].defaults(), ...given };
      SPECS[t].validate(content);
      const id = o?.id ?? makeId();
      const ts = now().toISOString();
      const record: StoredRecord = {
        ...content,
        id,
        user_id: deps.userId(),
        created_at: ts,
        updated_at: ts,
        rev: 0,
        deleted_at: null,
        purged_at: null,
      };
      return write(t, async (tx) => {
        const store = tx.objectStore(t);
        if (o?.id !== undefined && (await store.getKey(id)) !== undefined) {
          throw new RecordExistsError(`A ${t} record with id ${id} already exists`);
        }
        await store.add(record);
        // An override with a chosen id may meet the same override from another device on the server, where an insert
        // of an existing id writes only the columns it carries. So it carries only what the caller set: the other
        // device's fields survive, and a fresh insert takes the column defaults, the same values as the local record.
        await enqueue(tx, t, id, 'insert', null, { ...(o?.id !== undefined ? given : content), created_at: ts });
        return { result: typed<T>(record), changed: true };
      });
    },

    async update<T extends TableName>(t: T, id: string, changes: ChangesOf<T>, o?: UpdateOptions): Promise<RecordOf<T>> {
      const patch = contentOf(t, changes);
      return write(t, async (tx) => {
        const current = await load(tx, t, id);
        if (current.deleted_at !== null) throw new TrashedRecordError(`The ${t} record ${id} is in the trash`);
        if (Object.keys(patch).length === 0) return { result: typed<T>(current), changed: false };
        // What the edit leaves in each field: the patch's value, or for a MERGED_FIELDS field the stored keys with the
        // patch's laid on (decision 2). The queued op still carries the patch as given, nulls included.
        const edited = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, editedValue(t, k, current[k], v)]));
        // The whole record as it will be, not just the patch: a rule can span fields (an event's end and its stored
        // start). Synchronous, so the transaction stays open.
        SPECS[t].validate({ ...SPECS[t].defaults(), ...contentOf(t, current), ...edited }, new Set(Object.keys(patch)));
        // `rev` stays: it is the server's, and the op's base_rev tells the server which version this edit saw.
        const next: StoredRecord = { ...current, ...edited, updated_at: now().toISOString() };
        await tx.objectStore(t).put(next);
        await enqueue(tx, t, id, 'update', o?.baseRev === undefined ? current.rev : Math.min(o.baseRev, current.rev), patch);
        return { result: typed<T>(next), changed: true };
      });
    },

    remove: (t, id) => setTrashed(t, id, true),
    restore: (t, id) => setTrashed(t, id, false),

    async get<T extends TableName>(t: T, id: string): Promise<RecordOf<T> | undefined> {
      const record: StoredRecord | undefined = await db.raw.get(t, id);
      return record && record.purged_at === null ? typed<T>(record) : undefined;
    },

    async list<T extends TableName>(t: T, o?: { trashed?: boolean }): Promise<RecordOf<T>[]> {
      const trashed = o?.trashed === true;
      const records: StoredRecord[] = await db.raw.getAll(t);
      return records.filter((r) => r.purged_at === null && (r.deleted_at !== null) === trashed).map((r) => typed<T>(r));
    },

    async pendingCount(): Promise<number> {
      const queued: QueuedOp[] = await db.raw.getAll(QUEUE);
      return queued.filter((op) => op.failed === null).length;
    },

    async failedOps(): Promise<QueuedOp[]> {
      const queued: QueuedOp[] = await db.raw.getAll(QUEUE);
      return queued.filter((op) => op.failed !== null);
    },

    async retryFailed(o?: { onlyNetworkLike?: boolean }): Promise<number> {
      const tx = db.raw.transaction(QUEUE, 'readwrite');
      tx.done.catch(() => {});
      let count = 0;
      try {
        let cursor = await tx.store.openCursor();
        while (cursor) {
          const op = cursor.value as QueuedOp;
          if (op.failed !== null && (!o?.onlyNetworkLike || isNetworkLikeMessage(op.failed.reason))) {
            await cursor.update({ ...op, failed: null });
            count++;
          }
          cursor = await cursor.continue();
        }
        await tx.done;
      } catch (e) {
        try {
          tx.abort();
        } catch {
          // already finished or aborted
        }
        await tx.done.catch(() => {});
        throw new LocalWriteError('Could not save to local storage', { cause: e });
      }
      if (count > 0) notify(null);
      return count;
    },

    async discardFailed(seq: number, o?: { resetCursor?: boolean }): Promise<void> {
      let tx: WriteTx;
      try {
        tx = db.raw.transaction([...TABLES, QUEUE, 'meta'], 'readwrite');
      } catch (cause) {
        throw new LocalWriteError('Could not save to local storage', { cause });
      }
      tx.done.catch(() => {});
      let table: TableName | null = null;
      try {
        const queue = tx.objectStore(QUEUE);
        const op = (await queue.get(seq)) as QueuedOp | undefined;
        if (!op) throw new Error(`No queued op ${seq}`);
        table = op.table;
        if (op.failed === null) throw new Error(`Queued op ${seq} is pending, not failed`);
        await queue.delete(seq);
        const others = ((await queue.getAll()) as QueuedOp[]).some((o) => o.table === op.table && o.id === op.id);
        if (!others) await tx.objectStore(op.table).delete(op.id);
        if (o?.resetCursor) await tx.objectStore('meta').put(0, 'cursor');
        await tx.done;
      } catch (e) {
        try {
          tx.abort();
        } catch {
          // already finished or aborted
        }
        await tx.done.catch(() => {});
        if (e instanceof LocalWriteError) throw e;
        if (e instanceof Error && /^(No queued op|Queued op)/.test(e.message)) throw e;
        throw new LocalWriteError('Could not save to local storage', { cause: e });
      }
      notify(table);
    },

    onChange(fn) {
      // A fresh wrapper per call, so subscribing the same function twice gives two independent subscriptions.
      const listener = (table: TableName | null) => fn(table);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    async search(q, o) {
      const live = async <T extends TableName>(t: T): Promise<RecordOf<T>[]> => {
        const records: StoredRecord[] = await db.raw.getAll(t);
        return records.filter((r) => r.purged_at === null && r.deleted_at === null).map((r) => typed<T>(r));
      };
      const [todos, events, notes, journal, record_tables, record_rows] = await Promise.all([
        live('todos'), live('events'), live('notes'), live('journal'), live('record_tables'), live('record_rows'),
      ]);
      return searchRecords({ todos, events, notes, journal, record_tables, record_rows }, q, o, searchCache);
    },
  };
}
