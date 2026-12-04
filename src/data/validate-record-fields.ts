import { RECORD_COLORS, type RecordRowFields, type RecordTableFields } from '../domain/types';
import { InvalidRecordError, isNonBlank, isStorableText } from './validate-fields';

// The record table and record row field rules (stage 7, plan decisions 1-3 and 9, and the limits of the Global
// Constraints). The Repo and the backup validator both use these functions, so the two client checks are the same. The
// cloud has the same rules as CHECKs on record_tables and record_rows (supabase/migrations/20261205000100_records.sql);
// tests/helpers/record-cases.ts holds the cases both sides run.
// Rules NOT enforced here: a row's table existing (the cloud's import checks it; decision 11), a chart setting naming a
// column of the table (a stale one counts as not chosen; decision 5), a cell's value matching its column's type (shown
// as grey raw text; design 4.3).

export const COLUMN_TYPES: readonly string[] = ['text', 'number', 'date', 'code', 'status', 'check'];
export const MAX_TABLE_NAME = 100;
export const MAX_COLUMN_NAME = 50;
/** Visible columns per table (decision 9: hidden ones do not count). */
export const MAX_VISIBLE_COLUMNS = 30;
/** Columns per table, hidden (deleted) ones included (decision 9). */
export const MAX_COLUMNS = 60;
export const MAX_UNIT = 10;
export const MAX_LEGEND = 100;
export const MAX_CODE = 10;
export const MAX_CODE_LABEL = 50;
export const MAX_STATUSES = 12;
export const MAX_STATUS_LABEL = 30;
/** Characters in one text cell (decision 3). */
export const MAX_CELL_TEXT = 2000;
/** Characters in a `cells` or `cell_colors` key (decision 3). */
export const MAX_CELL_KEY = 40;

const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COLUMN_KEYS: readonly string[] = ['id', 'name', 'type', 'hidden', 'unit', 'unit_position', 'legend', 'options'];
const CHART_KEYS: readonly string[] = ['sum_column', 'group_column', 'date_column', 'period'];

/** One code point counts as one character (the cloud's char_length), so an emoji is not two. */
const length = (s: string): number => Array.from(s).length;

const isPlainObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isLowerUuid = (x: unknown): x is string => typeof x === 'string' && LOWER_UUID.test(x);
const isText = (x: unknown, max: number): x is string => typeof x === 'string' && isStorableText(x) && length(x) <= max;
const isColor = (x: unknown): boolean => typeof x === 'string' && (RECORD_COLORS as readonly string[]).includes(x);
const hasOnlyKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));
const hasExactKeys = (o: Record<string, unknown>, keys: readonly string[]): boolean =>
  hasOnlyKeys(o, keys) && keys.every((k) => Object.hasOwn(o, k));

function checkLegend(legend: unknown): void {
  if (!Array.isArray(legend)) throw new InvalidRecordError('a legend must be a list of { code, label }');
  if (legend.length > MAX_LEGEND) throw new InvalidRecordError(`a legend can have at most ${MAX_LEGEND} items`);
  const codes = new Set<string>();
  for (const item of legend as unknown[]) {
    if (!isPlainObject(item) || !hasExactKeys(item, ['code', 'label'])) throw new InvalidRecordError('a legend must be a list of { code, label }');
    if (!isText(item.code, MAX_CODE) || !isNonBlank(item.code)) {
      throw new InvalidRecordError(`a code must be text that is not blank, at most ${MAX_CODE} characters`);
    }
    if (!isText(item.label, MAX_CODE_LABEL)) throw new InvalidRecordError(`a code's meaning must be text of at most ${MAX_CODE_LABEL} characters`);
    if (codes.has(item.code)) throw new InvalidRecordError('codes must not repeat within a column');
    codes.add(item.code);
  }
}

function checkOptions(options: unknown): void {
  if (!Array.isArray(options)) throw new InvalidRecordError('options must be a list of { id, label, color }');
  if (options.length > MAX_STATUSES) throw new InvalidRecordError(`a status column can have at most ${MAX_STATUSES} statuses`);
  const ids = new Set<string>();
  for (const o of options as unknown[]) {
    if (!isPlainObject(o) || !hasExactKeys(o, ['id', 'label', 'color'])) throw new InvalidRecordError('options must be a list of { id, label, color }');
    if (!isLowerUuid(o.id)) throw new InvalidRecordError('a status id must be a lowercase UUID');
    if (!isText(o.label, MAX_STATUS_LABEL)) throw new InvalidRecordError(`a status name must be text of at most ${MAX_STATUS_LABEL} characters`);
    if (!isColor(o.color)) throw new InvalidRecordError(`a status colour must be one of: ${RECORD_COLORS.join(', ')}`);
    if (ids.has(o.id)) throw new InvalidRecordError('status ids must not repeat within a column');
    ids.add(o.id);
  }
}

