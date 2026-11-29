// The cloud `notes` table (stage 4): its push, pull, purge and privilege rules. The field rules themselves are in
// field-rules.test.ts (the same values through the client, the backup and the cloud).
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TABLE_DEFAULTS } from '../../src/domain/tables';
import { createTestDb, rowOf as rowOfRaw, trashAt as trashAtRaw, TEST_USER_A as A, TEST_USER_B as B, type TestDb } from './harness';

type Row = Record<string, any>;
type Kind = 'insert' | 'update' | 'delete' | 'restore';
type Page = { rows: { table: string; row: Row }[]; has_more: boolean };

let t: TestDb;
let N1: string;
beforeEach(async () => { t = await createTestDb(); N1 = randomUUID(); });
afterEach(async () => { await t.pg.close(); });

const rowOf = (rid: string) => rowOfRaw(t, rid, 'notes');
const op = (kind: Kind, rid: string, fields: Row, base_rev: number | null = null) =>
  ({ op_id: randomUUID(), id: rid, kind, base_rev, fields });
async function push(uid: string, o: Row): Promise<Row> {
  await t.asUser(uid);
  return (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['notes', JSON.stringify(o)])).rows[0].r;
}
async function pull(uid: string, since = 0, limit = 100): Promise<Page> {
  await t.asUser(uid);
  return (await t.pg.query<{ p: Page }>('select pull_changes($1, $2) as p', [since, limit])).rows[0].p;
}
async function purgeAsCron(): Promise<void> { await t.asRole('postgres'); await t.pg.query('select purge_expired()'); }
const content = (row: Row) => Object.fromEntries(Object.keys(TABLE_DEFAULTS.notes).map(k => [k, row[k]]));

