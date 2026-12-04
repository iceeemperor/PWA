import { z } from 'zod';
import { isStorableText, isCalendarDate, isCreatedAt, isNonBlank } from '../data/validate-fields';
import { validateEventFields } from '../data/validate-event-fields';
import { validateJournalFields } from '../data/validate-journal-fields';
import { validateNoteFields } from '../data/validate-note-fields';
import { validateOverrideFields } from '../data/validate-override-fields';
import { validateRecordRowFields, validateRecordTableFields } from '../data/validate-record-fields';
import { isUuid } from '../domain/ids';
import {
  BACKUP_FORMAT,
  BACKUP_TABLE_KEYS,
  BACKUP_VERSION,
  type BackupFile,
  type BackupTableKey,
  type EventFields,
  type JournalFields,
  type NoteFields,
  type OverrideFields,
  type RecordRowFields,
  type RecordTableFields,
} from '../domain/types';

export type ValidationResult = { ok: true; backup: BackupFile } | { ok: false; errors: string[] };

export const MAX_VALIDATION_ERRORS = 20;

/**
 * child table -> { column -> parent table }. Checked within the file only, and only when the file has rows of the
 * parent table: a file with overrides and no events may belong to events the cloud already holds, and the server's
 * import_backup checks that half. record_rows has no entry (stage 7 decision 11): a row's table may be in the cloud
 * even when the file has other tables, so only the cloud's import checks it; the file check covers table_id's format.
 */
export const REFERENCES: Record<string, Record<string, string>> = { event_overrides: { event_id: 'events' } };

const SUPPORTED_TABLES: readonly BackupTableKey[] = ['todos', 'notes', 'journal', 'events', 'event_overrides', 'record_tables', 'record_rows'];

const datetime = z.iso.datetime({ offset: true });

const NOT_STORABLE = 'must not contain the character U+0000 or an unpaired UTF-16 surrogate';
const text = () => z.string().refine(isStorableText, NOT_STORABLE);

const stepSchema = z.strictObject({ id: text().min(1), text: text(), done: z.boolean() });

// Same rules as data/validate-fields.ts, push_change and the table CHECKs (F4). user_id, rev and purged_at are never
// exported.
const todoSchema = z.strictObject({
  id: z.string().refine(isUuid, 'must be a UUID'),
  kind: z.enum(['todo', 'goal']),
  title: text().refine(isNonBlank, 'must not be empty'),
  done: z.boolean(),
  priority: z.enum(['high', 'normal', 'low']),
  due_date: z.string().refine(isCalendarDate, 'must be a date in the form YYYY-MM-DD').nullable(),
  note: text(),
  steps: z.array(stepSchema),
  created_at: datetime.refine(isCreatedAt, 'must lie between the years 2000 and 9999'),
  updated_at: datetime,
  deleted_at: datetime.nullable(),
});

// An event row: the common fields, then every EventFields key (no more, no fewer), and the whole row goes to the same
// function the Repo uses. Its messages name the rule, never the value, so an error never echoes the file's contents.
const EVENT_KEYS = ['title', 'all_day', 'starts_at', 'ends_at', 'tz', 'note', 'important', 'done', 'rrule'] as const satisfies readonly (keyof EventFields)[];
const eventSchema = z
  .strictObject({
    id: z.string().refine(isUuid, 'must be a UUID'),
    created_at: datetime.refine(isCreatedAt, 'must lie between the years 2000 and 9999'),
    updated_at: datetime,
    deleted_at: datetime.nullable(),
    ...(Object.fromEntries(EVENT_KEYS.map((k) => [k, z.unknown()])) as Record<(typeof EVENT_KEYS)[number], z.ZodUnknown>),
  })
  .superRefine((row, ctx) => {
    // z.unknown() lets a missing key through; a backup row must carry every field.
    const missing = EVENT_KEYS.filter((k) => !Object.hasOwn(row, k));
    if (missing.length > 0) {
      ctx.addIssue({ code: 'custom', message: `missing field(s) ${missing.join(', ')}` });
      return;
    }
    try {
      validateEventFields(row as unknown as EventFields);
    } catch (e) {
      ctx.addIssue({ code: 'custom', message: e instanceof Error ? e.message : 'is not a valid event' });
    }
  });

// A note row: the common fields, then every NoteFields key, through the Repo's validator.
const NOTE_KEYS = ['kind', 'title', 'body', 'checklist', 'color', 'pinned', 'labels', 'archived', 'origin', 'encrypted', 'crypto'] as const satisfies readonly (keyof NoteFields)[];
const noteSchema = z
  .strictObject({
    id: z.string().refine(isUuid, 'must be a UUID'),
    created_at: datetime.refine(isCreatedAt, 'must lie between the years 2000 and 9999'),
    updated_at: datetime,
    deleted_at: datetime.nullable(),
    ...(Object.fromEntries(NOTE_KEYS.map((k) => [k, z.unknown()])) as Record<(typeof NOTE_KEYS)[number], z.ZodUnknown>),
  })
  .superRefine((row, ctx) => {
    const missing = NOTE_KEYS.filter((k) => !Object.hasOwn(row, k));
    if (missing.length > 0) {
      ctx.addIssue({ code: 'custom', message: `missing field(s) ${missing.join(', ')}` });
      return;
    }
    try {
      validateNoteFields(row as unknown as NoteFields);
    } catch (e) {
      ctx.addIssue({ code: 'custom', message: e instanceof Error ? e.message : 'is not a valid note' });
    }
  });

