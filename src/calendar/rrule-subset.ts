// The strict RFC 5545 RRULE subset events use (spec 5.1, plan decision 1). Stored without the `RRULE:`
// prefix, in one canonical order: FREQ;INTERVAL;BYDAY;BYMONTHDAY;UNTIL|COUNT, only the parts used, with
// INTERVAL always written. UNTIL is the event-local date `YYYYMMDD`, inclusive.

export type Freq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';

export interface Recurrence {
  freq: Freq;
  interval: number;
  byDay: Weekday[] | null;
  byMonthDay: number | null;
  /** `YYYY-MM-DD`, inclusive. */
  until: string | null;
  count: number | null;
}

export const FREQS: readonly Freq[] = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];
export const WEEKDAYS: readonly Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

/**
 * The exact shape of a canonical rule string. Task 2 copies this source verbatim into a Postgres CHECK, so
 * it uses only syntax that means the same in JS and in a POSIX regex: anchored, plain groups, `[0-9]`,
 * no lookarounds. It already encodes: INTERVAL 1–99 and COUNT 1–999 without leading zeros, BYDAY only
 * for WEEKLY as unique weekdays in MO..SU order, BYMONTHDAY 1–31 only for MONTHLY, at most one of
 * UNTIL/COUNT. It cannot tell a real calendar date in UNTIL; `parseRecurrence` does.
 */
export const RRULE_SHAPE =
  /^FREQ=(DAILY;INTERVAL=[1-9][0-9]?|WEEKLY;INTERVAL=[1-9][0-9]?(;BYDAY=(MO(,TU)?(,WE)?(,TH)?(,FR)?(,SA)?(,SU)?|TU(,WE)?(,TH)?(,FR)?(,SA)?(,SU)?|WE(,TH)?(,FR)?(,SA)?(,SU)?|TH(,FR)?(,SA)?(,SU)?|FR(,SA)?(,SU)?|SA(,SU)?|SU))?|MONTHLY;INTERVAL=[1-9][0-9]?(;BYMONTHDAY=([1-9]|[12][0-9]|3[01]))?|YEARLY;INTERVAL=[1-9][0-9]?)(;UNTIL=[0-9]{8}|;COUNT=[1-9][0-9]{0,2})?$/;

const ISO_DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;

function isRealDate(date: string): boolean {
  const m = ISO_DATE.exec(date);
  if (!m) return false;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/** Parses a canonical rule string; anything else (including non-strings) is `null`. Never throws. */
export function parseRecurrence(s: string): Recurrence | null {
  if (typeof s !== 'string' || !RRULE_SHAPE.test(s)) return null;
  const r: Recurrence = { freq: 'DAILY', interval: 1, byDay: null, byMonthDay: null, until: null, count: null };
  for (const part of s.split(';')) {
    const [key, value] = part.split('=');
    switch (key) {
      case 'FREQ': r.freq = value as Freq; break;
      case 'INTERVAL': r.interval = Number(value); break;
      case 'BYDAY': r.byDay = value.split(',') as Weekday[]; break;
      case 'BYMONTHDAY': r.byMonthDay = Number(value); break;
      case 'UNTIL': r.until = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`; break;
      case 'COUNT': r.count = Number(value); break;
    }
  }
  if (r.until !== null && !isRealDate(r.until)) return null;
  return r;
}

/** The canonical string for `r`. Does not validate; check `recurrenceProblem` first. */
export function formatRecurrence(r: Recurrence): string {
  const parts = [`FREQ=${r.freq}`, `INTERVAL=${r.interval}`];
  if (r.byDay !== null) parts.push(`BYDAY=${r.byDay.join(',')}`);
  if (r.byMonthDay !== null) parts.push(`BYMONTHDAY=${r.byMonthDay}`);
  if (r.until !== null) parts.push(`UNTIL=${r.until.replaceAll('-', '')}`);
  if (r.count !== null) parts.push(`COUNT=${r.count}`);
  return parts.join(';');
}

const intIn = (n: unknown, lo: number, hi: number) => Number.isInteger(n) && (n as number) >= lo && (n as number) <= hi;

/** A short English sentence naming what is wrong with `r` for an event starting on `startDate`, or `null`. */
export function recurrenceProblem(r: Recurrence, startDate: string): string | null {
  if (!FREQS.includes(r.freq)) return 'freq must be DAILY, WEEKLY, MONTHLY or YEARLY';
  if (!intIn(r.interval, 1, 99)) return 'interval must be a whole number from 1 to 99';
  if (r.byDay !== null) {
    if (r.freq !== 'WEEKLY') return 'byDay is only allowed with WEEKLY';
    if (r.byDay.length === 0) return 'byDay needs at least one weekday';
    let last = -1;
    for (const d of r.byDay) {
      const i = WEEKDAYS.indexOf(d);
      if (i <= last) return 'byDay must be distinct weekdays in MO..SU order';
      last = i;
    }
  }
  if (r.byMonthDay !== null) {
    if (r.freq !== 'MONTHLY') return 'byMonthDay is only allowed with MONTHLY';
    if (!intIn(r.byMonthDay, 1, 31)) return 'byMonthDay must be a whole number from 1 to 31';
  }
  if (r.until !== null && r.count !== null) return 'until and count cannot both be set';
  if (r.count !== null && !intIn(r.count, 1, 999)) return 'count must be a whole number from 1 to 999';
  if (r.until !== null) {
    if (!isRealDate(r.until)) return 'until must be a real date (YYYY-MM-DD)';
    if (r.until < startDate) return 'until must not be before the start date';
  }
  return null;
}
