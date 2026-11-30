// Reading journal entries for the journal page: the day's entry (by date, plan decision 6) and the recent list.

import type { Repo } from '../data/repo';
import type { JournalRecord } from '../domain/types';
import { firstLine } from '../notes/markdown';
import { journalChain } from './journal-id';

export { journalChain };

/**
 * The day's live entry, or null: the first live record of the chain (`ids` from journalChain). Every id is read, not
 * only up to the first missing one: Repo.get hides a purged tombstone, so a live entry can sit after a "missing" id.
 * After a merge the entry can be under another id of the chain than the one written (plan decision 4).
 * When the chain has none, any live entry of that date is the day's entry: an import keeps the ids of its file, which
 * may come from another account and so lie outside this user's chain. Only a day with no entry in the chain reads the
 * whole table. Should there be two (the server allows one), the lowest id is taken, so every reader picks the same.
 */
export async function findJournalEntry(repo: Pick<Repo, 'get' | 'list'>, ids: string[], date: string): Promise<JournalRecord | null> {
  const recs = await Promise.all(ids.map((id) => repo.get('journal', id)));
  const inChain = recs.find((r): r is JournalRecord => r !== undefined && r.deleted_at === null && r.date === date);
  if (inChain !== undefined) return inChain;
  const byDate = (await repo.list('journal')).filter((r) => r.date === date);
  byDate.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return byDate[0] ?? null;
}

/** One row of the recent list: what it shows, without the body. */
export interface JournalSummary {
  id: string;
  date: string;
  line: string;
}

/** The first line of a body as the recent list shows it, read only from its start (a body can be long). */
export function journalLine(body: string): string {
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
  return all.slice(0, limit).map((r) => ({ id: r.id, date: r.date, line: journalLine(r.body) }));
}
