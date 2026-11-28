import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAgenda } from '../../src/agenda/agenda';
import { occurrences, type Occurrence } from '../../src/calendar/expand';
import { overrideId, setOccurrence } from '../../src/calendar/occurrence-writes';
import { openLocalDb } from '../../src/data/local-db';
import { createRepo, type Repo } from '../../src/data/repo';
import type { EventRecord, OverrideRecord, TodoRecord } from '../../src/domain/types';
import type { CloudClient } from '../../src/sync/cloud';
import { createSyncEngine } from '../../src/sync/engine';
import { TEST_USER_A, createTestDb, rowOf, trashAt, type TestDb } from '../db/harness';
import { createDevice, type Device } from '../helpers/device';
import { createFlakyCloud, type FlakyCloud } from '../helpers/flaky-cloud';
import { createPgliteCloud } from '../helpers/pglite-cloud';
import { snapshot } from '../helpers/sync-helpers';
import { seedVersion2 } from '../helpers/version1-db';

const U = TEST_USER_A;
const DAILY = {
  title: 'Standup', note: '', all_day: false, starts_at: '2026-12-01T09:00', ends_at: '2026-12-01T09:30',
  tz: 'Asia/Shanghai', rrule: 'FREQ=DAILY;INTERVAL=1', important: true,
};
const FROM = '2026-12-01';
const TO = '2026-12-10';
const NOW = new Date('2026-12-02T00:00:00Z');

let t: TestDb;
let cloud: CloudClient;
let flakyA: FlakyCloud;
let a: Device;
let b: Device;
let e: EventRecord;
let opened: { close(): void }[];

async function track(name: string, c: CloudClient): Promise<Device> {
  const d = await createDevice({ name, cloud: c, userId: U });
  opened.push(d.db);
  return d;
}
const overridesOf = async (r: Repo) => (await r.list('event_overrides')) as OverrideRecord[];
async function expand(d: Device, from = FROM, to = TO): Promise<Occurrence[]> {
  const events = (await d.repo.list('events')) as EventRecord[];
  const ov = await overridesOf(d.repo);
  return events.flatMap((ev) => occurrences(ev, ov, from, to));
}
async function occ(d: Device, date: string): Promise<Occurrence> {
  const found = (await expand(d, date, date))[0];
  if (!found) throw new Error('no occurrence');
  return found;
}
async function agendaIds(d: Device): Promise<string[]> {
  const todos = (await d.repo.list('todos')) as TodoRecord[];
  const events = (await d.repo.list('events')) as EventRecord[];
  const ov = await overridesOf(d.repo);
  const ag = buildAgenda(todos, events, ov, { now: NOW, tz: 'Asia/Shanghai', mode: 'date', showDone: true });
  return [...ag.groups.flatMap((g) => g.items), ...ag.done].map((i) => i.id);
}
async function all(d: Device, store: string) {
  return ((await d.db.raw.getAll(store)) as Record<string, unknown>[]).sort((x, y) => String(x.id).localeCompare(String(y.id)));
}
async function syncAll(): Promise<void> {
  await a.engine.sync(); await b.engine.sync(); await a.engine.sync(); await b.engine.sync();
}

beforeEach(async () => {
  opened = [];
  t = await createTestDb();
  cloud = createPgliteCloud(t, U);
  flakyA = createFlakyCloud(cloud);
  a = await track('a', flakyA);
  b = await track('b', cloud);
  e = await a.repo.create('events', DAILY);
  await a.engine.sync(); await b.engine.sync();
}, 30_000);

afterEach(async () => {
  vi.restoreAllMocks();
  for (const d of opened) d.close();
  await t.pg.close();
});

