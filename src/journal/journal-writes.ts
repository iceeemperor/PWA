// Writes to journal entries. An entry is found by its day, not by its id: the id comes from journalId (plan decision 2).

import { RecordExistsError, type Repo } from '../data/repo';
import type { JournalRecord } from '../domain/types';
import { MAX_JOURNAL_IDS, journalId } from './journal-id';

export { JOURNAL_SEPARATOR, mergedPrefix } from './journal-merge';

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
 * first free id of the day's chain (findJournalSlot's rule). Repo.get hides a purged tombstone, so such an id looks
 * free and create throws RecordExistsError: the next id is tried then, the way setOccurrence does, up to the same
 * limit of 20 ids.
 */
export async function writeJournal(
  repo: Repo,
  userId: string,
  date: string,
  body: string,
  o?: { baseRev?: number },
): Promise<JournalRecord> {
  for (let n = 0; n < MAX_JOURNAL_IDS; n++) {
    const id = await journalId(userId, date, n);
    const existing = await repo.get('journal', id);
    if (existing !== undefined) {
      if (!isLive(existing)) continue;
      return repo.update('journal', id, { body }, o);
    }
    try {
      return await repo.create('journal', { date, body }, { id });
    } catch (e) {
      if (!(e instanceof RecordExistsError)) throw e;
      // Either a tombstone (get hides it) or one written just now.
      const now = await repo.get('journal', id);
      if (isLive(now)) return repo.update('journal', id, { body }, o);
    }
  }
  throw new Error('这一天的日记已被删除太多次');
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
