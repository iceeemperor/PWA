import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openLocalDb, type LocalDb } from '../../src/data/local-db';
import {
  InvalidRecordError,
  LocalWriteError,
  PurgedRecordError,
  RecordExistsError,
  RecordNotFoundError,
  TrashedRecordError,
  createRepo,
  type Repo,
} from '../../src/data/repo';
import { validateTodoFields } from '../../src/data/validate-fields';
import { TABLE_DEFAULTS } from '../../src/domain/tables';
import type { QueuedOp, TodoRecord } from '../../src/domain/types';

const U = '11111111-1111-4111-8111-111111111111';
const T0 = Date.parse('2026-11-05T10:00:00.000Z');

// fake-indexeddb is global in this repo's test setup, so every test gets its own database.
let dbCount = 0;
let db: LocalDb;
let repo: Repo;
let clock: number;

beforeEach(async () => {
  db = await openLocalDb(`repo-test-${++dbCount}`);
  clock = T0;
  let n = 0;
  repo = createRepo(db, {
    userId: () => U,
    now: () => new Date(clock),
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

const ops = (): Promise<QueuedOp[]> => db.raw.getAll('queue');
const rawTodo = (id: string): Promise<TodoRecord> => db.raw.get('todos', id);

async function setRev(id: string, rev: number) {
  await db.raw.put('todos', { ...(await rawTodo(id)), rev });
}

// What a pulled tombstone looks like: content cleared, purged_at and deleted_at set.
async function makeTombstone(id: string) {
  const at = new Date(clock).toISOString();
  await db.raw.put('todos', {
    ...(await rawTodo(id)),
    title: '',
    note: '',
    steps: [],
    deleted_at: at,
    purged_at: at,
  });
}

async function markFailed(seq: number, reason: string) {
  await db.raw.put('queue', { ...(await db.raw.get('queue', seq)), failed: { reason } });
}

describe('repo', () => {
  it('update with baseRev queues that rev, never a higher one than stored', async () => {
    const r = await repo.create('todos', { title: 'a' });
    await setRev(r.id, 7);
    await repo.update('todos', r.id, { title: 'b' }, { baseRev: 5 });
    await repo.update('todos', r.id, { title: 'c' }, { baseRev: 9 });
    await repo.update('todos', r.id, { title: 'd' });
    expect((await ops()).filter((o) => o.kind === 'update').map((o) => o.base_rev)).toEqual([5, 7, 7]);
  });

  it('create fills defaults and queues one insert op', async () => {
    const r = await repo.create('todos', { title: 'a' });
    expect(r).toMatchObject({ kind: 'todo', done: false, priority: 'normal', due_date: null, note: '', steps: [], rev: 0, user_id: U, deleted_at: null, purged_at: null });
    expect(r.created_at).toBe(r.updated_at);
    expect(await ops()).toMatchObject([{ kind: 'insert', id: r.id, base_rev: null, failed: null, fields: { title: 'a', created_at: r.created_at } }]);
  });

  it('create stores the record and queues every content field, with a table, a uuid op_id and a seq', async () => {
    const r = await repo.create('todos', { title: 'a', kind: 'goal', priority: 'high', due_date: '2026-11-30', note: 'n' });
    expect(await rawTodo(r.id)).toEqual(r);
    const [op] = await ops();
    expect(op).toEqual({
      seq: 1,
      op_id: '00000000-0000-4000-8000-000000000002',
      table: 'todos',
      id: r.id,
      kind: 'insert',
      base_rev: null,
      failed: null,
      fields: { kind: 'goal', title: 'a', done: false, priority: 'high', due_date: '2026-11-30', note: 'n', steps: [], created_at: r.created_at },
    });
  });

  it('create ignores undefined values and unknown keys instead of storing them', async () => {
    const r = await repo.create('todos', { title: 'a', priority: undefined, rev: 99, user_id: 'x' } as never);
    expect(r).toMatchObject({ priority: 'normal', rev: 0, user_id: U });
    expect((await ops())[0].fields).not.toHaveProperty('rev');
  });

  it('update changes the record and queues only the changed fields with the last seen rev', async () => {
    const r = await repo.create('todos', { title: 'a' });
    await setRev(r.id, 7);
    const u = await repo.update('todos', r.id, { done: true });
    expect(u.done).toBe(true);
    expect((await ops()).at(-1)).toMatchObject({ kind: 'update', base_rev: 7, fields: { done: true } });
  });

  it('update queues exactly the given fields, keeps rev and created_at, and bumps updated_at locally', async () => {
    const r = await repo.create('todos', { title: 'a', note: 'keep' });
    await setRev(r.id, 3);
    clock += 60_000;
    const u = await repo.update('todos', r.id, { title: 'b', due_date: '2026-12-01' });
    expect(u).toMatchObject({ title: 'b', due_date: '2026-12-01', note: 'keep', rev: 3, created_at: r.created_at, updated_at: new Date(clock).toISOString() });
    expect(await rawTodo(r.id)).toEqual(u);
    expect((await ops()).at(-1)?.fields).toEqual({ title: 'b', due_date: '2026-12-01' });
  });

  it('update with no changes writes and queues nothing', async () => {
    const r = await repo.create('todos', { title: 'a' });
    const fn = vi.fn();
    repo.onChange(fn);
    expect(await repo.update('todos', r.id, {})).toEqual(r);
    expect(await repo.update('todos', r.id, { done: undefined })).toEqual(r);
    expect(await ops()).toHaveLength(1);
    expect(fn).not.toHaveBeenCalled();
  });

  it('update on a trashed record throws TrashedRecordError', async () => {
    const r = await repo.create('todos', { title: 'a' });
    await repo.remove('todos', r.id);
    await expect(repo.update('todos', r.id, { done: true })).rejects.toBeInstanceOf(TrashedRecordError);
    expect(await ops()).toHaveLength(2);
  });

  it('update on a tombstone throws PurgedRecordError and on an unknown id RecordNotFoundError', async () => {
    const r = await repo.create('todos', { title: 'a' });
    await makeTombstone(r.id);
    await expect(repo.update('todos', r.id, { done: true })).rejects.toBeInstanceOf(PurgedRecordError);
    await expect(repo.update('todos', 'nope', { done: true })).rejects.toBeInstanceOf(RecordNotFoundError);
    expect(await ops()).toHaveLength(1);
  });

  it('update validates the changes it is given', async () => {
    const r = await repo.create('todos', { title: 'a' });
    await expect(repo.update('todos', r.id, { title: ' ' })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.update('todos', r.id, { due_date: 'tomorrow' })).rejects.toBeInstanceOf(InvalidRecordError);
    expect((await rawTodo(r.id)).title).toBe('a');
    expect(await ops()).toHaveLength(1);
  });

  it('remove moves a record to trash and restore brings it back', async () => {
    const r = await repo.create('todos', { title: 'a' });
    await repo.remove('todos', r.id);
    expect(await repo.list('todos')).toHaveLength(0);
    expect(await repo.list('todos', { trashed: true })).toHaveLength(1);
    await repo.restore('todos', r.id);
    expect(await repo.list('todos')).toHaveLength(1);
    expect((await ops()).map((o) => o.kind)).toEqual(['insert', 'delete', 'restore']);
  });

  it('delete and restore ops carry no fields and the last seen rev', async () => {
    const r = await repo.create('todos', { title: 'a' });
    await setRev(r.id, 4);
    clock += 1000;
    await repo.remove('todos', r.id);
    expect(await rawTodo(r.id)).toMatchObject({ deleted_at: new Date(clock).toISOString(), updated_at: new Date(clock).toISOString(), rev: 4 });
    await repo.restore('todos', r.id);
    expect(await rawTodo(r.id)).toMatchObject({ deleted_at: null, rev: 4 });
    expect((await ops()).slice(1)).toMatchObject([
      { kind: 'delete', base_rev: 4, fields: {} },
      { kind: 'restore', base_rev: 4, fields: {} },
    ]);
  });

  it('get returns trashed records; list separates live and trashed ones', async () => {
    const live = await repo.create('todos', { title: 'live' });
    const gone = await repo.create('todos', { title: 'gone' });
    await repo.remove('todos', gone.id);
    expect(await repo.get('todos', gone.id)).toMatchObject({ id: gone.id, deleted_at: expect.any(String) });
    expect((await repo.list('todos')).map((r) => r.id)).toEqual([live.id]);
    expect((await repo.list('todos', { trashed: true })).map((r) => r.id)).toEqual([gone.id]);
    expect(await repo.get('todos', 'nope')).toBeUndefined();
  });

  it('removing a trashed record or restoring a live one is a no-op', async () => {
    const r = await repo.create('todos', { title: 'a' });
    const fn = vi.fn();
    repo.onChange(fn);
    await repo.restore('todos', r.id);
    expect(fn).not.toHaveBeenCalled();
    await repo.remove('todos', r.id);
    const trashedAt = (await rawTodo(r.id)).deleted_at;
    clock += 1000;
    await repo.remove('todos', r.id);
    expect((await rawTodo(r.id)).deleted_at).toBe(trashedAt);
    expect((await ops()).map((o) => o.kind)).toEqual(['insert', 'delete']);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('remove and restore reject unknown ids and tombstones', async () => {
    const r = await repo.create('todos', { title: 'a' });
    await makeTombstone(r.id);
    await expect(repo.remove('todos', r.id)).rejects.toBeInstanceOf(PurgedRecordError);
    await expect(repo.remove('todos', 'nope')).rejects.toBeInstanceOf(RecordNotFoundError);
    await expect(repo.restore('todos', 'nope')).rejects.toBeInstanceOf(RecordNotFoundError);
    expect(await ops()).toHaveLength(1);
  });

  it('tombstones are invisible and cannot be restored', async () => {
    const r = await repo.create('todos', { title: 'a' });
    await makeTombstone(r.id);
    expect(await repo.get('todos', r.id)).toBeUndefined();
    expect(await repo.list('todos')).toHaveLength(0);
    expect(await repo.list('todos', { trashed: true })).toHaveLength(0);
    await expect(repo.restore('todos', r.id)).rejects.toBeInstanceOf(PurgedRecordError);
  });

  it('pendingCount ignores failed ops and failedOps lists them', async () => {
    await repo.create('todos', { title: 'a' });
    await markFailed(1, 'bad');
    expect(await repo.pendingCount()).toBe(0);
    expect(await repo.failedOps()).toHaveLength(1);
  });

  it('pendingCount counts queued ops and failedOps returns the failed ones in seq order', async () => {
    const a = await repo.create('todos', { title: 'a' });
    await repo.update('todos', a.id, { done: true });
    await repo.remove('todos', a.id);
    expect(await repo.pendingCount()).toBe(3);
    expect(await repo.failedOps()).toEqual([]);
    await markFailed(3, 'late');
    await markFailed(1, 'early');
    expect(await repo.pendingCount()).toBe(1);
    expect((await repo.failedOps()).map((o) => [o.seq, o.failed])).toEqual([[1, { reason: 'early' }], [3, { reason: 'late' }]]);
  });

  it('retryFailed clears failed on every failed op, keeps seq order and fields, returns the count', async () => {
    const a = await repo.create('todos', { title: 'a' });
    await repo.update('todos', a.id, { done: true });
    await repo.remove('todos', a.id);
    const before = await ops();
    await markFailed(1, 'TypeError: Load failed');
    await markFailed(3, 'title cannot be empty');
    const fn = vi.fn();
    repo.onChange(fn);
    expect(await repo.retryFailed()).toBe(2);
    expect(await ops()).toEqual(before);
    expect(await repo.failedOps()).toEqual([]);
    expect(await repo.pendingCount()).toBe(3);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(null);
  });

  it('discardFailed removes only that failed op and, when nothing else is queued for the record, the local copy', async () => {
    const a = await repo.create('todos', { title: 'a' });
    const b = await repo.create('todos', { title: 'b' });
    await markFailed(1, 'bad');
    await markFailed(2, 'bad');
    const told = vi.fn();
    repo.onChange(told);
    await repo.discardFailed(1);
    expect(await repo.get('todos', a.id)).toBeUndefined();
    expect(await db.raw.get('todos', a.id)).toBeUndefined();
    expect(await repo.get('todos', b.id)).toBeDefined();
    expect((await repo.failedOps()).map((o) => o.seq)).toEqual([2]);
    expect(told).toHaveBeenCalledTimes(1);
    expect(told).toHaveBeenCalledWith('todos');
  });

  it('discardFailed keeps the local copy while another op is queued for the record', async () => {
    const a = await repo.create('todos', { title: 'a' });
    await repo.update('todos', a.id, { title: 'a2' });
    await markFailed(1, 'bad');
    await repo.discardFailed(1);
    expect(await repo.get('todos', a.id)).toBeDefined();
    expect((await ops()).map((o) => o.seq)).toEqual([2]);
  });

  it('discardFailed refuses a pending (not failed) op and a missing one', async () => {
    const a = await repo.create('todos', { title: 'a' });
    await expect(repo.discardFailed(1)).rejects.toThrow();
    await expect(repo.discardFailed(99)).rejects.toThrow();
    expect(await ops()).toHaveLength(1);
    expect(await repo.get('todos', a.id)).toBeDefined();
  });

  it('discardFailed({ resetCursor }) sets the cursor to 0 in the same transaction', async () => {
    const a = await repo.create('todos', { title: 'a' });
    await markFailed(1, 'bad');
    await db.setMeta('cursor', 7);
    await repo.discardFailed(1, { resetCursor: true });
    expect(await db.getMeta('cursor')).toBe(0);
    expect(await db.raw.get('todos', a.id)).toBeUndefined();
  });

  it('discardFailed({ resetCursor }) that aborts changes nothing: op, record and cursor stay', async () => {
    const a = await repo.create('todos', { title: 'a' });
    await markFailed(1, 'bad');
    await db.setMeta('cursor', 7);
    const put = IDBObjectStore.prototype.put;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<typeof put>) {
      if (this.name === 'meta') throw new Error('boom');
      return put.apply(this, args);
    });
    await expect(repo.discardFailed(1, { resetCursor: true })).rejects.toBeInstanceOf(LocalWriteError);
    spy.mockRestore();
    expect((await repo.failedOps()).map((o) => o.seq)).toEqual([1]);
    expect(await db.raw.get('todos', a.id)).toBeDefined();
    expect(await db.getMeta('cursor')).toBe(7);
  });

  it('retryFailed with nothing failed returns 0 and tells nobody', async () => {
    await repo.create('todos', { title: 'a' });
    const fn = vi.fn();
    repo.onChange(fn);
    expect(await repo.retryFailed()).toBe(0);
    expect(fn).not.toHaveBeenCalled();
  });

  it('retryFailed({ onlyNetworkLike }) requeues only ops that failed on a network-looking reason', async () => {
    for (const title of ['a', 'b', 'c', 'd', 'e']) await repo.create('todos', { title });
    await markFailed(1, 'TypeError: Load failed');
    await markFailed(2, 'TypeError: Failed to fetch');
    await markFailed(3, 'TypeError: NetworkError when attempting to fetch resource.');
    await markFailed(4, 'title cannot be empty');
    await markFailed(5, 'invalid');
    expect(await repo.retryFailed({ onlyNetworkLike: true })).toBe(3);
    expect((await repo.failedOps()).map((o) => [o.seq, o.failed!.reason])).toEqual([
      [4, 'title cannot be empty'],
      [5, 'invalid'],
    ]);
  });

  it('onChange fires once per write and can be unsubscribed', async () => {
    const fn = vi.fn();
    const off = repo.onChange(fn);
    await repo.create('todos', { title: 'a' });
    expect(fn).toHaveBeenCalledTimes(1);
    off();
    await repo.create('todos', { title: 'b' });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('onChange fires after the data is readable, for every kind of write, and not for reads or failed writes', async () => {
    const reads: Promise<number>[] = [];
    repo.onChange(() => reads.push(repo.list('todos').then((l) => l.length)));
    const r = await repo.create('todos', { title: 'a' });
    await repo.update('todos', r.id, { done: true });
    await repo.remove('todos', r.id);
    await repo.restore('todos', r.id);
    await repo.list('todos');
    await repo.get('todos', r.id);
    await expect(repo.create('todos', { title: '' })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.update('todos', 'nope', { done: true })).rejects.toBeInstanceOf(RecordNotFoundError);
    // One notification per write, each already seeing that write's result.
    expect(await Promise.all(reads)).toEqual([1, 1, 0, 1]);
  });

  it('onChange tells which table changed (null when only the queue did)', async () => {
    const fn = vi.fn();
    repo.onChange(fn);
    const t = await repo.create('todos', { title: 'a' });
    await repo.create('notes', { kind: 'memo', body: 'm' });
    await repo.remove('todos', t.id);
    expect(fn.mock.calls).toEqual([['todos'], ['notes'], ['todos']]);
  });

  it('a throwing listener neither fails the write nor silences the other listeners', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const after = vi.fn();
    repo.onChange(() => { throw new Error('boom'); });
    repo.onChange(after);
    await expect(repo.create('todos', { title: 'a' })).resolves.toMatchObject({ title: 'a' });
    expect(after).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
    expect(await repo.list('todos')).toHaveLength(1);
  });

  it('rejects text with a lone surrogate (it could never sync) and leaves nothing behind', async () => {
    const bad = 'a\uD800b';
    await expect(repo.create('todos', { title: bad })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.create('todos', { title: 'a', note: bad })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.create('todos', { title: 'a', steps: [{ id: 's', text: bad, done: false }] })).rejects.toBeInstanceOf(InvalidRecordError);
    const r = await repo.create('todos', { title: 'a' });
    await expect(repo.update('todos', r.id, { title: bad })).rejects.toBeInstanceOf(InvalidRecordError);
    expect(await repo.list('todos')).toHaveLength(1);
    expect(await ops()).toHaveLength(1);
  });

  it('rejects invalid fields', async () => {
    await expect(repo.create('todos', { title: '  ' })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.create('todos', { title: 'a', due_date: '2026/11/05' })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.create('todos', { title: 'a', priority: 'urgent' as any })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.create('todos', {} as never)).rejects.toBeInstanceOf(InvalidRecordError);
    expect(await repo.list('todos')).toHaveLength(0);
    expect(await ops()).toHaveLength(0);
  });

  it('update validates the merged record: an end before the stored start is refused', async () => {
    const e = await repo.create('events', { title: 'x', starts_at: '2026-11-23' }); await expect(repo.update('events', e.id, { ends_at: '2026-11-20' })).rejects.toThrow(InvalidRecordError);
  });

  it('creates and edits events under the event rules, and leaves nothing behind when refused', async () => {
    const e = await repo.create('events', { title: '会', starts_at: '2026-11-23' });
    expect(e).toMatchObject({ ...TABLE_DEFAULTS.events, title: '会', starts_at: '2026-11-23' });
    await expect(repo.create('events', { title: '会', starts_at: '2026-02-30' })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.create('events', { title: ' ', starts_at: '2026-11-23' })).rejects.toThrow('title must not be blank');
    // Turning it into a timed event needs the time and the zone in the same edit.
    await expect(repo.update('events', e.id, { all_day: false })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.update('events', e.id, { ends_at: '2026-11-20' })).rejects.toThrow('ends_at must not be before starts_at');
    const timed = await repo.update('events', e.id, { all_day: false, starts_at: '2026-11-23T09:00', tz: 'Asia/Shanghai' });
    expect(timed).toMatchObject({ all_day: false, starts_at: '2026-11-23T09:00', tz: 'Asia/Shanghai' });
    await expect(repo.update('events', e.id, { tz: 'Mars/Base' })).rejects.toBeInstanceOf(InvalidRecordError);
    expect(await db.raw.get('events', e.id)).toMatchObject({ starts_at: '2026-11-23T09:00', tz: 'Asia/Shanghai' });
    // The queued update carries only the patch.
    const q = await ops();
    expect(q).toHaveLength(2);
    expect(q[1]).toMatchObject({ table: 'events', kind: 'update', fields: { all_day: false, starts_at: '2026-11-23T09:00', tz: 'Asia/Shanghai' } });
  });

  it('the event editor can tick done on an event whose tz this device does not know', async () => {
    const e = await repo.create('events', { title: '会', all_day: false, starts_at: '2026-11-23T09:00', tz: 'Asia/Shanghai' });
    // Written by another device whose Intl knows a zone this one does not (stands in via a raw write).
    await db.raw.put('events', { ...(await db.raw.get('events', e.id)), tz: 'Mars/Base' });
    await expect(repo.update('events', e.id, { done: true })).resolves.toMatchObject({ done: true, tz: 'Mars/Base' });
    await expect(repo.update('events', e.id, { title: '改', note: 'n' })).resolves.toMatchObject({ title: '改', tz: 'Mars/Base' });
    await expect(repo.update('events', e.id, { tz: 'Mars/Base2' })).rejects.toBeInstanceOf(InvalidRecordError);
    // Re-sending the same unknown zone is a change of tz too: it must be a real zone.
    await expect(repo.update('events', e.id, { tz: 'Mars/Base' })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.update('events', e.id, { tz: 'Asia/Tokyo' })).resolves.toMatchObject({ tz: 'Asia/Tokyo' });
    const q = await ops();
    expect(q.map((o) => o.fields)).toEqual([expect.anything(), { done: true }, { title: '改', note: 'n' }, { tz: 'Asia/Tokyo' }]);
  });

  it('events take recurrence rules; a rule that cannot hold for the merged record is refused', async () => {
    const e = await repo.create('events', { title: '周会', starts_at: '2026-11-23', rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;UNTIL=20261231' });
    expect(e.rrule).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO;UNTIL=20261231');
    await expect(repo.create('events', { title: 'x', starts_at: '2026-11-23', rrule: 'FREQ=DAILY;INTERVAL=1;UNTIL=20261122' }))
      .rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.create('events', { title: 'x', starts_at: '2026-11-23', rrule: 'FREQ=DAILY' })).rejects.toBeInstanceOf(InvalidRecordError);
    // Moving the start past the stored UNTIL is refused: the rule is checked against the merged record.
    await expect(repo.update('events', e.id, { starts_at: '2027-01-04' })).rejects.toThrow(/until must not be before the start date/);
    await expect(repo.update('events', e.id, { rrule: null })).resolves.toMatchObject({ rrule: null });
  });

  it('repo.create accepts a given id for event_overrides only', async () => {
    const event = await repo.create('events', { title: '周会', starts_at: '2026-11-23', rrule: 'FREQ=DAILY;INTERVAL=1' });
    const given = '5b0c1d6e-7f80-5912-a3b4-c5d6e7f80912';
    const o = await repo.create('event_overrides', { event_id: event.id, occurrence_date: '2026-11-24', done: true }, { id: given });
    expect(o).toMatchObject({ ...TABLE_DEFAULTS.event_overrides, id: given, event_id: event.id, occurrence_date: '2026-11-24', done: true, rev: 0 });
    expect(await db.raw.get('event_overrides', given)).toEqual(o);
    const q = await ops();
    expect(q[q.length - 1]).toMatchObject({ table: 'event_overrides', id: given, kind: 'insert', base_rev: null });
    // Without a given id an override still gets a fresh one.
    const fresh = await repo.create('event_overrides', { event_id: event.id, occurrence_date: '2026-11-25' });
    expect(fresh.id).not.toBe(given);
    // Any other table refuses a given id, and nothing is written.
    const before = (await ops()).length;
    await expect(repo.create('todos', { title: 'a' }, { id: '5b0c1d6e-7f80-5912-a3b4-c5d6e7f80913' })).rejects.toThrow(/id/);
    await expect(repo.create('events', { title: 'a', starts_at: '2026-11-23' }, { id: '5b0c1d6e-7f80-5912-a3b4-c5d6e7f80914' })).rejects.toThrow(/id/);
    await expect(repo.create('event_overrides', { event_id: event.id, occurrence_date: '2026-11-26' }, { id: 'not-a-uuid' }))
      .rejects.toBeInstanceOf(InvalidRecordError);
    expect(await ops()).toHaveLength(before);
    expect(await repo.list('todos')).toHaveLength(0);
  });

  it('creating an override whose id already exists locally throws and changes nothing', async () => {
    const event = await repo.create('events', { title: '周会', starts_at: '2026-11-23', rrule: 'FREQ=DAILY;INTERVAL=1' });
    const given = '5b0c1d6e-7f80-5912-a3b4-c5d6e7f80915';
    const first = await repo.create('event_overrides', { event_id: event.id, occurrence_date: '2026-11-24' }, { id: given });
    const before = await ops();
    await expect(repo.create('event_overrides', { event_id: event.id, occurrence_date: '2026-11-24', done: true }, { id: given }))
      .rejects.toBeInstanceOf(RecordExistsError);
    expect(await db.raw.get('event_overrides', given)).toEqual(first);
    expect(await ops()).toEqual(before);
  });

  it('creates and edits overrides under the override rules', async () => {
    const event = await repo.create('events', { title: '周会', starts_at: '2026-11-23', rrule: 'FREQ=DAILY;INTERVAL=1' });
    await expect(repo.create('event_overrides', { event_id: event.id, occurrence_date: '2026-02-30' })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.create('event_overrides', { event_id: 'x', occurrence_date: '2026-11-24' })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.create('event_overrides', { event_id: event.id, occurrence_date: '2026-11-24', title: ' ' })).rejects.toBeInstanceOf(InvalidRecordError);
    const o = await repo.create('event_overrides', { event_id: event.id, occurrence_date: '2026-11-24', starts_at: '2026-11-25' });
    // The merged record: an end before the stored start is refused.
    await expect(repo.update('event_overrides', o.id, { ends_at: '2026-11-24' })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.update('event_overrides', o.id, { cancelled: true, title: '改' })).resolves.toMatchObject({ cancelled: true, title: '改' });
    await expect(repo.update('event_overrides', o.id, { title: null, starts_at: null })).resolves.toMatchObject({ title: null, starts_at: null });
  });

  it('update validates todos against the stored record too', async () => {
    const r = await repo.create('todos', { title: 'a' });
    // A stored record that has gone bad (not something the repo writes) cannot be edited until it is fixed.
    await db.raw.put('todos', { ...(await rawTodo(r.id)), priority: 'urgent' });
    await expect(repo.update('todos', r.id, { done: true })).rejects.toBeInstanceOf(InvalidRecordError);
    await expect(repo.update('todos', r.id, { priority: 'low', done: true })).resolves.toMatchObject({ priority: 'low', done: true });
  });

  it('create takes its defaults from TABLE_DEFAULTS without sharing them', async () => {
    const r = await repo.create('todos', { title: 'a' });
    expect(r).toMatchObject({ ...TABLE_DEFAULTS.todos, title: 'a' });
    expect(r.steps).not.toBe(TABLE_DEFAULTS.todos.steps);
    r.steps.push({ id: 's', text: 't', done: false });
    expect(TABLE_DEFAULTS.todos.steps).toEqual([]);
  });

  it('search has the agreed shape and returns nothing yet', async () => expect(await repo.search('x')).toEqual([]));

  it('a failed local write rejects with LocalWriteError and leaves nothing behind', async () => {
    const spy = vi.spyOn(db.raw, 'transaction').mockImplementation(() => {
      throw new DOMException('disk full', 'QuotaExceededError');
    });
    await expect(repo.create('todos', { title: 'a' })).rejects.toBeInstanceOf(LocalWriteError);
    spy.mockRestore();
    expect(await repo.list('todos')).toHaveLength(0);
    expect(await ops()).toHaveLength(0);
  });

  it('a write that fails half way through rolls the record write back too', async () => {
    // The queue's key generator is exhausted, so adding the op fails after the record was put.
    await db.raw.put('queue', { seq: 2 ** 53, op_id: 'x' });
    const fn = vi.fn();
    repo.onChange(fn);
    const err = await repo.create('todos', { title: 'a' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LocalWriteError);
    expect((err as LocalWriteError).cause).toBeDefined();
    expect(await db.raw.getAll('todos')).toEqual([]);
    expect(await ops()).toHaveLength(1);
    expect(fn).not.toHaveBeenCalled();
  });

  it('a failed update leaves the old record and the queue unchanged', async () => {
    const r = await repo.create('todos', { title: 'a' });
    await db.raw.put('queue', { seq: 2 ** 53, op_id: 'x' });
    await expect(repo.update('todos', r.id, { title: 'b' })).rejects.toBeInstanceOf(LocalWriteError);
    await expect(repo.remove('todos', r.id)).rejects.toBeInstanceOf(LocalWriteError);
    expect(await rawTodo(r.id)).toEqual(r);
    expect(await ops()).toHaveLength(2);
  });
});

describe('validateTodoFields', () => {
  it('accepts valid and partial fields', () => {
    expect(() => validateTodoFields({})).not.toThrow();
    expect(() => validateTodoFields({ title: 'x', kind: 'goal', priority: 'low', due_date: null })).not.toThrow();
    expect(() => validateTodoFields({ due_date: '2024-02-29' })).not.toThrow();
  });

  it.each([
    ['blank title', { title: ' \t\n' }],
    ['non-string title', { title: 5 }],
    ['unknown kind', { kind: 'event' }],
    ['unknown priority', { priority: 'urgent' }],
    ['slashed date', { due_date: '2026/11/05' }],
    ['unpadded date', { due_date: '2026-1-5' }],
    ['date with time', { due_date: '2026-11-05T00:00' }],
    ['impossible month', { due_date: '2026-13-01' }],
    ['impossible day', { due_date: '2026-02-30' }],
    ['leap day in a common year', { due_date: '2026-02-29' }],
    ['empty date', { due_date: '' }],
    ['non-string date', { due_date: 20261105 }],
  ])('rejects %s', (_name, fields) => {
    expect(() => validateTodoFields(fields as never)).toThrow(InvalidRecordError);
  });
});
