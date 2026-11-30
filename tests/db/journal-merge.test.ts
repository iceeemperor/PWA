// push_change on the journal (stage 5, plan decisions 1, 3 and 8): a second entry for a day that already has a live
// one is merged into it (no conflict, merged: true); a trashed entry is dropped and kept as a copy titled by its date;
// a restore that would give a day two live entries is invalid.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, rowOf as rowOfRaw, TEST_USER_A as A, TEST_USER_B as B, type TestDb } from './harness';

type Row = Record<string, any>;
type Kind = 'insert' | 'update' | 'delete' | 'restore';

let t: TestDb;
let J1: string;
let J2: string;
beforeEach(async () => { t = await createTestDb(); J1 = randomUUID(); J2 = randomUUID(); });
afterEach(async () => { await t.pg.close(); });

const SEP = '\n\n---\n\n';

/** push_change as A, with the pushing device's time zone. */
async function push(table: string, o: { kind: Kind; id: string; base_rev?: number | null; fields?: Row; op_id?: string }): Promise<Row> {
  await t.asUser(A);
  const op = { op_id: randomUUID(), base_rev: null, fields: {}, tz: 'Asia/Shanghai', ...o };
  return (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', [table, JSON.stringify(op)])).rows[0].r;
}
async function rows(table: string, where: string, args: unknown[] = []): Promise<Row[]> {
  await t.asRole('postgres');
  return (await t.pg.query<Row>(`select * from ${table} where ${where} order by created_at, id`, args)).rows;
}
const journalRow = (id: string) => rowOfRaw(t, id, 'journal');
const copiesOf = () => rows('notes', 'origin is not null');

describe('journal: same-day merge', () => {
  it('the same id inserted twice for one day: the second body is appended under a rule, no conflict', async () => {
    await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '手机写的' } });
    const r = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '电脑写的' } });
    expect(r).toMatchObject({ status: 'applied', conflict: false, copies: 0, merged: true,
      record: { id: J1, body: '手机写的' + SEP + '电脑写的' } });
    expect(await journalRow(J1)).toMatchObject({ body: '手机写的' + SEP + '电脑写的' });
    expect(Number(r.rev)).toBe(Number((await journalRow(J1)).rev));
    expect(await copiesOf()).toHaveLength(0);
  });

  it('another id for a taken day merges into the live entry and leaves no row for the pushed id', async () => {
    const a = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '手机写的' } });
    const r = await push('journal', { kind: 'insert', id: J2, fields: { date: '2026-11-30', body: '电脑写的' } });
    expect(r).toMatchObject({ status: 'applied', conflict: false, copies: 0, merged: true, message: null,
      record: { id: J1, date: '2026-11-30', body: '手机写的' + SEP + '电脑写的' } });
    expect(Number(r.rev)).toBeGreaterThan(Number(a.rev));
    expect(await rows('journal', 'id = $1', [J2])).toHaveLength(0);
    expect(await rows('journal', 'true')).toHaveLength(1);
  });

  it.each([
    ['the incoming body is blank', '已有', ' \n　 ', '已有'],
    ['the bodies are the same', '一样', '一样', '一样'],
    ['the stored body is blank', '\n ', '新的', '新的'],
    ['the stored body is empty', '', '新的', '新的'],
    ['both are blank', '  ', '\n', '  '],
    ['the stored body ends in whitespace (kept as is)', '旧的\n', '新的', '旧的\n' + SEP + '新的'],
  ])('merge edge: %s', async (_, stored, incoming, expected) => {
    const a = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: stored } });
    const r = await push('journal', { kind: 'insert', id: J2, fields: { date: '2026-11-30', body: incoming } });
    expect(r).toMatchObject({ status: 'applied', conflict: false, merged: true, record: { id: J1, body: expected } });
    if (expected === stored) expect(Number(r.rev)).toBe(Number(a.rev));
    expect(await journalRow(J1)).toMatchObject({ body: expected });
  });

  it('an insert without a body merges without changing anything', async () => {
    const a = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '已有' } });
    const r = await push('journal', { kind: 'insert', id: J2, fields: { date: '2026-11-30' } });
    expect(r).toMatchObject({ status: 'applied', merged: true, rev: a.rev, record: { id: J1, body: '已有' } });
  });

  it('a merging insert with a body of the wrong type is invalid and changes nothing', async () => {
    await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '已有' } });
    const r = await push('journal', { kind: 'insert', id: J2, fields: { date: '2026-11-30', body: 5 } });
    expect(r).toMatchObject({ status: 'invalid', merged: false, record: null });
    expect(await journalRow(J1)).toMatchObject({ body: '已有' });
  });

  it('replaying the merging op_id returns the same result and does not append twice', async () => {
    await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '手机写的' } });
    const o = { kind: 'insert' as const, id: J2, op_id: randomUUID(), fields: { date: '2026-11-30', body: '电脑写的' } };
    const r1 = await push('journal', o);
    const r2 = await push('journal', o);
    expect(r1).toMatchObject({ merged: true });
    expect(r2).toEqual(r1);
    expect(await journalRow(J1)).toMatchObject({ body: '手机写的' + SEP + '电脑写的' });
  });

  it('other days and other users are not merged', async () => {
    await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '一' } });
    expect(await push('journal', { kind: 'insert', id: J2, fields: { date: '2026-12-01', body: '二' } }))
      .toMatchObject({ status: 'applied', merged: false, record: { id: J2, body: '二' } });
    // User B, same day as A's entry: a separate entry of B's own.
    const JB = randomUUID();
    await t.asUser(B);
    const rb = (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['journal',
      JSON.stringify({ op_id: randomUUID(), id: JB, kind: 'insert', base_rev: null, fields: { date: '2026-11-30', body: 'B 的' } })])).rows[0].r;
    expect(rb).toMatchObject({ status: 'applied', merged: false, record: { id: JB, user_id: B, body: 'B 的' } });
    expect(await journalRow(J1)).toMatchObject({ body: '一', user_id: A });
  });

  it('a trashed entry of that day does not take merges: a new id is inserted', async () => {
    const a = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '旧的' } });
    await push('journal', { kind: 'delete', id: J1, base_rev: a.rev });
    expect(await push('journal', { kind: 'insert', id: J2, fields: { date: '2026-11-30', body: '新的' } }))
      .toMatchObject({ status: 'applied', merged: false, record: { id: J2, body: '新的' } });
  });

  it('an insert of a trashed id is merged into another live entry of that day (not dropped)', async () => {
    const a = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '旧的' } });
    await push('journal', { kind: 'delete', id: J1, base_rev: a.rev });
    await push('journal', { kind: 'insert', id: J2, fields: { date: '2026-11-30', body: '另一篇' } });
    expect(await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '迟到的' } }))
      .toMatchObject({ status: 'applied', merged: true, copies: 0, record: { id: J2, body: '另一篇' + SEP + '迟到的' } });
    expect((await journalRow(J1)).deleted_at).not.toBeNull();
  });

  it('an insert for a day with only a trashed entry of that id is dropped_trashed and saved as a copy titled by the date', async () => {
    const a = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '旧的' } });
    await push('journal', { kind: 'delete', id: J1, base_rev: a.rev });
    const r = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '迟到的' } });
    expect(r).toMatchObject({ status: 'dropped_trashed', merged: false, copies: 1 });
    const copies = await copiesOf();
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ kind: 'note', body: '迟到的', labels: [], checklist: [],
      origin: { source_table: 'journal', source_id: J1, source_label: '2026-11-30' } });
    expect(copies[0].title).toMatch(/^冲突副本：2026-11-30（\d{4}-\d{2}-\d{2} \d{2}:\d{2}）$/);
    expect(await journalRow(J1)).toMatchObject({ body: '旧的' });
  });

  it('a stale body update makes a copy titled 冲突副本：2026-11-30（…） with source_label 2026-11-30', async () => {
    const a = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: 'v1' } });
    await push('journal', { kind: 'update', id: J1, base_rev: a.rev, fields: { body: 'v2 from phone' } });
    const r = await push('journal', { kind: 'update', id: J1, base_rev: a.rev, fields: { body: 'v2 from pc' } });
    expect(r).toMatchObject({ status: 'applied', conflict: true, copies: 1, merged: false });
    const copies = await copiesOf();
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ kind: 'note', body: 'v2 from phone', labels: [], checklist: [], color: null,
      pinned: false, archived: false,
      origin: { source_table: 'journal', source_id: J1, source_label: '2026-11-30' } });
    expect(copies[0].title).toMatch(/^冲突副本：2026-11-30（\d{4}-\d{2}-\d{2} \d{2}:\d{2}）$/);
    expect(await journalRow(J1)).toMatchObject({ body: 'v2 from pc' });
  });

  it('restoring an entry whose day is taken is invalid with "date already has a journal entry"; nothing changes', async () => {
    const a = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '旧的' } });
    const d = await push('journal', { kind: 'delete', id: J1, base_rev: a.rev });
    await push('journal', { kind: 'insert', id: J2, fields: { date: '2026-11-30', body: '新的' } });
    const before = await journalRow(J1);
    const r = await push('journal', { kind: 'restore', id: J1, base_rev: d.rev });
    expect(r).toEqual({ status: 'invalid', conflict: false, rev: null, record: null, copies: 0, merged: false,
      message: 'date already has a journal entry' });
    expect(await journalRow(J1)).toEqual(before);
    expect(await journalRow(J2)).toMatchObject({ body: '新的', deleted_at: null });
  });

  it('restoring an entry whose day is free works', async () => {
    const a = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '旧的' } });
    const d = await push('journal', { kind: 'delete', id: J1, base_rev: a.rev });
    expect(await push('journal', { kind: 'restore', id: J1, base_rev: d.rev }))
      .toMatchObject({ status: 'applied', merged: false, record: { id: J1, deleted_at: null } });
  });

  it('todos, events and notes inserts are never merged', async () => {
    expect(await push('todos', { kind: 'insert', id: randomUUID(), fields: { title: 'a' } })).toMatchObject({ merged: false });
    expect(await push('notes', { kind: 'insert', id: randomUUID(), fields: { body: 'a' } })).toMatchObject({ merged: false });
    expect(await push('events', { kind: 'insert', id: randomUUID(),
      fields: { title: 'e', all_day: true, starts_at: '2026-11-30' } })).toMatchObject({ merged: false });
    expect(await push('todos', { kind: 'update', id: randomUUID(), fields: { title: 'a' } }))
      .toMatchObject({ status: 'invalid', merged: false });
  });
});

