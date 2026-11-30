// The id of a journal entry is derived from (user, date[, n]), so two devices that both write the day's entry offline
// write the same row and the server merges them, instead of making two rows (the same idea as overrideId).

import { uuidV5 } from '../calendar/occurrence-writes';
import type { Repo } from '../data/repo';
import type { JournalRecord } from '../domain/types';

/** Fixed namespace for journal ids. Never change it: every stored id depends on it. */
const JOURNAL_NAMESPACE = '8d3f6a52-1c7e-4b9a-a2d4-6e5b0f9c3a17';

/** How many ids of one day's chain findJournalSlot tries. */
export const MAX_JOURNAL_IDS = 20;

/**
 * The id of the day's entry: stable, lowercase, and the same on every device. `n` picks a link in the fallback chain
 * used when the earlier ids are trashed or purged; n = 0 is the original id (name `<user>/<date>`), n > 0 names
 * `<user>/<date>/<n>`.
 */
export function journalId(userId: string, date: string, n = 0): Promise<string> {
  const name = `${userId.toLowerCase()}/${date}`;
  return uuidV5(JOURNAL_NAMESPACE, n === 0 ? name : `${name}/${n}`);
}

/**
 * Where the day's entry lives: the first of journalId(user, date, 0), (..., 1), ... whose local copy is live (returned
 * with its record) or does not exist (returned with `live: null`: the id to create the entry under). A trashed id is
 * skipped, and so is a purged one when the repo shows it. Repo.get hides a tombstone, so for a purged id the caller's
 * create can still throw RecordExistsError: it then asks for the next id the way setOccurrence does.
 * Throws when 20 ids are all taken.
 */
export async function findJournalSlot(
  repo: Pick<Repo, 'get'>,
  userId: string,
  date: string,
): Promise<{ id: string; live: JournalRecord | null }> {
  for (let n = 0; n < MAX_JOURNAL_IDS; n++) {
    const id = await journalId(userId, date, n);
    const record = await repo.get('journal', id);
    if (record === undefined) return { id, live: null };
    if (record.deleted_at === null && record.purged_at === null) return { id, live: record };
  }
  throw new Error('这一天的日记已被删除太多次');
}
