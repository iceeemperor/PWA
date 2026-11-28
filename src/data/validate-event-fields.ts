import { parseRecurrence, recurrenceProblem } from '../calendar/rrule-subset';
import { isTimeZone } from '../domain/time';
import type { EventFields } from '../domain/types';
import { InvalidRecordError, isCalendarDate, isNonBlank, isStorableText } from './validate-fields';

// The event field rules. The Repo and the backup validator both use this one function, so the two client checks are
// the same. The cloud has the same rules as CHECKs on the events table (supabase/migrations/20261122000100_events.sql),
// except that the cloud checks only the shape of a date, of a zone name and of a recurrence rule
// (supabase/migrations/20261128000100_recurrence.sql): this side also requires a day that is on the calendar, a zone
// that exists (when the zone is being set, plan decision 8), a real UNTIL date and an UNTIL not before the start.
// tests/db/field-rules.test.ts keeps the two in agreement.

const DATE_FORM = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const LOCAL_FORM = /^([0-9]{4}-[0-9]{2}-[0-9]{2})T(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
// The cloud's events_timed_form shape for tz.
const ZONE_FORM = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

/** All-day: a real `YYYY-MM-DD`. Timed: `YYYY-MM-DDTHH:mm` whose date part is a real day. */
function isEventTime(v: unknown, allDay: boolean): boolean {
  if (typeof v !== 'string') return false;
  if (allDay) return DATE_FORM.test(v) && isCalendarDate(v);
  const m = LOCAL_FORM.exec(v);
  return m !== null && isCalendarDate(m[1]);
}

export interface ValidateEventOptions {
  /**
   * The keys this edit changes. Absent: the whole record is new (a create, a backup row) and every rule applies in
   * full. Given: a `tz` the edit does not change is checked for its shape only, so an event whose zone this device's
   * Intl does not know (written on another device) can still be ticked done or edited (plan decision 8).
   */
  changed?: ReadonlySet<string>;
}

/**
 * Checks a whole event (every content field; for an edit, the stored record with the changes applied). Throws
 * InvalidRecordError with a stable English message; the UI maps some of them (by substring) to its own words.
 */
export function validateEventFields(input: EventFields, o: ValidateEventOptions = {}): void {
  const f = input as unknown as Record<keyof EventFields, unknown>;
  if (typeof f.title !== 'string' || !isStorableText(f.title)) throw new InvalidRecordError('title must be text');
  if (!isNonBlank(f.title)) throw new InvalidRecordError('title must not be blank');
  if (typeof f.all_day !== 'boolean') throw new InvalidRecordError('all_day must be true or false');
  const allDay = f.all_day;
  const form = allDay ? 'a date in the form YYYY-MM-DD' : 'a local date-time in the form YYYY-MM-DDTHH:mm';
  if (!isEventTime(f.starts_at, allDay)) throw new InvalidRecordError(`starts_at must be ${form}`);
  if (f.ends_at !== null) {
    if (!isEventTime(f.ends_at, allDay)) throw new InvalidRecordError(`ends_at must be empty or ${form}`);
    // Both are in one fixed form (and, when timed, in one zone), so code-unit order is time order: the same as the
    // cloud's comparison in the "C" collation.
    if ((f.ends_at as string) < (f.starts_at as string)) throw new InvalidRecordError('ends_at must not be before starts_at');
  }
  if (allDay) {
    if (f.tz !== null) throw new InvalidRecordError('tz must be empty for an all-day event');
  } else {
    const strict = o.changed === undefined || o.changed.has('tz');
    if (typeof f.tz !== 'string' || !ZONE_FORM.test(f.tz) || (strict && !isTimeZone(f.tz))) {
      throw new InvalidRecordError('tz must be a time zone such as Asia/Shanghai for a timed event');
    }
  }
  if (typeof f.note !== 'string' || !isStorableText(f.note)) throw new InvalidRecordError('note must be text');
  if (typeof f.important !== 'boolean') throw new InvalidRecordError('important must be true or false');
  if (typeof f.done !== 'boolean') throw new InvalidRecordError('done must be true or false');
  if (f.rrule !== null) {
    const rule = typeof f.rrule === 'string' ? parseRecurrence(f.rrule) : null;
    if (rule === null) throw new InvalidRecordError('rrule must be empty or a repeat rule such as FREQ=WEEKLY;INTERVAL=1;BYDAY=MO');
    // starts_at passed above, so its first ten characters are the start date in either form.
    const problem = recurrenceProblem(rule, (f.starts_at as string).slice(0, 10));
    if (problem !== null) throw new InvalidRecordError(`rrule: ${problem}`);
  }
}

type Timing = Pick<EventFields, 'all_day' | 'starts_at' | 'ends_at' | 'tz'>;

/**
 * The timing fields after switching an event between all-day and timed. To all-day: the date parts stay and the
 * zone goes. To timed: 09:00 on the start date in the device zone, with no end. Already in the wanted form: unchanged.
 */
export function switchAllDay(f: EventFields, toAllDay: boolean, deviceTz: string): Timing {
  if (f.all_day === toAllDay) return { all_day: f.all_day, starts_at: f.starts_at, ends_at: f.ends_at, tz: f.tz };
  const startDate = f.starts_at.slice(0, 10);
  if (toAllDay) return { all_day: true, starts_at: startDate, ends_at: f.ends_at === null ? null : f.ends_at.slice(0, 10), tz: null };
  return { all_day: false, starts_at: `${startDate}T09:00`, ends_at: null, tz: deviceTz };
}
