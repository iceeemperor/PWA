import type { FieldsOf, TableName } from './types';

/** Deep-freezes plain data so the shared defaults cannot be changed through a reference handed out by mistake. */
function frozen<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const v of Object.values(value)) frozen(v);
    Object.freeze(value);
  }
  return value;
}

/**
 * Each table's content columns with their SQL column DEFAULT. A new record starts from these, and a purge resets
 * a record's content to them (its tombstone). They must stay equal to the DEFAULTs in the migrations
 * (`todos`: 20261106000100_core.sql; `events`: 20261122000100_events.sql; `event_overrides`: 20261128000100_recurrence.sql; `notes`: 20261129000100_notes.sql; `journal`: 20261201000100_journal.sql; `record_tables`, `record_rows`: 20261205000100_records.sql). The keys are the table's content fields.
 */
export const TABLE_DEFAULTS: { readonly [T in TableName]: Readonly<FieldsOf<T>> } = frozen({
  todos: { kind: 'todo', title: '', done: false, priority: 'normal', due_date: null, note: '', steps: [] },
  notes: {
    kind: 'note', title: '', body: '', checklist: [], color: null, pinned: false, labels: [], archived: false,
    origin: null, encrypted: false, crypto: null,
  },
  journal: { date: '', body: '', encrypted: false, crypto: null },
  events: { title: '', all_day: true, starts_at: '', ends_at: null, tz: null, note: '', important: false, done: false, rrule: null },
  event_overrides: {
    event_id: '00000000-0000-0000-0000-000000000000', occurrence_date: '', done: false, cancelled: false,
    title: null, starts_at: null, ends_at: null, note: null,
  },
  record_tables: {
    name: '', columns: [], chart: { sum_column: null, group_column: null, date_column: null, period: 'month' },
  },
  record_rows: { table_id: '00000000-0000-0000-0000-000000000000', cells: {}, cell_colors: {}, row_color: null },
});

/**
 * Object fields merged key by key instead of replaced when edited (stage 7 decision 2): an edit carries only the keys it
 * changes, and a null value removes that key. The Repo stores the merged value, the sync engine lays queued edits on
 * the same way, and the server's push_change merges them too.
 */
export const MERGED_FIELDS: Partial<Record<TableName, readonly string[]>> = frozen({ record_rows: ['cells', 'cell_colors'] });

const isPlainObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * `base` with `patch`'s keys laid on: a key in the patch replaces the base's, a null value removes it; keys the patch
 * does not name stay. A base that is not a plain object counts as empty. Neither argument is changed.
 */
export function mergeKeys(base: Record<string, unknown>, patch: Record<string, unknown | null>): Record<string, unknown> {
  // Through a Map and fromEntries, so a key such as `__proto__` stays an ordinary own key.
  const out = new Map(isPlainObject(base) ? Object.entries(base) : []);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) out.delete(k);
    else if (v !== undefined) out.set(k, v);
  }
  return Object.fromEntries(out);
}

/**
 * The value an edit leaves in `field` of a `t` record: merged by key for MERGED_FIELDS when the edit's value is a plain
 * object, otherwise the edit's value as it is (so a malformed one still reaches validation).
 */
export function editedValue(t: TableName, field: string, current: unknown, edit: unknown): unknown {
  if (MERGED_FIELDS[t]?.includes(field) && isPlainObject(edit)) return mergeKeys(current as Record<string, unknown>, edit);
  return edit;
}

/** A fresh, unfrozen copy of the table's defaults, safe to hand out or change. */
export function defaultsOf<T extends TableName>(t: T): FieldsOf<T> {
  return structuredClone(TABLE_DEFAULTS[t]) as FieldsOf<T>;
}

/** The content fields of a table: the ones the client may write. */
export function contentKeys(t: TableName): string[] {
  return Object.keys(TABLE_DEFAULTS[t]);
}
