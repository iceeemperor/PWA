import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openLocalDb, type LocalDb } from '../../src/data/local-db';
import { createRepo, InvalidRecordError, type Repo } from '../../src/data/repo';
import { mergeKeys, MERGED_FIELDS } from '../../src/domain/tables';
import type { QueuedOp, RecordRowRecord } from '../../src/domain/types';

const U = '00000000-0000-4000-8000-0000000000a1';
const TABLE = '00000000-0000-4000-8000-000000000f01';

let dbCount = 0;
let db: LocalDb;
let repo: Repo;

beforeEach(async () => {
  db = await openLocalDb(`repo-merge-${++dbCount}-${Math.random()}`);
  let n = 0;
  repo = createRepo(db, { userId: () => U, newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` });
});

afterEach(() => db.close());

const ops = (): Promise<QueuedOp[]> => db.raw.getAll('queue');
const rawRow = (id: string): Promise<RecordRowRecord> => db.raw.get('record_rows', id);

describe('mergeKeys', () => {
  it('lays the patch keys on, removes keys whose value is null, keeps the rest, and changes neither argument', () => {
    const base = { a: 1, b: 'x', c: true };
    const patch = { a: 2, c: null, d: 'new' };
    expect(mergeKeys(base, patch)).toEqual({ a: 2, b: 'x', d: 'new' });
    expect(base).toEqual({ a: 1, b: 'x', c: true });
    expect(patch).toEqual({ a: 2, c: null, d: 'new' });
  });

  it('a base that is not a plain object counts as empty', () => {
    expect(mergeKeys(undefined as unknown as Record<string, unknown>, { a: 1, b: null })).toEqual({ a: 1 });
    expect(mergeKeys(null as unknown as Record<string, unknown>, { a: 1 })).toEqual({ a: 1 });
    expect(mergeKeys([5] as unknown as Record<string, unknown>, { a: 1 })).toEqual({ a: 1 });
  });

  it('a __proto__ key stays an ordinary key', () => {
    const merged = mergeKeys({}, JSON.parse('{"__proto__": 1}'));
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
    expect(Object.keys(merged)).toEqual(['__proto__']);
  });

  it('MERGED_FIELDS names the cells and cell colours of record rows only', () => {
    expect(MERGED_FIELDS).toEqual({ record_rows: ['cells', 'cell_colors'] });
  });
});

describe('Repo.update on merged fields', () => {
  it('updating one cell keeps the other cells, locally and in the queued op', async () => {
    const row = await repo.create('record_rows', { table_id: TABLE, cells: { a: 1, b: 'x' } });
    const updated = await repo.update('record_rows', row.id, { cells: { a: 2 } });
    expect(updated.cells).toEqual({ a: 2, b: 'x' });
    expect((await rawRow(row.id)).cells).toEqual({ a: 2, b: 'x' });
    const queued = await ops();
    expect(queued.map((o) => o.kind)).toEqual(['insert', 'update']);
    expect(queued[1].fields).toEqual({ cells: { a: 2 } });
  });

  it('a null clears that key and is not stored; the queued op keeps the null', async () => {
    const row = await repo.create('record_rows', { table_id: TABLE, cells: { a: 2, b: 'x' } });
    const updated = await repo.update('record_rows', row.id, { cells: { b: null } });
    expect(updated.cells).toEqual({ a: 2 });
    expect((await rawRow(row.id)).cells).toEqual({ a: 2 });
    expect((await ops())[1].fields).toEqual({ cells: { b: null } });
  });

  it('cell colours merge the same way, and other fields of the same edit are replaced', async () => {
    const row = await repo.create('record_rows', { table_id: TABLE, cell_colors: { a: 'red', b: 'blue' }, row_color: 'gray' });
    await repo.update('record_rows', row.id, { cell_colors: { a: null, c: 'teal' }, row_color: null });
    const stored = await rawRow(row.id);
    expect(stored.cell_colors).toEqual({ b: 'blue', c: 'teal' });
    expect(stored.row_color).toBeNull();
    expect((await ops())[1].fields).toEqual({ cell_colors: { a: null, c: 'teal' }, row_color: null });
  });

  it('validation sees the merged value: a bad new cell is refused and nothing is written', async () => {
    const row = await repo.create('record_rows', { table_id: TABLE, cells: { a: 1 } });
    await expect(repo.update('record_rows', row.id, { cells: { b: 'x'.repeat(2001) } })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.update('record_rows', row.id, { cells: [1] as never })).rejects.toBeInstanceOf(InvalidRecordError);
    expect((await rawRow(row.id)).cells).toEqual({ a: 1 });
    expect(await ops()).toHaveLength(1);
  });

  it('a create cannot store a null cell', async () => {
    await expect(repo.create('record_rows', { table_id: TABLE, cells: { a: null } as never })).rejects.toBeInstanceOf(InvalidRecordError);
  });

  it('other tables still replace whole fields', async () => {
    const note = await repo.create('notes', { kind: 'note', body: 'b', labels: ['a', 'b'] });
    const updated = await repo.update('notes', note.id, { labels: ['c'] });
    expect(updated.labels).toEqual(['c']);
    // A record table's columns and chart are replaced whole too (design 5).
    const table = await repo.create('record_tables', { name: '开销', columns: [{ id: TABLE, name: 'a', type: 'text', hidden: false }] });
    const t2 = await repo.update('record_tables', table.id, { columns: [] });
    expect(t2.columns).toEqual([]);
    expect(t2.chart).toEqual({ sum_column: null, group_column: null, date_column: null, period: 'month' });
  });

  it('a record table needs a name', async () => {
    await expect(repo.create('record_tables', { name: ' ' })).rejects.toBeInstanceOf(InvalidRecordError);
  });
});
