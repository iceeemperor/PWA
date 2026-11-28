import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isRepeating, occurrences, type Occurrence } from '../../src/calendar/expand';
import { overrideId, restoreOccurrence, setOccurrence, uuidV5 } from '../../src/calendar/occurrence-writes';
import { InvalidRecordError, RecordExistsError, type Repo } from '../../src/data/repo';
import { isUuid } from '../../src/domain/ids';
import type { EventRecord, OverrideRecord } from '../../src/domain/types';
import type { CloudClient } from '../../src/sync/cloud';
import { TEST_USER_A, createTestDb, type TestDb } from '../db/harness';
import { createDevice, type Device } from '../helpers/device';
import { createPgliteCloud } from '../helpers/pglite-cloud';
import { snapshot } from '../helpers/sync-helpers';

const E = '11111111-1111-4111-8111-111111111111';
const DAILY = { title: 'Standup', note: 'daily notes', all_day: false, starts_at: '2026-12-01T09:00', ends_at: '2026-12-01T09:30', tz: 'Asia/Shanghai', rrule: 'FREQ=DAILY;INTERVAL=1' };

let opened: Device[];
let d: Device;
let repo: Repo;

async function track(name: string, cloud: CloudClient): Promise<Device> {
  const x = await createDevice({ name, cloud, userId: TEST_USER_A });
  opened.push(x);
  return x;
}

beforeEach(async () => {
  opened = [];
  // A single device never syncs here, so its cloud is never called.
  d = await track('solo', {} as CloudClient);
  repo = d.repo;
});
afterEach(() => {
  for (const x of opened) x.db.close();
});

async function occ(r: Repo, ev: EventRecord, date: string): Promise<Occurrence> {
  const overrides = (await r.list('event_overrides')) as OverrideRecord[];
  const found = occurrences((await r.get('events', ev.id))!, overrides, date, date)[0];
  if (!found) throw new Error('no occurrence');
  return found;
}
const overridesOf = async (r: Repo) => (await r.list('event_overrides')) as OverrideRecord[];

