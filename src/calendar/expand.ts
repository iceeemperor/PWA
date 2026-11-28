// Expands an event into its occurrences in a date range, in the event's own local time (spec 5.1, 5.1.1).
// Local wall times are handed to `rrule` as if they were UTC ("floating" time) and read back with the UTC
// getters, so a weekly 09:00 stays 09:00 across DST; converting to the device zone is the caller's job.
// rrule's tzid support is deliberately never used.

import { RRule, type Options, type Weekday as RRuleWeekday } from 'rrule';
import type { EventRecord } from '../domain/types';
import { parseRecurrence, recurrenceProblem, type Recurrence, type Weekday } from './rrule-subset';

/** The fields of an `event_overrides` row that expansion reads. The full record type lives in Task 3. */
export interface OverrideLike {
  event_id: string;
  occurrence_date: string;
  done: boolean;
  cancelled: boolean;
  title: string | null;
  starts_at: string | null;
  ends_at: string | null;
  note: string | null;
  deleted_at: string | null;
  purged_at: string | null;
}

/** One occurrence. All times are event-local (`YYYY-MM-DD` all-day, `YYYY-MM-DDTHH:mm` timed). */
export interface Occurrence {
  event: EventRecord;
  /** The occurrence's original date, before any override moved it. */
  occurrenceDate: string;
  starts_at: string;
  ends_at: string | null;
  title: string;
  note: string;
  done: boolean;
  cancelled: boolean;
  overridden: boolean;
}

const LOCAL = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:T([0-9]{2}):([0-9]{2}))?$/;
const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const MINUTE = 60_000;
const DAY = 86_400_000;

const BYWEEKDAY: Record<Weekday, RRuleWeekday> = {
  MO: RRule.MO, TU: RRule.TU, WE: RRule.WE, TH: RRule.TH, FR: RRule.FR, SA: RRule.SA, SU: RRule.SU,
};
const FREQ: Record<Recurrence['freq'], Options['freq']> = {
  DAILY: RRule.DAILY, WEEKLY: RRule.WEEKLY, MONTHLY: RRule.MONTHLY, YEARLY: RRule.YEARLY,
};

/** A local `YYYY-MM-DD[THH:mm]` as a floating-UTC millisecond number, or `null` if malformed. */
function floating(local: string | null): number | null {
  const m = local === null ? null : LOCAL.exec(local);
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0);
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
function dateOf(t: number): string {
  const d = new Date(t);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}
function localOf(t: number, allDay: boolean): string {
  if (allDay) return dateOf(t);
  const d = new Date(t);
  return `${dateOf(t)}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** The rule's original start times (floating UTC) whose date is in [from, to]. Never uses `.all()`. */
function expand(r: Recurrence, start: number, from: number, to: number): number[] {
  // `rrule` walks every occurrence from dtstart, so an old daily event costs its whole age on every call. Without a
  // COUNT, moving dtstart forward by whole periods (days, or weeks for WEEKLY, which keeps the weekday and the week
  // phase) yields the same dates from there on. Monthly and yearly rules are cheap enough as they are.
  if (r.count === null && (r.freq === 'DAILY' || r.freq === 'WEEKLY')) {
    const period = (r.freq === 'DAILY' ? 1 : 7) * r.interval * DAY;
    const skip = Math.floor((from - start) / period) - 1;
    if (skip > 0) start += skip * period;
  }
  const rule = new RRule(
    {
      freq: FREQ[r.freq],
      interval: r.interval,
      dtstart: new Date(start),
      wkst: RRule.MO,
      byweekday: r.byDay ? r.byDay.map((d) => BYWEEKDAY[d]) : null,
      bymonthday: r.byMonthDay,
      count: r.count,
      until: r.until === null ? null : new Date(floating(r.until)! + DAY - 1000), // 23:59:59 of UNTIL
    },
    true,
  );
  return rule.between(new Date(from), new Date(to + DAY - 1000), true).map((d) => d.getTime());
}

/** The event's rule when it is a valid repeating one (parseable, and fine for its start date), else null. */
function repeatingRule(e: EventRecord): Recurrence | null {
  if (typeof e.rrule !== 'string') return null;
  const start = floating(e.starts_at);
  const rule = parseRecurrence(e.rrule);
  if (start === null || rule === null || recurrenceProblem(rule, dateOf(start)) !== null) return null;
  return rule;
}

/** True when the event repeats: `occurrences` expands it, and an override of one of its dates can apply. */
export function isRepeating(e: EventRecord): boolean {
  return repeatingRule(e) !== null;
}

/**
 * Every occurrence of `e` whose original date is in [from, to] (inclusive `YYYY-MM-DD`), cancelled ones
 * included and flagged, sorted by original date. A non-repeating event, or one whose rule is unparseable
 * or invalid, yields itself once if its start date is in range. Only overrides of this event that are
 * neither deleted nor purged, and whose date is a generated occurrence, apply. Never throws.
 */
export function occurrences(e: EventRecord, overrides: OverrideLike[], from: string, to: string): Occurrence[] {
  try {
    return occurrencesUnsafe(e, overrides, from, to);
  } catch {
    return [];
  }
}

function occurrencesUnsafe(e: EventRecord, overrides: OverrideLike[], from: string, to: string): Occurrence[] {
  const start = floating(e.starts_at);
  if (start === null || !DATE.test(from) || !DATE.test(to) || from > to) return [];
  const startDate = dateOf(start);
  const allDay = e.all_day;
  const end = floating(e.ends_at);
  // Duration in whole days (all-day) or minutes (timed); null when the event has no (valid) end.
  const length = end === null ? null : allDay ? Math.round((end - start) / DAY) * DAY : Math.round((end - start) / MINUTE) * MINUTE;

  const rule = repeatingRule(e);
  if (rule === null) {
    if (startDate < from || startDate > to) return [];
    return [{
      event: e, occurrenceDate: startDate, starts_at: e.starts_at, ends_at: e.ends_at, title: e.title, note: e.note,
      done: e.done, cancelled: false, overridden: false,
    }];
  }

  const byDate = new Map<string, OverrideLike>();
  for (const o of overrides)
    if (o.event_id === e.id && o.deleted_at === null && o.purged_at === null) byDate.set(o.occurrence_date, o);

  return expand(rule, start, floating(from)!, floating(to)!).map((t): Occurrence => {
    const occurrenceDate = dateOf(t);
    const o = byDate.get(occurrenceDate);
    const movedStart = o?.starts_at != null ? floating(o.starts_at) : null;
    const s = movedStart ?? t;
    const endsAt = o?.ends_at != null ? o.ends_at : length === null ? null : localOf(s + length, allDay);
    return {
      event: e,
      occurrenceDate,
      starts_at: movedStart !== null ? o!.starts_at! : localOf(t, allDay),
      ends_at: endsAt,
      title: o?.title ?? e.title,
      note: o?.note ?? e.note,
      done: o?.done ?? false,
      cancelled: o?.cancelled ?? false,
      overridden: o !== undefined,
    };
  });
}
