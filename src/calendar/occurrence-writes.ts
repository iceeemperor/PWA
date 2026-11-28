// Writes for one occurrence of a repeating event (spec 5.1.1, plan decisions 3 and 4). An occurrence's exception
// ("override") has an id derived from (event, date[, n]), so two devices that both write it offline write the same row
// and the server merges them, instead of making two rows.

import { InvalidRecordError, PurgedRecordError, RecordExistsError, TrashedRecordError, type Repo } from '../data/repo';
import type { EventRecord, OverrideFields, OverrideRecord } from '../domain/types';
import { isRepeating, type Occurrence } from './expand';

/** Fixed namespace for override ids. Never change it: every stored id depends on it. */
const OVERRIDE_NAMESPACE = '5c0b6c5e-6f0d-4a53-9a5e-3e3f4a7d1c21';

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** RFC 4122 UUID version 5 (SHA-1) of `name` under `namespace`, lowercase. */
export async function uuidV5(namespace: string, name: string): Promise<string> {
  const ns = new Uint8Array(16);
  const digits = namespace.replaceAll('-', '');
  for (let i = 0; i < 16; i++) ns[i] = parseInt(digits.slice(i * 2, i * 2 + 2), 16);
  const text = new TextEncoder().encode(name);
  const input = new Uint8Array(16 + text.length);
  input.set(ns, 0);
  input.set(text, 16);
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', input)).slice(0, 16);
  h[6] = (h[6] & 0x0f) | 0x50;
  h[8] = (h[8] & 0x3f) | 0x80;
  const s = hex(h);
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`;
}

/**
 * The override id for one occurrence: stable, lowercase, and the same on every device. `n` picks a link in the
 * fallback chain used when the earlier ids are tombstones; n = 0 is the original id (name `<event>/<date>`), and
 * n > 0 names `<event>/<date>/<n>`.
 */
export function overrideId(eventId: string, occurrenceDate: string, n = 0): Promise<string> {
  const name = `${eventId.toLowerCase()}/${occurrenceDate}`;
  return uuidV5(OVERRIDE_NAMESPACE, n === 0 ? name : `${name}/${n}`);
}

type Patch = Partial<Pick<OverrideFields, 'done' | 'cancelled' | 'title' | 'starts_at' | 'ends_at' | 'note'>>;

const MINUTE = 60_000;
const DAY = 86_400_000;
const LOCAL = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:T([0-9]{2}):([0-9]{2}))?$/;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');

function floating(s: string): number | null {
  const m = LOCAL.exec(s);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0) : null;
}
function local(t: number, allDay: boolean): string {
  const d = new Date(t);
  const date = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return allDay ? date : `${date}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** The start and end this occurrence has when no override moves it: the event's own times on the occurrence's date. */
function defaultTimes(e: EventRecord, occurrenceDate: string): { starts_at: string | null; ends_at: string | null } {
  const start = floating(e.starts_at);
  if (start === null) return { starts_at: null, ends_at: null };
  const date = floating(occurrenceDate);
  if (date === null) return { starts_at: null, ends_at: null };
  const timeOfDay = e.all_day ? 0 : start % DAY;
  const s = date + timeOfDay;
  const end = e.ends_at === null ? null : floating(e.ends_at);
  const length = end === null ? null : e.all_day ? Math.round((end - start) / DAY) * DAY : Math.round((end - start) / MINUTE) * MINUTE;
  return { starts_at: local(s, e.all_day), ends_at: length === null ? null : local(s + length, e.all_day) };
}

/**
 * Sets fields of one occurrence, creating its override (with a deterministic id) if it has none. Only the patch's
 * keys are written, so two devices changing different fields both survive. A nullable field whose value equals the
 * occurrence's default is stored as null ("no exception here"). Throws when the event does not repeat (the override
 * would be ignored) or when the event is trashed or purged here.
 *
 * The override's id is the first of overrideId(event, date, 0), (…, 1), … whose local copy is not dead (purged, or
 * trashed: overrides are never trashed on their own). That id's live copy is updated, or created when there is none.
 * Every device that has pulled the same tombstones picks the same id, so offline writes still meet in one row. After
 * MAX_IDS dead ids it gives up with PurgedRecordError.
 */
export async function setOccurrence(repo: Repo, o: Occurrence, patch: Patch): Promise<void> {
  const parent = await liveRepeatingParent(repo, o);
  const eventId = parent.id;
  // The defaults come from the parent as stored now, not as it was when the occurrence was drawn.
  const fields = toFields({ title: parent.title, note: parent.note, ...defaultTimes(parent, o.occurrenceDate) }, patch);
  for (let n = 0; n < MAX_IDS; n++) {
    if (await writeAt(repo, await overrideId(eventId, o.occurrenceDate, n), eventId, o.occurrenceDate, fields)) return;
  }
  throw new PurgedRecordError('这一次已被永久清除');
}

/** The occurrence's event, freshly loaded. Throws when it is purged, trashed, or (as stored now) does not repeat. */
async function liveRepeatingParent(repo: Repo, o: Occurrence): Promise<EventRecord> {
  const eventId = o.event.id.toLowerCase();
  const parent = await repo.get('events', eventId);
  if (parent === undefined) throw new PurgedRecordError(`The event ${eventId} was purged`);
  if (parent.deleted_at !== null) throw new TrashedRecordError(`The event ${eventId} is in the trash`);
  if (!isRepeating(parent)) throw new InvalidRecordError('not a repeating event');
  return parent;
}

/** How many ids of one occurrence's chain setOccurrence tries. */
const MAX_IDS = 20;

function toFields(defaults: Record<'title' | 'note' | 'starts_at' | 'ends_at', string | null>, patch: Patch): Patch {
  const fields: Patch = {};
  for (const key of Object.keys(patch) as (keyof Patch)[]) {
    const v = patch[key];
    if (v === undefined) continue;
    const isDefault = key !== 'done' && key !== 'cancelled' && v === defaults[key];
    (fields as Record<string, unknown>)[key] = isDefault ? null : v;
  }
  return fields;
}

/** Writes `fields` to override `id`: updates its live copy, or creates it. False (nothing written) when it is dead here. */
async function writeAt(repo: Repo, id: string, eventId: string, date: string, fields: Patch): Promise<boolean> {
  const live = (r: OverrideRecord | undefined): r is OverrideRecord => r !== undefined && r.deleted_at === null;
  const existing = await repo.get('event_overrides', id);
  if (existing !== undefined) {
    if (!live(existing)) return false;
    await repo.update('event_overrides', id, fields);
    return true;
  }
  try {
    await repo.create('event_overrides', { event_id: eventId, occurrence_date: date, ...fields }, { id });
    return true;
  } catch (e) {
    if (!(e instanceof RecordExistsError)) throw e;
    // Either a tombstone (get hides it) or one written just now.
    const now = await repo.get('event_overrides', id);
    if (!live(now)) return false;
    await repo.update('event_overrides', id, fields);
    return true;
  }
}

/**
 * Undoes a cancel and every moved or renamed field of one occurrence. `done` keeps its value: undoing a cancel is not
 * undoing done (plan decision 3). Writes to the live override for (event, date) whatever its id, the one expansion
 * shows; with none, it goes through setOccurrence.
 */
export async function restoreOccurrence(repo: Repo, o: Occurrence): Promise<void> {
  const patch: Patch = { cancelled: false, title: null, starts_at: null, ends_at: null, note: null };
  const eventId = (await liveRepeatingParent(repo, o)).id;
  const current = (await repo.list('event_overrides')).find((r) => r.event_id === eventId && r.occurrence_date === o.occurrenceDate);
  if (current === undefined) return setOccurrence(repo, o, patch);
  await repo.update('event_overrides', current.id, patch);
}