describe('overrideId', () => {
  it('the algorithm matches the RFC 4122 UUID v5 vector (namespace DNS, www.example.com)', async () => {
    expect(await uuidV5('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'www.example.com')).toBe('2ed6657d-e927-568b-95e1-2665a8aea6a2');
  });
  it('is a stable lowercase UUID v5 per (event, date), and ignores the case of the event id', async () => {
    const a = await overrideId(E, '2026-12-01');
    expect(a).toBe(await overrideId(E, '2026-12-01'));
    expect(isUuid(a)).toBe(true);
    expect(a).toBe(a.toLowerCase());
    expect(a[14]).toBe('5');
    expect('89ab').toContain(a[19]);
    expect(await overrideId(E, '2026-12-02')).not.toBe(a);
    expect(await overrideId(E.toUpperCase(), '2026-12-01')).toBe(a);
  });
});

describe('isRepeating', () => {
  const ev = (over: Partial<EventRecord>) => ({ starts_at: '2026-12-01', rrule: null, ...over }) as EventRecord;
  it('is true for a valid rule only', () => {
    expect(isRepeating(ev({ rrule: 'FREQ=DAILY;INTERVAL=1' }))).toBe(true);
    expect(isRepeating(ev({ rrule: null }))).toBe(false);
    expect(isRepeating(ev({ rrule: 'nonsense' }))).toBe(false);
    expect(isRepeating(ev({ rrule: 'FREQ=DAILY;INTERVAL=1;UNTIL=20261101' }))).toBe(false);
  });
});

describe('setOccurrence', () => {
  it('ticking creates the override with its deterministic id; ticking again updates the same row', async () => {
    const e = await repo.create('events', DAILY);
    await setOccurrence(repo, await occ(repo, e, '2026-12-03'), { done: true });
    let list = await overridesOf(repo);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: await overrideId(e.id, '2026-12-03'), event_id: e.id, occurrence_date: '2026-12-03', done: true });
    await setOccurrence(repo, await occ(repo, e, '2026-12-03'), { done: false });
    list = await overridesOf(repo);
    expect(list).toHaveLength(1);
    expect(list[0].done).toBe(false);
  });
  it('an update touches only the patch keys', async () => {
    const e = await repo.create('events', DAILY);
    await setOccurrence(repo, await occ(repo, e, '2026-12-03'), { title: 'Retro' });
    await setOccurrence(repo, await occ(repo, e, '2026-12-03'), { done: true });
    expect((await overridesOf(repo))[0]).toMatchObject({ title: 'Retro', done: true });
    const ops = (await d.db.raw.getAll('queue')) as { kind: string; fields: Record<string, unknown> }[];
    expect(ops.at(-1)).toMatchObject({ kind: 'update' });
    expect(Object.keys(ops.at(-1)!.fields)).toEqual(['done']);
  });
  it('a nullable value equal to the occurrence default is stored as null', async () => {
    const e = await repo.create('events', DAILY);
    await setOccurrence(repo, await occ(repo, e, '2026-12-03'), {
      title: 'Standup', note: 'daily notes', starts_at: '2026-12-03T09:00', ends_at: '2026-12-03T09:30',
    });
    expect((await overridesOf(repo))[0]).toMatchObject({ title: null, note: null, starts_at: null, ends_at: null });
    await setOccurrence(repo, await occ(repo, e, '2026-12-03'), { title: 'Retro', starts_at: '2026-12-03T10:00' });
    expect((await overridesOf(repo))[0]).toMatchObject({ title: 'Retro', starts_at: '2026-12-03T10:00' });
    await setOccurrence(repo, await occ(repo, e, '2026-12-03'), { title: 'Standup' });
    expect((await overridesOf(repo))[0].title).toBe(null);
  });
  it('refuses a non-repeating event, writing nothing', async () => {
    const e = await repo.create('events', { title: 'once', starts_at: '2026-12-01' });
    const o = { event: e, occurrenceDate: '2026-12-01', starts_at: '2026-12-01', ends_at: null, title: 'once', note: '', done: false, cancelled: false, overridden: false } as Occurrence;
    await expect(setOccurrence(repo, o, { done: true })).rejects.toThrow(InvalidRecordError);
    await expect(setOccurrence(repo, o, { done: true })).rejects.toThrow('not a repeating event');
    expect(await overridesOf(repo)).toEqual([]);
  });
  it('a purged (tombstone) override: does nothing and does not throw', async () => {
    const e = await repo.create('events', DAILY);
    const o = await occ(repo, e, '2026-12-03');
    await setOccurrence(repo, o, { done: true });
    const id = await overrideId(e.id, '2026-12-03');
    const row = await d.db.raw.get('event_overrides', id);
    await d.db.raw.put('event_overrides', { ...row, purged_at: '2026-12-04T00:00:00.000Z', done: false, title: null });
    const before = (await d.db.raw.getAll('queue')).length;
    await expect(setOccurrence(repo, o, { done: true })).resolves.toBeUndefined();
    expect((await d.db.raw.getAll('queue')).length).toBe(before);
    expect((await d.db.raw.get('event_overrides', id)).purged_at).not.toBeNull();
  });
  it('a trashed override is treated like a purged one: nothing happens', async () => {
    const e = await repo.create('events', DAILY);
    const o = await occ(repo, e, '2026-12-03');
    await setOccurrence(repo, o, { done: true });
    await repo.remove('event_overrides', await overrideId(e.id, '2026-12-03'));
    const before = (await d.db.raw.getAll('queue')).length;
    await expect(setOccurrence(repo, o, { done: false })).resolves.toBeUndefined();
    expect((await d.db.raw.getAll('queue')).length).toBe(before);
  });
  it('throws when the parent event is trashed or purged locally', async () => {
    const e = await repo.create('events', DAILY);
    const o = await occ(repo, e, '2026-12-03');
    await repo.remove('events', e.id);
    await expect(setOccurrence(repo, o, { done: true })).rejects.toThrow();
    const row = await d.db.raw.get('events', e.id);
    await d.db.raw.put('events', { ...row, purged_at: '2026-12-04T00:00:00.000Z' });
    await expect(setOccurrence(repo, o, { done: true })).rejects.toThrow();
    expect(await overridesOf(repo)).toEqual([]);
  });
  it('lowercases an upper-case event id on the occurrence', async () => {
    const e = await repo.create('events', DAILY);
    const o = await occ(repo, e, '2026-12-03');
    await setOccurrence(repo, { ...o, event: { ...e, id: e.id.toUpperCase() } }, { done: true });
    expect((await overridesOf(repo))[0].event_id).toBe(e.id);
  });
});

