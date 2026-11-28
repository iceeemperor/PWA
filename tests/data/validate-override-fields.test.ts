import { describe, expect, it } from 'vitest';
import type { OverrideLike } from '../../src/calendar/expand';
import { validateOverrideFields } from '../../src/data/validate-override-fields';
import { InvalidRecordError } from '../../src/data/validate-fields';
import { TABLE_DEFAULTS } from '../../src/domain/tables';
import type { OverrideFields, OverrideRecord } from '../../src/domain/types';

// Ruling A: a stored override is exactly what the expansion reads (compile-time check; tsc runs over tests).
const _check: OverrideLike = {} as OverrideRecord;
void _check;

const E = '00000000-0000-4000-8000-0000000000e1';
const ov = (over: Partial<Record<keyof OverrideFields, unknown>> = {}): OverrideFields =>
  ({ ...TABLE_DEFAULTS.event_overrides, event_id: E, occurrence_date: '2026-12-01', ...over }) as OverrideFields;

describe('validateOverrideFields', () => {
  it.each([
    ['the minimal override', {}],
    ['done and cancelled', { done: true, cancelled: true }],
    ['a moved all-day occurrence', { starts_at: '2026-12-02', ends_at: '2026-12-03' }],
    ['a moved timed occurrence', { starts_at: '2026-12-01T10:00', ends_at: '2026-12-01T11:00' }],
    ['a start only', { starts_at: '2026-12-01T10:00' }],
    ['an end only', { ends_at: '2026-12-01T10:00' }],
    ['an end at its start', { starts_at: '2026-12-01T10:00', ends_at: '2026-12-01T10:00' }],
    ['a title and a note', { title: '  改  ', note: '' }],
    ['an uppercase event id', { event_id: E.toUpperCase() }],
    ['a leap day', { occurrence_date: '2028-02-29' }],
  ])('accepts %s', (_n, over) => expect(() => validateOverrideFields(ov(over))).not.toThrow());

  it.each([
    ['an event_id that is not a uuid', { event_id: 'nope' }],
    ['a null event_id', { event_id: null }],
    ['a numeric event_id', { event_id: 5 }],
    ['an empty occurrence_date', { occurrence_date: '' }],
    ['an occurrence_date with a time', { occurrence_date: '2026-12-01T09:00' }],
    ['an impossible occurrence_date', { occurrence_date: '2026-02-30' }],
    ['year 0000', { occurrence_date: '0000-01-01' }],
    ['a null occurrence_date', { occurrence_date: null }],
    ['done null', { done: null }],
    ['cancelled as a string', { cancelled: 'yes' }],
    ['a blank title', { title: ' ' }],
    ['a full-width blank title', { title: '　' }],
    ['an empty title', { title: '' }],
    ['a NUL in the title', { title: 'a\u0000b' }],
    ['a lone surrogate in the note', { note: 'a\uD800' }],
    ['a numeric note', { note: 5 }],
    ['starts_at with seconds', { starts_at: '2026-12-01T09:00:00' }],
    ['starts_at hour 24', { starts_at: '2026-12-01T24:00' }],
    ['an empty ends_at', { ends_at: '' }],
    ['an impossible starts_at', { starts_at: '2026-02-30' }],
    ['an impossible date in a timed ends_at', { ends_at: '2026-13-01T09:00' }],
    ['an end before the start', { starts_at: '2026-12-02', ends_at: '2026-12-01' }],
    ['a timed end before the start', { starts_at: '2026-12-01T10:00', ends_at: '2026-12-01T09:59' }],
    ['start and end in different forms', { starts_at: '2026-12-01', ends_at: '2026-12-01T10:00' }],
  ])('rejects %s', (_n, over) => expect(() => validateOverrideFields(ov(over))).toThrow(InvalidRecordError));
});