// An override row: the common fields, then every OverrideFields key, through the Repo's validator.
const OVERRIDE_KEYS = ['event_id', 'occurrence_date', 'done', 'cancelled', 'title', 'starts_at', 'ends_at', 'note'] as const satisfies readonly (keyof OverrideFields)[];
const overrideSchema = z
  .strictObject({
    id: z.string().refine(isUuid, 'must be a UUID'),
    created_at: datetime.refine(isCreatedAt, 'must lie between the years 2000 and 9999'),
    updated_at: datetime,
    deleted_at: datetime.nullable(),
    ...(Object.fromEntries(OVERRIDE_KEYS.map((k) => [k, z.unknown()])) as Record<(typeof OVERRIDE_KEYS)[number], z.ZodUnknown>),
  })
  .superRefine((row, ctx) => {
    const missing = OVERRIDE_KEYS.filter((k) => !Object.hasOwn(row, k));
    if (missing.length > 0) {
      ctx.addIssue({ code: 'custom', message: `missing field(s) ${missing.join(', ')}` });
      return;
    }
    try {
      validateOverrideFields(row as unknown as OverrideFields);
    } catch (e) {
      ctx.addIssue({ code: 'custom', message: e instanceof Error ? e.message : 'is not a valid override' });
    }
  });

// A journal row: the common fields, then every JournalFields key, through the Repo's validator.
const JOURNAL_KEYS = ['date', 'body', 'encrypted', 'crypto'] as const satisfies readonly (keyof JournalFields)[];
const journalSchema = z
  .strictObject({
    id: z.string().refine(isUuid, 'must be a UUID'),
    created_at: datetime.refine(isCreatedAt, 'must lie between the years 2000 and 9999'),
    updated_at: datetime,
    deleted_at: datetime.nullable(),
    ...(Object.fromEntries(JOURNAL_KEYS.map((k) => [k, z.unknown()])) as Record<(typeof JOURNAL_KEYS)[number], z.ZodUnknown>),
  })
  .superRefine((row, ctx) => {
    const missing = JOURNAL_KEYS.filter((k) => !Object.hasOwn(row, k));
    if (missing.length > 0) {
      ctx.addIssue({ code: 'custom', message: `missing field(s) ${missing.join(', ')}` });
      return;
    }
    try {
      validateJournalFields(row as unknown as JournalFields);
    } catch (e) {
      ctx.addIssue({ code: 'custom', message: e instanceof Error ? e.message : 'is not a valid journal entry' });
    }
  });

// A record table row and a record row (stage 7): the common fields, then every content key, through the Repo's validators.
const RECORD_TABLE_KEYS = ['name', 'columns', 'chart'] as const satisfies readonly (keyof RecordTableFields)[];
const recordTableSchema = z
  .strictObject({
    id: z.string().refine(isUuid, 'must be a UUID'),
    created_at: datetime.refine(isCreatedAt, 'must lie between the years 2000 and 9999'),
    updated_at: datetime,
    deleted_at: datetime.nullable(),
    ...(Object.fromEntries(RECORD_TABLE_KEYS.map((k) => [k, z.unknown()])) as Record<(typeof RECORD_TABLE_KEYS)[number], z.ZodUnknown>),
  })
  .superRefine((row, ctx) => {
    const missing = RECORD_TABLE_KEYS.filter((k) => !Object.hasOwn(row, k));
    if (missing.length > 0) {
      ctx.addIssue({ code: 'custom', message: `missing field(s) ${missing.join(', ')}` });
      return;
    }
    try {
      validateRecordTableFields(row as unknown as RecordTableFields);
    } catch (e) {
      ctx.addIssue({ code: 'custom', message: e instanceof Error ? e.message : 'is not a valid record table' });
    }
  });

const RECORD_ROW_KEYS = ['table_id', 'cells', 'cell_colors', 'row_color'] as const satisfies readonly (keyof RecordRowFields)[];
const recordRowSchema = z
  .strictObject({
    id: z.string().refine(isUuid, 'must be a UUID'),
    created_at: datetime.refine(isCreatedAt, 'must lie between the years 2000 and 9999'),
    updated_at: datetime,
    deleted_at: datetime.nullable(),
    ...(Object.fromEntries(RECORD_ROW_KEYS.map((k) => [k, z.unknown()])) as Record<(typeof RECORD_ROW_KEYS)[number], z.ZodUnknown>),
  })
  .superRefine((row, ctx) => {
    const missing = RECORD_ROW_KEYS.filter((k) => !Object.hasOwn(row, k));
    if (missing.length > 0) {
      ctx.addIssue({ code: 'custom', message: `missing field(s) ${missing.join(', ')}` });
      return;
    }
    try {
      validateRecordRowFields(row as unknown as RecordRowFields);
    } catch (e) {
      ctx.addIssue({ code: 'custom', message: e instanceof Error ? e.message : 'is not a valid record row' });
    }
  });

