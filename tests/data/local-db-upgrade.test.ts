import { openDB, type IDBPDatabase } from 'idb';
import { seedVersion1, seedVersion2, seedVersion3, seedVersion4, seedVersion5 } from '../helpers/version1-db';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openLocalDb, SCHEMA_VERSION, type LocalDb } from '../../src/data/local-db';
import { OWNER_SIGNED_IN, OWNER_USER_ID } from '../../src/data/owner';

// Every test uses its own database name so they never share state.
let n = 0;
const uniqueName = () => `upgrade-${++n}-${Math.random()}`;

const ID = '00000000-0000-4000-8000-0000000000d1';
const OWNER = '00000000-0000-4000-8000-0000000000a1';
const todo1 = {
  id: '00000000-0000-4000-8000-000000000101', user_id: OWNER, created_at: '2026-11-01T00:00:00.000Z',
  updated_at: '2026-11-02T00:00:00.000Z', rev: 812, deleted_at: null, purged_at: null,
  kind: 'todo', title: '买菜', done: false, priority: 'high', due_date: '2026-11-30', note: 'n',
  steps: [{ id: 's1', text: 'a', done: false }],
};
const op1 = {
  seq: 1, op_id: '00000000-0000-4000-8000-000000000201', table: 'todos', id: todo1.id, kind: 'update',
  base_rev: 812, fields: { title: '买菜' }, failed: null,
};
const op2 = { ...op1, seq: 2, op_id: '00000000-0000-4000-8000-000000000202', failed: { reason: 'title cannot be empty' } };

/** A stage 1 tab: version 1, no `blocking` handler, so it never closes its connection by itself. */
async function openVersion1WithoutHandlers(name: string): Promise<IDBPDatabase> {
  const db = await seedVersion1(name, { todos: [todo1], queue: [], meta: { db_id: ID, cursor: 5 } });
  return db;
}

async function bumpVersion(name: string, version: number): Promise<IDBPDatabase> {
  return openDB(name, version);
}

const opened: { close(): void }[] = [];
afterEach(() => {
  for (const d of opened.splice(0)) d.close();
});
const keep = <T extends { close(): void }>(d: T): T => {
  opened.push(d);
  return d;
};

