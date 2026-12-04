import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultsOf, mergeKeys, MERGED_FIELDS } from '../../src/domain/tables';
import type { PullPage, PushOp, PushResult, QueuedOp, RecordRowRecord, TableName } from '../../src/domain/types';
import { CloudError, type CloudClient } from '../../src/sync/cloud';
import { overlay } from '../../src/sync/engine';
import { createDevice, type Device } from '../helpers/device';

// The cloud's record_rows merge is Task 2 (SQL). Here a small in-memory cloud merges cells and cell_colors by key the
// way push_change will, so the client side (Repo, engine overlay and settle) can be checked on its own.

const U = '00000000-0000-4000-8000-0000000000a1';
const TABLE = '00000000-0000-4000-8000-000000000f01';

type Row = Record<string, unknown> & { id: string; rev: number };

interface FakeCloud extends CloudClient {
  rows: Map<string, Row & { table: TableName }>;
  /** Another device's edit, straight into the cloud (a new rev). */
  serverEdit(id: string, fields: Record<string, unknown>): void;
  failNextPush(): void;
  /** Runs once at the start of the next pull, before the page is returned. */
  beforeNextPull(fn: () => Promise<void>): void;
}

function createFakeCloud(): FakeCloud {
  const rows = new Map<string, Row & { table: TableName }>();
  let rev = 0;
  let failPush = false;
  let pullHook: (() => Promise<void>) | null = null;
  const ts = () => new Date().toISOString();

  function apply(table: TableName, current: Record<string, unknown>, fields: Record<string, unknown>): Record<string, unknown> {
    const next = { ...current };
    for (const [k, v] of Object.entries(fields)) {
      if (!(k in defaultsOf(table))) continue;
      next[k] = MERGED_FIELDS[table]?.includes(k) ? mergeKeys(current[k] as Record<string, unknown>, v as Record<string, unknown>) : v;
    }
    return next;
  }

  return {
    rows,
    serverEdit(id, fields) {
      const r = rows.get(id)!;
      rows.set(id, { ...(apply(r.table, r, fields) as Row & { table: TableName }), rev: ++rev, updated_at: ts() });
    },
    failNextPush() {
      failPush = true;
    },
    beforeNextPull(fn) {
      pullHook = fn;
    },
    async push(op: PushOp): Promise<PushResult> {
      if (failPush) {
        failPush = false;
        throw new CloudError('network');
      }
      const existing = rows.get(op.id);
      let next: Row & { table: TableName };
      if (op.kind === 'insert' && !existing) {
        const base = { ...defaultsOf(op.table), id: op.id, user_id: U, created_at: ts(), deleted_at: null, purged_at: null };
        next = { ...(apply(op.table, base, op.fields) as Row), table: op.table, rev: ++rev, updated_at: ts() } as Row & { table: TableName };
      } else if (!existing) {
        return { status: 'invalid', conflict: false, rev: null, record: null, message: 'missing' };
      } else if (op.kind === 'delete' || op.kind === 'restore') {
        next = { ...existing, deleted_at: op.kind === 'delete' ? ts() : null, rev: ++rev, updated_at: ts() };
      } else {
        next = { ...(apply(op.table, existing, op.fields) as Row & { table: TableName }), rev: ++rev, updated_at: ts() };
      }
      rows.set(op.id, next);
      const { table: _t, ...record } = next;
      return { status: 'applied', conflict: false, rev: next.rev, record, message: null };
    },
    async pull(sinceRev: number): Promise<PullPage> {
      const hook = pullHook;
      pullHook = null;
      if (hook) await hook();
      const page = [...rows.values()].filter((r) => r.rev > sinceRev).sort((a, b) => a.rev - b.rev);
      return { rows: page.map(({ table, ...row }) => ({ table, row })), has_more: false };
    },
    async purgeExpired() {},
    async importBackup() {
      throw new Error('not used');
    },
  };
}

let cloud: FakeCloud;
let a: Device;
let b: Device;

beforeEach(async () => {
  cloud = createFakeCloud();
  a = await createDevice({ name: 'merge-a', cloud, userId: U });
  b = await createDevice({ name: 'merge-b', cloud, userId: U });
});

afterEach(() => {
  a.db.close();
  b.db.close();
});

const localRow = (d: Device, id: string): Promise<RecordRowRecord> => d.db.raw.get('record_rows', id);
const queue = (d: Device): Promise<QueuedOp[]> => d.db.raw.getAll('queue');

const op = (fields: Record<string, unknown>, kind: QueuedOp['kind'] = 'update'): QueuedOp => ({
  seq: 1, op_id: 'o', table: 'record_rows', id: 'r', kind, base_rev: 1, fields, failed: null,
});
const server = (over: Record<string, unknown>) => ({ id: 'r', rev: 5, deleted_at: null, purged_at: null, table_id: TABLE, ...over });

