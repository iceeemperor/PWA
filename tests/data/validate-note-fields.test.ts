import { describe, expect, it } from 'vitest';
import { InvalidRecordError } from '../../src/data/validate-fields';
import { NOTE_COLORS, normaliseLabels, validateNoteFields } from '../../src/data/validate-note-fields';
import { TABLE_DEFAULTS } from '../../src/domain/tables';
import type { NoteFields } from '../../src/domain/types';

const N1 = '00000000-0000-4000-8000-0000000000b1';
const note = (over: Partial<Record<keyof NoteFields, unknown>> = {}): NoteFields => ({ ...TABLE_DEFAULTS.notes, ...over }) as NoteFields;
const ORIGIN = { source_table: 'notes', source_id: N1, source_label: 'a', overwritten_at: '2026-11-29T00:00:00Z' };

describe('validateNoteFields', () => {
  it.each([
    ['the defaults', {}],
    ['a memo with an empty title and body', { kind: 'memo' }],
    ['padded labels', { labels: ['  工作 ', '生活'] }],
    ['20 labels', { labels: Array.from({ length: 20 }, (_, i) => `l${i}`) }],
    ['a 50-code-point label of astral characters', { labels: [String.fromCodePoint(0x1f600).repeat(50)] }],
    ['a checklist', { checklist: [{ id: 'a', text: '', done: true }] }],
    ['an origin', { origin: ORIGIN }],
    ['pinned and archived', { pinned: true, archived: true }],
  ])('accepts %s', (_n, over) => expect(() => validateNoteFields(note(over))).not.toThrow());

  it('accepts each of the six colours', () => {
    expect([...NOTE_COLORS]).toEqual(['red', 'orange', 'yellow', 'green', 'blue', 'purple']);
    for (const color of NOTE_COLORS) expect(() => validateNoteFields(note({ color }))).not.toThrow();
  });

  it.each([
    ['an unknown kind', { kind: 'todo' }],
    ['a null kind', { kind: null }],
    ['a colour outside the six', { color: 'pink' }],
    ['an empty colour', { color: '' }],
    ['a numeric colour', { color: 1 }],
    ['a null title', { title: null }],
    ['a NUL in the title', { title: 'a\u0000b' }],
    ['a lone surrogate in the body', { body: 'a\uD800' }],
    ['a numeric body', { body: 5 }],
    ['labels that are not an array', { labels: 'a' }],
    ['a blank label', { labels: ['工作', '  '] }],
    ['a full-width blank label', { labels: ['　'] }],
    ['a non-string label', { labels: [1] }],
    ['a duplicate label', { labels: ['工作', '工作'] }],
    ['a 51-character label', { labels: ['字'.repeat(51)] }],
    ['a 51-code-point label of astral characters', { labels: [String.fromCodePoint(0x1f600).repeat(51)] }],
    ['21 labels', { labels: Array.from({ length: 21 }, (_, i) => `l${i}`) }],
    ['a NUL in a label', { labels: ['a\u0000'] }],
    ['a checklist item without done', { checklist: [{ id: 'a', text: 'x' }] }],
    ['a checklist item with an empty id', { checklist: [{ id: '', text: 'x', done: false }] }],
    ['a checklist that is not an array', { checklist: {} }],
    ['an origin with an extra key', { origin: { ...ORIGIN, x: 1 } }],
    ['an origin without a key', { origin: { source_table: 'notes', source_id: N1, source_label: 'a' } }],
    ['an origin with a bad source_id', { origin: { ...ORIGIN, source_id: 'nope' } }],
    ['an origin with an empty source_table', { origin: { ...ORIGIN, source_table: '' } }],
    ['an origin with a bad timestamp', { origin: { ...ORIGIN, overwritten_at: '2026-11-29' } }],
    ['an origin that is a string', { origin: 'x' }],
    ['pinned as a number', { pinned: 1 }],
    ['archived null', { archived: null }],
    ['encrypted true', { encrypted: true }],
    ['encrypted as a string', { encrypted: 'no' }],
    ['crypto set', { crypto: {} }],
  ])('rejects %s', (_n, over) => expect(() => validateNoteFields(note(over))).toThrow(InvalidRecordError));

  it('never echoes the value in its message', () => {
    try {
      validateNoteFields(note({ labels: ['secret-label', 'secret-label'] }));
    } catch (e) {
      expect((e as Error).message).not.toContain('secret');
      return;
    }
    throw new Error('should have thrown');
  });
});

describe('normaliseLabels', () => {
  it('splits on commas of both widths and spaces, trims and dedupes', () =>
    expect(normaliseLabels(' 工作，生活, 工作  读书 ')).toEqual(['工作', '生活', '读书']));
  it('splits on tabs, newlines and ideographic spaces too, and drops empties', () =>
    expect(normaliseLabels('a\tb\nc　d,,，')).toEqual(['a', 'b', 'c', 'd']));
  it('gives an empty list for blank input', () => expect(normaliseLabels('  ,， ')).toEqual([]));
  it('keeps the first occurrence order', () => expect(normaliseLabels('b a b a c')).toEqual(['b', 'a', 'c']));
});
