// Stage 3, Task 2: the cloud `event_overrides` table, the recurrence rule shape on `events`, the cascade purge of
// overrides with their event, and the import order (events before their overrides).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RRULE_SHAPE } from '../../src/calendar/rrule-subset';
import { createTestDb, MIGRATIONS_DIR, rowOf as rowOfRaw, trashAt as trashAtRaw, TEST_USER_A as A, TEST_USER_B as B, type TestDb } from './harness';

type Row = Record<string, any>;
type Kind = 'insert' | 'update' | 'delete' | 'restore';
type Page = { rows: { table: string; row: Row }[]; has_more: boolean };
type Summary = { added: number; restored: number; skipped: Record<string, number> };

const MIGRATION = '20261128000100_recurrence.sql';
const ZERO = '00000000-0000-0000-0000-000000000000';
/** The SQL DEFAULTs of the content columns. Task 3 adds the same object as TABLE_DEFAULTS.event_overrides. */
const OVERRIDE_DEFAULTS = {
  event_id: ZERO, occurrence_date: '', done: false, cancelled: false, title: null, starts_at: null, ends_at: null, note: null,
};
const OVERRIDE_KEYS = Object.keys(OVERRIDE_DEFAULTS);
const EVENT_DEFAULTS = { title: '', all_day: true, starts_at: '', ends_at: null, tz: null, note: '', important: false, done: false, rrule: null };

let t: TestDb;
let E: string;
let O: string;
beforeEach(async () => { t = await createTestDb(); E = randomUUID(); O = randomUUID(); });
afterEach(async () => { await t.pg.close(); });

const newId = () => randomUUID();
const op = (kind: Kind, rid: string, fields: Row, extra: Row = {}) =>
  ({ op_id: newId(), id: rid, kind, base_rev: null, fields, ...extra });
const insertEvent = (f: Row = {}, extra: Row = {}) => {
  const { id = E, ...fields } = f;
  return op('insert', id, { title: '晨会', all_day: true, starts_at: '2026-11-30', ...fields }, extra);
};
const insertOverride = (f: Row = {}, extra: Row = {}) => {
  const { id = O, ...fields } = f;
  return { ...op('insert', id, { event_id: E, occurrence_date: '2026-12-01', ...fields }, extra), table: 'event_overrides' };
};
const overrideRow = (rid: string) => rowOfRaw(t, rid, 'event_overrides');
const eventRow = (rid: string) => rowOfRaw(t, rid, 'events');
const content = (row: Row) => Object.fromEntries(OVERRIDE_KEYS.map(k => [k, row[k]]));