// Fix wave: the day lock. PGlite is one connection, so a real race cannot be run here; these tests check that a
// restore and an import hold the same per-day advisory lock the insert path takes (key uid:journal:date), inside the
// caller's transaction, and that the results are unchanged. The order is day lock, then row lock (see the migration).
describe('journal: the day lock', () => {
  /** Whether this backend holds the transaction-level advisory lock of A's day `date`. */
  async function dayLockHeld(q: { query: TestDb['pg']['query'] }, date: string): Promise<boolean> {
    const r = await q.query<{ n: number }>(
      `select count(*)::int as n
         from pg_locks l, (select hashtextextended($1 || ':journal:' || $2, 0) as k) h
        where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.objsubid = 1 and l.granted
          and l.classid::text::bigint = ((h.k >> 32) & 4294967295) and l.objid::text::bigint = (h.k & 4294967295)`,
      [A, date]);
    return r.rows[0].n === 1;
  }
  const opOf = (o: Row) => JSON.stringify({ op_id: randomUUID(), base_rev: null, fields: {}, tz: 'Asia/Shanghai', ...o });

  it('an insert takes the day lock (the key the others must match)', async () => {
    await t.asUser(A);
    const held = await t.pg.transaction(async (tx) => {
      await tx.query('select push_change($1, $2::jsonb)', ['journal', opOf({ kind: 'insert', id: J1, fields: { date: '2026-11-30', body: 'a' } })]);
      return dayLockHeld(tx, '2026-11-30');
    });
    expect(held).toBe(true);
  });

  it('a restore takes the day lock of the entry\'s date, and still works', async () => {
    const a = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '旧的' } });
    const d = await push('journal', { kind: 'delete', id: J1, base_rev: a.rev });
    await t.asUser(A);
    const [held, other, r] = await t.pg.transaction(async (tx) => {
      const res = (await tx.query<{ r: Row }>('select push_change($1, $2::jsonb) as r',
        ['journal', opOf({ kind: 'restore', id: J1, base_rev: d.rev })])).rows[0].r;
      return [await dayLockHeld(tx, '2026-11-30'), await dayLockHeld(tx, '2026-12-01'), res] as const;
    });
    expect(held).toBe(true);
    expect(other).toBe(false);
    expect(r).toMatchObject({ status: 'applied', record: { id: J1, deleted_at: null } });
  });

  it('a delete or update takes no day lock', async () => {
    const a = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: 'a' } });
    await t.asUser(A);
    const held = await t.pg.transaction(async (tx) => {
      await tx.query('select push_change($1, $2::jsonb)', ['journal', opOf({ kind: 'update', id: J1, base_rev: a.rev, fields: { body: 'b' } })]);
      return dayLockHeld(tx, '2026-11-30');
    });
    expect(held).toBe(false);
  });

  it('import_backup takes the day lock of each journal row that would be live, and the result is unchanged', async () => {
    await t.asUser(A);
    const payload = { tables: { journal: [
      { id: J1, date: '2026-11-30', body: 'x', deleted_at: null },
      { id: J2, date: '2026-12-02', body: 'y', deleted_at: '2026-11-30T01:00:00Z' },
    ] } };
    const [held30, held02, r] = await t.pg.transaction(async (tx) => {
      const res = (await tx.query<{ r: Row }>('select import_backup($1::jsonb, false) as r', [JSON.stringify(payload)])).rows[0].r;
      return [await dayLockHeld(tx, '2026-11-30'), await dayLockHeld(tx, '2026-12-02'), res] as const;
    });
    expect(held30).toBe(true);
    expect(held02).toBe(false); // a trashed row never collides
    expect(r).toEqual({ added: 2, restored: 0, skipped: {} });
  });
});