describe('restoreOccurrence', () => {
  it('un-cancels and clears the four nullable fields, but keeps done', async () => {
    const e = await repo.create('events', DAILY);
    await setOccurrence(repo, await occ(repo, e, '2026-12-03'), { done: true, cancelled: true, title: 'X', note: 'n', starts_at: '2026-12-03T10:00', ends_at: '2026-12-03T10:30' });
    await restoreOccurrence(repo, await occ(repo, e, '2026-12-03'));
    expect((await overridesOf(repo))[0]).toMatchObject({ cancelled: false, done: true, title: null, note: null, starts_at: null, ends_at: null });
  });
});

describe('Repo.create with a given override id', () => {
  it('rejects an id that is not lowercase', async () => {
    const e = await repo.create('events', DAILY);
    const id = (await overrideId(e.id, '2026-12-03')).toUpperCase();
    await expect(repo.create('event_overrides', { event_id: e.id, occurrence_date: '2026-12-03' }, { id })).rejects.toThrow(InvalidRecordError);
  });
  it('still throws RecordExistsError for an existing id', async () => {
    const e = await repo.create('events', DAILY);
    const id = await overrideId(e.id, '2026-12-03');
    await repo.create('event_overrides', { event_id: e.id, occurrence_date: '2026-12-03' }, { id });
    await expect(repo.create('event_overrides', { event_id: e.id, occurrence_date: '2026-12-03' }, { id })).rejects.toThrow(RecordExistsError);
  });
});

describe('two devices', () => {
  // The database and devices are made in hooks (their own timeouts), so the test's budget is for the syncs.
  let t: TestDb;
  let a: Device;
  let b: Device;
  let e: EventRecord;
  beforeEach(async () => {
    t = await createTestDb();
    const cloud = createPgliteCloud(t, TEST_USER_A);
    a = await track('a', cloud);
    b = await track('b', cloud);
    e = await a.repo.create('events', DAILY);
    await a.engine.sync();
    await b.engine.sync();
  }, 30_000);
  afterEach(async () => {
    await t.pg.close();
  });

  it('both offline: one ticks done, the other renames the same occurrence; one override row, done and the new title, devices equal', async () => {
    await setOccurrence(a.repo, await occ(a.repo, e, '2026-12-03'), { done: true });
    await setOccurrence(b.repo, await occ(b.repo, e, '2026-12-03'), { title: 'Retro' });
    await a.engine.sync();
    await b.engine.sync();
    await a.engine.sync();
    await b.engine.sync();
    const id = await overrideId(e.id, '2026-12-03');
    const server = await t.pg.query('select id, done, title from event_overrides');
    expect(server.rows).toEqual([{ id, done: true, title: 'Retro' }]);
    for (const x of [a, b]) {
      const list = await overridesOf(x.repo);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id, done: true, title: 'Retro' });
    }
    expect(await snapshot(a)).toEqual(await snapshot(b));
  });
});
