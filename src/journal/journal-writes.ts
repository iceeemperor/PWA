// Writes to journal entries. An entry is found by its day, not by its id: the id comes from journalId (plan decision 2).

import { RecordExistsError, RecordNotFoundError, TrashedRecordError, type Repo } from '../data/repo';
import type { JournalRecord } from '../domain/types';
import { journalChain } from './journal-id';
import { findJournalEntry } from './journal-read';

export { JOURNAL_SEPARATOR, mergedPrefix } from './journal-merge';

/** The message of JournalChainFullError. */
export const JOURNAL_CHAIN_FULL = '这一天的日记已被删除太多次';

/** writeJournal found every id of the day's chain trashed or purged: no entry can be written for that day. */
export class JournalChainFullError extends Error {
  constructor() {
    super(JOURNAL_CHAIN_FULL);
    this.name = 'JournalChainFullError';
  }
}

/** restoreJournal refused: the entry's day already has another live entry here (plan decision 8). */
export class JournalDateTakenError extends Error {
  constructor(message = '这一天已经有日记了，不能恢复。可以展开查看旧内容并复制') {
    super(message);
    this.name = 'JournalDateTakenError';
  }
}

const isLive = (r: JournalRecord | undefined): r is JournalRecord => r !== undefined && r.deleted_at === null;

/**
 * Saves the body of the day's entry: updates the live entry (only `body`, with `baseRev`), or creates it under the
 * first free id of the day's chain (one with no local record). The live entry is the one findJournalEntry finds: along
 * the whole chain first (a merge settled onto a later id removes the pushed row here, plan decision 4, leaving a free id
 * before the live entry, and creating there would push the whole body to be merged again), then by date (an imported
 * entry under an id outside the chain; creating next to it would merge the whole body into it on every save).
 * Repo.get hides a purged tombstone, so such an id looks free and create throws RecordExistsError: the next id is tried
 * then, the way setOccurrence does, up to the same limit of 20 ids; past them it throws JournalChainFullError.
 * The entry it read can go before it is updated (a merge settling deletes the pushed row, or it is trashed): then the
 * day is looked at once more.
 */
export async function writeJournal(
  repo: Repo,
  userId: string,
  date: string,
  body: string,
  o?: { baseRev?: number },
): Promise<JournalRecord> {
  try {
    return await writeOnce(repo, userId, date, body, o);
  } catch (e) {
    if (!(e instanceof RecordNotFoundError || e instanceof TrashedRecordError)) throw e;
    return writeOnce(repo, userId, date, body, o);
  }
}

async function writeOnce(repo: Repo, userId: string, date: string, body: string, o?: { baseRev?: number }): Promise<JournalRecord> {
  const ids = await journalChain(userId, date);
  const live = await findJournalEntry(repo, ids, date);
  if (live !== null) return repo.update('journal', live.id, { body }, o);
  for (const id of ids) {
    if ((await repo.get('journal', id)) !== undefined) continue;
    try {
      return await repo.create('journal', { date, body }, { id });
    } catch (e) {
      if (!(e instanceof RecordExistsError)) throw e;
      // Either a tombstone (get hides it) or one written just now.
      const now = await repo.get('journal', id);
      if (isLive(now)) return repo.update('journal', id, { body }, o);
    }
  }
  throw new JournalChainFullError();
}

/**
 * Takes an entry out of the trash, unless its day already has another live entry here: then it throws
 * JournalDateTakenError and nothing is queued.
 */
export async function restoreJournal(repo: Repo, id: string): Promise<void> {
  const entry = await repo.get('journal', id);
  if (entry !== undefined && (await repo.list('journal')).some((r) => r.date === entry.date && r.id !== entry.id)) {
    throw new JournalDateTakenError();
  }
  await repo.restore('journal', id);
}