describe('local db version 6', () => {
  it('SCHEMA_VERSION is 6', () => {
    expect(SCHEMA_VERSION).toBe(6);
  });

  it('upgrading a version 1 database straight to version 6 keeps todos, the queue, db_id, export date and owner, and resets the cursor', async () => {
    const name = uniqueName();
    const v1 = await seedVersion1(name, {
      todos: [todo1],
      queue: [op1, op2],
      meta: { db_id: ID, cursor: 812, last_export_at: '2026-11-20T00:00:00.000Z', [OWNER_USER_ID]: OWNER, [OWNER_SIGNED_IN]: true },
    });
    v1.close();

    const db = keep(await openLocalDb(name));
    expect(db.raw.version).toBe(6);
    expect(await db.raw.getAll('todos')).toEqual([todo1]);
    expect(await db.raw.getAll('queue')).toEqual([op1, op2]);
    expect(db.raw.objectStoreNames.contains('events')).toBe(true);
    expect(await db.raw.getAll('events')).toEqual([]);
    expect(db.raw.objectStoreNames.contains('event_overrides')).toBe(true);
    expect(await db.raw.getAll('event_overrides')).toEqual([]);
    expect(db.raw.objectStoreNames.contains('notes')).toBe(true);
    expect(await db.raw.getAll('notes')).toEqual([]);
    expect(await db.raw.getAll('journal')).toEqual([]);
    expect(await db.raw.getAll('record_tables')).toEqual([]);
    expect(await db.raw.getAll('record_rows')).toEqual([]);
    expect(await db.getMeta('cursor')).toBe(0);
    expect(db.dbId).toBe(ID);
    expect(await db.getMeta('db_id')).toBe(ID);
    expect(await db.getMeta('last_export_at')).toBe('2026-11-20T00:00:00.000Z');
    expect(await db.getMeta(OWNER_USER_ID)).toBe(OWNER);
    expect(await db.getMeta(OWNER_SIGNED_IN)).toBe(true);
    // The queue's auto-increment keeps counting after the existing ops.
    expect(await db.raw.add('queue', { op_id: 'next' })).toBe(3);
  });

  it('a later open at version 6 does not reset the cursor again', async () => {
    const name = uniqueName();
    (await seedVersion1(name, { todos: [], queue: [], meta: { db_id: ID, cursor: 9 } })).close();
    const a = await openLocalDb(name);
    await a.setMeta('cursor', 40);
    a.close();
    const b = keep(await openLocalDb(name));
    expect(await b.getMeta('cursor')).toBe(40);
  });

  it('a fresh install creates every store at version 6', async () => {
    const db = keep(await openLocalDb(uniqueName()));
    expect(db.raw.version).toBe(6);
    expect([...db.raw.objectStoreNames].sort()).toEqual(['event_overrides', 'events', 'journal', 'meta', 'notes', 'queue', 'record_rows', 'record_tables', 'todos']);
    expect(await db.getMeta('cursor')).toBe(0);
    const tx = db.raw.transaction(['events', 'event_overrides', 'notes']);
    expect(tx.objectStore('notes').keyPath).toBe('id');
    expect(tx.objectStore('events').keyPath).toBe('id');
    expect(tx.objectStore('event_overrides').keyPath).toBe('id');
    await tx.done;
  });

  it('an open connection is told to close when a newer version opens, and it closes', async () => {
    const name = uniqueName();
    const onVersionChange = vi.fn();
    const old: LocalDb = await openLocalDb(name, { onVersionChange }); // stands in for the old tab
    const newer = keep(await bumpVersion(name, SCHEMA_VERSION + 1));
    expect(newer.version).toBe(SCHEMA_VERSION + 1);
    expect(onVersionChange).toHaveBeenCalledTimes(1);
    // The connection is closed: it refuses new transactions.
    expect(() => old.raw.transaction('meta')).toThrow();
  });

  it('a stage 1 tab that never closes its connection makes the new version report blocked; it opens once that tab closes', async () => {
    const name = uniqueName();
    const old = await openVersion1WithoutHandlers(name);
    const onBlocked = vi.fn();
    const onVersionChange = vi.fn();
    const opening = openLocalDb(name, { onBlocked, onVersionChange });
    await vi.waitFor(() => expect(onBlocked).toHaveBeenCalledTimes(1));
    old.close();
    const db = keep(await opening);
    expect(db.raw.version).toBe(6);
    expect(db.dbId).toBe(ID);
    expect(await db.raw.getAll('todos')).toEqual([todo1]);
    expect(await db.getMeta('cursor')).toBe(0);
    expect(onVersionChange).not.toHaveBeenCalled();
  });

  it('upgrading a version 2 database keeps everything, adds event_overrides and notes and resets the cursor', async () => {
    const name = uniqueName();
    const event1 = {
      id: '00000000-0000-4000-8000-000000000301', user_id: OWNER, created_at: '2026-11-22T00:00:00.000Z',
      updated_at: '2026-11-23T00:00:00.000Z', rev: 900, deleted_at: null, purged_at: null,
      title: '会', all_day: false, starts_at: '2026-11-23T09:00', ends_at: '2026-11-23T10:00', tz: 'Asia/Shanghai',
      note: 'n', important: true, done: false, rrule: null,
    };
    const trashedEvent = { ...event1, id: '00000000-0000-4000-8000-000000000302', deleted_at: '2026-11-24T00:00:00.000Z' };
    const eventOp = {
      seq: 3, op_id: '00000000-0000-4000-8000-000000000203', table: 'events', id: event1.id, kind: 'insert',
      base_rev: null, fields: { title: '会' }, failed: null,
    };
    const failedEventOp = { ...eventOp, seq: 4, op_id: '00000000-0000-4000-8000-000000000204', kind: 'update', base_rev: 900, failed: { reason: 'network' } };
    const meta = {
      db_id: ID, cursor: 900, last_export_at: '2026-11-25T00:00:00.000Z', [OWNER_USER_ID]: OWNER, [OWNER_SIGNED_IN]: true,
      weather_city: { name: '上海', lat: 31.2, lon: 121.5 }, weather_cache: { at: '2026-11-27T00:00:00.000Z', days: [1, 2] },
      agenda_sort: 'priority',
    };
    const v2 = await seedVersion2(name, {
      todos: [todo1], events: [event1, trashedEvent], queue: [op1, op2, eventOp, failedEventOp], meta,
    });
    v2.close();

    const db = keep(await openLocalDb(name));
    expect(db.raw.version).toBe(6);
    expect([...db.raw.objectStoreNames].sort()).toEqual(['event_overrides', 'events', 'journal', 'meta', 'notes', 'queue', 'record_rows', 'record_tables', 'todos']);
    expect(await db.raw.getAll('event_overrides')).toEqual([]);
    expect(await db.raw.getAll('todos')).toEqual([todo1]);
    expect(await db.raw.getAll('events')).toEqual([event1, trashedEvent]);
    // Pending and failed ops alike, in seq order, untouched.
    expect(await db.raw.getAll('queue')).toEqual([op1, op2, eventOp, failedEventOp]);
    expect(db.dbId).toBe(ID);
    expect(await db.getMeta('cursor')).toBe(0);
    for (const [k, v] of Object.entries(meta)) if (k !== 'cursor') expect(await db.getMeta(k), k).toEqual(v);
    expect(await db.raw.add('queue', { op_id: 'next' })).toBe(5);
  });

  it('a later open at version 6 after a version 2 upgrade does not reset the cursor again', async () => {
    const name = uniqueName();
    (await seedVersion2(name, { todos: [], events: [], queue: [], meta: { db_id: ID, cursor: 9 } })).close();
    const a = await openLocalDb(name);
    expect(await a.getMeta('cursor')).toBe(0);
    await a.setMeta('cursor', 40);
    a.close();
    const b = keep(await openLocalDb(name));
    expect(await b.getMeta('cursor')).toBe(40);
  });

  it('a stage 2 tab that keeps version 2 open makes the version 6 open report blocked; it opens once that tab closes', async () => {
    const name = uniqueName();
    const old = await seedVersion2(name, { todos: [todo1], events: [], queue: [op1], meta: { db_id: ID, cursor: 7 } });
    const onBlocked = vi.fn();
    const opening = openLocalDb(name, { onBlocked });
    await vi.waitFor(() => expect(onBlocked).toHaveBeenCalledTimes(1));
    old.close();
    const db = keep(await opening);
    expect(db.raw.version).toBe(6);
    expect(await db.raw.getAll('todos')).toEqual([todo1]);
    expect(await db.raw.getAll('queue')).toEqual([op1]);
    expect(await db.getMeta('cursor')).toBe(0);
  });

  it('upgrading a version 3 database keeps everything, adds notes and resets the cursor', async () => {
    const name = uniqueName();
    const event1 = {
      id: '00000000-0000-4000-8000-000000000301', user_id: OWNER, created_at: '2026-11-22T00:00:00.000Z',
      updated_at: '2026-11-23T00:00:00.000Z', rev: 900, deleted_at: null, purged_at: null,
      title: '会', all_day: true, starts_at: '2026-11-23', ends_at: null, tz: null,
      note: 'n', important: true, done: false, rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO',
    };
    const override1 = {
      id: '00000000-0000-4000-8000-000000000401', user_id: OWNER, created_at: '2026-11-28T00:00:00.000Z',
      updated_at: '2026-11-28T00:00:00.000Z', rev: 950, deleted_at: null, purged_at: null,
      event_id: event1.id, occurrence_date: '2026-11-30', done: true, cancelled: false, title: null, starts_at: null, ends_at: null, note: null,
    };
    const eventOp = {
      seq: 3, op_id: '00000000-0000-4000-8000-000000000203', table: 'events', id: event1.id, kind: 'update',
      base_rev: 900, fields: { title: '会' }, failed: null,
    };
    const failedOverrideOp = {
      seq: 4, op_id: '00000000-0000-4000-8000-000000000204', table: 'event_overrides', id: override1.id, kind: 'insert',
      base_rev: null, fields: { done: true }, failed: { reason: 'network' },
    };
    const meta = {
      db_id: ID, cursor: 950, last_export_at: '2026-11-28T00:00:00.000Z', [OWNER_USER_ID]: OWNER, [OWNER_SIGNED_IN]: true,
      weather_city: { name: '上海', lat: 31.2, lon: 121.5 }, agenda_sort: 'priority',
    };
    const v3 = await seedVersion3(name, {
      todos: [todo1], events: [event1], event_overrides: [override1], queue: [op1, op2, eventOp, failedOverrideOp], meta,
    });
    v3.close();

    const db = keep(await openLocalDb(name));
    expect(db.raw.version).toBe(6);
    expect([...db.raw.objectStoreNames].sort()).toEqual(['event_overrides', 'events', 'journal', 'meta', 'notes', 'queue', 'record_rows', 'record_tables', 'todos']);
    expect(await db.raw.getAll('notes')).toEqual([]);
    expect(await db.raw.getAll('todos')).toEqual([todo1]);
    expect(await db.raw.getAll('events')).toEqual([event1]);
    expect(await db.raw.getAll('event_overrides')).toEqual([override1]);
    // Pending and failed ops alike, in seq order, untouched.
    expect(await db.raw.getAll('queue')).toEqual([op1, op2, eventOp, failedOverrideOp]);
    expect(db.dbId).toBe(ID);
    // An older version's pulls skipped notes rows but moved the cursor past them: download everything again.
    expect(await db.getMeta('cursor')).toBe(0);
    for (const [k, v] of Object.entries(meta)) if (k !== 'cursor') expect(await db.getMeta(k), k).toEqual(v);
    expect(await db.raw.add('queue', { op_id: 'next' })).toBe(5);
    // The new store works in one transaction with the others (what the sync engine does).
    const tx = db.raw.transaction(['todos', 'notes', 'events', 'event_overrides', 'queue', 'meta'], 'readwrite');
    await tx.objectStore('notes').put({ id: 'n1' });
    await tx.done;
    expect(await db.raw.getAll('notes')).toEqual([{ id: 'n1' }]);
  });

  it('a later open at version 6 after a version 3 upgrade does not reset the cursor again', async () => {
    const name = uniqueName();
    (await seedVersion3(name, { todos: [], events: [], event_overrides: [], queue: [], meta: { db_id: ID, cursor: 9 } })).close();
    const a = await openLocalDb(name);
    expect(await a.getMeta('cursor')).toBe(0);
    await a.setMeta('cursor', 40);
    a.close();
    const b = keep(await openLocalDb(name));
    expect(await b.getMeta('cursor')).toBe(40);
  });

  it('upgrading a version 4 database keeps everything, adds journal and resets the cursor', async () => {
    const name = uniqueName();
    const note1 = {
      id: '00000000-0000-4000-8000-000000000501', user_id: OWNER, created_at: '2026-11-29T00:00:00.000Z',
      updated_at: '2026-11-29T00:00:00.000Z', rev: 1000, deleted_at: null, purged_at: null,
      kind: 'note', title: 'n', body: 'b', checklist: [], color: null, pinned: false, labels: [], archived: false,
      origin: null, encrypted: false, crypto: null,
    };
    const noteOp = {
      seq: 3, op_id: '00000000-0000-4000-8000-000000000205', table: 'notes', id: note1.id, kind: 'update',
      base_rev: 1000, fields: { body: 'b' }, failed: { reason: 'network' },
    };
    const meta = { db_id: ID, cursor: 1000, last_export_at: '2026-11-30T00:00:00.000Z', [OWNER_USER_ID]: OWNER, [OWNER_SIGNED_IN]: true, agenda_sort: 'priority' };
    (await seedVersion4(name, { todos: [todo1], events: [], event_overrides: [], notes: [note1], queue: [op1, noteOp], meta })).close();

    const db = keep(await openLocalDb(name));
    expect(db.raw.version).toBe(6);
    expect([...db.raw.objectStoreNames].sort()).toEqual(['event_overrides', 'events', 'journal', 'meta', 'notes', 'queue', 'record_rows', 'record_tables', 'todos']);
    expect(await db.raw.getAll('journal')).toEqual([]);
    expect(await db.raw.getAll('notes')).toEqual([note1]);
    expect(await db.raw.getAll('todos')).toEqual([todo1]);
    expect(await db.raw.getAll('queue')).toEqual([op1, noteOp]);
    // Version 4 pulls skipped journal rows but moved the cursor past them: download everything again.
    expect(await db.getMeta('cursor')).toBe(0);
    for (const [k, v] of Object.entries(meta)) if (k !== 'cursor') expect(await db.getMeta(k), k).toEqual(v);
    expect(db.raw.transaction('journal').objectStore('journal').keyPath).toBe('id');
  });

  it('a later open at version 6 after a version 4 upgrade does not reset the cursor again', async () => {
    const name = uniqueName();
    (await seedVersion4(name, { todos: [], events: [], event_overrides: [], notes: [], queue: [], meta: { db_id: ID, cursor: 9 } })).close();
    const a = await openLocalDb(name);
    expect(await a.getMeta('cursor')).toBe(0);
    await a.setMeta('cursor', 40);
    a.close();
    const b = keep(await openLocalDb(name));
    expect(await b.getMeta('cursor')).toBe(40);
  });

  it('a stage 3 tab that keeps version 3 open makes the version 6 open report blocked; it opens once that tab closes', async () => {
    const name = uniqueName();
    const old = await seedVersion3(name, { todos: [todo1], events: [], event_overrides: [], queue: [op1], meta: { db_id: ID, cursor: 7 } });
    const onBlocked = vi.fn();
    const opening = openLocalDb(name, { onBlocked });
    await vi.waitFor(() => expect(onBlocked).toHaveBeenCalledTimes(1));
    old.close();
    const db = keep(await opening);
    expect(db.raw.version).toBe(6);
    expect(await db.raw.getAll('todos')).toEqual([todo1]);
    expect(await db.raw.getAll('queue')).toEqual([op1]);
    expect(await db.getMeta('cursor')).toBe(0);
  });
  it('upgrading v5 to v6 adds record_tables and record_rows and resets the cursor', async () => {
    const name = uniqueName();
    const entry = {
      id: '00000000-0000-4000-8000-000000000601', user_id: OWNER, created_at: '2026-12-01T00:00:00.000Z',
      updated_at: '2026-12-01T00:00:00.000Z', rev: 1200, deleted_at: null, purged_at: null,
      date: '2026-12-01', body: '今天', encrypted: false, crypto: null,
    };
    const journalOp = {
      seq: 3, op_id: '00000000-0000-4000-8000-000000000206', table: 'journal', id: entry.id, kind: 'update',
      base_rev: 1200, fields: { body: '今天' }, failed: null,
    };
    const meta = { db_id: ID, cursor: 1200, last_export_at: '2026-12-02T00:00:00.000Z', [OWNER_USER_ID]: OWNER, [OWNER_SIGNED_IN]: true, agenda_sort: 'priority' };
    (await seedVersion5(name, { todos: [todo1], notes: [], journal: [entry], events: [], event_overrides: [], queue: [op1, op2, journalOp], meta })).close();

    const db = keep(await openLocalDb(name));
    expect(db.raw.version).toBe(6);
    expect([...db.raw.objectStoreNames].sort()).toEqual(['event_overrides', 'events', 'journal', 'meta', 'notes', 'queue', 'record_rows', 'record_tables', 'todos']);
    expect(await db.raw.getAll('record_tables')).toEqual([]);
    expect(await db.raw.getAll('record_rows')).toEqual([]);
    expect(await db.raw.getAll('journal')).toEqual([entry]);
    expect(await db.raw.getAll('todos')).toEqual([todo1]);
    // Pending and failed ops alike, in seq order, untouched.
    expect(await db.raw.getAll('queue')).toEqual([op1, op2, journalOp]);
    expect(db.dbId).toBe(ID);
    // Version 5 pulls skipped record rows but moved the cursor past them: download everything again.
    expect(await db.getMeta('cursor')).toBe(0);
    for (const [k, v] of Object.entries(meta)) if (k !== 'cursor') expect(await db.getMeta(k), k).toEqual(v);
    expect(await db.raw.add('queue', { op_id: 'next' })).toBe(4);
    // The new stores work in one transaction with the others (what the sync engine does).
    const tx = db.raw.transaction(['todos', 'notes', 'journal', 'events', 'event_overrides', 'record_tables', 'record_rows', 'queue', 'meta'], 'readwrite');
    expect(tx.objectStore('record_tables').keyPath).toBe('id');
    expect(tx.objectStore('record_rows').keyPath).toBe('id');
    await tx.objectStore('record_rows').put({ id: 'r1' });
    await tx.done;
    expect(await db.raw.getAll('record_rows')).toEqual([{ id: 'r1' }]);
  });

  it('a later open at version 6 after a version 5 upgrade does not reset the cursor again', async () => {
    const name = uniqueName();
    (await seedVersion5(name, { todos: [], notes: [], journal: [], events: [], event_overrides: [], queue: [], meta: { db_id: ID, cursor: 9 } })).close();
    const a = await openLocalDb(name);
    expect(await a.getMeta('cursor')).toBe(0);
    await a.setMeta('cursor', 40);
    a.close();
    const b = keep(await openLocalDb(name));
    expect(await b.getMeta('cursor')).toBe(40);
  });
});
