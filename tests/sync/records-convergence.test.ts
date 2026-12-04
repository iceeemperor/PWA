// Stage 7, Review Focus 1: two devices edit one record row offline against the real cloud functions (PGlite). Cells
// merge by key on the device (Repo, engine overlay) and in push_change, so both edits survive and nothing is copied.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { LocalDb } from '../../src/data/local-db';
import type { RecordRowRecord } from '../../src/domain/types';
import type { CloudClient } from '../../src/sync/cloud';
import { createSyncEngine } from '../../src/sync/engine';
import { TEST_USER_A, createTestDb, type TestDb } from '../db/harness';
import { createDevice, type Device } from '../helpers/device';
import { createPgliteCloud } from '../helpers/pglite-cloud';
import { uid } from '../helpers/record-cases';

const U = TEST_USER_A;
const NAME = uid(1);
const AMOUNT = uid(2);
const KIND = uid(4);
let t: TestDb;
let cloud: CloudClient;
let a: Device;
let b: Device;
let opened: LocalDb[];
let tableId: string;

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
  const table = await a.repo.create('record_tables', {
    name: '开销',
    columns: [
      { id: NAME, name: '名称', type: 'text', hidden: false },
      { id: AMOUNT, name: '金额', type: 'number', hidden: false },
      { id: KIND, name: '类型', type: 'code', hidden: false, legend: [{ code: '1', label: '娱乐' }, { code: '2', label: '食物' }] },
    ],
  });
  tableId = table.id;
});

afterEach(async () => {
  for (const db of opened) db.close();
  await t.pg.close();
});

/** Every device and the cloud hold these rows (id → cells), live, with nothing queued and no conflict copies. */
async function expectEverywhere(rows: Record<string, Record<string, unknown>>): Promise<void> {
  const want = Object.entries(rows).map(([id, cells]) => ({ id, cells })).sort((x, y) => x.id.localeCompare(y.id));
  for (const d of [a, b]) {
    const live = ((await d.repo.list('record_rows')) as RecordRowRecord[])
      .map((r) => ({ id: r.id, cells: r.cells })).sort((x, y) => x.id.localeCompare(y.id));
    expect(live).toEqual(want);
    expect(await d.db.raw.getAll('queue')).toHaveLength(0);
    expect(await d.repo.list('notes')).toHaveLength(0);
    expect(d.engine.status().notices).toEqual({ copies: 0, lost: 0 });
  }
  const cloudRows = (await t.pg.query<{ id: string; cells: Record<string, unknown> }>(
    `select id, cells from record_rows where deleted_at is null and purged_at is null order by id`)).rows;
  expect(cloudRows).toEqual(want);
}

/** A row both devices have, after both synced. */
async function sharedRow(cells: Record<string, unknown>): Promise<string> {
  const row = await a.repo.create('record_rows', { table_id: tableId, cells: cells as RecordRowRecord['cells'] });
  await a.engine.sync();
  await b.engine.sync();
  expect(await b.repo.get('record_rows', row.id)).toMatchObject({ cells });
  return row.id;
}

describe('record rows edited on two devices', () => {
  it('two devices edit different cells of one row offline: both edits survive on both devices', async () => {
    const id = await sharedRow({ [NAME]: '午饭', [AMOUNT]: 30, [KIND]: '2' });
    await a.repo.update('record_rows', id, { cells: { [AMOUNT]: 32.5 } });
    await b.repo.update('record_rows', id, { cells: { [KIND]: '1' } });
    expect(await a.engine.sync()).toMatchObject({ outcome: 'ok', conflicts: 0, copies: 0, failed: 0 });
    expect(await b.engine.sync()).toMatchObject({ outcome: 'ok', conflicts: 0, copies: 0, failed: 0 });
    await a.engine.sync();
    await expectEverywhere({ [id]: { [NAME]: '午饭', [AMOUNT]: 32.5, [KIND]: '1' } });
  });

  it('both devices edit the same cell offline: the later sync wins', async () => {
    const id = await sharedRow({ [NAME]: '午饭', [AMOUNT]: 30 });
    await a.repo.update('record_rows', id, { cells: { [AMOUNT]: 31 } });
    await b.repo.update('record_rows', id, { cells: { [AMOUNT]: 32 } });
    await a.engine.sync();
    await b.engine.sync();
    await a.engine.sync();
    await expectEverywhere({ [id]: { [NAME]: '午饭', [AMOUNT]: 32 } });
  });

  it('two devices add a row each offline: both rows on both devices', async () => {
    await a.engine.sync();
    await b.engine.sync();
    const ra = await a.repo.create('record_rows', { table_id: tableId, cells: { [NAME]: 'A 的', [AMOUNT]: 1 } });
    const rb = await b.repo.create('record_rows', { table_id: tableId, cells: { [NAME]: 'B 的', [AMOUNT]: 2 } });
    await a.engine.sync();
    await b.engine.sync();
    await a.engine.sync();
    await expectEverywhere({ [ra.id]: { [NAME]: 'A 的', [AMOUNT]: 1 }, [rb.id]: { [NAME]: 'B 的', [AMOUNT]: 2 } });
  });

  it('pending edits survive a pull: A offline clears 金额 and edits 名称, B edits 类型 and syncs; A pulls before pushing', async () => {
    const id = await sharedRow({ [NAME]: '午饭', [AMOUNT]: 30, [KIND]: '2' });
    await b.repo.update('record_rows', id, { cells: { [KIND]: '1' } });
    await b.engine.sync();
    // A's edits are queued after its (empty) push phase, so they are still pending when the pull brings B's change.
    let edit: (() => Promise<void>) | null = async () => {
      await a.repo.update('record_rows', id, { cells: { [AMOUNT]: null, [NAME]: '晚饭' } });
    };
    const aCloud: CloudClient = {
      ...cloud,
      pull: async (since, limit) => {
        const e = edit;
        edit = null;
        await e?.();
        return cloud.pull(since, limit);
      },
    };
    // A's own local database, synced through the hooked cloud.
    const a2: Device = { ...a, engine: createSyncEngine({ db: a.db, cloud: aCloud }) };
    expect(await a2.engine.sync()).toMatchObject({ outcome: 'ok', pushed: 0 });
    // Pulled, not yet pushed: the merged row with A's pending edits on top.
    expect(await a2.db.raw.getAll('queue')).toHaveLength(1);
    expect((await a2.repo.get('record_rows', id))!.cells).toEqual({ [NAME]: '晚饭', [KIND]: '1' });

    expect(await a2.engine.sync()).toMatchObject({ outcome: 'ok', pushed: 1, copies: 0, failed: 0 });
    expect((await a2.repo.get('record_rows', id))!.cells).toEqual({ [NAME]: '晚饭', [KIND]: '1' });
    await b.engine.sync();
    a = a2;
    await expectEverywhere({ [id]: { [NAME]: '晚饭', [KIND]: '1' } });
  });
});
