// Reading journal entries for the journal page: the day's entry (by date, plan decision 6) and the recent list.

import type { Repo } from '../data/repo';
import type { JournalRecord } from '../domain/types';
import { firstLine } from '../notes/markdown';
import { MAX_JOURNAL_IDS, journalId } from './journal-id';

/** The ids of the day's chain, n = 0 .. MAX_JOURNAL_IDS - 1 (the ids writeJournal may use for that day). */
export function journalChain(userId: string, date: string): Promise<string[]> {
  return Promise.all(Array.from({ length: MAX_JOURNAL_IDS }, (_, n) => journalId(userId, date, n)));
}

/**
 * The day's live entry, or null: the first live record of the chain (`ids` from journalChain). Every id is read, not
 * only up to the first missing one: Repo.get hides a purged tombstone, so a live entry can sit after a "missing" id.
 * After a merge the entry can be under another id of the chain than the one written (plan decision 4).
 */
export async function findJournalEntry(repo: Pick<Repo, 'get'>, ids: string[], date: string): Promise<JournalRecord | null> {
  const recs = await Promise.all(ids.map((id) => repo.get('journal', id)));
  return recs.find((r): r is JournalRecord => r !== undefined && r.deleted_at === null && r.date === date) ?? null;
}

/** One row of the recent list: what it shows, without the body. */
export interface JournalSummary {
  id: string;
  date: string;
  line: string;
}

/** The first line of a body, read only from its start (a body can be long). */
function summaryLine(body: string): string {
  const start = body.search(/\S/);
  return start < 0 ? '' : firstLine(body.slice(start, start + 200));
}

/**
 * The `limit` live entries with the latest dates, newest first, as summaries: the bodies are dropped as soon as they
 * are read, so a long history is not held in memory.
 */
export async function recentJournal(repo: Pick<Repo, 'list'>, limit = 30): Promise<JournalSummary[]> {
  const all = await repo.list('journal');
  all.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? -1 : 1));
  return all.slice(0, limit).map((r) => ({ id: r.id, date: r.date, line: summaryLine(r.body) }));
}
