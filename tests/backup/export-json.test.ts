import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openLocalDb, type LocalDb } from '../../src/data/local-db';
import { createRepo, type Repo } from '../../src/data/repo';
import { buildBackup } from '../../src/backup/export-json';
import { validateBackup } from '../../src/backup/validate';

const U = '11111111-1111-4111-8111-111111111111';
let dbCount = 0;
let db: LocalDb;
let repo: Repo;

beforeEach(async () => {
  db = await openLocalDb(`backup-test-${++dbCount}`);
  let n = 0;
  repo = createRepo(db, {
    userId: () => U,
    now: () => new Date('2026-11-05T10:00:00.000Z'),
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  });
});

afterEach(() => db.close());

// A local tombstone: purged_at set and content reset.
async function makeTombstone(id: string): Promise<void> {
  const row = await db.raw.get('todos', id);
  await db.raw.put('todos', {
    ...row,
    title: '',
    note: '',
    steps: [],
    purged_at: '2026-11-05T11:00:00.000Z',
  });
}

describe('buildBackup', () => {
  it('exports format, version and exported_at', async () => {
    const f = await buildBackup(db, () => new Date('2026-11-05T00:00:00Z'));
    expect(f).toMatchObject({
      format: 'productivity-app-export',
      version: 1,
      exported_at: '2026-11-05T00:00:00.000Z',
    });
  });

  it('includes trashed records, excludes tombstones, and strips server-managed fields', async () => {
    const live = await repo.create('todos', { title: 'a' });
    const gone = await repo.create('todos', { title: 'b' });
    await repo.remove('todos', gone.id);
    const dead = await repo.create('todos', { title: 'c' });
    await makeTombstone(dead.id);
    const f = await buildBackup(db);
    expect(f.tables.todos.map((r) => r.id).sort()).toEqual([live.id, gone.id].sort());
    for (const r of f.tables.todos) {
      expect(r).not.toHaveProperty('user_id');
      expect(r).not.toHaveProperty('rev');
      expect(r).not.toHaveProperty('purged_at');
    }
    expect(f.tables.todos.find((r) => r.id === gone.id)!.deleted_at).not.toBeNull();
    expect(f.tables.todos.find((r) => r.id === live.id)).toMatchObject({
      title: 'a',
      created_at: expect.any(String),
      updated_at: expect.any(String),
    });
  });

  it('has an empty array for every table that does not exist yet', async () => {
    const f = await buildBackup(db);
    for (const k of ['event_overrides', 'notes'] as const) {
      expect(f.tables[k]).toEqual([]);
    }
  });

  it('exports notes and memos, trashed ones included, tombstones left out', async () => {
    const live = await repo.create('notes', { kind: 'note', title: 'a', body: 'x', labels: ['工作'] });
    const memo = await repo.create('notes', { kind: 'memo', body: '备忘' });
    await repo.remove('notes', memo.id);
    const dead = await repo.create('notes', { kind: 'note', title: 'c' });
    const row = await db.raw.get('notes', dead.id);
    await db.raw.put('notes', { ...row, title: '', body: '', purged_at: '2026-11-05T11:00:00.000Z' });
    const f = await buildBackup(db);
    expect(f.tables.notes.map((r) => r.id).sort()).toEqual([live.id, memo.id].sort());
    for (const r of f.tables.notes) {
      expect(r).not.toHaveProperty('user_id');
      expect(r).not.toHaveProperty('rev');
      expect(r).not.toHaveProperty('purged_at');
    }
    expect(f.tables.notes.find((r) => r.id === memo.id)!.deleted_at).not.toBeNull();
    expect(f.tables.notes.find((r) => r.id === live.id)).toMatchObject({ kind: 'note', labels: ['工作'] });
    expect(validateBackup(JSON.parse(JSON.stringify(f)))).toMatchObject({ ok: true });
  });

  it('exports journal entries, trashed ones included, tombstones left out', async () => {
    const live = await repo.create('journal', { date: '2026-11-01', body: '一' });
    const gone = await repo.create('journal', { date: '2026-11-02', body: '二' });
    await repo.remove('journal', gone.id);
    const dead = await repo.create('journal', { date: '2026-11-03', body: '三' });
    const row = await db.raw.get('journal', dead.id);
    await db.raw.put('journal', { ...row, body: '', purged_at: '2026-11-05T11:00:00.000Z' });
    const f = await buildBackup(db);
    expect(f.tables.journal.map((r) => r.id).sort()).toEqual([live.id, gone.id].sort());
    for (const r of f.tables.journal) {
      expect(r).not.toHaveProperty('user_id');
      expect(r).not.toHaveProperty('purged_at');
    }
    expect(f.tables.journal.find((r) => r.id === gone.id)!.deleted_at).not.toBeNull();
    expect(validateBackup(JSON.parse(JSON.stringify(f)))).toMatchObject({ ok: true });
  });

  it('exports events, trashed ones included, tombstones left out', async () => {
    const live = await repo.create('events', { title: 'a', starts_at: '2026-11-23' });
    const gone = await repo.create('events', { title: 'b', starts_at: '2026-11-24' });
    await repo.remove('events', gone.id);
    const dead = await repo.create('events', { title: 'c', starts_at: '2026-11-25' });
    const row = await db.raw.get('events', dead.id);
    await db.raw.put('events', { ...row, title: '', note: '', purged_at: '2026-11-05T11:00:00.000Z' });
    const f = await buildBackup(db);
    expect(f.tables.events.map((r) => r.id).sort()).toEqual([live.id, gone.id].sort());
    for (const r of f.tables.events) {
      expect(r).not.toHaveProperty('user_id');
      expect(r).not.toHaveProperty('rev');
      expect(r).not.toHaveProperty('purged_at');
    }
    expect(f.tables.events.find((r) => r.id === gone.id)!.deleted_at).not.toBeNull();
    expect(validateBackup(JSON.parse(JSON.stringify(f)))).toMatchObject({ ok: true });
  });

  it('exports record_tables and record_rows, trashed ones included, tombstones left out', async () => {
    const col = '00000000-0000-4000-8000-00000000aaaa';
    const t = await repo.create('record_tables', { name: '购物', columns: [{ id: col, name: '金额', type: 'number', hidden: true }] });
    const gone = await repo.create('record_tables', { name: '旧表' });
    const r1 = await repo.create('record_rows', { table_id: t.id, cells: { [col]: 30 } });
    const r2 = await repo.create('record_rows', { table_id: t.id, cells: { [col]: 5 } });
    const r3 = await repo.create('record_rows', { table_id: gone.id });
    await repo.remove('record_rows', r2.id);
    await repo.remove('record_tables', gone.id);
    const dead = await repo.create('record_rows', { table_id: t.id });
    await db.raw.put('record_rows', { ...(await db.raw.get('record_rows', dead.id)), cells: {}, purged_at: '2026-11-05T11:00:00.000Z' });
    const f = await buildBackup(db);
    expect(f.tables.record_tables.map((r) => r.id).sort()).toEqual([t.id, gone.id].sort());
    expect(f.tables.record_rows.map((r) => r.id).sort()).toEqual([r1.id, r2.id, r3.id].sort());
    // A hidden column's values stay in the full backup.
    expect(f.tables.record_rows.find((r) => r.id === r1.id)).toMatchObject({ cells: { [col]: 30 } });
    for (const r of [...f.tables.record_tables, ...f.tables.record_rows]) for (const k of ['user_id', 'rev', 'purged_at']) expect(r).not.toHaveProperty(k);
    expect(validateBackup(JSON.parse(JSON.stringify(f)))).toMatchObject({ ok: true });
  });

  it('leaves out a record row whose table is not exported (purged or missing locally)', async () => {
    const t = await repo.create('record_tables', { name: '购物' });
    const gone = await repo.create('record_tables', { name: '旧表' });
    const kept = await repo.create('record_rows', { table_id: t.id });
    const ofPurged = await repo.create('record_rows', { table_id: gone.id });
    await db.raw.put('record_tables', { ...(await db.raw.get('record_tables', gone.id)), purged_at: '2026-11-05T11:00:00.000Z' });
    const missing = await repo.create('record_rows', { table_id: '99999999-9999-4999-8999-999999999999' });
    const f = await buildBackup(db);
    const ids = f.tables.record_rows.map((r) => r.id);
    expect(ids).toEqual([kept.id]);
    expect(ids).not.toContain(ofPurged.id);
    expect(ids).not.toContain(missing.id);
  });

  it('does not change the stored records', async () => {
    const t = await repo.create('todos', { title: 'a' });
    const before = await db.raw.get('todos', t.id);
    await buildBackup(db);
    expect(await db.raw.get('todos', t.id)).toEqual(before);
    expect(before).toHaveProperty('user_id');
    expect(before).toHaveProperty('rev');
  });

  describe('event_overrides', () => {
    const REPEAT = { title: 'Standup', starts_at: '2026-12-01', rrule: 'FREQ=DAILY;INTERVAL=1' };
    it('exports overrides of exported events, trashed events included, stripped of server fields', async () => {
      const e = await repo.create('events', REPEAT);
      const trashed = await repo.create('events', REPEAT);
      await repo.remove('events', trashed.id);
      const o1 = await repo.create('event_overrides', { event_id: e.id, occurrence_date: '2026-12-02', done: true });
      const o2 = await repo.create('event_overrides', { event_id: trashed.id, occurrence_date: '2026-12-02' });
      const f = await buildBackup(db);
      expect(f.tables.event_overrides.map((r) => r.id).sort()).toEqual([o1.id, o2.id].sort());
      for (const r of f.tables.event_overrides) for (const k of ['user_id', 'rev', 'purged_at']) expect(r).not.toHaveProperty(k);
      expect(validateBackup(JSON.parse(JSON.stringify(f)))).toMatchObject({ ok: true });
    });
    it('drops an orphan override: its event is purged or missing locally', async () => {
      const e = await repo.create('events', REPEAT);
      const kept = await repo.create('event_overrides', { event_id: e.id, occurrence_date: '2026-12-02' });
      const gone = await repo.create('events', REPEAT);
      const orphanOfPurged = await repo.create('event_overrides', { event_id: gone.id, occurrence_date: '2026-12-02' });
      await db.raw.put('events', { ...(await db.raw.get('events', gone.id)), purged_at: '2026-12-05T00:00:00.000Z' });
      const missing = await repo.create('event_overrides', { event_id: '99999999-9999-4999-8999-999999999999', occurrence_date: '2026-12-02' });
      const f = await buildBackup(db);
      const ids = f.tables.event_overrides.map((r) => r.id);
      expect(ids).toEqual([kept.id]);
      expect(ids).not.toContain(orphanOfPurged.id);
      expect(ids).not.toContain(missing.id);
      expect(validateBackup(JSON.parse(JSON.stringify(f)))).toMatchObject({ ok: true });
    });
    it('leaves out an override tombstone', async () => {
      const e = await repo.create('events', REPEAT);
      const o = await repo.create('event_overrides', { event_id: e.id, occurrence_date: '2026-12-02' });
      await db.raw.put('event_overrides', { ...(await db.raw.get('event_overrides', o.id)), purged_at: '2026-12-05T00:00:00.000Z' });
      expect((await buildBackup(db)).tables.event_overrides).toEqual([]);
    });
  });
});