describe('repeating events converge across devices and offline', () => {
  it('a repeating event made on one device expands identically on the other', async () => {
    const onA = await expand(a);
    const onB = await expand(b);
    expect(onA).toHaveLength(10);
    expect(onB).toEqual(onA);
    expect(await all(a, 'events')).toEqual(await all(b, 'events'));
  });

  it('two devices tick the same occurrence offline: one override, both done', async () => {
    flakyA.failNext('network', 99);
    await setOccurrence(a.repo, await occ(a, '2026-12-03'), { done: true });
    await setOccurrence(b.repo, await occ(b, '2026-12-03'), { done: true });
    await a.engine.sync(); // offline
    await b.engine.sync();
    flakyA.failNext('network', 0);
    await syncAll();
    const id = await overrideId(e.id, '2026-12-03');
    const server = await t.pg.query('select id, done from event_overrides');
    expect(server.rows).toEqual([{ id, done: true }]);
    for (const d of [a, b]) {
      expect(await overridesOf(d.repo)).toHaveLength(1);
      expect((await occ(d, '2026-12-03')).done).toBe(true);
    }
    expect(await snapshot(a)).toEqual(await snapshot(b));
    expect(await all(a, 'event_overrides')).toEqual(await all(b, 'event_overrides'));
  });

  it('one device ticks done, the other renames it offline: one override with both fields', async () => {
    flakyA.failNext('network', 99);
    await setOccurrence(a.repo, await occ(a, '2026-12-03'), { done: true });
    await setOccurrence(b.repo, await occ(b, '2026-12-03'), { title: 'Retro' });
    await a.engine.sync();
    await b.engine.sync();
    flakyA.failNext('network', 0);
    await syncAll();
    const id = await overrideId(e.id, '2026-12-03');
    expect((await t.pg.query('select id, done, title from event_overrides')).rows).toEqual([{ id, done: true, title: 'Retro' }]);
    for (const d of [a, b]) {
      const list = await overridesOf(d.repo);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id, done: true, title: 'Retro' });
    }
    expect(await all(a, 'event_overrides')).toEqual(await all(b, 'event_overrides'));
  });

  it('one device cancels an occurrence, the other renames it offline: one override with both fields', async () => {
    flakyA.failNext('network', 99);
    await setOccurrence(a.repo, await occ(a, '2026-12-03'), { cancelled: true });
    await setOccurrence(b.repo, await occ(b, '2026-12-03'), { title: 'Retro' });
    await a.engine.sync();
    await b.engine.sync();
    flakyA.failNext('network', 0);
    await syncAll();
    const id = await overrideId(e.id, '2026-12-03');
    expect((await t.pg.query('select id, cancelled, title from event_overrides')).rows).toEqual([{ id, cancelled: true, title: 'Retro' }]);
    for (const d of [a, b]) {
      const list = await overridesOf(d.repo);
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ id, cancelled: true, title: 'Retro' });
    }
    expect(await all(a, 'event_overrides')).toEqual(await all(b, 'event_overrides'));
    expect(await expand(a)).toEqual(await expand(b));
  });

  it('trashing the parent hides its overrides on both devices; restoring brings them back', async () => {
    await setOccurrence(a.repo, await occ(a, '2026-12-03'), { done: true });
    await syncAll();
    expect(await agendaIds(b)).toContain(e.id);
    await a.repo.remove('events', e.id);
    await syncAll();
    for (const d of [a, b]) {
      expect(await agendaIds(d)).toEqual([]);
      expect(await expand(d)).toEqual([]);
    }
    const id = await overrideId(e.id, '2026-12-03');
    expect((await t.pg.query('select id from event_overrides')).rows).toEqual([{ id }]);
    for (const d of [a, b]) expect(await d.db.raw.get('event_overrides', id)).toMatchObject({ done: true });

    await b.repo.restore('events', e.id);
    await syncAll();
    for (const d of [a, b]) {
      expect(await agendaIds(d)).toContain(e.id);
      expect(await expand(d)).toHaveLength(10);
      expect((await occ(d, '2026-12-03')).done).toBe(true);
    }
    expect(await all(a, 'events')).toEqual(await all(b, 'events'));
  });

  it('a purged parent turns its overrides into tombstones on every device', async () => {
    await setOccurrence(a.repo, await occ(a, '2026-12-03'), { done: true, title: 'Retro' });
    await syncAll();
    const id = await overrideId(e.id, '2026-12-03');
    await a.repo.remove('events', e.id);
    await syncAll();
    await trashAt(t, e.id, 40, 'events');
    await t.asRole('postgres');
    await t.pg.query('select purge_expired()'); // cron: no user
    expect((await rowOf(t, id, 'event_overrides')).purged_at).not.toBeNull();
    await syncAll();
    for (const d of [a, b]) {
      expect(await d.repo.get('event_overrides', id)).toBeUndefined();
      expect(await d.repo.get('events', e.id)).toBeUndefined();
      expect(await d.db.raw.get('event_overrides', id)).toMatchObject({ title: null, done: false });
      expect((await d.db.raw.get('event_overrides', id)).purged_at).not.toBeNull();
    }
    expect(await all(a, 'event_overrides')).toEqual(await all(b, 'event_overrides'));
  });

  it('a stage-2.5 device that upgrades pulls the overrides it skipped before', async () => {
    await setOccurrence(a.repo, await occ(a, '2026-12-03'), { done: true, title: 'Retro' });
    await a.engine.sync();
    const id = await overrideId(e.id, '2026-12-03');
    const server = await rowOf(t, id, 'event_overrides');
    // Stage 2.5 skipped the unknown table but advanced its cursor past the row.
    const name = `stage25-${Math.random()}`;
    (await seedVersion2(name, {
      todos: [], events: [], queue: [], meta: { db_id: '00000000-0000-4000-8000-0000000000d2', cursor: Number(server.rev) + 500 },
    })).close();
    const db = await openLocalDb(name);
    opened.push(db);
    const repo = createRepo(db, { userId: () => U });
    const engine = createSyncEngine({ db, cloud });
    expect(await db.raw.getAll('event_overrides')).toEqual([]);
    await engine.sync();
    expect(await repo.get('event_overrides', id)).toMatchObject({ event_id: e.id, occurrence_date: '2026-12-03', done: true, title: 'Retro' });
  });
});