describe('notes: the brief', () => {
  it('a signed-in user can only SELECT notes; writes go through push_change', async () => {
    await t.asRole('postgres');
    const can = async (role: string, priv: string) =>
      (await t.pg.query<{ ok: boolean }>('select has_table_privilege($1, $2, $3) as ok', [role, 'public.notes', priv])).rows[0].ok;
    const privs = ['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger'];
    const granted = async (role: string) => { const out: string[] = []; for (const p of privs) if (await can(role, p)) out.push(p); return out; };
    expect(await granted('authenticated')).toEqual(['select']);
    expect(await granted('anon')).toEqual([]);

    expect((await push(A, op('insert', N1, { kind: 'memo', body: 'x' }))).status).toBe('applied');
    await t.asUser(A);
    await expect(t.pg.query(`insert into notes (id, body) values ($1, 'x')`, [randomUUID()])).rejects.toThrow(/permission denied for table notes/);
    await expect(t.pg.query(`update notes set body = 'direct' where id = $1`, [N1])).rejects.toThrow(/permission denied for table notes/);
    await expect(t.pg.query('delete from notes where id = $1', [N1])).rejects.toThrow(/permission denied for table notes/);
    await expect(t.pg.query('truncate notes')).rejects.toThrow(/permission denied for table notes/);
    expect((await t.pg.query('select id from notes')).rows).toEqual([{ id: N1 }]);
    await t.asRole('anon');
    await expect(t.pg.query('select * from notes')).rejects.toThrow(/permission denied for table notes/);
    expect(await rowOf(N1)).toMatchObject({ body: 'x' });
  });

  it('an insert through push_change gets the defaults and a rev', async () => {
    const r = await push(A, op('insert', N1, { kind: 'memo', body: '买牛奶' }));
    expect(r.status).toBe('applied');
    expect(r.record).toMatchObject({
      kind: 'memo', title: '', body: '买牛奶', checklist: [], color: null, pinned: false, labels: [], archived: false,
      origin: null, encrypted: false, crypto: null, user_id: A,
    });
    expect(Number(r.rev)).toBeGreaterThan(0);
  });

  it('a note with every field set round-trips through push_change', async () => {
    const fields = {
      kind: 'note', title: '清单', body: '正文', checklist: [{ id: 'a', text: 'x', done: true }], color: 'green', pinned: true,
      labels: ['工作', 'a b'], archived: true,
      origin: { source_table: 'notes', source_id: randomUUID(), source_label: '旧标题', overwritten_at: '2026-11-29T00:00:00Z' },
    };
    const r = await push(A, op('insert', N1, fields));
    expect(r.status).toBe('applied');
    expect(r.record).toMatchObject(fields);
    const u = await push(A, op('update', N1, { color: null, labels: [], origin: null }, r.rev));
    expect(u).toMatchObject({ status: 'applied', conflict: false, record: { color: null, labels: [], origin: null, pinned: true } });
  });

  it('trash and restore work as for the other tables', async () => {
    const ins = await push(A, op('insert', N1, { body: 'x' }));
    const d = await push(A, op('delete', N1, {}, ins.rev));
    expect(d.status).toBe('applied'); expect(d.record.deleted_at).not.toBeNull();
    const s = await push(A, op('restore', N1, {}, d.rev));
    expect(s.status).toBe('applied'); expect(s.record.deleted_at).toBeNull();
  });

  it('purge_expired resets a note to the defaults and keeps the tombstone', async () => {
    const r = await push(A, op('insert', N1, {
      kind: 'memo', title: 'T', body: 'B', checklist: [{ id: 'a', text: 'x', done: false }], color: 'red', pinned: true,
      labels: ['l'], archived: true,
      origin: { source_table: 'todos', source_id: randomUUID(), source_label: 'o', overwritten_at: '2026-11-29T00:00:00Z' },
    }));
    expect(r.status).toBe('applied');
    await trashAtRaw(t, N1, 31, 'notes');
    const before = await rowOf(N1);
    await purgeAsCron();
    const after = await rowOf(N1);
    expect(after.purged_at).toBeInstanceOf(Date);
    expect(after.deleted_at).toEqual(before.deleted_at);
    expect(content(after)).toEqual(TABLE_DEFAULTS.notes);
    expect(Number(after.rev)).toBeGreaterThan(Number(before.rev));
    // The tombstone is still valid against every constraint (re-checked by touching the row).
    await t.asRole('postgres');
    await expect(t.pg.query('update notes set id = id where id = $1', [N1])).resolves.toBeTruthy();
  });

  it('pull_changes returns notes rows, only the caller\'s, next to the other tables', async () => {
    const todo = randomUUID();
    await t.asUser(A);
    await t.pg.query('select push_change($1, $2::jsonb)', ['todos', JSON.stringify(op('insert', todo, { title: 'td' }))]);
    expect((await push(A, op('insert', N1, { body: 'mine' }))).status).toBe('applied');
    expect((await push(B, op('insert', randomUUID(), { body: 'theirs' }))).status).toBe('applied');
    const p = await pull(A);
    expect(p.rows.map(r => [r.table, r.row.id])).toEqual([['todos', todo], ['notes', N1]]);
    expect(p.rows[1].row).toMatchObject({ user_id: A, body: 'mine', kind: 'note', labels: [], origin: null });
    expect(p.has_more).toBe(false);
  });
});

