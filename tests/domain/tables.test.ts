import { describe, expect, it } from 'vitest';
import { contentKeys, MERGED_FIELDS, TABLE_DEFAULTS } from '../../src/domain/tables';
import { TABLES } from '../../src/domain/types';

describe('table defaults', () => {
  it('TABLES lists todos, notes, journal, events, event_overrides, record_tables and record_rows (children after their parents)', () => {
    expect([...TABLES]).toEqual(['todos', 'notes', 'journal', 'events', 'event_overrides', 'record_tables', 'record_rows']);
  });

  it('TABLE_DEFAULTS equals the SQL column defaults', () => {
    expect(TABLE_DEFAULTS.todos).toEqual({ kind: 'todo', title: '', done: false, priority: 'normal', due_date: null, note: '', steps: [] });
    expect(TABLE_DEFAULTS.events).toEqual({
      title: '', all_day: true, starts_at: '', ends_at: null, tz: null, note: '', important: false, done: false, rrule: null,
    });
    // 20261129000100_notes.sql
    expect(TABLE_DEFAULTS.notes).toEqual({
      kind: 'note', title: '', body: '', checklist: [], color: null, pinned: false, labels: [], archived: false,
      origin: null, encrypted: false, crypto: null,
    });
    // 20261201000100_journal.sql
    expect(TABLE_DEFAULTS.journal).toEqual({ date: '', body: '', encrypted: false, crypto: null });
    // 20261128000100_recurrence.sql
    expect(TABLE_DEFAULTS.event_overrides).toEqual({
      event_id: '00000000-0000-0000-0000-000000000000', occurrence_date: '', done: false, cancelled: false,
      title: null, starts_at: null, ends_at: null, note: null,
    });
    // 20261205000100_records.sql (plan decision 4)
    expect(TABLE_DEFAULTS.record_tables).toEqual({
      name: '', columns: [], chart: { sum_column: null, group_column: null, date_column: null, period: 'month' },
    });
    expect(TABLE_DEFAULTS.record_rows).toEqual({
      table_id: '00000000-0000-0000-0000-000000000000', cells: {}, cell_colors: {}, row_color: null,
    });
  });

  it('TABLE_DEFAULTS lists exactly the content fields of each record type', () => {
    expect(contentKeys('todos').sort()).toEqual(['done', 'due_date', 'kind', 'note', 'priority', 'steps', 'title']);
    expect(contentKeys('notes').sort()).toEqual(['archived', 'body', 'checklist', 'color', 'crypto', 'encrypted', 'kind', 'labels', 'origin', 'pinned', 'title']);
    expect(contentKeys('journal').sort()).toEqual(['body', 'crypto', 'date', 'encrypted']);
    expect(contentKeys('events').sort()).toEqual(['all_day', 'done', 'ends_at', 'important', 'note', 'rrule', 'starts_at', 'title', 'tz']);
    expect(contentKeys('event_overrides').sort()).toEqual(['cancelled', 'done', 'ends_at', 'event_id', 'note', 'occurrence_date', 'starts_at', 'title']);
    expect(contentKeys('record_tables').sort()).toEqual(['chart', 'columns', 'name']);
    expect(contentKeys('record_rows').sort()).toEqual(['cell_colors', 'cells', 'row_color', 'table_id']);
  });

  it('the defaults cannot be changed by accident', () => {
    expect(Object.isFrozen(TABLE_DEFAULTS)).toBe(true);
    expect(Object.isFrozen(TABLE_DEFAULTS.todos)).toBe(true);
    expect(Object.isFrozen(TABLE_DEFAULTS.todos.steps)).toBe(true);
    expect(Object.isFrozen(TABLE_DEFAULTS.notes)).toBe(true);
    expect(Object.isFrozen(TABLE_DEFAULTS.notes.labels)).toBe(true);
    expect(Object.isFrozen(TABLE_DEFAULTS.journal)).toBe(true);
    expect(Object.isFrozen(TABLE_DEFAULTS.events)).toBe(true);
    expect(Object.isFrozen(TABLE_DEFAULTS.event_overrides)).toBe(true);
    expect(Object.isFrozen(TABLE_DEFAULTS.record_tables.chart)).toBe(true);
    expect(Object.isFrozen(TABLE_DEFAULTS.record_rows.cells)).toBe(true);
    expect(Object.isFrozen(MERGED_FIELDS)).toBe(true);
  });
});
