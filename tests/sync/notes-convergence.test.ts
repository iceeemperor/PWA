import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalDb } from '../../src/data/local-db';
import type { NoteRecord, PushResult } from '../../src/domain/types';
import type { CloudClient } from '../../src/sync/cloud';
import { TEST_USER_A, createTestDb, type TestDb } from '../db/harness';
import { createDevice, type Device } from '../helpers/device';
import { createFlakyCloud } from '../helpers/flaky-cloud';
import { createPgliteCloud } from '../helpers/pglite-cloud';

const U = TEST_USER_A;
let t: TestDb;
let cloud: CloudClient;
let a: Device;
let b: Device;
let opened: LocalDb[];

async function device(name: string, c: CloudClient): Promise<Device> {
  const d = await createDevice({ userId: U, name, cloud: c });
  opened.push(d.db);
  return d;
}

beforeEach(async () => {
  opened = [];
  t = await createTestDb();
  cloud = createPgliteCloud(t, U);
  a = await device('a', cloud);
  b = await device('b', cloud);
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const db of opened) db.close();
  await t.pg.close();
});

describe('notes converge with conflict copies', () => {
  it('a stale-base note edit from one device leaves a copy that reaches both devices', async () => {
    const n = await a.repo.create('notes', { kind: 'note', title: 'plan', body: 'v1' });
    await a.engine.sync(); await b.engine.sync();
    // The rev B's editor saw before A's change came in.
    const r = (await b.repo.get('notes', n.id)) as NoteRecord;
    await a.repo.update('notes', n.id, { body: 'from A' });
    await a.engine.sync();
    // B pulls A's change: its stored rev moves past r.rev, so only baseRev can make the push a conflict.
    await b.engine.sync();
    const pulled = (await b.repo.get('notes', n.id)) as NoteRecord;
    expect(pulled.rev).toBeGreaterThan(r.rev);
    expect(pulled.body).toBe('from A');
    await b.repo.update('notes', n.id, { body: 'from B' }, { baseRev: r.rev });
    expect(await b.engine.sync()).toMatchObject({ conflicts: 1, copies: 1 });
    await a.engine.sync(); await b.engine.sync();
    for (const d of [a, b]) {
      const all = (await d.repo.list('notes')) as NoteRecord[];
      expect(all.find((x) => x.id === n.id)).toMatchObject({ body: 'from B' });
      const copies = all.filter((x) => x.id !== n.id);
      expect(copies).toHaveLength(1);
      expect(copies[0]).toMatchObject({ body: 'from A' });
    }
    expect(b.engine.status().notices).toEqual({ copies: 1, lost: 0 });
    expect(a.engine.status().notices).toEqual({ copies: 0, lost: 0 });
  });

  it('an offline labels edit then a body edit still leave a copy of the other device body', async () => {
    const n = await a.repo.create('notes', { kind: 'note', title: 'plan', body: 'v1' });
    await a.engine.sync(); await b.engine.sync();
    // B, offline: labels first, then (a separate save) the body.
    await b.repo.update('notes', n.id, { labels: ['work'] });
    await b.repo.update('notes', n.id, { body: 'from B' });
    expect((await b.db.raw.getAll('queue')).length).toBe(2);
    await a.repo.update('notes', n.id, { body: 'from A' });
    await a.engine.sync();
    const res = await b.engine.sync();
    expect(res).toMatchObject({ copies: 1 });
    await a.engine.sync(); await b.engine.sync();
    for (const d of [a, b]) {
      const all = (await d.repo.list('notes')) as NoteRecord[];
      expect(all.find((x) => x.id === n.id)).toMatchObject({ body: 'from B', labels: ['work'] });
      const copies = all.filter((x) => x.id !== n.id);
      expect(copies).toHaveLength(1);
      expect(copies[0]).toMatchObject({ body: 'from A' });
    }
    expect(b.engine.status().notices).toEqual({ copies: 1, lost: 0 });
  });

  it('a labels-only conflict with nothing queued after it takes the server record and rev as before', async () => {
    const n = await a.repo.create('notes', { kind: 'note', title: 'plan', body: 'v1' });
    await a.engine.sync(); await b.engine.sync();
    await b.repo.update('notes', n.id, { labels: ['work'] });
    await a.repo.update('notes', n.id, { body: 'from A' });
    await a.engine.sync();
    expect(await b.engine.sync()).toMatchObject({ conflicts: 1, copies: 0 });
    const cloudRev = (await t.pg.query<{ rev: string }>(`select rev from notes where id = $1`, [n.id])).rows[0].rev;
    const local = (await b.repo.get('notes', n.id)) as NoteRecord;
    expect(local).toMatchObject({ body: 'from A', labels: ['work'], rev: Number(cloudRev) });
    // The next edit is made on the current version: no conflict, no copy.
    await b.repo.update('notes', n.id, { body: 'from B' });
    expect(await b.engine.sync()).toMatchObject({ conflicts: 0, copies: 0 });
    expect((await b.repo.list('notes')).filter((x) => x.id !== n.id)).toHaveLength(0);
    expect(b.engine.status().notices).toEqual({ copies: 0, lost: 0 });
  });
});

