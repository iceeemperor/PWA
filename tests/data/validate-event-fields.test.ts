import { describe, expect, it } from 'vitest';
import { switchAllDay, validateEventFields } from '../../src/data/validate-event-fields';
import { InvalidRecordError } from '../../src/data/validate-fields';
import { TABLE_DEFAULTS } from '../../src/domain/tables';
import type { EventFields } from '../../src/domain/types';

const ev = (over: Partial<Record<keyof EventFields, unknown>> = {}): EventFields =>
  ({ ...TABLE_DEFAULTS.events, title: '会', starts_at: '2026-11-23', ...over }) as EventFields;

const messageOf = (f: EventFields): string => {
  try {
    validateEventFields(f);
  } catch (e) {
    expect(e).toBeInstanceOf(InvalidRecordError);
    return (e as Error).message;
  }
  throw new Error('accepted');
};

describe('validateEventFields: the values push_change refuses (Task 2) are refused here too', () => {
  it.each([
    ['blank title', { title: ' ' }],
    ['all-day with a time', { all_day: true, starts_at: '2026-11-23T09:00', tz: null }],
    ['all-day with a tz', { all_day: true, starts_at: '2026-11-23', tz: 'Asia/Shanghai' }],
    ['timed without tz', { all_day: false, starts_at: '2026-11-23T09:00', tz: null }],
    ['timed with seconds or offset', { all_day: false, starts_at: '2026-11-23T09:00:00+08:00', tz: 'Asia/Shanghai' }],
    ['end before start', { all_day: true, starts_at: '2026-11-23', ends_at: '2026-11-22' }],
    ['end in the other form', { all_day: true, starts_at: '2026-11-23', ends_at: '2026-11-23T10:00' }],
    ['rrule set', { all_day: true, starts_at: '2026-11-23', rrule: 'FREQ=DAILY' }],
    ['a timed end before start', { all_day: false, starts_at: '2026-11-23T09:00', ends_at: '2026-11-23T08:59', tz: 'UTC' }],
    ['a timed end in the all-day form', { all_day: false, starts_at: '2026-11-23T09:00', ends_at: '2026-11-24', tz: 'UTC' }],
    ['hour 24', { all_day: false, starts_at: '2026-11-23T24:00', tz: 'UTC' }],
    ['minute 60', { all_day: false, starts_at: '2026-11-23T09:60', tz: 'UTC' }],
    ['a timed start without a time', { all_day: false, starts_at: '2026-11-23', tz: 'UTC' }],
    ['an empty start', { all_day: true, starts_at: '' }],
    ['a tz with a space', { all_day: false, starts_at: '2026-11-23T09:00', tz: 'Asia/ Shanghai' }],
    ['a tz starting with a slash', { all_day: false, starts_at: '2026-11-23T09:00', tz: '/Asia' }],
    ['an empty tz', { all_day: false, starts_at: '2026-11-23T09:00', tz: '' }],
    ['a trailing newline in the date', { all_day: true, starts_at: '2026-11-23\n' }],
    ['a full-width blank title', { title: '　' }],
  ])('rejects %s', (_n, over) => {
    expect(() => validateEventFields(ev(over))).toThrow(InvalidRecordError);
  });
});

describe('validateEventFields: the brief', () => {
  it('rejects a timed event whose tz is not a real IANA zone', () => expect(() => validateEventFields(ev({ all_day: false, starts_at: '2026-11-23T09:00', tz: 'Mars/Base' }))).toThrow(InvalidRecordError));
  it('rejects a date that is not on the calendar', () => expect(() => validateEventFields(ev({ starts_at: '2026-02-30' }))).toThrow(InvalidRecordError));
  it('switchAllDay to all-day keeps the dates and clears the zone', () =>
    expect(switchAllDay(ev({ all_day: false, starts_at: '2026-11-23T09:00', ends_at: '2026-11-24T10:00', tz: 'Asia/Shanghai' }), true, 'Asia/Tokyo'))
      .toEqual({ all_day: true, starts_at: '2026-11-23', ends_at: '2026-11-24', tz: null }));
  it('switchAllDay to timed starts at 09:00 in the device zone with no end', () =>
    expect(switchAllDay(ev({ all_day: true, starts_at: '2026-11-23', ends_at: '2026-11-25' }), false, 'Asia/Tokyo'))
      .toEqual({ all_day: false, starts_at: '2026-11-23T09:00', ends_at: null, tz: 'Asia/Tokyo' }));
});

