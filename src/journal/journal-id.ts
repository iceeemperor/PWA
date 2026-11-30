// The id of a journal entry is derived from (user, date[, n]), so two devices that both write the day's entry offline
// write the same row and the server merges them, instead of making two rows (the same idea as overrideId).

import { uuidV5 } from '../calendar/occurrence-writes';

/** Fixed namespace for journal ids. Never change it: every stored id depends on it. */
const JOURNAL_NAMESPACE = '8d3f6a52-1c7e-4b9a-a2d4-6e5b0f9c3a17';

/** How many ids one day's chain has (writeJournal gives up after them). */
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

/** The ids of the day's chain, n = 0 .. MAX_JOURNAL_IDS - 1: every id writeJournal may use for that day. */
export function journalChain(userId: string, date: string): Promise<string[]> {
  return Promise.all(Array.from({ length: MAX_JOURNAL_IDS }, (_, n) => journalId(userId, date, n)));
}
