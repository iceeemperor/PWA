import { InvalidRecordError, isCalendarDate, isStorableText } from './validate-fields';
import type { JournalFields } from '../domain/types';

// The journal field rules. The Repo and the backup validator both use validateJournalFields, so the two client checks
// are the same. The cloud has the same rules as CHECKs on the journal table
// (supabase/migrations/20261201000100_journal.sql); tests/db/field-rules.test.ts keeps them in agreement.
// Rule NOT enforced here: one live entry per date (the cloud's unique index; the client picks the id with findJournalSlot).

/**
 * Checks a whole entry (every content field; for an edit, the stored record with the changes applied). Throws
 * InvalidRecordError with a stable English message that names the rule, never the value.
 */
export function validateJournalFields(input: JournalFields): void {
  const f = input as unknown as Record<keyof JournalFields, unknown>;
  if (!isCalendarDate(f.date)) throw new InvalidRecordError('date must be a date in the form YYYY-MM-DD');
  if (typeof f.body !== 'string' || !isStorableText(f.body)) throw new InvalidRecordError('body must be text');
  if (f.encrypted !== false) throw new InvalidRecordError('encrypted must be false');
  if (f.crypto !== null) throw new InvalidRecordError('crypto must be empty');
}
