// Month grid and the events of one day. Pure functions, no UI.
import { occurrenceSlot } from '../agenda/agenda';
import type { EventRecord } from '../domain/types';
import { addDays } from '../domain/time';
import type { Occurrence, OverrideLike } from './expand';
import { occurrencesNear, overridesByEvent } from './visible';

const pad = (n: number, w = 2): string => String(n).padStart(w, '0');

/** 6 rows × 7 columns of `YYYY-MM-DD`, weeks starting on Monday, with the days of the neighbouring months as padding. */
export function monthGrid(year: number, month: number): string[][] {
  const first = `${pad(year, 4)}-${pad(month)}-01`;
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, 1);
  const lead = (d.getUTCDay() + 6) % 7; // Monday 0 … Sunday 6
  const start = addDays(first, -lead);
  return Array.from({ length: 6 }, (_, r) => Array.from({ length: 7 }, (_, c) => addDays(start, r * 7 + c)));
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** One occurrence placed on a day: `time` is its start in the device zone (`HH:mm`), null when all-day. */
export interface DayEntry {
  occurrence: Occurrence;
  time: string | null;
}

/**
 * The occurrences that show on each of `days` in the device zone `tz`. Events that are trashed or purged are left out
 * with their overrides; cancelled occurrences are left out. A repeating event is expanded once, over the first to the
 * last of `days` (plan decision 6); a moved occurrence shows on its new day and time. An all-day occurrence shows on
 * every day from its start to its end (inclusive), a timed one only on its start day in `tz`. Each occurrence's zone
 * work is done once. Every bucket is sorted all-day first, then by start time, then event id, then original date.
 * Never throws.
 */
export function eventsByDay(events: EventRecord[], overrides: OverrideLike[], days: string[], tz: string): Map<string, DayEntry[]> {
  const buckets = new Map<string, { x: DayEntry; key: string }[]>(days.map((d) => [d, []]));
  if (days.length > 0) {
    let from = days[0];
    let to = days[0];
    for (const d of days) {
      if (d < from) from = d;
      if (d > to) to = d;
    }
    const own = overridesByEvent(overrides);
    for (const e of events) {
      if (e.deleted_at !== null || e.purged_at !== null) continue;
      for (const occurrence of occurrencesNear(e, own.get(e.id) ?? [], from, to)) {
        if (occurrence.cancelled) continue;
        if (e.all_day) {
          const start = occurrence.starts_at.slice(0, 10);
          const end = (occurrence.ends_at ?? occurrence.starts_at).slice(0, 10);
          const last = end < start ? start : end;
          if (last < from || start > to) continue;
          const x = { occurrence, time: null };
          for (const d of days) if (start <= d && d <= last) buckets.get(d)!.push({ x, key: '' });
        } else {
          const { date, time } = occurrenceSlot(occurrence, tz);
          // The prefix keeps timed occurrences after all-day ones.
          buckets.get(date)?.push({ x: { occurrence, time }, key: `1${time ?? ''}` });
        }
      }
    }
  }
  const out = new Map<string, DayEntry[]>();
  for (const [d, list] of buckets) {
    list.sort(
      (a, b) =>
        cmp(a.key, b.key) || cmp(a.x.occurrence.event.id, b.x.occurrence.event.id) || cmp(a.x.occurrence.occurrenceDate, b.x.occurrence.occurrenceDate),
    );
    out.set(d, list.map((y) => y.x));
  }
  return out;
}

/** The occurrences that show on `date` (see eventsByDay). */
export function eventsOnDay(events: EventRecord[], overrides: OverrideLike[], date: string, tz: string): DayEntry[] {
  return eventsByDay(events, overrides, [date], tz).get(date)!;
}

/** The dates that have a live journal entry (the calendar's dots). Trashed and purged entries do not count. */
export function journalDays(entries: readonly { date: string; deleted_at: string | null; purged_at: string | null }[]): Set<string> {
  const out = new Set<string>();
  for (const e of entries) if (e.deleted_at === null && e.purged_at === null) out.add(e.date);
  return out;
}
