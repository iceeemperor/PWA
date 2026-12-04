// Stage 7, Task 2: the cloud `record_tables` and `record_rows` tables: privileges, the per-key merge of a row's cells
// and cell colours in push_change (decision 2), and rows purged with their table. The field rules themselves are in
// field-rules.test.ts; the import order and the parent check in import-backup.test.ts.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, rowOf as rowOfRaw, trashAt as trashAtRaw, TEST_USER_A as A, TEST_USER_B as B, type TestDb } from './harness';

type Row = Record<string, any>;
type Kind = 'insert' | 'update' | 'delete' | 'restore';
type RecordTable = 'record_tables' | 'record_rows';

let t: TestDb;
let T1: string;
let R1: string;
beforeEach(async () => { t = await createTestDb(); T1 = randomUUID(); R1 = randomUUID(); });
afterEach(async () => { await t.pg.close(); });

const op = (kind: Kind, rid: string, fields: Row, base_rev: number | null = null) =>
  ({ op_id: randomUUID(), id: rid, kind, base_rev, fields });
async function push(uid: string, table: RecordTable, o: Row): Promise<Row> {
  await t.asUser(uid);
  return (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', [table, JSON.stringify(o)])).rows[0].r;
}
const pushRow = (o: Row, uid = A) => push(uid, 'record_rows', o);
const pushTable = (o: Row, uid = A) => push(uid, 'record_tables', o);
async function purgeAsCron(): Promise<void> { await t.asRole('postgres'); await t.pg.query('select purge_expired()'); }
async function noteCount(): Promise<number> {
  await t.asRole('postgres');
  return Number((await t.pg.query<{ n: number }>('select count(*)::int as n from notes')).rows[0].n);
}
const rowOf = (id: string) => rowOfRaw(t, id, 'record_rows');
const tableOf = (id: string) => rowOfRaw(t, id, 'record_tables');
const newTable = (id: string, uid = A) => pushTable(op('insert', id, { name: '开销' }), uid);
const newRow = (id: string, fields: Row = {}, uid = A) => pushRow(op('insert', id, { table_id: T1, ...fields }), uid);

describe('record tables: the brief', () => {
  it('a signed-in user can only SELECT both tables; writes go through push_change', async () => {
    await t.asRole('postgres');
    const privs = ['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger'];
    for (const table of ['record_tables', 'record_rows']) {
      const granted = async (role: string) => {
        const out: string[] = [];
        for (const p of privs) {
          const r = await t.pg.query<{ ok: boolean }>('select has_table_privilege($1, $2, $3) as ok', [role, `public.${table}`, p]);
          if (r.rows[0].ok) out.push(p);
        }
        return out;
      };
      expect(await granted('authenticated'), table).toEqual(['select']);
      expect(await granted('anon'), table).toEqual([]);
    }

    expect((await newTable(T1)).status).toBe('applied');
    expect((await newRow(R1, { cells: { a: 1 } })).status).toBe('applied');
    await t.asUser(A);
    for (const [table, id] of [['record_tables', T1], ['record_rows', R1]]) {
      const denied = new RegExp(`permission denied for table ${table}`);
      await expect(t.pg.query(`insert into ${table} (id) values ($1)`, [randomUUID()])).rejects.toThrow(denied);
      await expect(t.pg.query(`update ${table} set updated_at = now() where id = $1`, [id])).rejects.toThrow(denied);
      await expect(t.pg.query(`delete from ${table} where id = $1`, [id])).rejects.toThrow(denied);
      expect((await t.pg.query(`select id from ${table}`)).rows).toEqual([{ id }]);
    }
    // Row-level security: B sees nothing of A's.
    await t.asUser(B);
    expect((await t.pg.query('select id from record_tables')).rows).toEqual([]);
    expect((await t.pg.query('select id from record_rows')).rows).toEqual([]);
    await t.asRole('anon');
    await expect(t.pg.query('select * from record_rows')).rejects.toThrow(/permission denied for table record_rows/);
  });

  it('both tables are in sync_tables with no copy fields, and have their indexes', async () => {
    await t.asRole('postgres');
    const s = await t.pg.query<{ name: string; copy_fields: string[] }>(
      `select name, copy_fields from sync_tables where name like 'record_%' order by name`);
    expect(s.rows).toEqual([{ name: 'record_rows', copy_fields: [] }, { name: 'record_tables', copy_fields: [] }]);
    const idx = await t.pg.query<{ indexdef: string }>(
      `select indexdef from pg_indexes where tablename in ('record_tables', 'record_rows') order by indexdef`);
    const defs = idx.rows.map((r) => r.indexdef.replace(/^.* USING btree /, ''));
    expect(defs).toEqual(expect.arrayContaining(['(user_id, rev)', '(user_id, table_id)']));
    expect(defs.filter((d) => d === '(user_id, rev)')).toHaveLength(2);
  });

  it('an update of one cell keeps the other cells; null clears a cell; nothing stores null', async () => {
    const ins = await newRow(R1, { cells: { a: 1, b: 'x' } });
    expect(ins.record.cells).toEqual({ a: 1, b: 'x' });
    const u1 = await pushRow(op('update', R1, { cells: { a: 2 } }, ins.rev));
    expect(u1).toMatchObject({ status: 'applied', conflict: false, record: { cells: { a: 2, b: 'x' } } });
    const u2 = await pushRow(op('update', R1, { cells: { b: null } }, u1.rev));
    expect(u2.record.cells).toEqual({ a: 2 });
    expect((await rowOf(R1)).cells).toEqual({ a: 2 });
    // Clearing a key that is not there, and an empty patch, change nothing.
    const u3 = await pushRow(op('update', R1, { cells: { zz: null } }, u2.rev));
    expect(u3.record.cells).toEqual({ a: 2 });
    const u4 = await pushRow(op('update', R1, { cells: {} }, u3.rev));
    expect(u4.record.cells).toEqual({ a: 2 });
    await t.asRole('postgres');
    const nulls = await t.pg.query(`select id from record_rows, jsonb_each(cells || cell_colors) e where e.value = 'null'::jsonb`);
    expect(nulls.rows).toEqual([]);
  });

  it('two stale updates of different cells both survive; of the same cell the later wins; no copy is made', async () => {
    const ins = await newRow(R1, { cells: { amount: 10, kind: '1', name: '午饭' } });
    // Both devices last saw ins.rev.
    const a = await pushRow(op('update', R1, { cells: { amount: 20 } }, ins.rev));
    const b = await pushRow(op('update', R1, { cells: { kind: '2' } }, ins.rev));
    expect(a).toMatchObject({ status: 'applied', conflict: false, copies: 0 });
    // Stale, but a merge by cell loses nothing: not a conflict (design 5).
    expect(b).toMatchObject({ status: 'applied', conflict: false, copies: 0 });
    expect(b.record.cells).toEqual({ amount: 20, kind: '2', name: '午饭' });
    const c = await pushRow(op('update', R1, { cells: { amount: 30 } }, ins.rev));
    expect(c).toMatchObject({ status: 'applied', conflict: false, copies: 0 });
    expect((await rowOf(R1)).cells).toEqual({ amount: 30, kind: '2', name: '午饭' });
    expect(await noteCount()).toBe(0);
  });

  it('a stale record_rows update is not a conflict; a stale record_tables update still is (replaced whole)', async () => {
    const ins = await newRow(R1, { cells: { a: 1 } });
    await pushRow(op('update', R1, { cells: { b: 2 } }, ins.rev));
    expect(await pushRow(op('update', R1, { row_color: 'red' }, ins.rev))).toMatchObject({ status: 'applied', conflict: false, copies: 0 });
    const tbl = await newTable(T1);
    await pushTable(op('update', T1, { name: '新名' }, tbl.rev));
    expect(await pushTable(op('update', T1, { name: '旧设备' }, tbl.rev))).toMatchObject({ status: 'applied', conflict: true, copies: 0 });
    expect(await noteCount()).toBe(0);
  });

  it('cell_colors merge the same way; row_color replaces', async () => {
    const ins = await newRow(R1, { cells: { a: 1 }, cell_colors: { a: 'red', b: 'blue' }, row_color: 'green' });
    const u1 = await pushRow(op('update', R1, { cell_colors: { a: 'teal', c: 'gray' }, row_color: 'yellow' }, ins.rev));
    expect(u1.record).toMatchObject({ cell_colors: { a: 'teal', b: 'blue', c: 'gray' }, row_color: 'yellow', cells: { a: 1 } });
    const u2 = await pushRow(op('update', R1, { cell_colors: { b: null }, row_color: null }, u1.rev));
    expect(u2.record).toMatchObject({ cell_colors: { a: 'teal', c: 'gray' }, row_color: null });
    // A colour outside the eight is refused after the merge as well.
    const bad = await pushRow(op('update', R1, { cell_colors: { a: 'pink' } }, u2.rev));
    expect(bad.status).toBe('invalid');
    expect((await rowOf(R1)).cell_colors).toEqual({ a: 'teal', c: 'gray' });
  });

  it('an insert of an id that is already live merges its cells the same way, as an update', async () => {
    await newRow(R1, { cells: { a: 1, b: 'x' }, cell_colors: { a: 'red' } });
    const again = await newRow(R1, { cells: { b: null, c: true }, cell_colors: { d: 'blue' } });
    expect(again).toMatchObject({ status: 'applied', copies: 0 });
    expect(again.record).toMatchObject({ cells: { a: 1, c: true }, cell_colors: { a: 'red', d: 'blue' } });
  });

  it('a merge that would break a rule is invalid and changes nothing (the merged row is checked)', async () => {
    const ins = await newRow(R1, { cells: { a: 1 } });
    for (const cells of [{ ['k'.repeat(41)]: 1 }, { a: { v: 1 } }, { a: '字'.repeat(2001) }]) {
      expect((await pushRow(op('update', R1, { cells }, ins.rev))).status).toBe('invalid');
    }
    // Not an object: replaced as it is, so refused, as the client's editedValue leaves it to the validator.
    expect((await pushRow(op('update', R1, { cells: [1] }, ins.rev))).status).toBe('invalid');
    expect((await pushRow(op('update', R1, { cells: null }, ins.rev))).status).toBe('invalid');
    expect((await rowOf(R1)).cells).toEqual({ a: 1 });
  });

  it('replaying an op_id returns the first result and merges nothing again', async () => {
    const ins = await newRow(R1, { cells: { a: 1, b: 2 } });
    const clear = op('update', R1, { cells: { a: null } }, ins.rev);
    const first = await pushRow(clear);
    expect(first.record.cells).toEqual({ b: 2 });
    const set = await pushRow(op('update', R1, { cells: { a: 5 } }, first.rev));
    expect(set.record.cells).toEqual({ a: 5, b: 2 });
    expect(await pushRow(clear)).toEqual(first);
    expect((await rowOf(R1)).cells).toEqual({ a: 5, b: 2 });
  });

  it('a stale edit of a trashed row is dropped, not merged, and makes no copy', async () => {
    const ins = await newRow(R1, { cells: { a: 1 } });
    const d = await pushRow(op('delete', R1, {}, ins.rev));
    const u = await pushRow(op('update', R1, { cells: { a: 2 } }, ins.rev));
    expect(u).toMatchObject({ status: 'dropped_trashed', copies: 0 });
    expect((await rowOf(R1)).cells).toEqual({ a: 1 });
    expect(Number((await rowOf(R1)).rev)).toBe(Number(d.rev));
  });
});

describe('record tables: the trash and the purge', () => {
  it('purge_expired purges the rows of a purged table, and only those', async () => {
    const T2 = randomUUID(); const R2 = randomUUID(); const R3 = randomUUID(); const R4 = randomUUID();
    const orphan = randomUUID(); const late = randomUUID(); const ofB = randomUUID();
    await newTable(T1);
    await newTable(T2);
    await newRow(R1, { cells: { a: 1 } });                       // T1, live
    await newRow(R2, { cells: { a: 2 } });                       // T1, trashed a day ago
    await trashAtRaw(t, R2, 1, 'record_rows');
    await newRow(R3, { table_id: T2, cells: { a: 3 } });         // T2, live
    await newRow(orphan, { table_id: randomUUID() });            // a table that never existed
    await newRow(ofB, {}, B);                                    // B's row naming A's table id
    await trashAtRaw(t, T1, 31, 'record_tables');
    await purgeAsCron();

    expect((await tableOf(T1)).purged_at).not.toBeNull();
    for (const id of [R1, R2]) {
      const r = await rowOf(id);
      expect(r.purged_at, id).not.toBeNull();
      // Reset to the defaults like any tombstone; deleted_at kept as it was.
      expect(r).toMatchObject({ table_id: '00000000-0000-0000-0000-000000000000', cells: {}, cell_colors: {}, row_color: null });
    }
    expect((await rowOf(R1)).deleted_at).toBeNull();
    expect((await rowOf(R2)).deleted_at).not.toBeNull();
    for (const id of [R3, orphan, ofB]) expect((await rowOf(id)).purged_at, id).toBeNull();
    expect((await tableOf(T2)).purged_at).toBeNull();

    // A row that reaches the cloud after its table was purged follows it on the next run.
    await t.asRole('postgres');
    await t.pg.query(`insert into record_rows (id, user_id, table_id) values ($1, $2, $3)`, [late, A, T1]);
    await t.pg.query(`insert into record_rows (id, user_id, table_id) values ($1, $2, $3)`, [R4, A, T2]);
    await purgeAsCron();
    expect((await rowOf(late)).purged_at).not.toBeNull();
    expect((await rowOf(R4)).purged_at).toBeNull();
  });

  it('a table only in the trash keeps its rows as they are', async () => {
    await newTable(T1);
    await newRow(R1, { cells: { a: 1 } });
    await trashAtRaw(t, T1, 29, 'record_tables');
    await purgeAsCron();
    expect((await tableOf(T1)).purged_at).toBeNull();
    expect(await rowOf(R1)).toMatchObject({ purged_at: null, deleted_at: null, cells: { a: 1 } });
  });

  it('restoring a table leaves its individually trashed rows in the trash', async () => {
    const tbl = await newTable(T1);
    const R2 = randomUUID();
    await newRow(R1, { cells: { a: 1 } });
    const r2 = await newRow(R2, { cells: { a: 2 } });
    const trashedRow = await pushRow(op('delete', R2, {}, r2.rev));
    const del = await pushTable(op('delete', T1, {}, tbl.rev));
    expect(del.record.deleted_at).not.toBeNull();
    // Trashing the table does not touch its rows (the client hides them while the table is in the trash).
    expect((await rowOf(R1)).deleted_at).toBeNull();
    const res = await pushTable(op('restore', T1, {}, del.rev));
    expect(res.record.deleted_at).toBeNull();
    expect((await rowOf(R1)).deleted_at).toBeNull();
    expect(await rowOf(R2)).toMatchObject({ deleted_at: new Date(trashedRow.record.deleted_at), purged_at: null });
  });
});
