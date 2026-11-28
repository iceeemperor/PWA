import { isUuid } from '../domain/ids';
import type { OverrideFields } from '../domain/types';
import { InvalidRecordError, isCalendarDate, isNonBlank, isStorableText } from './validate-fields';

// The event override field rules (spec 5.1.1). The Repo uses this function (and, from stage 3 Task 4, the backup
// validator). The cloud has the same rules as CHECKs and column types on event_overrides
// (supabase/migrations/20261128000100_recurrence.sql), except that the cloud checks only the shape of each date column
// on its own: this side also requires days that are on the calendar, and, when both starts_at and ends_at are set,
// that they are in the same form and the end is not before the start. tests/db/field-rules.test.ts keeps the two in
// agreement.

const DATE_FORM = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const LOCAL_FORM = /^([0-9]{4}-[0-9]{2}-[0-9]{2})T(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

/** The form of an override time: a real `YYYY-MM-DD` (`'date'`), a local `YYYY-MM-DDTHH:mm` on a real day (`'local'`), or neither. */
function timeForm(v: unknown): 'date' | 'local' | null {
  if (typeof v !== 'string') return null;
  if (DATE_FORM.test(v)) return isCalendarDate(v) ? 'date' : null;
  const m = LOCAL_FORM.exec(v);
  return m !== null && isCalendarDate(m[1]) ? 'local' : null;
}

/**
 * Checks a whole override (every content field; for an edit, the stored record with the changes applied). Throws
 * InvalidRecordError with a stable English message that names the rule, never the value.
 */
export function validateOverrideFields(input: OverrideFields): void {
  const f = input as unknown as Record<keyof OverrideFields, unknown>;
  if (typeof f.event_id !== 'string' || !isUuid(f.event_id)) throw new InvalidRecordError('event_id must be a UUID');
  if (typeof f.occurrence_date !== 'string' || !DATE_FORM.test(f.occurrence_date) || !isCalendarDate(f.occurrence_date)) {
    throw new InvalidRecordError('occurrence_date must be a date in the form YYYY-MM-DD');
  }
  if (typeof f.done !== 'boolean') throw new InvalidRecordError('done must be true or false');
  if (typeof f.cancelled !== 'boolean') throw new InvalidRecordError('cancelled must be true or false');
  if (f.title !== null) {
    if (typeof f.title !== 'string' || !isStorableText(f.title)) throw new InvalidRecordError('title must be empty or text');
    if (!isNonBlank(f.title)) throw new InvalidRecordError('title must not be blank');
  }
  const form = 'empty, a date in the form YYYY-MM-DD or a local date-time in the form YYYY-MM-DDTHH:mm';
  const start = f.starts_at === null ? null : timeForm(f.starts_at);
  if (f.starts_at !== null && start === null) throw new InvalidRecordError(`starts_at must be ${form}`);
  const end = f.ends_at === null ? null : timeForm(f.ends_at);
  if (f.ends_at !== null && end === null) throw new InvalidRecordError(`ends_at must be ${form}`);
  if (start !== null && end !== null) {
    if (start !== end) throw new InvalidRecordError('starts_at and ends_at must be in the same form');
    // One fixed form, so code-unit order is time order.
    if ((f.ends_at as string) < (f.starts_at as string)) throw new InvalidRecordError('ends_at must not be before starts_at');
  }
  if (f.note !== null && (typeof f.note !== 'string' || !isStorableText(f.note))) {
    throw new InvalidRecordError('note must be empty or text');
  }
}