async function push(uid: string, o: Row): Promise<Row> {
  await t.asUser(uid);
  // `table` only picks the target; push_change ignores unknown keys of the op.
  const table = o.table ?? 'events';
  return (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', [table, JSON.stringify(o)])).rows[0].r;
}
async function pushTo(uid: string, table: string, o: Row): Promise<Row> {
  await t.asUser(uid);
  return (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', [table, JSON.stringify(o)])).rows[0].r;
}
async function pull(uid: string, since = 0, limit = 100): Promise<Page> {
  await t.asUser(uid);
  return (await t.pg.query<{ p: Page }>('select pull_changes($1, $2) as p', [since, limit])).rows[0].p;
}
async function purgeAsCron(): Promise<void> { await t.asRole('postgres'); await t.pg.query('select purge_expired()'); }
async function purgeAs(uid: string): Promise<void> { await t.asUser(uid); await t.pg.query('select purge_expired()'); }
async function overrideCount(): Promise<number> {
  await t.asRole('postgres');
  return Number((await t.pg.query<{ n: number }>('select count(*)::int as n from event_overrides')).rows[0].n);
}
async function imp(uid: string, tables: Row, restore = false): Promise<Summary> {
  await t.asUser(uid);
  return (await t.pg.query<{ r: Summary }>('select import_backup($1::jsonb, $2) as r', [JSON.stringify({ tables }), restore])).rows[0].r;
}
/** An event as it appears in an export file. */
const fileEvent = (over: Row = {}): Row => ({
  id: E, title: '晨会', all_day: true, starts_at: '2026-11-30', ends_at: null, tz: null, note: '', important: false, done: false,
  rrule: 'FREQ=DAILY;INTERVAL=1', created_at: '2025-01-01T00:00:00Z', updated_at: '2025-02-02T00:00:00Z', deleted_at: null, ...over,
});
/** An override as it appears in an export file. */
const fileOverride = (over: Row = {}): Row => ({
  id: O, event_id: E, occurrence_date: '2026-12-01', done: true, cancelled: false, title: null, starts_at: null, ends_at: null,
  note: null, created_at: '2025-01-01T00:00:00Z', updated_at: '2025-02-03T00:00:00Z', deleted_at: null, ...over,
});
/** Event E (and optionally override O) purged by the real purge. */
async function purgedEventWithOverride(): Promise<void> {
  expect((await push(A, insertEvent({ rrule: 'FREQ=DAILY;INTERVAL=1' }))).status).toBe('applied');
  expect((await push(A, insertOverride({ done: true }))).status).toBe('applied');
  await trashAtRaw(t, E, 31, 'events');
  await purgeAsCron();
  expect((await eventRow(E)).purged_at).not.toBeNull();
  expect((await overrideRow(O)).purged_at).not.toBeNull();
}

describe('event_overrides: the brief', () => {
  it('an override can be pushed, pulled, and a second insert with the same id overwrites its fields', async () => {
    expect((await push(A, insertEvent({ rrule: 'FREQ=DAILY;INTERVAL=1' }))).status).toBe('applied');
    expect((await push(A, insertOverride({ done: true }))).status).toBe('applied');
    const r = await push(A, insertOverride({ title: '改了' }, { op_id: newId() }));
    expect(r.status).toBe('applied');
    expect(await overrideRow(O)).toMatchObject({ done: true, title: '改了', event_id: E, occurrence_date: '2026-12-01' });
    const p = await pull(A);
    expect(p.rows.map(x => [x.table, x.row.id])).toEqual([['events', E], ['event_overrides', O]]);
    expect(p.rows[1].row).toMatchObject({ user_id: A, done: true, title: '改了' });
  });

  it('(event_id, occurrence_date) is unique among live rows: a second id for the same pair is invalid, not an error', async () => {
    expect((await push(A, insertEvent({ rrule: 'FREQ=DAILY;INTERVAL=1' }))).status).toBe('applied');
    expect((await push(A, insertOverride({ done: true }))).status).toBe('applied');
    const r = await push(A, insertOverride({ id: newId(), cancelled: true }));
    expect(r).toMatchObject({ status: 'invalid', conflict: false });
    expect(r.message).toMatch(/duplicate key|unique/);
    expect(await overrideCount()).toBe(1);
    // Another date, or the same pair for another user, is fine.
    expect((await push(A, insertOverride({ id: newId(), occurrence_date: '2026-12-02' }))).status).toBe('applied');
    expect((await push(B, insertOverride({ id: newId() }))).status).toBe('applied');
  });

  it.each([
    ['rrule shape', { rrule: 'FREQ=HOURLY' }],
    ['UNTIL and COUNT', { rrule: 'FREQ=DAILY;UNTIL=20301231;COUNT=3' }],
  ])('events reject %s', async (_n, f) => expect((await push(A, insertEvent(f))).status).toBe('invalid'));

  it('events accept every rule the client formats', async () => {
    for (const rrule of [
      'FREQ=DAILY;INTERVAL=1',
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE',
      'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31;COUNT=12',
      'FREQ=YEARLY;INTERVAL=1;UNTIL=20301231',
    ]) {
      const r = await push(A, insertEvent({ id: newId(), rrule }));
      expect(r.status, rrule).toBe('applied');
    }
  });

  it('purging an event purges its overrides in the same run, and an override of an already purged event is purged too', async () => {
    expect((await push(A, insertEvent({ rrule: 'FREQ=DAILY;INTERVAL=1' }))).status).toBe('applied');
    expect((await push(A, insertOverride({ done: true, title: 'x', note: 'n', starts_at: '2026-12-01' }))).status).toBe('applied');
    const before = await overrideRow(O);
    await trashAtRaw(t, E, 31, 'events');
    await purgeAsCron();
    const after = await overrideRow(O);
    expect(after.purged_at).toBeInstanceOf(Date);
    expect(Number(after.rev)).toBeGreaterThan(Number(before.rev));
    expect(content(after)).toEqual(OVERRIDE_DEFAULTS);
    expect(after.deleted_at).toEqual(before.deleted_at);

    // An override that reaches the server after its event became a tombstone is purged by the next run.
    const late = newId();
    await t.asRole('postgres');
    await t.pg.query(`insert into event_overrides (id, user_id, event_id, occurrence_date, done) values ($1, $2, $3, '2026-12-05', true)`, [late, A, E]);
    await purgeAsCron();
    expect(content(await overrideRow(late))).toEqual(OVERRIDE_DEFAULTS);
    expect((await overrideRow(late)).purged_at).toBeInstanceOf(Date);
  });

  it('import restores parents before children and rejects an override whose event is in neither the file nor the cloud', async () => {
    // The file lists the override first; it still works, because events are processed first.
    expect(await imp(A, { event_overrides: [fileOverride()], events: [fileEvent()] }))
      .toEqual({ added: 2, restored: 0, skipped: {} });
    expect(await overrideRow(O)).toMatchObject({ event_id: E, done: true, updated_at: new Date('2025-02-03T00:00:00Z') });

    // Missing reference: raises, and nothing of the file is written.
    const e2 = newId(); const o2 = newId(); const o3 = newId();
    await expect(imp(A, {
      events: [fileEvent({ id: e2 })],
      event_overrides: [fileOverride({ id: o2, event_id: e2 }), fileOverride({ id: o3, event_id: newId() })],
    })).rejects.toThrow(/event_id/);
    await t.asRole('postgres');
    expect((await t.pg.query('select id from events where id = $1', [e2])).rows).toEqual([]);
    expect(await overrideCount()).toBe(1);

    // An event already in the cloud (this user's) is a valid reference.
    expect(await imp(A, { event_overrides: [fileOverride({ id: o2, occurrence_date: '2026-12-09' })] }))
      .toEqual({ added: 1, restored: 0, skipped: {} });
  });

  it('import skips an override whose parent is still a tombstone when restore is off', async () => {
    await purgedEventWithOverride();
    const fresh = newId();
    const r = await imp(A, {
      events: [fileEvent()],
      event_overrides: [fileOverride(), fileOverride({ id: fresh, occurrence_date: '2026-12-02' })],
    }, false);
    expect(r).toEqual({ added: 0, restored: 0, skipped: { purged: 1, purged_parent: 2 } });
    expect((await overrideRow(O)).purged_at).not.toBeNull();
    await t.asRole('postgres');
    expect((await t.pg.query('select id from event_overrides where id = $1', [fresh])).rows).toEqual([]);
  });

  it("authenticated can only select event_overrides; anon gets nothing; pull_changes never returns another user's overrides", async () => {
    await t.asRole('postgres');
    const privs = ['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger'];
    const granted = async (role: string) => {
      const out: string[] = [];
      for (const p of privs)
        if ((await t.pg.query<{ ok: boolean }>('select has_table_privilege($1, $2, $3) as ok', [role, 'public.event_overrides', p])).rows[0].ok) out.push(p);
      return out;
    };
    expect(await granted('authenticated')).toEqual(['select']);
    expect(await granted('anon')).toEqual([]);

    expect((await push(A, insertOverride())).status).toBe('applied');
    const theirs = newId();
    expect((await push(B, insertOverride({ id: theirs, title: 'B secret' }))).status).toBe('applied');
    await t.asUser(A);
    await expect(t.pg.query(`insert into event_overrides (id, occurrence_date) values ($1, '2026-12-01')`, [newId()])).rejects.toThrow(/permission denied for table event_overrides/);
    await expect(t.pg.query(`update event_overrides set done = true where id = $1`, [O])).rejects.toThrow(/permission denied/);
    await expect(t.pg.query('delete from event_overrides where id = $1', [O])).rejects.toThrow(/permission denied/);
    expect((await t.pg.query('select id from event_overrides')).rows).toEqual([{ id: O }]);
    await t.asRole('anon');
    await expect(t.pg.query('select * from event_overrides')).rejects.toThrow(/permission denied for table event_overrides/);

    // Even with RLS off, the pull is filtered by the caller.
    await t.asRole('postgres');
    await t.pg.exec('alter table event_overrides disable row level security');
    try {
      expect((await pull(A)).rows.map(r => r.row.id)).toEqual([O]);
      expect((await pull(B)).rows.map(r => r.row.id)).toEqual([theirs]);
    } finally {
      await t.asRole('postgres');
      await t.pg.exec('alter table event_overrides enable row level security');
    }
  });
});

describe('event_overrides: table shape and field rules', () => {
  it('a minimal row, purged, holds exactly the literal defaults; purge resets a full row to them', async () => {
    // Task 3 adds TABLE_DEFAULTS.event_overrides; until then the defaults are checked against this literal.
    await t.asRole('postgres');
    const cols = (await t.pg.query<{ c: string }>(
      `select column_name as c from information_schema.columns where table_schema = 'public' and table_name = 'event_overrides'
         and column_name not in ('id', 'user_id', 'created_at', 'updated_at', 'rev', 'deleted_at', 'purged_at') order by ordinal_position`)).rows.map(r => r.c);
    expect(cols).toEqual(OVERRIDE_KEYS);
    await t.pg.query('insert into event_overrides (id, user_id, purged_at) values ($1, $2, now())', [O, A]);
    expect(content(await overrideRow(O))).toEqual(OVERRIDE_DEFAULTS);

    const full = newId();
    await t.pg.query(
      `insert into event_overrides (id, user_id, event_id, occurrence_date, done, cancelled, title, starts_at, ends_at, note, deleted_at)
       values ($1, $2, $3, '2026-12-01', true, true, 't', '2026-12-01T09:00', '2026-12-01T10:00', 'n', now() - interval '31 days')`, [full, A, E]);
    await purgeAsCron();
    expect(content(await overrideRow(full))).toEqual(OVERRIDE_DEFAULTS);
  });

  it('common columns as events, no UNIQUE constraint, the partial unique index, the (user_id, rev) index and the trigger', async () => {
    await t.asRole('postgres');
    const common = (table: string) => t.pg.query<Row>(
      `select column_name, data_type, is_nullable, column_default from information_schema.columns
        where table_schema = 'public' and table_name = $1 order by ordinal_position limit 7`, [table]);
    expect((await common('event_overrides')).rows).toEqual((await common('events')).rows);
    expect((await t.pg.query(`select conname from pg_constraint where conrelid = 'public.event_overrides'::regclass and contype = 'u'`)).rows).toEqual([]);
    const idx = (await t.pg.query<Row>(`select indexdef from pg_indexes where schemaname = 'public' and tablename = 'event_overrides'`)).rows.map(r => r.indexdef);
    expect(idx.some(d => /\(user_id, rev\)/.test(d))).toBe(true);
    expect(idx.some(d => /UNIQUE INDEX .*\(user_id, event_id, occurrence_date\) WHERE \(\(deleted_at IS NULL\) AND \(purged_at IS NULL\)\)/.test(d))).toBe(true);
    const trig = (await t.pg.query(`select tgname from pg_trigger where tgrelid = 'public.event_overrides'::regclass and not tgisinternal`)).rows;
    expect(trig).toEqual([{ tgname: 'event_overrides_set_rev_and_updated_at' }]);
    expect((await t.pg.query(`select copy_fields from sync_tables where name = 'event_overrides'`)).rows).toEqual([{ copy_fields: [] }]);
    // No foreign key to events: the parent link is kept by the functions (a tombstone's event_id is the zero uuid).
    expect((await t.pg.query(`select conname from pg_constraint where conrelid = 'public.event_overrides'::regclass and contype = 'f' and confrelid = 'public.events'::regclass`)).rows).toEqual([]);
  });

  it('two tombstones of the same user, both reset to the default event_id and empty date, do not collide', async () => {
    await t.asRole('postgres');
    const o1 = newId(); const o2 = newId();
    await t.pg.query('insert into event_overrides (id, user_id, purged_at) values ($1, $2, now()), ($3, $2, now())', [o1, A, o2]);
    expect(content(await overrideRow(o1))).toEqual(OVERRIDE_DEFAULTS);
    expect(content(await overrideRow(o2))).toEqual(OVERRIDE_DEFAULTS);
    // And through the real purge: two overrides of two events on the same date, purged in one run.
    const e2 = newId();
    expect((await push(A, insertEvent())).status).toBe('applied');
    expect((await push(A, insertEvent({ id: e2 }))).status).toBe('applied');
    expect((await push(A, insertOverride())).status).toBe('applied');
    expect((await push(A, insertOverride({ id: newId(), event_id: e2 }))).status).toBe('applied');
    await trashAtRaw(t, E, 31, 'events'); await trashAtRaw(t, e2, 31, 'events');
    await purgeAsCron();
    await t.asRole('postgres');
    expect(Number((await t.pg.query<{ n: number }>(
      `select count(*)::int as n from event_overrides where purged_at is not null and event_id = $1 and occurrence_date = ''`, [ZERO])).rows[0].n)).toBe(4);
  });

  it('a trashed override does not block a new live one for the same pair; restoring the trashed one then is invalid', async () => {
    expect((await push(A, insertOverride())).status).toBe('applied');
    expect((await pushTo(A, 'event_overrides', op('delete', O, {}))).status).toBe('applied');
    const second = newId();
    expect((await push(A, insertOverride({ id: second }))).status).toBe('applied');
    expect((await pushTo(A, 'event_overrides', op('restore', O, {}))).status).toBe('invalid');
  });

  it.each([
    ['occurrence_date missing', {}, { occurrence_date: undefined }],
    ['occurrence_date with a time', { occurrence_date: '2026-12-01T09:00' }],
    ['occurrence_date empty', { occurrence_date: '' }],
    ['occurrence_date with a trailing newline', { occurrence_date: '2026-12-01\n' }],
    ['starts_at with seconds', { starts_at: '2026-12-01T09:00:00' }],
    ['starts_at hour 24', { starts_at: '2026-12-01T24:00' }],
    ['ends_at blank', { ends_at: '' }],
    ['blank title', { title: ' ' }],
    ['full-width blank title', { title: '　' }],
    ['done null', { done: null }],
    ['cancelled as a string', { cancelled: 'yes' }],
    ['event_id not a uuid', { event_id: 'nope' }],
    ['event_id null', { event_id: null }],
  ])('push_change rejects %s as invalid', async (_n, f: Row, drop: Row = {}) => {
    const o = insertOverride(f);
    for (const k of Object.keys(drop)) delete o.fields[k];
    const r = await push(A, o);
    expect(r.status).toBe('invalid');
    expect(await overrideCount()).toBe(0);
  });

  it('accepts null or a date or a local time in starts_at and ends_at, and a null or real title and note', async () => {
    const cases: Row[] = [
      { starts_at: '2026-12-01', ends_at: '2026-12-02' },
      { starts_at: '2026-12-01T09:00', ends_at: '2026-12-01T23:59' },
      { starts_at: null, ends_at: null, title: null, note: null },
      { title: '  改  ', note: '' },
      { cancelled: true, done: true },
    ];
    for (const [i, f] of cases.entries()) {
      const r = await push(A, insertOverride({ id: newId(), occurrence_date: `2026-12-1${i}`, ...f }));
      expect(r.status, JSON.stringify(f)).toBe('applied');
    }
  });

  it('four policies (DELETE matches nothing), RLS on', async () => {
    await t.asRole('postgres');
    const r = await t.pg.query<Row>(
      `select cmd, qual, with_check from pg_policies where schemaname = 'public' and tablename = 'event_overrides' order by cmd`);
    expect(r.rows.map(p => p.cmd)).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
    expect(r.rows[0].qual).toBe('false');
    for (const p of r.rows.filter(p => p.cmd === 'INSERT' || p.cmd === 'UPDATE')) expect(p.with_check).toMatch(/user_id = auth\.uid\(\)/);
    for (const p of r.rows.filter(p => p.cmd === 'SELECT' || p.cmd === 'UPDATE')) expect(p.qual).toMatch(/user_id = auth\.uid\(\)/);
  });

  it('the server owns rev, updated_at and user_id; created_at is in range', async () => {
    const r = await push(A, insertOverride({ created_at: '2025-01-01T00:00:00Z', user_id: B, rev: 999999 }));
    expect(r.status).toBe('applied');
    expect(await overrideRow(O)).toMatchObject({ user_id: A, created_at: new Date('2025-01-01T00:00:00Z') });
    expect((await push(A, insertOverride({ id: newId(), occurrence_date: '2026-12-03', created_at: '1999-12-31T23:59:59Z' }))).status).toBe('invalid');
  });
});

describe('events: the recurrence rule shape', () => {
  it('the migration replaces events_no_rrule_yet with events_rrule_shape', async () => {
    await t.asRole('postgres');
    const names = (await t.pg.query<{ conname: string }>(
      `select conname from pg_constraint where conrelid = 'public.events'::regclass and contype = 'c' order by conname`)).rows.map(r => r.conname);
    expect(names).toContain('events_rrule_shape');
    expect(names).not.toContain('events_no_rrule_yet');
  });

  it('the regex literal in the migration equals RRULE_SHAPE.source exactly', () => {
    const sql = readFileSync(join(MIGRATIONS_DIR, MIGRATION), 'utf8');
    const m = /constraint events_rrule_shape\s+check\s*\(purged_at is not null or rrule is null or rrule ~ '((?:[^']|'')*)'\)/.exec(sql);
    expect(m).not.toBeNull();
    // A quote inside a SQL string literal is doubled; undo that to get the regex the database sees.
    expect(m![1].replace(/''/g, "'")).toBe(RRULE_SHAPE.source);
  });

  it('the stored CHECK carries the same regex (round trip through the database)', async () => {
    await t.asRole('postgres');
    const def = (await t.pg.query<{ d: string }>(
      `select pg_get_constraintdef(oid) as d from pg_constraint where conrelid = 'public.events'::regclass and conname = 'events_rrule_shape'`)).rows[0].d;
    expect(def).toContain(`'${RRULE_SHAPE.source.replace(/'/g, "''")}'`);
  });

  it('agrees with RRULE_SHAPE on accepted and rejected strings', async () => {
    const cases = [
      'FREQ=DAILY;INTERVAL=1', 'FREQ=DAILY;INTERVAL=99;COUNT=999', 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR,SA,SU',
      'FREQ=WEEKLY;INTERVAL=1;BYDAY=SU', 'FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=1;UNTIL=20270101',
      '', 'FREQ=DAILY', 'FREQ=DAILY;INTERVAL=01', 'FREQ=DAILY;INTERVAL=100', 'FREQ=DAILY;INTERVAL=1;COUNT=0',
      'FREQ=WEEKLY;INTERVAL=1;BYDAY=WE,MO', 'FREQ=DAILY;INTERVAL=1;BYDAY=MO', 'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=32',
      'FREQ=DAILY;INTERVAL=1\n', 'RRULE:FREQ=DAILY;INTERVAL=1', 'freq=daily;interval=1',
      'FREQ=DAILY;INTERVAL=1;COUNT=3;UNTIL=20301231', 'FREQ=YEARLY;INTERVAL=1;UNTIL=2030123',
    ];
    for (const rrule of cases) {
      const r = await push(A, insertEvent({ id: newId(), rrule }));
      expect(r.status, JSON.stringify(rrule)).toBe(RRULE_SHAPE.test(rrule) ? 'applied' : 'invalid');
    }
  });

  it('an event tombstone with the default (null) rule still passes, and a purged repeating event resets to null', async () => {
    expect((await push(A, insertEvent({ rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO' }))).status).toBe('applied');
    await trashAtRaw(t, E, 31, 'events');
    await purgeAsCron();
    const after = await eventRow(E);
    expect(Object.fromEntries(Object.keys(EVENT_DEFAULTS).map(k => [k, after[k]]))).toEqual(EVENT_DEFAULTS);
  });
});

describe('purge_expired: cascade to overrides, beyond the brief', () => {
  it('leaves an override alone whose event never existed, or is live, or only in the trash', async () => {
    const orphan = newId(); const ofLive = newId(); const ofTrashed = newId(); const trashedEvent = newId();
    expect((await push(A, insertEvent())).status).toBe('applied');
    expect((await push(A, insertEvent({ id: trashedEvent }))).status).toBe('applied');
    await trashAtRaw(t, trashedEvent, 5, 'events');
    expect((await push(A, insertOverride({ id: orphan, event_id: newId() }))).status).toBe('applied');
    expect((await push(A, insertOverride({ id: ofLive }))).status).toBe('applied');
    expect((await push(A, insertOverride({ id: ofTrashed, event_id: trashedEvent }))).status).toBe('applied');
    await purgeAsCron();
    for (const o of [orphan, ofLive, ofTrashed]) expect((await overrideRow(o)).purged_at, o).toBeNull();
  });

  it('a signed-in purge cascades only for the caller; cron cascades for everyone', async () => {
    const eb = newId(); const ob = newId();
    expect((await push(A, insertEvent())).status).toBe('applied');
    expect((await push(A, insertOverride())).status).toBe('applied');
    expect((await push(B, insertEvent({ id: eb }))).status).toBe('applied');
    expect((await push(B, insertOverride({ id: ob, event_id: eb }))).status).toBe('applied');
    await trashAtRaw(t, E, 31, 'events'); await trashAtRaw(t, eb, 31, 'events');
    await purgeAs(A);
    expect((await overrideRow(O)).purged_at).not.toBeNull();
    expect((await overrideRow(ob)).purged_at).toBeNull();
    await purgeAsCron();
    expect((await overrideRow(ob)).purged_at).not.toBeNull();
  });

  it("a signed-in purge never cascades into another user's overrides, even of an event that is already a tombstone", async () => {
    const eb = newId(); const ob = newId();
    expect((await push(B, insertEvent({ id: eb }))).status).toBe('applied');
    await trashAtRaw(t, eb, 31, 'events');
    await purgeAsCron();
    // B's override arrives after B's event was purged; A's purge must leave it for B's (or cron's) run.
    await t.asRole('postgres');
    await t.pg.query(`insert into event_overrides (id, user_id, event_id, occurrence_date) values ($1, $2, $3, '2026-12-01')`, [ob, B, eb]);
    await purgeAs(A);
    expect((await overrideRow(ob)).purged_at).toBeNull();
    await purgeAs(B);
    expect((await overrideRow(ob)).purged_at).not.toBeNull();
  });

  it("another user's purged event does not purge my override that happens to carry its id", async () => {
    const mine = newId();
    expect((await push(B, insertEvent())).status).toBe('applied');
    expect((await push(A, insertOverride({ id: mine }))).status).toBe('applied');
    await trashAtRaw(t, E, 31, 'events');
    await purgeAsCron();
    expect((await eventRow(E)).purged_at).not.toBeNull();
    expect((await overrideRow(mine)).purged_at).toBeNull();
  });

  it('is idempotent: a second run leaves cascaded tombstones and their rev alone', async () => {
    await purgedEventWithOverride();
    const rev = Number((await overrideRow(O)).rev);
    await purgeAsCron();
    expect(Number((await overrideRow(O)).rev)).toBe(rev);
  });

  it('a push on a cascaded tombstone is dropped_purged, and the pull carries it', async () => {
    await purgedEventWithOverride();
    expect((await pushTo(A, 'event_overrides', op('update', O, { done: false }))).status).toBe('dropped_purged');
    const p = await pull(A);
    expect(p.rows.find(r => r.row.id === O)?.row).toMatchObject({ purged_at: expect.any(String), event_id: ZERO, occurrence_date: '' });
  });
});

describe('import_backup: event_overrides, beyond the brief', () => {
  it('with restore on, a restored parent brings its overrides back too', async () => {
    await purgedEventWithOverride();
    const r = await imp(A, { events: [fileEvent()], event_overrides: [fileOverride({ title: '那天' })] }, true);
    expect(r).toEqual({ added: 0, restored: 2, skipped: {} });
    expect(await eventRow(E)).toMatchObject({ purged_at: null, rrule: 'FREQ=DAILY;INTERVAL=1' });
    expect(await overrideRow(O)).toMatchObject({ purged_at: null, event_id: E, occurrence_date: '2026-12-01', done: true, title: '那天' });
    // And a new override of the restored parent is added.
    expect(await imp(A, { event_overrides: [fileOverride({ id: newId(), occurrence_date: '2026-12-07' })] }, true))
      .toEqual({ added: 1, restored: 0, skipped: {} });
  });

  it('with restore on, an override whose parent stays a tombstone (not in the file) is skipped as purged_parent', async () => {
    await purgedEventWithOverride();
    expect(await imp(A, { event_overrides: [fileOverride(), fileOverride({ id: newId(), occurrence_date: '2026-12-02' })] }, true))
      .toEqual({ added: 0, restored: 0, skipped: { purged_parent: 2 } });
  });

  it("an event id only another user has is not a valid reference", async () => {
    expect((await push(B, insertEvent())).status).toBe('applied');
    await expect(imp(A, { event_overrides: [fileOverride()] })).rejects.toThrow(/event_id/);
    expect(await overrideCount()).toBe(0);
  });

  it('the reference error rolls back events added earlier in the same import', async () => {
    await expect(imp(A, { events: [fileEvent()], event_overrides: [fileOverride({ event_id: newId() })], todos: [{ id: newId(), title: 't' }] })).rejects.toThrow();
    await t.asRole('postgres');
    expect((await t.pg.query('select id from events')).rows).toEqual([]);
    expect((await t.pg.query('select id from todos')).rows).toEqual([]);
  });

  it('an override that already exists is skipped as exists; an override with a bad field aborts the import', async () => {
    expect(await imp(A, { events: [fileEvent()], event_overrides: [fileOverride()] })).toMatchObject({ added: 2 });
    expect(await imp(A, { events: [fileEvent()], event_overrides: [fileOverride({ done: false })] }))
      .toEqual({ added: 0, restored: 0, skipped: { exists: 2 } });
    await expect(imp(A, { event_overrides: [fileOverride({ id: newId(), occurrence_date: '12/01/2026' })] })).rejects.toThrow(/check constraint/);
  });
});
