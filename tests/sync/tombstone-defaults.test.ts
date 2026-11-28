import { afterEach, expect, it } from 'vitest';
import { openLocalDb, type LocalDb } from '../../src/data/local-db';
import { TABLE_DEFAULTS } from '../../src/domain/tables';
import type { PushResult } from '../../src/domain/types';
import type { CloudClient } from '../../src/sync/cloud';
import { createSyncEngine } from '../../src/sync/engine';

let db: LocalDb;
afterEach(() => db.close());

// A cloud that answers every push with dropped_purged (no record) and has nothing to pull.
const purgedCloud: CloudClient = {
  push: async (): Promise<PushResult> => ({ status: 'dropped_purged', conflict: false, rev: null, record: null, message: null }),
  pull: async () => ({ rows: [], has_more: false }),
  purgeExpired: async () => {},
  importBackup: async () => ({ added: 0, restored: 0, skipped: {} }),
};

it('a purged event becomes a tombstone whose content is TABLE_DEFAULTS.events', async () => {
  db = await openLocalDb(`tombstone-events-${Math.random()}`);
  const id = '00000000-0000-4000-8000-0000000000e1';
  await db.raw.put('events', {
    id, user_id: 'u', created_at: 'c', updated_at: 'u', rev: 4, deleted_at: null, purged_at: null,
    title: '会', all_day: false, starts_at: '2026-11-23T09:00', ends_at: '2026-11-23T10:00', tz: 'Asia/Shanghai',
    note: 'secret', important: true, done: true, rrule: null,
  });
  await db.raw.add('queue', { op_id: 'op', table: 'events', id, kind: 'update', base_rev: 4, fields: { note: 'secret' }, failed: null });
  const engine = createSyncEngine({ db, cloud: purgedCloud });
  expect(await engine.sync()).toMatchObject({ outcome: 'ok', dropped: 1 });
  const stored = (await db.raw.get('events', id)) as Record<string, unknown>;
  expect(stored).toMatchObject({ ...TABLE_DEFAULTS.events, id, rev: 4 });
  expect(stored.purged_at).not.toBeNull();
  expect(await db.raw.getAll('queue')).toEqual([]);
});

const OVERRIDE_ID = '00000000-0000-4000-8000-0000000000f1';
const liveOverride = {
  id: OVERRIDE_ID, user_id: 'u', created_at: 'c', updated_at: 'u', rev: 4, deleted_at: null, purged_at: null,
  event_id: '00000000-0000-4000-8000-0000000000e1', occurrence_date: '2026-12-01', done: true, cancelled: false,
  title: '改', starts_at: '2026-12-01T10:00', ends_at: null, note: 'secret',
};

it('a purged event override becomes a tombstone whose content is TABLE_DEFAULTS.event_overrides', async () => {
  db = await openLocalDb(`tombstone-overrides-${Math.random()}`);
  await db.raw.put('event_overrides', liveOverride);
  await db.raw.add('queue', { op_id: 'op', table: 'event_overrides', id: OVERRIDE_ID, kind: 'update', base_rev: 4, fields: { note: 'secret' }, failed: null });
  const engine = createSyncEngine({ db, cloud: purgedCloud });
  expect(await engine.sync()).toMatchObject({ outcome: 'ok', dropped: 1 });
  const stored = (await db.raw.get('event_overrides', OVERRIDE_ID)) as Record<string, unknown>;
  expect(stored).toMatchObject({ ...TABLE_DEFAULTS.event_overrides, id: OVERRIDE_ID, rev: 4 });
  expect(stored.purged_at).not.toBeNull();
  expect(await db.raw.getAll('queue')).toEqual([]);
});

it('a pulled override tombstone becomes a local tombstone with default content', async () => {
  db = await openLocalDb(`tombstone-pulled-override-${Math.random()}`);
  await db.raw.put('event_overrides', liveOverride);
  const tombstone = {
    ...liveOverride, ...TABLE_DEFAULTS.event_overrides, rev: 9, updated_at: '2026-12-20T00:00:00.000Z',
    deleted_at: '2026-11-01T00:00:00.000Z', purged_at: '2026-12-20T00:00:00.000Z',
  };
  let pulled = false;
  const cloud: CloudClient = {
    ...purgedCloud,
    pull: async () => {
      if (pulled) return { rows: [], has_more: false };
      pulled = true;
      return { rows: [{ table: 'event_overrides', row: tombstone }], has_more: false };
    },
  };
  const engine = createSyncEngine({ db, cloud });
  expect(await engine.sync()).toMatchObject({ outcome: 'ok', pulled: 1 });
  const stored = (await db.raw.get('event_overrides', OVERRIDE_ID)) as Record<string, unknown>;
  expect(stored).toMatchObject({ ...TABLE_DEFAULTS.event_overrides, id: OVERRIDE_ID, rev: 9, purged_at: '2026-12-20T00:00:00.000Z' });
  expect(await db.getMeta('cursor')).toBe(9);
});