describe('overlay on merged fields', () => {
  it('overlay merges queued cell edits onto the server row instead of replacing cells', () => {
    const merged = overlay(server({ cells: { a: 1, b: 'server' }, cell_colors: { a: 'red' } }), undefined, [
      op({ cells: { a: 9 } }),
      op({ cell_colors: { b: 'blue' } }),
    ]);
    expect(merged.cells).toEqual({ a: 9, b: 'server' });
    expect(merged.cell_colors).toEqual({ a: 'red', b: 'blue' });
  });

  it('a queued null removes the key; a queued insert carries full cells and merges over the server row', () => {
    const merged = overlay(server({ cells: { a: 1, b: 2 } }), undefined, [op({ cells: { a: 1, b: 2 } }, 'insert'), op({ cells: { b: null } })]);
    expect(merged.cells).toEqual({ a: 1 });
  });

  it('other fields, and other tables, are still replaced', () => {
    const merged = overlay(server({ row_color: 'red', cells: {} }), undefined, [op({ row_color: null })]);
    expect(merged.row_color).toBeNull();
    const note = overlay({ id: 'n', rev: 1, deleted_at: null, purged_at: null, labels: ['a'] }, undefined, [
      { ...op({ labels: ['b'] }), table: 'notes' },
    ]);
    expect(note.labels).toEqual(['b']);
  });
});

describe('the engine keeps merged cells on both sides', () => {
  it('a pull while an edit is queued shows the server cells with the queued cell on top', async () => {
    const row = await a.repo.create('record_rows', { table_id: TABLE, cells: { a: 1, b: 'x' } });
    await a.engine.sync();
    cloud.serverEdit(row.id, { cells: { b: 'server' } });
    // The edit is queued after the push phase, so it is still pending while the pulled row is applied.
    cloud.beforeNextPull(async () => {
      await a.repo.update('record_rows', row.id, { cells: { a: 9 } });
    });
    await a.engine.sync();
    expect((await localRow(a, row.id)).cells).toEqual({ a: 9, b: 'server' });
    expect(await queue(a)).toHaveLength(1);
    await a.engine.sync();
    expect(cloud.rows.get(row.id)!.cells).toEqual({ a: 9, b: 'server' });
    expect((await localRow(a, row.id)).cells).toEqual({ a: 9, b: 'server' });
  });

  it('after a push with later edits still queued, the local copy is the merged server row with those edits on top', async () => {
    const row = await a.repo.create('record_rows', { table_id: TABLE, cells: { a: 1, b: 'x' } });
    await a.engine.sync();
    cloud.serverEdit(row.id, { cells: { b: 'server' } });
    await a.repo.update('record_rows', row.id, { cells: { a: 2 } });
    await a.repo.update('record_rows', row.id, { cells: { c: 3 } });
    // The first edit goes through; the second hits a lost connection and stays queued.
    const push = cloud.push.bind(cloud);
    let calls = 0;
    cloud.push = async (o) => {
      if (++calls === 2) cloud.failNextPush();
      return push(o);
    };
    expect(await a.engine.sync()).toMatchObject({ outcome: 'offline', pushed: 1 });
    expect((await localRow(a, row.id)).cells).toEqual({ a: 2, b: 'server', c: 3 });
    expect((await queue(a)).map((q) => q.fields)).toEqual([{ cells: { c: 3 } }]);
    await a.engine.sync();
    expect((await localRow(a, row.id)).cells).toEqual({ a: 2, b: 'server', c: 3 });
  });

  it('two devices editing different cells of one row offline both keep their edit; the same cell goes to the later sync', async () => {
    const row = await a.repo.create('record_rows', { table_id: TABLE, cells: { amount: 10, kind: '1' } });
    await a.engine.sync();
    await b.engine.sync();
    await a.repo.update('record_rows', row.id, { cells: { amount: 20 } });
    await b.repo.update('record_rows', row.id, { cells: { kind: '2' } });
    await a.engine.sync();
    await b.engine.sync();
    await a.engine.sync();
    for (const d of [a, b]) expect((await localRow(d, row.id)).cells).toEqual({ amount: 20, kind: '2' });

    await a.repo.update('record_rows', row.id, { cells: { amount: 30 } });
    await b.repo.update('record_rows', row.id, { cells: { amount: 40 } });
    await a.engine.sync();
    await b.engine.sync();
    await a.engine.sync();
    for (const d of [a, b]) expect((await localRow(d, row.id)).cells).toEqual({ amount: 40, kind: '2' });
  });
});