const rowSchemas: Partial<Record<BackupTableKey, z.ZodType>> = {
  todos: todoSchema, notes: noteSchema, journal: journalSchema, events: eventSchema, event_overrides: overrideSchema,
  record_tables: recordTableSchema, record_rows: recordRowSchema,
};

/** Key names come from the file: long ones are cut so an error message stays readable. */
const MAX_KEY_IN_MESSAGE = 40;
export function keyName(k: string): string {
  const chars = Array.from(k);
  return chars.length > MAX_KEY_IN_MESSAGE ? `${chars.slice(0, MAX_KEY_IN_MESSAGE).join('')}…` : k;
}

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function fail(errors: string[]): ValidationResult {
  return { ok: false, errors: errors.slice(0, MAX_VALIDATION_ERRORS) };
}

/** Never throws, whatever the input. */
export function validateBackup(input: unknown): ValidationResult {
  try {
    return validate(input);
  } catch {
    return fail(['The file could not be checked.']);
  }
}

function validate(input: unknown): ValidationResult {
  if (!isObject(input)) return fail(['The file must contain a JSON object.']);
  if (input.format !== BACKUP_FORMAT) return fail(['This is not a backup file from this app (wrong format).']);
  if (input.version !== BACKUP_VERSION) {
    return fail([`Unsupported backup version (this app reads version ${BACKUP_VERSION}).`]);
  }
  if (!datetime.safeParse(input.exported_at).success) return fail(['exported_at: must be an ISO 8601 date-time.']);
  if (!isObject(input.tables)) return fail(['tables: must be an object.']);

  const errors: string[] = [];
  // Returns true once the cap is reached, so callers can stop early.
  const push = (msg: string): boolean => {
    if (errors.length < MAX_VALIDATION_ERRORS) errors.push(msg);
    return errors.length >= MAX_VALIDATION_ERRORS;
  };
  const tables = input.tables;
  const known: readonly string[] = BACKUP_TABLE_KEYS;

  for (const key of Object.keys(tables)) {
    if (!known.includes(key) && push(`tables.${keyName(key)}: unknown table.`)) return fail(errors);
  }

  const clean = {} as Record<BackupTableKey, Record<string, unknown>[]>;
  const ids = {} as Record<string, Set<string>>;
  for (const key of BACKUP_TABLE_KEYS) {
    clean[key] = [];
    ids[key] = new Set();
    const rows = tables[key];
    if (rows === undefined) continue;
    if (!Array.isArray(rows)) {
      if (push(`${key}: must be an array.`)) return fail(errors);
      continue;
    }
    if (!SUPPORTED_TABLES.includes(key)) {
      if (rows.length > 0 && push(`${key}: ${rows.length} row(s) found but this table is not supported yet.`)) {
        return fail(errors);
      }
      continue;
    }
    const schema = rowSchemas[key]!;
    for (let i = 0; i < rows.length; i++) {
      const parsed = schema.safeParse(rows[i]);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          const path = issue.path.map(String).join('.');
          const where = `${key}[${i}]` + (path ? `.${path}` : '');
          const what = issue.code === 'unrecognized_keys' ? `unknown field(s) ${issue.keys.map(keyName).join(', ')}` : issue.message;
          if (push(`${where}: ${what}`)) return fail(errors);
        }
        continue;
      }
      const id = (parsed.data as { id: string }).id;
      if (ids[key].has(id)) {
        if (push(`${key}[${i}].id: duplicate id within the file.`)) return fail(errors);
        continue;
      }
      ids[key].add(id);
      clean[key].push(parsed.data as Record<string, unknown>);
    }
  }

  for (const [child, cols] of Object.entries(REFERENCES)) {
    const rows = clean[child as BackupTableKey] ?? [];
    rows.forEach((row, i) => {
      for (const [col, parent] of Object.entries(cols)) {
        if (!ids[parent] || ids[parent].size === 0) continue;
        const v = row[col];
        if (typeof v !== 'string' || !ids[parent]?.has(v)) {
          push(`${child}[${i}].${col}: refers to a ${parent} record that is not in the file.`);
        }
      }
    });
  }

  if (errors.length > 0) return fail(errors);
  return {
    ok: true,
    backup: { format: BACKUP_FORMAT, version: BACKUP_VERSION, exported_at: input.exported_at as string, tables: clean },
  };
}

export function parseAndValidateBackup(text: string): ValidationResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return fail(['File is not valid JSON. Choose a backup file exported from this app.']);
  }
  return validateBackup(data);
}