function checkColumns(columns: unknown): void {
  if (!Array.isArray(columns)) throw new InvalidRecordError('columns must be a list');
  if (columns.length > MAX_COLUMNS) throw new InvalidRecordError(`a table can have at most ${MAX_COLUMNS} columns, deleted ones included`);
  const ids = new Set<string>();
  let visible = 0;
  for (const c of columns as unknown[]) {
    if (!isPlainObject(c) || !hasOnlyKeys(c, COLUMN_KEYS) || !['id', 'name', 'type', 'hidden'].every((k) => Object.hasOwn(c, k))) {
      throw new InvalidRecordError('a column must be { id, name, type, hidden } with only its own settings');
    }
    if (!isLowerUuid(c.id)) throw new InvalidRecordError('a column id must be a lowercase UUID');
    if (ids.has(c.id)) throw new InvalidRecordError('column ids must not repeat');
    ids.add(c.id);
    if (!isText(c.name, MAX_COLUMN_NAME)) throw new InvalidRecordError(`a column name must be text of at most ${MAX_COLUMN_NAME} characters`);
    if (typeof c.type !== 'string' || !COLUMN_TYPES.includes(c.type)) throw new InvalidRecordError(`a column type must be one of: ${COLUMN_TYPES.join(', ')}`);
    if (typeof c.hidden !== 'boolean') throw new InvalidRecordError('hidden must be true or false');
    if (!c.hidden) visible++;
    // A type's settings may stay on a column whose type was changed, so they are checked whatever the type.
    if (Object.hasOwn(c, 'unit') && !isText(c.unit, MAX_UNIT)) throw new InvalidRecordError(`a unit must be text of at most ${MAX_UNIT} characters`);
    if (Object.hasOwn(c, 'unit_position') && c.unit_position !== 'before' && c.unit_position !== 'after') {
      throw new InvalidRecordError('unit_position must be before or after');
    }
    if (Object.hasOwn(c, 'legend')) checkLegend(c.legend);
    if (Object.hasOwn(c, 'options')) checkOptions(c.options);
  }
  if (visible > MAX_VISIBLE_COLUMNS) throw new InvalidRecordError(`a table can have at most ${MAX_VISIBLE_COLUMNS} visible columns`);
}

function checkChart(chart: unknown): void {
  if (!isPlainObject(chart) || !hasExactKeys(chart, CHART_KEYS)) {
    throw new InvalidRecordError('chart must be { sum_column, group_column, date_column, period }');
  }
  for (const k of ['sum_column', 'group_column', 'date_column'] as const) {
    if (chart[k] !== null && !isLowerUuid(chart[k])) throw new InvalidRecordError(`${k} must be empty or a column id`);
  }
  if (chart.period !== 'week' && chart.period !== 'month') throw new InvalidRecordError('period must be week or month');
}

/**
 * Checks a whole record table (every content field; for an edit, the stored record with the changes applied). Throws
 * InvalidRecordError with a stable English message that names the rule, never the value.
 */
export function validateRecordTableFields(input: RecordTableFields): void {
  const f = input as unknown as Record<keyof RecordTableFields, unknown>;
  if (typeof f.name !== 'string' || !isStorableText(f.name) || !isNonBlank(f.name) || length(f.name) > MAX_TABLE_NAME) {
    throw new InvalidRecordError(`name must be text that is not blank, at most ${MAX_TABLE_NAME} characters`);
  }
  checkColumns(f.columns);
  checkChart(f.chart);
}

/** A `cells` / `cell_colors` key: any non-empty text of at most MAX_CELL_KEY characters (not checked against the columns). */
const isCellKey = (k: string): boolean => k !== '' && isStorableText(k) && length(k) <= MAX_CELL_KEY;

function isCellValue(v: unknown): boolean {
  if (typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  return isText(v, MAX_CELL_TEXT);
}

/**
 * Checks a whole record row (every content field; for an edit, the stored record with the changes applied, so the
 * merged cells). A stored row never holds a null cell or colour: null only clears a key in an edit. Throws
 * InvalidRecordError with a stable English message that names the rule, never the value.
 */
export function validateRecordRowFields(input: RecordRowFields): void {
  const f = input as unknown as Record<keyof RecordRowFields, unknown>;
  if (!isLowerUuid(f.table_id)) throw new InvalidRecordError('table_id must be a lowercase UUID');
  if (!isPlainObject(f.cells)) throw new InvalidRecordError('cells must be an object');
  for (const [k, v] of Object.entries(f.cells)) {
    if (!isCellKey(k)) throw new InvalidRecordError(`a cell key must be text of 1 to ${MAX_CELL_KEY} characters`);
    if (!isCellValue(v)) {
      throw new InvalidRecordError(`a cell must hold text of at most ${MAX_CELL_TEXT} characters, a finite number, or true or false`);
    }
  }
  if (!isPlainObject(f.cell_colors)) throw new InvalidRecordError('cell_colors must be an object');
  for (const [k, v] of Object.entries(f.cell_colors)) {
    if (!isCellKey(k)) throw new InvalidRecordError(`a cell key must be text of 1 to ${MAX_CELL_KEY} characters`);
    if (!isColor(v)) throw new InvalidRecordError(`a cell colour must be one of: ${RECORD_COLORS.join(', ')}`);
  }
  if (f.row_color !== null && !isColor(f.row_color)) throw new InvalidRecordError(`row_color must be empty or one of: ${RECORD_COLORS.join(', ')}`);
}