describe('validateEventFields: more', () => {
  it.each([
    ['an all-day event', {}],
    ['a multi-day all-day event', { ends_at: '2026-11-25' }],
    ['an all-day event ending the same day', { ends_at: '2026-11-23' }],
    ['a timed event', { all_day: false, starts_at: '2026-11-23T09:00', tz: 'Asia/Shanghai' }],
    ['a timed event with an end', { all_day: false, starts_at: '2026-11-23T09:00', ends_at: '2026-11-23T09:00', tz: 'UTC' }],
    ['a timed event in a half-hour zone', { all_day: false, starts_at: '2026-11-23T23:59', ends_at: '2026-11-24T00:00', tz: 'Asia/Kolkata' }],
    ['a leap day', { starts_at: '2028-02-29' }],
    ['note, important and done set', { note: 'n', important: true, done: true }],
  ])('accepts %s', (_n, over) => {
    expect(() => validateEventFields(ev(over))).not.toThrow();
  });

  it.each([
    ['a non-string title', { title: 5 }],
    ['a null title', { title: null }],
    ['a lone surrogate in the title', { title: 'a\uD800' }],
    ['a NUL in the note', { note: 'a\u0000' }],
    ['a null note', { note: null }],
    ['a non-boolean all_day', { all_day: 'yes' }],
    ['a non-boolean important', { important: 1 }],
    ['a null done', { done: null }],
    ['a timed date not on the calendar', { all_day: false, starts_at: '2026-02-30T09:00', tz: 'UTC' }],
    ['an end not on the calendar', { ends_at: '2026-11-31' }],
    ['year 0000', { starts_at: '0000-01-01' }],
    ['a non-string start', { starts_at: 20261123 }],
    ['a non-string tz', { all_day: false, starts_at: '2026-11-23T09:00', tz: 5 }],
    ['an offset as the tz (Intl takes it, the server shape does not)', { all_day: false, starts_at: '2026-11-23T09:00', tz: '+08:00' }],
  ])('rejects %s', (_n, over) => {
    expect(() => validateEventFields(ev(over))).toThrow(InvalidRecordError);
  });

  it('uses the stable messages that the UI maps', () => {
    expect(messageOf(ev({ ends_at: '2026-11-22' }))).toContain('ends_at must not be before starts_at');
    expect(messageOf(ev({ all_day: false, starts_at: '2026-11-23T09:00', ends_at: '2026-11-23T08:00', tz: 'UTC' }))).toContain('ends_at must not be before starts_at');
    expect(messageOf(ev({ title: ' ' }))).toContain('title must not be blank');
  });

  it('switchAllDay without a change keeps the fields', () => {
    expect(switchAllDay(ev({ ends_at: '2026-11-24' }), true, 'Asia/Tokyo')).toEqual({ all_day: true, starts_at: '2026-11-23', ends_at: '2026-11-24', tz: null });
    const timed = ev({ all_day: false, starts_at: '2026-11-23T10:00', ends_at: '2026-11-23T11:00', tz: 'Asia/Shanghai' });
    expect(switchAllDay(timed, false, 'Asia/Tokyo')).toEqual({ all_day: false, starts_at: '2026-11-23T10:00', ends_at: '2026-11-23T11:00', tz: 'Asia/Shanghai' });
  });

  it('switchAllDay results pass the rules', () => {
    const timed = ev({ all_day: false, starts_at: '2026-11-23T09:00', ends_at: '2026-11-24T10:00', tz: 'Asia/Shanghai' });
    expect(() => validateEventFields({ ...timed, ...switchAllDay(timed, true, 'UTC') })).not.toThrow();
    const allDay = ev({ ends_at: '2026-11-25' });
    expect(() => validateEventFields({ ...allDay, ...switchAllDay(allDay, false, 'UTC') })).not.toThrow();
  });
});