describe('journal: a merging insert refuses encryption', () => {
  it.each([
    ['encrypted true', { encrypted: true }],
    ['crypto set', { crypto: { v: 1 } }],
  ])('%s is invalid (as the CHECK makes a plain insert) and changes nothing', async (_, extra) => {
    // Without a live entry the CHECK refuses it.
    const plain = await push('journal', { kind: 'insert', id: J2, fields: { date: '2026-12-01', body: 'b', ...extra } });
    expect(plain).toMatchObject({ status: 'invalid', merged: false });
    await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '已有' } });
    const before = await journalRow(J1);
    const r = await push('journal', { kind: 'insert', id: J2, fields: { date: '2026-11-30', body: '新的', ...extra } });
    expect(r).toEqual({ status: 'invalid', conflict: false, rev: null, record: null, copies: 0, merged: false, message: plain.message });
    expect(await journalRow(J1)).toEqual(before);
  });

  it('encrypted false and crypto null still merge', async () => {
    await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: '已有' } });
    const r = await push('journal', { kind: 'insert', id: J2, fields: { date: '2026-11-30', body: '新的', encrypted: false, crypto: null } });
    expect(r).toMatchObject({ status: 'applied', merged: true, record: { id: J1, body: '已有' + SEP + '新的' } });
  });
});