describe('notes: beyond the brief', () => {
  it('table shape: common columns as todos, the content columns in order with their defaults, no UNIQUE, index on (user_id, rev)', async () => {
    await t.asRole('postgres');
    const cols = (await t.pg.query<Row>(
      `select column_name, column_default, is_nullable from information_schema.columns
        where table_schema = 'public' and table_name = 'notes' order by ordinal_position`)).rows;
    expect(cols.map(c => c.column_name)).toEqual([
      'id', 'user_id', 'created_at', 'updated_at', 'rev', 'deleted_at', 'purged_at',
      'kind', 'title', 'body', 'checklist', 'color', 'pinned', 'labels', 'archived', 'origin', 'encrypted', 'crypto']);
    expect(Object.keys(TABLE_DEFAULTS.notes)).toEqual(cols.slice(7).map(c => c.column_name));
    const unique = (await t.pg.query(`select conname from pg_constraint where conrelid = 'public.notes'::regclass and contype = 'u'`)).rows;
    expect(unique).toEqual([]);
    const idx = (await t.pg.query<Row>(`select indexdef from pg_indexes where schemaname = 'public' and tablename = 'notes'`)).rows.map(r => r.indexdef);
    expect(idx.some(d => /\(user_id, rev\)/.test(d))).toBe(true);
    const trig = (await t.pg.query(`select tgname from pg_trigger where tgrelid = 'public.notes'::regclass and not tgisinternal`)).rows;
    expect(trig).toEqual([{ tgname: 'notes_set_rev_and_updated_at' }]);
  });

  it('notes has four policies (DELETE matches nothing) and sync_tables lists it with its copy fields', async () => {
    await t.asRole('postgres');
    const r = await t.pg.query<Row>(
      `select cmd, qual, with_check from pg_policies where schemaname = 'public' and tablename = 'notes' order by cmd`);
    expect(r.rows.map(p => p.cmd)).toEqual(['DELETE', 'INSERT', 'SELECT', 'UPDATE']);
    expect(r.rows[0].qual).toBe('false');
    for (const p of r.rows.filter(p => p.cmd === 'INSERT' || p.cmd === 'UPDATE')) expect(p.with_check).toMatch(/user_id = auth\.uid\(\)/);
    for (const p of r.rows.filter(p => p.cmd === 'SELECT' || p.cmd === 'UPDATE')) expect(p.qual).toMatch(/user_id = auth\.uid\(\)/);
    expect((await t.pg.query(`select copy_fields from sync_tables where name = 'notes'`)).rows).toEqual([{ copy_fields: ['title', 'body', 'checklist'] }]);
  });

  it('a rejected note leaves nothing behind and says why without echoing the value', async () => {
    const r = await push(A, op('insert', N1, { labels: ['secret-label', 'secret-label'] }));
    expect(r.status).toBe('invalid');
    expect(r.message).toBeTruthy();
    expect(r.message).not.toContain('secret-label');
    await t.asRole('postgres');
    expect((await t.pg.query('select count(*)::int as n from notes')).rows[0]).toEqual({ n: 0 });
  });

  it('an update that breaks a rule is invalid and leaves the row as it was', async () => {
    const r1 = await push(A, op('insert', N1, { labels: ['a'] }));
    const r2 = await push(A, op('update', N1, { labels: ['a', 'a'] }, r1.rev));
    expect(r2.status).toBe('invalid');
    expect(await rowOf(N1)).toMatchObject({ labels: ['a'] });
  });

  it('the helper functions and push_fields_problem are not callable by anon or authenticated', async () => {
    await t.asRole('postgres');
    for (const fn of ['notes_checklist_ok(jsonb)', 'notes_labels_ok(jsonb)', 'notes_origin_ok(jsonb)', 'push_fields_problem(text, jsonb, text[])']) {
      for (const role of ['anon', 'authenticated']) {
        const r = await t.pg.query<{ ok: boolean }>(`select has_function_privilege($1, $2, 'execute') as ok`, [role, `public.${fn}`]);
        expect(r.rows[0].ok, `${role} ${fn}`).toBe(false);
      }
    }
  });

  it('the helper functions are immutable and security-neutral (search_path pinned)', async () => {
    await t.asRole('postgres');
    const r = await t.pg.query<Row>(
      `select proname, provolatile, proconfig from pg_proc
        where pronamespace = 'public'::regnamespace and proname in ('notes_checklist_ok', 'notes_labels_ok', 'notes_origin_ok') order by proname`);
    expect(r.rows).toEqual(['notes_checklist_ok', 'notes_labels_ok', 'notes_origin_ok'].map(proname =>
      ({ proname, provolatile: 'i', proconfig: ['search_path=public, pg_temp'] })));
  });

  it('push_fields_problem still checks todos.steps as before', async () => {
    await t.asUser(A);
    const r = (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['todos',
      JSON.stringify(op('insert', randomUUID(), { title: 'x', steps: [{ id: 'a', text: 'x' }] }))])).rows[0].r;
    expect(r.status).toBe('invalid');
    expect(r.message).toMatch(/step/);
  });
});
