import { describe, expect, it } from 'vitest';
import { occurrences, type Occurrence, type OverrideLike } from '../../src/calendar/expand';
import type { EventRecord } from '../../src/domain/types';

const E = 'e-0001';
const ev = (p: Partial<EventRecord> = {}): EventRecord => ({
  id: E, user_id: 'u', created_at: '2026-11-10T00:00:00Z', updated_at: '2026-11-10T00:00:00Z', rev: 1,
  deleted_at: null, purged_at: null, title: 'event', all_day: true, starts_at: '2026-11-30', ends_at: null, tz: null, note: '',
  important: false, done: false, rrule: null, ...p,
});
const ov = (p: Partial<OverrideLike> & Pick<OverrideLike, 'occurrence_date'>): OverrideLike => ({
  event_id: E, done: false, cancelled: false, title: null, starts_at: null, ends_at: null, note: null,
  deleted_at: null, purged_at: null, ...p,
});
const dates = (os: Occurrence[]) => os.map((o) => o.occurrenceDate);
const timed = (p: Partial<EventRecord>) => ev({ all_day: false, tz: 'Asia/Shanghai', ...p });

describe('occurrences: expansion', () => {
  it('weekly on Monday and Wednesday, every week', () =>
    expect(dates(occurrences(ev({ starts_at: '2026-11-30T09:00', tz: 'Asia/Shanghai', all_day: false, rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE' }), [], '2026-11-30', '2026-12-09')))
      .toEqual(['2026-11-30', '2026-12-02', '2026-12-07', '2026-12-09']));

  it('weekly without BYDAY uses the start weekday; every 2 weeks skips one', () =>
    expect(dates(occurrences(ev({ starts_at: '2026-12-03', rrule: 'FREQ=WEEKLY;INTERVAL=2' }), [], '2026-11-01', '2027-01-10')))
      .toEqual(['2026-12-03', '2026-12-17', '2026-12-31']));

  it('monthly without BYMONTHDAY uses the start day of month', () =>
    expect(dates(occurrences(ev({ starts_at: '2026-11-15', rrule: 'FREQ=MONTHLY;INTERVAL=1' }), [], '2026-11-01', '2027-02-28')))
      .toEqual(['2026-11-15', '2026-12-15', '2027-01-15', '2027-02-15']));

  it('the 31st skips short months', () =>
    expect(dates(occurrences(ev({ starts_at: '2027-01-31', rrule: 'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31' }), [], '2027-01-01', '2027-07-31')))
      .toEqual(['2027-01-31', '2027-03-31', '2027-05-31', '2027-07-31']));

  it('the 31st without BYMONTHDAY also skips short months', () =>
    expect(dates(occurrences(ev({ starts_at: '2027-01-31', rrule: 'FREQ=MONTHLY;INTERVAL=1' }), [], '2027-01-01', '2027-07-31')))
      .toEqual(['2027-01-31', '2027-03-31', '2027-05-31', '2027-07-31']));

  it('29 February only in leap years', () =>
    expect(dates(occurrences(ev({ starts_at: '2028-02-29', rrule: 'FREQ=YEARLY;INTERVAL=1' }), [], '2028-01-01', '2033-12-31'))).toEqual(['2028-02-29', '2032-02-29']));

  it('local time stays 09:00 across a DST change', () =>
    expect(occurrences(ev({ starts_at: '2027-03-08T09:00', tz: 'America/New_York', all_day: false, rrule: 'FREQ=WEEKLY;INTERVAL=1' }), [], '2027-03-08', '2027-03-22').map((o) => o.starts_at))
      .toEqual(['2027-03-08T09:00', '2027-03-15T09:00', '2027-03-22T09:00']));

  it('a late-evening timed event stays on its own local date', () =>
    expect(occurrences(timed({ starts_at: '2026-11-30T23:30', ends_at: '2026-12-01T00:15', rrule: 'FREQ=DAILY;INTERVAL=1' }), [], '2026-12-01', '2026-12-02').map((o) => [o.occurrenceDate, o.starts_at, o.ends_at]))
      .toEqual([['2026-12-01', '2026-12-01T23:30', '2026-12-02T00:15'], ['2026-12-02', '2026-12-02T23:30', '2026-12-03T00:15']]));

  it('UNTIL is inclusive and COUNT counts from the start', () => {
    expect(dates(occurrences(ev({ starts_at: '2026-11-30', rrule: 'FREQ=DAILY;INTERVAL=1;UNTIL=20261202' }), [], '2026-11-01', '2026-12-31'))).toEqual(['2026-11-30', '2026-12-01', '2026-12-02']);
    expect(dates(occurrences(ev({ starts_at: '2026-11-30', rrule: 'FREQ=DAILY;INTERVAL=2;COUNT=3' }), [], '2026-12-02', '2026-12-31'))).toEqual(['2026-12-02', '2026-12-04']);
  });

  it('UNTIL is inclusive for a timed event late in the day', () =>
    expect(dates(occurrences(timed({ starts_at: '2026-11-30T23:00', rrule: 'FREQ=DAILY;INTERVAL=1;UNTIL=20261202' }), [], '2026-11-01', '2026-12-31')))
      .toEqual(['2026-11-30', '2026-12-01', '2026-12-02']));

  it('only occurrences whose original date is in [from, to], from and to inclusive', () =>
    expect(dates(occurrences(timed({ starts_at: '2026-11-01T23:59', rrule: 'FREQ=DAILY;INTERVAL=1' }), [], '2026-11-10', '2026-11-12')))
      .toEqual(['2026-11-10', '2026-11-11', '2026-11-12']));

  it('nothing before the start date', () =>
    expect(dates(occurrences(ev({ starts_at: '2026-11-30', rrule: 'FREQ=DAILY;INTERVAL=1' }), [], '2026-11-25', '2026-12-01'))).toEqual(['2026-11-30', '2026-12-01']));

  it('an empty or inverted range gives nothing; bad range strings never throw', () => {
    const e = ev({ rrule: 'FREQ=DAILY;INTERVAL=1' });
    expect(occurrences(e, [], '2026-12-05', '2026-12-01')).toEqual([]);
    expect(occurrences(e, [], 'garbage', '2026-12-01')).toEqual([]);
  });
});

describe('occurrences: fields of each occurrence', () => {
  it('repeating occurrences take title and note from the event, ignore the event done, and are not overridden', () => {
    const os = occurrences(ev({ title: 'T', note: 'N', done: true, rrule: 'FREQ=DAILY;INTERVAL=1' }), [], '2026-11-30', '2026-11-30');
    expect(os).toHaveLength(1);
    expect(os[0]).toMatchObject({ occurrenceDate: '2026-11-30', starts_at: '2026-11-30', ends_at: null, title: 'T', note: 'N', done: false, cancelled: false, overridden: false });
    expect(os[0].event.id).toBe(E);
  });

  it('all-day occurrences keep the event length in days', () =>
    expect(occurrences(ev({ starts_at: '2026-11-30', ends_at: '2026-12-02', rrule: 'FREQ=WEEKLY;INTERVAL=1' }), [], '2026-12-01', '2026-12-31').map((o) => [o.starts_at, o.ends_at]))
      .toEqual([['2026-12-07', '2026-12-09'], ['2026-12-14', '2026-12-16'], ['2026-12-21', '2026-12-23'], ['2026-12-28', '2026-12-30']]));

  it('an event with no end has occurrences with no end', () =>
    expect(occurrences(timed({ starts_at: '2026-11-30T09:00', rrule: 'FREQ=DAILY;INTERVAL=1' }), [], '2026-11-30', '2026-12-01').map((o) => o.ends_at)).toEqual([null, null]));
});

describe('occurrences: overrides', () => {
  it('an override changes only this occurrence; cancelled stays in the list flagged', () => {
    const e = ev({ id: E, starts_at: '2026-11-30T09:00', tz: 'Asia/Shanghai', all_day: false, rrule: 'FREQ=DAILY;INTERVAL=1', title: '晨会' });
    const os = occurrences(e, [ov({ event_id: E, occurrence_date: '2026-12-01', starts_at: '2026-12-01T10:30', title: '晨会（改到10:30）' }), ov({ event_id: E, occurrence_date: '2026-12-02', cancelled: true })], '2026-11-30', '2026-12-02');
    expect(os.map((o) => [o.occurrenceDate, o.starts_at, o.title, o.cancelled])).toEqual([
      ['2026-11-30', '2026-11-30T09:00', '晨会', false], ['2026-12-01', '2026-12-01T10:30', '晨会（改到10:30）', false], ['2026-12-02', '2026-12-02T09:00', '晨会', true]]);
    expect(os.map((o) => o.overridden)).toEqual([false, true, true]);
  });

  it('done, note and ends_at come from the override', () => {
    const e = timed({ starts_at: '2026-11-30T09:00', ends_at: '2026-11-30T10:00', note: 'base', rrule: 'FREQ=DAILY;INTERVAL=1' });
    const [o] = occurrences(e, [ov({ occurrence_date: '2026-12-01', done: true, note: 'only today', ends_at: '2026-12-01T12:00' })], '2026-12-01', '2026-12-01');
    expect(o).toMatchObject({ starts_at: '2026-12-01T09:00', ends_at: '2026-12-01T12:00', note: 'only today', done: true, overridden: true });
  });

  it('an occurrence keeps the event length when only starts_at is overridden', () => {
    const e = timed({ starts_at: '2026-11-30T09:00', ends_at: '2026-11-30T10:00', rrule: 'FREQ=DAILY;INTERVAL=1' });
    const [o] = occurrences(e, [ov({ occurrence_date: '2026-12-01', starts_at: '2026-12-01T11:00' })], '2026-12-01', '2026-12-01');
    expect([o.starts_at, o.ends_at]).toEqual(['2026-12-01T11:00', '2026-12-01T12:00']);
  });

  it('an all-day occurrence moved to another day keeps its length in days', () => {
    const e = ev({ starts_at: '2026-11-30', ends_at: '2026-12-01', rrule: 'FREQ=WEEKLY;INTERVAL=1' });
    const [o] = occurrences(e, [ov({ occurrence_date: '2026-12-07', starts_at: '2026-12-10' })], '2026-12-07', '2026-12-07');
    expect([o.occurrenceDate, o.starts_at, o.ends_at]).toEqual(['2026-12-07', '2026-12-10', '2026-12-11']);
  });

  it('an override whose date no longer matches any occurrence is ignored', () => {
    // The rule was changed from DAILY to weekly on Monday; the override for Tuesday 12-01 is orphaned.
    const e = ev({ starts_at: '2026-11-30', rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO' });
    const os = occurrences(e, [ov({ occurrence_date: '2026-12-01', title: 'orphan' })], '2026-11-30', '2026-12-13');
    expect(dates(os)).toEqual(['2026-11-30', '2026-12-07']);
    expect(os.some((o) => o.title === 'orphan' || o.overridden)).toBe(false);
  });

  it('ignores overrides of other events, deleted ones and purged ones', () => {
    const e = ev({ starts_at: '2026-11-30', rrule: 'FREQ=DAILY;INTERVAL=1' });
    const os = occurrences(e, [
      ov({ event_id: 'other', occurrence_date: '2026-11-30', title: 'other' }),
      ov({ occurrence_date: '2026-12-01', title: 'deleted', deleted_at: '2026-11-29T00:00:00Z' }),
      ov({ occurrence_date: '2026-12-02', title: 'purged', purged_at: '2026-11-29T00:00:00Z' }),
    ], '2026-11-30', '2026-12-02');
    expect(os.map((o) => [o.title, o.overridden])).toEqual([['event', false], ['event', false], ['event', false]]);
  });
});

describe('occurrences: non-repeating and broken rules', () => {
  it('a non-repeating event returns itself once when its date is in range', () => {
    const e = timed({ starts_at: '2026-12-01T09:00', ends_at: '2026-12-01T10:00', title: 'once', done: true });
    expect(occurrences(e, [], '2026-11-30', '2026-12-06')).toEqual([{
      event: e, occurrenceDate: '2026-12-01', starts_at: '2026-12-01T09:00', ends_at: '2026-12-01T10:00',
      title: 'once', note: '', done: true, cancelled: false, overridden: false,
    }]);
    expect(occurrences(e, [], '2026-12-02', '2026-12-06')).toEqual([]);
    expect(occurrences(e, [], '2026-11-01', '2026-11-30')).toEqual([]);
  });

  it('a garbage rrule is treated as non-repeating, never throws', () => {
    for (const rrule of ['nonsense', 'FREQ=DAILY', 'FREQ=WEEKLY;INTERVAL=1;BYDAY=WE,MO', '']) {
      const e = ev({ starts_at: '2026-12-01', rrule });
      expect(dates(occurrences(e, [], '2026-11-30', '2026-12-06'))).toEqual(['2026-12-01']);
    }
  });

  it('a shape-valid rule with a semantic problem is treated as non-repeating', () =>
    expect(dates(occurrences(ev({ starts_at: '2026-12-01', rrule: 'FREQ=DAILY;INTERVAL=1;UNTIL=20261101' }), [], '2026-11-30', '2026-12-06'))).toEqual(['2026-12-01']));

  it('a malformed starts_at never throws', () => {
    expect(() => occurrences(ev({ starts_at: 'bad', rrule: 'FREQ=DAILY;INTERVAL=1' }), [], '2026-11-30', '2026-12-06')).not.toThrow();
    expect(() => occurrences(ev({ starts_at: 'bad' }), [], '2026-11-30', '2026-12-06')).not.toThrow();
  });
});

describe('occurrences: performance', () => {
  it('an open-ended rule over a 6-week window stays fast', () => {
    const e = timed({ starts_at: '2026-01-01T09:00', ends_at: '2026-01-01T09:30', rrule: 'FREQ=DAILY;INTERVAL=1' });
    occurrences(e, [], '2026-11-01', '2026-11-02'); // warm up the module
    const t0 = performance.now();
    const os = occurrences(e, [], '2026-11-30', '2027-01-10');
    const ms = performance.now() - t0;
    expect(os).toHaveLength(42);
    expect(ms).toBeLessThan(50);
  });

  it('the largest COUNT ends on its 999th day', () => {
    // 1990-01-01 + 998 days = 1992-09-25 (1992 is a leap year).
    const e = ev({ starts_at: '1990-01-01', rrule: 'FREQ=DAILY;INTERVAL=1;COUNT=999' });
    expect(dates(occurrences(e, [], '1992-09-23', '1992-09-30'))).toEqual(['1992-09-23', '1992-09-24', '1992-09-25']);
  });

  it('a far-past open-ended start still expands only the window, quickly', () => {
    const e = ev({ starts_at: '1900-01-01', rrule: 'FREQ=DAILY;INTERVAL=1' });
    const t0 = performance.now();
    expect(occurrences(e, [], '2026-11-30', '2027-01-10')).toHaveLength(42);
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe('occurrences: an old open-ended rule gives the same dates as walking it from the start (Task 5 speed-up)', () => {
  // A COUNT rule is always walked from its start, so a large COUNT is the reference for the open-ended one.
  const same = (rrule: string, starts_at: string, from: string, to: string) => {
    const open = occurrences(timed({ starts_at, rrule }), [], from, to);
    const walked = occurrences(timed({ starts_at, rrule: `${rrule};COUNT=999` }), [], from, to);
    expect(open.length).toBeGreaterThan(0);
    expect(open.map((o) => o.starts_at)).toEqual(walked.map((o) => o.starts_at));
  };
  it('daily every 3 days', () => same('FREQ=DAILY;INTERVAL=3', '2000-01-01T07:45', '2007-01-01', '2007-02-11'));
  it('every 2 weeks on Monday and Thursday', () => same('FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH', '2000-01-05T21:00', '2015-06-01', '2015-07-31'));
  it('every 5 weeks without BYDAY', () => same('FREQ=WEEKLY;INTERVAL=5', '2001-02-03T00:00', '2020-01-01', '2020-12-31'));
  it('an UNTIL still ends it', () =>
    expect(dates(occurrences(timed({ starts_at: '2000-01-01T08:00', rrule: 'FREQ=DAILY;INTERVAL=1;UNTIL=20261202' }), [], '2026-11-30', '2026-12-05')))
      .toEqual(['2026-11-30', '2026-12-01', '2026-12-02']));
});
