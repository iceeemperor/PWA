import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalDb } from '../../src/data/local-db';
import type { JournalRecord, NoteRecord, PushOp } from '../../src/domain/types';
import { journalId } from '../../src/journal/journal-id';
import { writeJournal } from '../../src/journal/journal-writes';
import { CloudError, type CloudClient } from '../../src/sync/cloud';
import { TEST_USER_A, createTestDb, type TestDb } from '../db/harness';
import { createDevice, type Device } from '../helpers/device';
import { createFlakyCloud } from '../helpers/flaky-cloud';
import { createPgliteCloud } from '../helpers/pglite-cloud';

const U = TEST_USER_A;
const DAY = '2026-11-30';
const SEP = '\n\n---\n\n';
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

const write = (d: Device, body: string) => writeJournal(d.repo, U, DAY, body);

/** Each device ends with exactly one live entry for DAY, with this id and body, and no conflict copies. */
async function expectOneEntry(id: string, body: string): Promise<void> {
  for (const d of [a, b]) {
    const live = (await d.repo.list('journal')) as JournalRecord[];
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ id, date: DAY, body });
    expect(await d.repo.list('notes')).toHaveLength(0);
    expect(await d.db.raw.getAll('queue')).toHaveLength(0);
    expect(d.engine.status().notices).toEqual({ copies: 0, lost: 0 });
  }
  const rows = (await t.pg.query<{ id: string; body: string }>(
    `select id, body from journal where date = $1 and deleted_at is null and purged_at is null`, [DAY])).rows;
  expect(rows).toEqual([{ id, body }]);
}

describe('journal entries of one day written on two devices merge', () => {
  it('both devices write the same day offline: one entry with both bodies on both devices', async () => {
    await write(a, 'A 的');
    await a.engine.sync();
    await write(b, 'B 的');
    expect(await b.engine.sync()).toMatchObject({ outcome: 'ok', conflicts: 0, copies: 0, failed: 0 });
    await a.engine.sync();
    await expectOneEntry(await journalId(U, DAY, 0), `A 的${SEP}B 的`);
  });

  it("B edits again before syncing: the later edit lands in B's own part", async () => {
    await write(a, 'A 的');
    await a.engine.sync();
    await write(b, 'B 的');
    await write(b, 'B 的，又加了一句');
    expect(await b.db.raw.getAll('queue')).toHaveLength(2);
    expect(await b.engine.sync()).toMatchObject({ outcome: 'ok', conflicts: 0, copies: 0, failed: 0 });
    await a.engine.sync();
    await expectOneEntry(await journalId(U, DAY, 0), `A 的${SEP}B 的，又加了一句`);
  });

  it("different ids for one day (A trashed the old entry and wrote a new one): B's local entry is dropped, B ends with the merged one", async () => {
    const old = await write(a, 'A 旧的');
    await a.engine.sync();
    await a.repo.remove('journal', old.id);
    const fresh = await write(a, 'A 的');
    const id1 = await journalId(U, DAY, 1);
    expect(fresh.id).toBe(id1);
    await a.engine.sync();

    // B has never pulled: it writes under the original id.
    const pushed: PushOp[] = [];
    const bCloud = createFlakyCloud(cloud);
    const inner = bCloud.push;
    bCloud.push = async (op) => { pushed.push(op); return inner(op); };
    const b2 = await device('b2', bCloud);
    b = b2;
    expect((await write(b, 'B 的')).id).toBe(old.id);
    await write(b, 'B 的，又加了一句');
    expect(await b.engine.sync()).toMatchObject({ outcome: 'ok', conflicts: 0, copies: 0, failed: 0 });
    // B's queued later op was retargeted to the merged entry.
    expect(pushed.map((o) => [o.kind, o.id])).toEqual([['insert', old.id], ['update', id1]]);
    await a.engine.sync();
    await expectOneEntry(id1, `A 的${SEP}B 的，又加了一句`);
    // B's pushed id is only the trashed old entry it pulled from the cloud.
    expect(await b.repo.get('journal', old.id)).toMatchObject({ body: 'A 旧的' });
    expect((await b.repo.get('journal', old.id))!.deleted_at).not.toBeNull();
  });

  it("a later op that cannot be rebased onto the merge (body no longer ends with B's part) becomes a conflict copy, not a silent overwrite", async () => {
    await write(a, 'A 的');
    await a.engine.sync();
    // A server whose merged body does not end with B's part (a different merge rule): B cannot rebase its next edit.
    const bCloud = createFlakyCloud(cloud);
    const inner = bCloud.push;
    bCloud.push = async (op) => {
      const res = await inner(op);
      return res.merged && res.record ? { ...res, record: { ...res.record, body: `${String(res.record.body)}（改过）` } } : res;
    };
    b = await device('b2', bCloud);
    await write(b, 'B 的');
    await write(b, 'B 的，又加了一句');
    const report = await b.engine.sync();
    expect(report).toMatchObject({ outcome: 'ok', conflicts: 1, copies: 1, failed: 0 });
    await a.engine.sync();
    for (const d of [a, b]) {
      const live = (await d.repo.list('journal')) as JournalRecord[];
      expect(live).toHaveLength(1);
      expect(live[0]).toMatchObject({ id: await journalId(U, DAY, 0), body: 'B 的，又加了一句' });
      // The merged body the later edit overwrote is kept as a conflict copy.
      const copies = (await d.repo.list('notes')) as NoteRecord[];
      expect(copies).toHaveLength(1);
      expect(copies[0].body).toBe(`A 的${SEP}B 的`);
    }
    expect(b.engine.status().notices).toEqual({ copies: 1, lost: 0 });
  });
});

describe('settling a merge', () => {
  it("keeps the merged entry's own pending edits visible locally", async () => {
    const id0 = await journalId(U, DAY, 0);
    const other = await journalId(U, DAY, 1);
    const merged = { id: other, user_id: U, date: DAY, body: `A 的${SEP}B 的`, encrypted: false, crypto: null,
      created_at: '2026-11-30T00:00:00.000Z', updated_at: '2026-11-30T01:00:00.000Z', rev: 5, deleted_at: null, purged_at: null };
    // The merge result for B's insert, then the connection drops before the entry's own edit is pushed.
    const results = [{ status: 'applied', conflict: false, rev: 5, record: merged, message: null, copies: 0, merged: true }];
    const scripted = {
      ...createFlakyCloud(cloud),
      push: async () => {
        const next = results.shift();
        if (!next) throw new CloudError('network');
        return next;
      },
    } as unknown as CloudClient;
    const d = await device('c', scripted);
    expect((await writeJournal(d.repo, U, DAY, 'B 的')).id).toBe(id0);
    // The merged id is also here, live, with an edit of its own queued after B's insert.
    await d.db.raw.put('journal', { ...merged, body: 'A 的', rev: 4 });
    await d.repo.update('journal', other, { body: 'A 的，本机改的' });
    expect(await d.engine.sync()).toMatchObject({ outcome: 'offline', pushed: 1, conflicts: 0, copies: 0 });
    expect(await d.repo.get('journal', id0)).toBeUndefined();
    expect(await d.repo.get('journal', other)).toMatchObject({ body: 'A 的，本机改的', rev: 5 });
    expect(((await d.db.raw.getAll('queue')) as { id: string }[]).map((q) => q.id)).toEqual([other]);
  });
});
