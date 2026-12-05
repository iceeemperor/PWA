import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openLocalDb, type LocalDb } from '../../src/data/local-db';
import { createRepo, type Repo } from '../../src/data/repo';

const U = '11111111-1111-4111-8111-111111111111';
let dbCount = 0;
let db: LocalDb;
let repo: Repo;
let clock: number;

beforeEach(async () => {
  db = await openLocalDb(`repo-search-test-${++dbCount}`);
  let n = 0;
  clock = Date.parse('2026-11-05T10:00:00.000Z');
  repo = createRepo(db, { userId: () => U, now: () => new Date(clock), newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` });
});
afterEach(() => db.close());

describe('repo.search', () => {
  it('reads the live records of todos, events, notes, journal and record tables', async () => {
    const t = await repo.create('todos', { title: 'findme todo' });
    await repo.create('events', { title: 'findme event', starts_at: '2026-11-20', all_day: true });
    await repo.create('notes', { kind: 'memo', body: 'findme memo' });
    await repo.create('journal', { date: '2026-11-30', body: 'findme journal' });
    await repo.create('todos', { title: 'unrelated' });
    const col = '00000000-0000-4000-8000-00000000aaaa';
    const table = await repo.create('record_tables', { name: '账', columns: [{ id: col, name: '备注', type: 'text', hidden: false }] });
    const row = await repo.create('record_rows', { table_id: table.id, cells: { [col]: 'findme row' } });
    const r = await repo.search('findme');
    expect(r.hits.map((h) => h.group)).toEqual(['todo', 'event', 'memo', 'journal', 'record']);
    expect(r.totals).toEqual({ todo: 1, goal: 0, event: 1, memo: 1, note: 0, journal: 1, record: 1 });
    expect(r.hits.at(-1)).toMatchObject({ table: 'record_rows', id: row.id, parent_id: table.id });

    await repo.remove('todos', t.id);
    // A trashed table hides its rows from search; its rows themselves are untouched.
    await repo.remove('record_tables', table.id);
    expect((await repo.search('findme')).hits.map((h) => h.group)).toEqual(['event', 'memo', 'journal']);
  });

  it('does not find purged tombstones', async () => {
    const t = await repo.create('todos', { title: 'findme' });
    await db.raw.put('todos', {
      ...(await db.raw.get('todos', t.id)),
      deleted_at: '2026-11-01T00:00:00.000Z',
      purged_at: '2026-11-02T00:00:00.000Z',
    });
    expect((await repo.search('findme')).hits).toEqual([]);
  });

  it('reuses the normalized text of a record until it changes, a local edit included', async () => {
    const t = await repo.create('todos', { title: 'before' });
    expect((await repo.search('before')).hits).toHaveLength(1);
    clock += 1000;
    await repo.update('todos', t.id, { title: 'after' });
    expect((await repo.search('before')).hits).toHaveLength(0);
    expect((await repo.search('after')).hits.map((h) => h.id)).toEqual([t.id]);
  });
});