// Stage 3: every canonical rule Task 1 accepts is allowed on an event, every one it rejects is refused, and so is a
// rule that parses but cannot hold for this event (an UNTIL before its start).
const GOOD_RULES = [
  'FREQ=DAILY;INTERVAL=1',
  'FREQ=DAILY;INTERVAL=99;COUNT=999',
  'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE',
  'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR,SA,SU',
  'FREQ=WEEKLY;INTERVAL=1',
  'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31;COUNT=12',
  'FREQ=MONTHLY;INTERVAL=3',
  'FREQ=YEARLY;INTERVAL=1;UNTIL=20301231',
  'FREQ=DAILY;INTERVAL=1;UNTIL=20261123', // UNTIL on the start date itself (inclusive)
];
const BAD_RULES: unknown[] = [
  '', 'FREQ=HOURLY', 'FREQ=DAILY', 'RRULE:FREQ=DAILY;INTERVAL=1', 'INTERVAL=1;FREQ=DAILY', 'FREQ=DAILY;INTERVAL=01',
  'FREQ=DAILY;INTERVAL=0', 'FREQ=DAILY;INTERVAL=100', 'FREQ=DAILY;INTERVAL=1;COUNT=0', 'FREQ=DAILY;INTERVAL=1;COUNT=1000',
  'FREQ=DAILY;INTERVAL=1;UNTIL=20301231;COUNT=3', 'FREQ=DAILY;INTERVAL=1;BYDAY=MO', 'FREQ=WEEKLY;INTERVAL=1;BYDAY=WE,MO',
  'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,MO', 'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=32', 'FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU',
  'FREQ=DAILY;INTERVAL=1;UNTIL=20300231', 'FREQ=DAILY;INTERVAL=1\n', 'freq=daily;interval=1',
  5, true, {}, ['FREQ=DAILY;INTERVAL=1'],
];

describe('validateEventFields: recurrence rules (stage 3)', () => {
  it.each(GOOD_RULES)('accepts %s on an all-day and on a timed event', (rrule) => {
    expect(() => validateEventFields(ev({ rrule }))).not.toThrow();
    expect(() => validateEventFields(ev({ all_day: false, starts_at: '2026-11-23T09:00', tz: 'Asia/Shanghai', rrule }))).not.toThrow();
  });
  it.each(BAD_RULES.map((r) => [JSON.stringify(r), r] as const))('rejects %s', (_n, rrule) => {
    expect(messageOf(ev({ rrule }))).toMatch(/rrule/);
  });
  it('rejects an UNTIL before the start date, on an all-day and on a timed event', () => {
    expect(messageOf(ev({ rrule: 'FREQ=DAILY;INTERVAL=1;UNTIL=20261122' }))).toMatch(/until must not be before the start date/);
    expect(() => validateEventFields(ev({ all_day: false, starts_at: '2026-11-23T09:00', tz: 'UTC', rrule: 'FREQ=DAILY;INTERVAL=1;UNTIL=20261122' })))
      .toThrow(InvalidRecordError);
  });
  it('null is still "does not repeat"', () => expect(() => validateEventFields(ev({ rrule: null }))).not.toThrow());
});

describe('validateEventFields: the zone is checked strictly only when it changed (plan decision 8)', () => {
  const unknownZone = ev({ all_day: false, starts_at: '2026-11-23T09:00', tz: 'Mars/Base' });
  it('without `changed` (a new record, a backup row) an unknown zone is refused', () => {
    expect(() => validateEventFields(unknownZone)).toThrow(InvalidRecordError);
  });
  it('an edit that leaves tz alone checks only its shape', () => {
    expect(() => validateEventFields(unknownZone, { changed: new Set(['done']) })).not.toThrow();
    expect(() => validateEventFields(unknownZone, { changed: new Set(['title', 'note']) })).not.toThrow();
    expect(() => validateEventFields(unknownZone, { changed: new Set() })).not.toThrow();
  });
  it('an edit that changes tz needs a real zone', () => {
    expect(() => validateEventFields(unknownZone, { changed: new Set(['tz']) })).toThrow(InvalidRecordError);
    expect(() => validateEventFields(ev({ ...unknownZone, tz: 'Asia/Tokyo' }), { changed: new Set(['tz']) })).not.toThrow();
  });
  it('a malformed zone is refused whatever changed', () => {
    for (const tz of ['Asia/ Shanghai', '/Asia', '', '+08:00', 5, null]) {
      expect(() => validateEventFields(ev({ ...unknownZone, tz }), { changed: new Set(['done']) }), String(tz)).toThrow(InvalidRecordError);
    }
  });
});
