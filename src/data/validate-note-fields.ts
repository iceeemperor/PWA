import { isCreatedAt, InvalidRecordError, isNonBlank, isStep, isStorableText } from './validate-fields';
import type { NoteColor, NoteFields } from '../domain/types';

// The note field rules (plan decisions 1-5). The Repo and the backup validator both use validateNoteFields, so the two
// client checks are the same. The cloud has the same rules as CHECKs on the notes table
// (supabase/migrations/20261129000100_notes.sql), except that the cloud checks only the shape of origin.overwritten_at:
// this side also requires a real day in the years 2000-9999. tests/db/field-rules.test.ts keeps the two in agreement.
// Rules NOT enforced here: an empty note (no title, no body) is legal data; the UI refuses to save one (decision 5).

export const NOTE_KINDS: readonly string[] = ['memo', 'note'];
/** The six colours (decision 1); `null` is the default colour. */
export const NOTE_COLORS: readonly NoteColor[] = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'];
export const MAX_LABELS = 20;
export const MAX_LABEL_LENGTH = 50;

// Lowercase only, as the cloud's notes_origin_ok.
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ORIGIN_KEYS = ['source_table', 'source_id', 'source_label', 'overwritten_at'];

/** One code point counts as one character (the cloud's char_length), so an emoji is not two. */
const length = (s: string): number => Array.from(s).length;

const isPlainObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function isOrigin(x: unknown): boolean {
  if (!isPlainObject(x)) return false;
  const keys = Object.keys(x);
  if (keys.length !== ORIGIN_KEYS.length || !ORIGIN_KEYS.every((k) => keys.includes(k))) return false;
  return (
    typeof x.source_table === 'string' && x.source_table !== '' && isStorableText(x.source_table) &&
    typeof x.source_id === 'string' && LOWER_UUID.test(x.source_id) &&
    typeof x.source_label === 'string' && isStorableText(x.source_label) &&
    isCreatedAt(x.overwritten_at)
  );
}

/**
 * Checks a whole note (every content field; for an edit, the stored record with the changes applied). Throws
 * InvalidRecordError with a stable English message that names the rule, never the value.
 */
export function validateNoteFields(input: NoteFields): void {
  const f = input as unknown as Record<keyof NoteFields, unknown>;
  if (typeof f.kind !== 'string' || !NOTE_KINDS.includes(f.kind)) throw new InvalidRecordError(`kind must be one of: ${NOTE_KINDS.join(', ')}`);
  if (typeof f.title !== 'string' || !isStorableText(f.title)) throw new InvalidRecordError('title must be text');
  if (typeof f.body !== 'string' || !isStorableText(f.body)) throw new InvalidRecordError('body must be text');
  if (!Array.isArray(f.checklist) || !f.checklist.every(isStep)) throw new InvalidRecordError('checklist must be a list of { id, text, done }');
  if (f.color !== null && (typeof f.color !== 'string' || !(NOTE_COLORS as readonly string[]).includes(f.color))) {
    throw new InvalidRecordError(`color must be empty or one of: ${NOTE_COLORS.join(', ')}`);
  }
  if (typeof f.pinned !== 'boolean') throw new InvalidRecordError('pinned must be true or false');
  if (!Array.isArray(f.labels)) throw new InvalidRecordError('labels must be a list of text');
  if (f.labels.length > MAX_LABELS) throw new InvalidRecordError(`a note can have at most ${MAX_LABELS} labels`);
  for (const l of f.labels as unknown[]) {
    if (typeof l !== 'string' || !isStorableText(l)) throw new InvalidRecordError('every label must be text');
    if (!isNonBlank(l)) throw new InvalidRecordError('a label must not be blank');
    if (length(l) > MAX_LABEL_LENGTH) throw new InvalidRecordError(`a label can have at most ${MAX_LABEL_LENGTH} characters`);
  }
  if (new Set(f.labels as string[]).size !== f.labels.length) throw new InvalidRecordError('labels must not repeat');
  if (typeof f.archived !== 'boolean') throw new InvalidRecordError('archived must be true or false');
  if (f.origin !== null && !isOrigin(f.origin)) {
    throw new InvalidRecordError('origin must be empty or { source_table, source_id, source_label, overwritten_at }');
  }
  if (f.encrypted !== false) throw new InvalidRecordError('encrypted must be false');
  if (f.crypto !== null) throw new InvalidRecordError('crypto must be empty');
}

/**
 * The labels typed into the one edit box: split on commas of both widths and on whitespace, trimmed, empties dropped,
 * repeats dropped (the first one stays), order kept. Does not enforce the length or count limits; validateNoteFields does.
 */
export function normaliseLabels(input: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of input.split(/[,，\s]+/)) {
    const label = part.trim();
    if (label === '' || seen.has(label)) continue;
    seen.add(label);
    out.push(label);
  }
  return out;
}
