import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RecordNotFoundError, type Repo } from '../../src/data/repo';
import type { JournalRecord, QueuedOp } from '../../src/domain/types';
import { journalChain, journalId } from '../../src/journal/journal-id';
import { findJournalEntry } from '../../src/journal/journal-read';
import { JOURNAL_CHAIN_FULL, JournalChainFullError, JournalDateTakenError, mergedPrefix, restoreJournal, writeJournal } from '../../src/journal/journal-writes';
import type { CloudClient } from '../../src/sync/cloud';
import { TEST_USER_A } from '../db/harness';
import { createDevice, type Device } from '../helpers/device';

const U = TEST_USER_A;
const DAY = '2026-11-30';
const SEP = '\n\n---\n\n';

let opened: Device[];
let d: Device;
let repo: Repo;

beforeEach(async () => {
  opened = [];
  // A single device never syncs here, so its cloud is never called.
  d = await createDevice({ name: 'solo', cloud: {} as CloudClient, userId: U });
  opened.push(d);
  repo = d.repo;
});
afterEach(() => {
  for (const x of opened) x.db.close();
});

const queue = async () => (await d.db.raw.getAll('queue')) as QueuedOp[];

/** Puts a purged tombstone (or a trashed row) for `id` straight into the local store. */
async function putDead(id: string, how: 'purged' | 'trashed'): Promise<void> {
  const at = '2026-11-29T00:00:00.000Z';
  await d.db.raw.put('journal', {
    id, user_id: U, date: DAY, body: how === 'purged' ? '' : 'old', encrypted: false, crypto: null,
    created_at: at, updated_at: at, rev: 3, deleted_at: at, purged_at: how === 'purged' ? at : null,
  });
}

describe('writeJournal', () => {
  it('writeJournal creates on the first write and updates after, sending only body and baseRev', async () => {
    const first = await writeJournal(repo, U, DAY, 'one');
    expect(first).toMatchObject({ id: await journalId(U, DAY, 0), date: DAY, body: 'one' });
    const second = await writeJournal(repo, U, DAY, 'one two', { baseRev: 0 });
    expect(second).toMatchObject({ id: first.id, body: 'one two' });
    const ops = await queue();
    expect(ops).toHaveLength(2);
    expect(ops[0]).toMatchObject({ kind: 'insert', id: first.id, base_rev: null });
    expect(Object.keys(ops[0].fields).sort()).toEqual(['body', 'created_at', 'date']);
    expect(ops[1]).toMatchObject({ kind: 'update', id: first.id, base_rev: 0, fields: { body: 'one two' } });
    expect(await repo.list('journal')).toHaveLength(1);
  });

  it('skips a trashed id and creates under the next one', async () => {
    await putDead(await journalId(U, DAY, 0), 'trashed');
    const rec = await writeJournal(repo, U, DAY, 'new');
    expect(rec.id).toBe(await journalId(U, DAY, 1));
  });

  it('a purged id that get hides makes create throw; it then tries the next id', async () => {
    const id0 = await journalId(U, DAY, 0);
    await putDead(id0, 'purged');
    expect(await repo.get('journal', id0)).toBeUndefined();
    const rec = await writeJournal(repo, U, DAY, 'new');
    expect(rec).toMatchObject({ id: await journalId(U, DAY, 1), body: 'new' });
    // The tombstone is untouched; only the new entry is queued.
    expect((await d.db.raw.get('journal', id0)).purged_at).not.toBeNull();
    expect((await queue()).map((o) => [o.kind, o.id])).toEqual([['insert', rec.id]]);
  });

  it('updates a live entry after a free id (a merge settled onto a later id) instead of creating before it', async () => {
    const id1 = await journalId(U, DAY, 1);
    const at = '2026-11-29T00:00:00.000Z';
    await d.db.raw.put('journal', {
      id: id1, user_id: U, date: DAY, body: 'merged', encrypted: false, crypto: null,
      created_at: at, updated_at: at, rev: 4, deleted_at: null, purged_at: null,
    });
    const rec = await writeJournal(repo, U, DAY, 'merged!', { baseRev: 4 });
    expect(rec).toMatchObject({ id: id1, body: 'merged!' });
    expect(await repo.get('journal', await journalId(U, DAY, 0))).toBeUndefined();
    expect((await queue()).map((o) => [o.kind, o.id, o.base_rev])).toEqual([['update', id1, 4]]);
  });

  it('gives up after 20 dead ids', async () => {
    for (let n = 0; n < 20; n++) await putDead(await journalId(U, DAY, n), n % 2 === 0 ? 'purged' : 'trashed');
    await expect(writeJournal(repo, U, DAY, 'x')).rejects.toThrow(new JournalChainFullError());
    expect(JOURNAL_CHAIN_FULL).toBe('这一天的日记已被删除太多次');
    expect(await queue()).toHaveLength(0);
  });
});

describe('restoreJournal', () => {
  it('restoreJournal refuses when the day already has a live entry', async () => {
    const old = await writeJournal(repo, U, DAY, 'old');
    await repo.remove('journal', old.id);
    const live = await writeJournal(repo, U, DAY, 'new');
    expect(live.id).not.toBe(old.id);
    const before = (await queue()).length;
    await expect(restoreJournal(repo, old.id)).rejects.toBeInstanceOf(JournalDateTakenError);
    expect((await queue()).length).toBe(before);
    expect(((await repo.get('journal', old.id)) as JournalRecord).deleted_at).not.toBeNull();
  });

  it('restores when the day has no other live entry', async () => {
    const old = await writeJournal(repo, U, DAY, 'old');
    await repo.remove('journal', old.id);
    await restoreJournal(repo, old.id);
    expect(((await repo.get('journal', old.id)) as JournalRecord).deleted_at).toBeNull();
    expect((await queue()).at(-1)).toMatchObject({ kind: 'restore', id: old.id });
  });
});

