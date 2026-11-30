// Shared domain types. The synced tables are `todos`, (from stage 2) `events`, (from stage 3) `event_overrides` and
// (from stage 4) `notes`, (from stage 5) `journal`; the table-keyed helper types below are the extension point for later stages.

export type TableName = 'todos' | 'notes' | 'journal' | 'events' | 'event_overrides';
/** Parents before children: an override follows its event. */
export const TABLES: readonly TableName[] = ['todos', 'notes', 'journal', 'events', 'event_overrides'];

export interface CommonFields {
  id: string;
  user_id: string;
  created_at: string;
  updated_at: string;
  rev: number;
  deleted_at: string | null;
  purged_at: string | null;
}

export interface Step {
  id: string;
  text: string;
  done: boolean;
}

export interface TodoFields {
  kind: 'todo' | 'goal';
  title: string;
  done: boolean;
  priority: 'high' | 'normal' | 'low';
  due_date: string | null;
  note: string;
  steps: Step[];
}

export type TodoRecord = CommonFields & TodoFields;

/**
 * A calendar event. All-day: `starts_at`/`ends_at` are `YYYY-MM-DD` and `tz` is null. Timed: local time
 * `YYYY-MM-DDTHH:mm` (no offset) in the IANA zone `tz`. `ends_at` may be null. `rrule` is null (does not repeat) or
 * a canonical rule string of the subset in src/calendar/rrule-subset.ts (stage 3).
 */
export interface EventFields {
  title: string;
  all_day: boolean;
  starts_at: string;
  ends_at: string | null;
  tz: string | null;
  note: string;
  important: boolean;
  done: boolean;
  rrule: string | null;
}

export type EventRecord = CommonFields & EventFields;

/**
 * One occurrence of a repeating event, changed on its own (spec 5.1.1). `occurrence_date` is the date the occurrence
 * originally falls on (`YYYY-MM-DD`, in the event's tz). `done` is the occurrence's completion, `cancelled` that it
 * was deleted on its own. A non-null `title`/`starts_at`/`ends_at`/`note` replaces the event's value for this
 * occurrence only; `starts_at`/`ends_at` are in the event's forms (`YYYY-MM-DD` or local `YYYY-MM-DDTHH:mm`).
 */
export interface OverrideFields {
  event_id: string;
  occurrence_date: string;
  done: boolean;
  cancelled: boolean;
  title: string | null;
  starts_at: string | null;
  ends_at: string | null;
  note: string | null;
}

export type OverrideRecord = CommonFields & OverrideFields;

/** The six note colours; `null` is the default colour. */
export type NoteColor = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple';

/** Where a conflict copy came from: the record whose version was overwritten, and when. */
export interface NoteOrigin {
  source_table: string;
  source_id: string;
  source_label: string;
  overwritten_at: string;
}

/**
 * A memo (quick capture) or a note. `checklist` is stored, synced and backed up but the stage 4 UI does not use it.
 * `labels`: at most 20 different, non-blank strings of at most 50 characters. `encrypted` is always false and
 * `crypto` always null for now (reserved).
 */
export interface NoteFields {
  kind: 'memo' | 'note';
  title: string;
  body: string;
  checklist: Step[];
  color: NoteColor | null;
  pinned: boolean;
  labels: string[];
  archived: boolean;
  origin: NoteOrigin | null;
  encrypted: boolean;
  crypto: null;
}

export type NoteRecord = CommonFields & NoteFields;

/**
 * One day's journal entry. `date` is the day it is for (YYYY-MM-DD, a real day); a user has at most one live entry per
 * date. `encrypted` is always false and `crypto` always null for now (reserved).
 */
export interface JournalFields {
  date: string;
  body: string;
  encrypted: boolean;
  crypto: null;
}

export type JournalRecord = CommonFields & JournalFields;

interface FieldsByTable {
  todos: TodoFields;
  notes: NoteFields;
  journal: JournalFields;
  events: EventFields;
  event_overrides: OverrideFields;
}

interface NewFieldsByTable {
  todos: Pick<TodoFields, 'title'> & Partial<Omit<TodoFields, 'title'>>;
  notes: Pick<NoteFields, 'kind'> & Partial<Omit<NoteFields, 'kind'>>;
  journal: Pick<JournalFields, 'date'> & Partial<Omit<JournalFields, 'date'>>;
  events: Pick<EventFields, 'title' | 'starts_at'> & Partial<Omit<EventFields, 'title' | 'starts_at'>>;
  event_overrides: Pick<OverrideFields, 'event_id' | 'occurrence_date'> & Partial<Omit<OverrideFields, 'event_id' | 'occurrence_date'>>;
}

export type FieldsOf<T extends TableName> = FieldsByTable[T];
export type RecordOf<T extends TableName> = CommonFields & FieldsOf<T>;
export type NewFields<T extends TableName> = NewFieldsByTable[T];

// Local upload queue and the cloud push/pull contract.
export type OpKind = 'insert' | 'update' | 'delete' | 'restore';

export interface QueuedOp {
  seq: number;
  op_id: string;
  table: TableName;
  id: string;
  kind: OpKind;
  base_rev: number | null;
  fields: Record<string, unknown>;
  failed: { reason: string } | null;
}

export type PushOp = Omit<QueuedOp, 'seq' | 'failed'>;

export type PushStatus = 'applied' | 'dropped_trashed' | 'dropped_purged' | 'invalid';

export interface PushResult {
  status: PushStatus;
  conflict: boolean;
  rev: number | null;
  record: Record<string, unknown> | null;
  message: string | null;
  /** How many conflict copies the server made for this push (0 or 1; absent from older servers). */
  copies?: number;
  /**
   * True when a journal insert was merged into the live entry of its day (plan decision 3): record is that entry,
   * whose id may differ from the pushed one. False for every other result; absent from older servers.
   */
  merged?: boolean;
}

export interface PullPage {
  rows: { table: TableName; row: Record<string, unknown> }[];
  has_more: boolean;
}

// Export / import (backup file).
export type BackupTableKey = 'events' | 'event_overrides' | 'todos' | 'notes' | 'journal';

export const BACKUP_FORMAT = 'productivity-app-export' as const;
export const BACKUP_VERSION = 1 as const;
export const BACKUP_TABLE_KEYS: readonly BackupTableKey[] = [
  'events',
  'event_overrides',
  'todos',
  'notes',
  'journal',
];

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: typeof BACKUP_VERSION;
  exported_at: string;
  tables: Record<BackupTableKey, Record<string, unknown>[]>;
}

export interface ImportSummary {
  added: number;
  restored: number;
  skipped: Record<string, number>;
  /** The days whose journal rows were skipped as date_taken: sorted, each once; absent when none was. */
  taken_dates?: string[];
}
