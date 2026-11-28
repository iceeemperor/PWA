// The occurrences a view shows for a range of device-zone days (plan Task 5). Each event is expanded once over the
// range, widened by the few days a zone shift or an all-day span can move an occurrence by; occurrences moved into the
// range from outside it by an override are added one by one.
import { addDays } from '../domain/time';
import type { EventRecord } from '../domain/types';
import { isRepeating, occurrences, type Occurrence, type OverrideLike } from './expand';

/** Device-zone dates differ from event-zone dates by at most this many days (zone offsets span 26 hours). */
const ZONE_SLACK = 2;
/** An all-day occurrence longer than this is only looked for this far back. */
const MAX_SPAN_DAYS = 366;

const DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}/;

/** The live (not trashed, not purged) overrides, grouped by event id. One pass. */
export function overridesByEvent<T extends OverrideLike>(overrides: T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const o of overrides) {
    if (o.deleted_at !== null || o.purged_at !== null) continue;
    const list = out.get(o.event_id);
    if (list) list.push(o);
    else out.set(o.event_id, [o]);
  }
  return out;
}

function spanDays(e: EventRecord): number {
  if (!e.all_day || e.ends_at === null || !DATE.test(e.starts_at) || !DATE.test(e.ends_at)) return 0;
  const days = Math.round((Date.parse(e.ends_at.slice(0, 10)) - Date.parse(e.starts_at.slice(0, 10))) / 86_400_000);
  return Number.isFinite(days) && days > 0 ? Math.min(days, MAX_SPAN_DAYS) : 0;
}

/**
 * The occurrences of `e` (cancelled ones included and flagged) that can show on a device-zone day in [from, to]:
 * the caller still places each one and drops those that land outside. `own` is this event's live overrides.
 * Never throws.
 */
export function occurrencesNear(e: EventRecord, own: OverrideLike[], from: string, to: string): Occurrence[] {
  try {
    const lo = addDays(from, -(ZONE_SLACK + spanDays(e)));
    const hi = addDays(to, ZONE_SLACK);
    const list = occurrences(e, own, lo, hi);
    if (own.length === 0 || !isRepeating(e)) return list;
    // An override can move an occurrence from outside the expanded range into the shown one.
    const near = addDays(from, -ZONE_SLACK);
    const far = addDays(to, ZONE_SLACK);
    for (const o of own) {
      if (o.starts_at === null || (o.occurrence_date >= lo && o.occurrence_date <= hi)) continue;
      const day = o.starts_at.slice(0, 10);
      if (day < near || day > far) continue;
      list.push(...occurrences(e, [o], o.occurrence_date, o.occurrence_date));
    }
    return list;
  } catch {
    return [];
  }
}