describe('mergedPrefix', () => {
  it('is the part before the pushed body, separator included', () => {
    expect(mergedPrefix(`A${SEP}B`, 'B')).toBe(`A${SEP}`);
  });
  it('is empty when the merged body is the pushed body', () => {
    expect(mergedPrefix('B', 'B')).toBe('');
  });
  it('is the merged body plus a separator when the pushed body was blank', () => {
    expect(mergedPrefix('A', ' \n')).toBe(`A${SEP}`);
    expect(mergedPrefix('A', '')).toBe(`A${SEP}`);
  });
  it('is empty when both are blank (the server would replace a blank stored body)', () => {
    expect(mergedPrefix('  ', '')).toBe('');
  });
  it('is null when the merged body does not end with the pushed body', () => {
    expect(mergedPrefix('A changed', 'B')).toBeNull();
    expect(mergedPrefix('AB', 'B')).toBeNull();
  });
});

// Fix wave: a live entry whose id is not in this user's chain (an import keeps the file's ids, which may come from
// another account) is still the day's entry.
describe('a live entry outside the chain', () => {
  const FOREIGN = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
  async function putLive(id: string, o: { date?: string; body?: string; trashed?: boolean } = {}): Promise<void> {
    const at = '2026-11-29T00:00:00.000Z';
    await d.db.raw.put('journal', {
      id, user_id: U, date: o.date ?? DAY, body: o.body ?? 'imported', encrypted: false, crypto: null,
      created_at: at, updated_at: at, rev: 5, deleted_at: o.trashed === true ? at : null, purged_at: null,
    });
  }

  it('findJournalEntry falls back to the day\'s live entry by date when the chain has none', async () => {
    await putLive(FOREIGN);
    await putLive('1f1f1f1f-0f0f-4f0f-8f0f-0f0f0f0f0f0f', { date: '2026-11-29', body: 'other day' });
    await putLive('2f2f2f2f-0f0f-4f0f-8f0f-0f0f0f0f0f0f', { body: 'trashed', trashed: true });
    expect(await findJournalEntry(repo, await journalChain(U, DAY), DAY)).toMatchObject({ id: FOREIGN, body: 'imported' });
    expect(await findJournalEntry(repo, await journalChain(U, '2026-12-01'), '2026-12-01')).toBeNull();
  });

  it('findJournalEntry reads only the chain when it has the live entry', async () => {
    const mine = await writeJournal(repo, U, DAY, 'mine');
    const list = vi.spyOn(repo, 'list');
    expect(await findJournalEntry(repo, await journalChain(U, DAY), DAY)).toMatchObject({ id: mine.id });
    expect(list).not.toHaveBeenCalled();
  });

  it('writeJournal updates it instead of creating a chain entry', async () => {
    await putLive(FOREIGN);
    const rec = await writeJournal(repo, U, DAY, 'imported, more', { baseRev: 5 });
    expect(rec).toMatchObject({ id: FOREIGN, body: 'imported, more' });
    expect(await repo.list('journal')).toHaveLength(1);
    expect((await queue()).map((o) => [o.kind, o.id, o.base_rev])).toEqual([['update', FOREIGN, 5]]);
  });
});

describe('writeJournal racing a settled merge', () => {
  it('walks again when the live entry it read is gone before the update (RecordNotFoundError)', async () => {
    const first = await writeJournal(repo, U, DAY, 'a');
    const id1 = await journalId(U, DAY, 1);
    const at = '2026-11-29T00:00:00.000Z';
    const realUpdate = repo.update.bind(repo);
    let raced = false;
    // settleMerged lands between writeJournal's read and its update: the pushed row is deleted, the merged one is put.
    vi.spyOn(repo, 'update').mockImplementation(async (t, id, changes, o) => {
      if (!raced) {
        raced = true;
        await d.db.raw.delete('journal', first.id);
        await d.db.raw.put('journal', {
          id: id1, user_id: U, date: DAY, body: `x${SEP}a`, encrypted: false, crypto: null,
          created_at: at, updated_at: at, rev: 7, deleted_at: null, purged_at: null,
        });
      }
      return realUpdate(t, id, changes, o);
    });
    const rec = await writeJournal(repo, U, DAY, `x${SEP}ab`, { baseRev: 7 });
    expect(rec).toMatchObject({ id: id1, body: `x${SEP}ab` });
    expect((await repo.list('journal')).map((r) => r.id)).toEqual([id1]);
  });

  it('walks again when it was trashed meanwhile (TrashedRecordError) and creates the next entry', async () => {
    const first = await writeJournal(repo, U, DAY, 'a');
    const realUpdate = repo.update.bind(repo);
    let raced = false;
    vi.spyOn(repo, 'update').mockImplementation(async (t, id, changes, o) => {
      if (!raced) {
        raced = true;
        await repo.remove('journal', first.id);
      }
      return realUpdate(t, id, changes, o);
    });
    const rec = await writeJournal(repo, U, DAY, 'ab', { baseRev: 0 });
    expect(rec).toMatchObject({ id: await journalId(U, DAY, 1), body: 'ab' });
  });

  it('does not retry other errors, nor a second race', async () => {
    await writeJournal(repo, U, DAY, 'a');
    const update = vi.spyOn(repo, 'update').mockRejectedValue(new RecordNotFoundError());
    await expect(writeJournal(repo, U, DAY, 'ab')).rejects.toBeInstanceOf(RecordNotFoundError);
    expect(update).toHaveBeenCalledTimes(2);
  });
});
