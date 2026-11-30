import { describe, expect, it } from 'vitest';
import { findJournalSlot, journalId } from '../../src/journal/journal-id';
import type { JournalRecord } from '../../src/domain/types';

const U1 = '00000000-0000-4000-8000-0000000000a1';
const U2 = '00000000-0000-4000-8000-0000000000a2';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const record = (id: string, over: Partial<JournalRecord> = {}): JournalRecord => ({
  id, user_id: U1, created_at: '2026-11-30T00:00:00.000Z', updated_at: '2026-11-30T00:00:00.000Z', rev: 1,
  deleted_at: null, purged_at: null, date: '2026-11-30', body: '', encrypted: false, crypto: null, ...over,
});
/** A repo whose get answers from a map; anything missing is undefined (as for a purged record). */
const repoWith = (rows: Map<string, JournalRecord>) => ({
  get: async (_t: string, id: string) => rows.get(id),
}) as never;

describe('journalId', () => {
  it('is stable, lowercase, and differs by user, date and n', async () => {
    const a = await journalId(U1, '2026-11-30');
    expect(a).toMatch(UUID);
    expect(await journalId(U1, '2026-11-30')).toBe(a);
    expect(await journalId(U1, '2026-11-30', 0)).toBe(a);
    expect(await journalId(U1.toUpperCase(), '2026-11-30')).toBe(a);
    const others = [await journalId(U2, '2026-11-30'), await journalId(U1, '2026-12-01'), await journalId(U1, '2026-11-30', 1), await journalId(U1, '2026-11-30', 2)];
    expect(new Set([a, ...others]).size).toBe(5);
  });
});

describe('findJournalSlot', () => {
  it('returns the first id, empty, when nothing is stored', async () => {
    const slot = await findJournalSlot(repoWith(new Map()), U1, '2026-11-30');
    expect(slot).toEqual({ id: await journalId(U1, '2026-11-30', 0), live: null });
  });

  it('returns the live entry', async () => {
    const id = await journalId(U1, '2026-11-30', 0);
    const live = record(id);
    expect(await findJournalSlot(repoWith(new Map([[id, live]])), U1, '2026-11-30')).toEqual({ id, live });
  });

  it('skips trashed and purged ids and returns the first free one, or the live one further on', async () => {
    const ids = await Promise.all([0, 1, 2, 3].map((n) => journalId(U1, '2026-11-30', n)));
    const rows = new Map([
      [ids[0], record(ids[0], { deleted_at: '2026-11-30T01:00:00.000Z' })],
      [ids[1], record(ids[1], { deleted_at: '2026-11-30T01:00:00.000Z', purged_at: '2026-12-30T01:00:00.000Z' })],
    ]);
    expect(await findJournalSlot(repoWith(rows), U1, '2026-11-30')).toEqual({ id: ids[2], live: null });
    const live = record(ids[2]);
    rows.set(ids[2], live);
    expect(await findJournalSlot(repoWith(rows), U1, '2026-11-30')).toEqual({ id: ids[2], live });
  });

  it('gives up after 20 used ids', async () => {
    const rows = new Map<string, JournalRecord>();
    for (let n = 0; n < 20; n++) {
      const id = await journalId(U1, '2026-11-30', n);
      rows.set(id, record(id, { deleted_at: '2026-11-30T01:00:00.000Z' }));
    }
    await expect(findJournalSlot(repoWith(rows), U1, '2026-11-30')).rejects.toThrow('这一天的日记已被删除太多次');
    rows.delete(await journalId(U1, '2026-11-30', 19));
    expect((await findJournalSlot(repoWith(rows), U1, '2026-11-30')).live).toBeNull();
  });
});