describe('notices', () => {
  function scripted(results: PushResult[]): CloudClient {
    const queue = [...results];
    return { ...createFlakyCloud(cloud), push: async () => queue.shift()!, pull: async () => ({ rows: [], has_more: false }) } as CloudClient;
  }
  const res = (p: Partial<PushResult>): PushResult => ({ status: 'applied', conflict: false, rev: 1, record: null, message: null, ...p });

  it('start at zero, add up across runs until dismissed', async () => {
    const c = scripted([res({ conflict: true, copies: 1 }), res({ conflict: true, copies: 1 })]);
    const d = await device('c', c);
    expect(d.engine.status().notices).toEqual({ copies: 0, lost: 0 });
    await d.repo.create('notes', { kind: 'memo', title: 'x' }); await d.engine.sync();
    await d.repo.create('notes', { kind: 'memo', title: 'y' }); await d.engine.sync();
    expect(d.engine.status().notices).toEqual({ copies: 2, lost: 0 });
    const seen: number[] = [];
    d.engine.subscribe((s) => seen.push(s.notices.copies));
    d.engine.dismissNotices('copies');
    expect(seen).toEqual([0]);
    expect(d.engine.status().notices).toEqual({ copies: 0, lost: 0 });
  });

  it('a dropped_purged push and a pulled tombstone that discards two queued ops count 3 lost; dropped_trashed none', async () => {
    const pushes = [res({ status: 'dropped_trashed', copies: 1 }), res({ status: 'dropped_purged' }), res({ rev: 1 })];
    let id = '';
    let tombstone = false;
    const holder: { d?: Device } = {};
    const c: CloudClient = {
      push: async () => pushes.shift()!,
      pull: async () => {
        if (!tombstone) return { rows: [], has_more: false };
        // Two edits are made while the pull is in flight, then the page brings the note's tombstone.
        await holder.d!.repo.update('notes', id, { body: '1' });
        await holder.d!.repo.update('notes', id, { body: '2' });
        const local = (await holder.d!.db.raw.get('notes', id)) as Record<string, unknown>;
        const at = new Date().toISOString();
        return { rows: [{ table: 'notes', row: { ...local, title: '', body: '', rev: 5, purged_at: at, deleted_at: at } }], has_more: false };
      },
    } as unknown as CloudClient;
    const d = await device('c', c);
    holder.d = d;
    await d.repo.create('notes', { kind: 'memo', title: 'x' }); await d.repo.create('notes', { kind: 'memo', title: 'y' });
    expect(await d.engine.sync()).toMatchObject({ dropped: 2, lost: 1, copies: 1 });
    expect(d.engine.status().notices).toEqual({ copies: 1, lost: 1 });

    id = (await d.repo.create('notes', { kind: 'memo', title: 'z' })).id;
    tombstone = true;
    expect(await d.engine.sync()).toMatchObject({ lost: 2 });
    expect(await d.db.raw.getAll('queue')).toEqual([]);
    expect(d.engine.status().notices).toEqual({ copies: 1, lost: 3 });
    d.engine.dismissNotices('lost');
    expect(d.engine.status().notices).toEqual({ copies: 1, lost: 0 });
  });
});
