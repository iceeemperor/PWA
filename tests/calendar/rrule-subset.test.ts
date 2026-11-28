import { describe, expect, it } from 'vitest';
import {
  formatRecurrence,
  parseRecurrence,
  recurrenceProblem,
  RRULE_SHAPE,
  type Recurrence,
} from '../../src/calendar/rrule-subset';

const R = (p: Partial<Recurrence> = {}): Recurrence => ({
  freq: 'DAILY', interval: 1, byDay: null, byMonthDay: null, until: null, count: null, ...p,
});

const ROUND_TRIPS: [string, Recurrence][] = [
  ['FREQ=DAILY;INTERVAL=1', { freq: 'DAILY', interval: 1, byDay: null, byMonthDay: null, until: null, count: null }],
  ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE', { freq: 'WEEKLY', interval: 2, byDay: ['MO', 'WE'], byMonthDay: null, until: null, count: null }],
  ['FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31;COUNT=12', { freq: 'MONTHLY', interval: 1, byDay: null, byMonthDay: 31, until: null, count: 12 }],
  ['FREQ=YEARLY;INTERVAL=1;UNTIL=20301231', { freq: 'YEARLY', interval: 1, byDay: null, byMonthDay: null, until: '2030-12-31', count: null }],
];

const REJECTED = [
  '', 'FREQ=HOURLY', 'FREQ=DAILY;UNTIL=20301231;COUNT=3', 'FREQ=DAILY;BYDAY=MO', 'FREQ=WEEKLY;BYMONTHDAY=3', 'FREQ=MONTHLY;BYDAY=2TU',
  'FREQ=DAILY;INTERVAL=0', 'FREQ=DAILY;INTERVAL=100', 'FREQ=DAILY;COUNT=1000', 'RRULE:FREQ=DAILY', 'FREQ=DAILY;FOO=1', 'FREQ=DAILY;UNTIL=2030-12-31',
  // Canonical form only: INTERVAL required, fixed order, no leading zeros, unique ordered weekdays, one rule only.
  'FREQ=DAILY',
  'INTERVAL=1;FREQ=DAILY',
  'FREQ=DAILY;INTERVAL=01',
  'FREQ=DAILY;INTERVAL=1;COUNT=0',
  'FREQ=DAILY;INTERVAL=1;COUNT=3;UNTIL=20301231',
  'FREQ=DAILY;INTERVAL=1;UNTIL=20301231;COUNT=3',
  'FREQ=DAILY;INTERVAL=1;BYDAY=MO',
  'FREQ=DAILY;INTERVAL=1;BYMONTHDAY=3',
  'FREQ=WEEKLY;INTERVAL=1;BYDAY=WE,MO',
  'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,MO',
  'FREQ=WEEKLY;INTERVAL=1;BYDAY=',
  'FREQ=WEEKLY;INTERVAL=1;BYDAY=2TU',
  'FREQ=WEEKLY;INTERVAL=1;BYMONTHDAY=3',
  'FREQ=MONTHLY;INTERVAL=1;BYDAY=TU',
  'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=0',
  'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=32',
  'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=03',
  'FREQ=YEARLY;INTERVAL=1;BYMONTHDAY=3',
  'FREQ=daily;INTERVAL=1',
  'FREQ=DAILY;INTERVAL=1;',
  ' FREQ=DAILY;INTERVAL=1',
  'FREQ=DAILY;INTERVAL=1\n',
  'FREQ=DAILY;INTERVAL=1;UNTIL=2030123',
  'FREQ=DAILY;INTERVAL=1;UNTIL=20301231T000000Z',
  'FREQ=DAILY;INTERVAL=1;UNTIL=20300231', // shape-valid but not a real date (parse only; the SQL shape can't tell)
  'FREQ=DAILY;INTERVAL=1;COUNT=1000',
];

describe('parseRecurrence / formatRecurrence', () => {
  it.each(ROUND_TRIPS)('parses %s and formats it back', (s, r) => {
    expect(parseRecurrence(s)).toEqual(r);
    expect(formatRecurrence(r)).toBe(s);
  });

  it.each(REJECTED)('rejects %j', (s) => expect(parseRecurrence(s)).toBeNull());

  it('never throws, whatever it is given', () => {
    for (const s of [null, undefined, 42, {}, 'FREQ=WEEKLY;INTERVAL=1;BYDAY=' + 'MO,'.repeat(1000)] as unknown as string[]) {
      expect(() => parseRecurrence(s)).not.toThrow();
      expect(parseRecurrence(s)).toBeNull();
    }
  });

  it('accepts the bounds and every ordered weekday subset', () => {
    expect(parseRecurrence('FREQ=DAILY;INTERVAL=99;COUNT=999')).toEqual(R({ interval: 99, count: 999 }));
    expect(parseRecurrence('FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=1')?.byMonthDay).toBe(1);
    expect(parseRecurrence('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,TU,WE,TH,FR,SA,SU')?.byDay).toEqual(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU']);
    expect(parseRecurrence('FREQ=WEEKLY;INTERVAL=1;BYDAY=SU')?.byDay).toEqual(['SU']);
    expect(parseRecurrence('FREQ=WEEKLY;INTERVAL=1;BYDAY=TU,SA;UNTIL=20280229')).toEqual(
      R({ freq: 'WEEKLY', byDay: ['TU', 'SA'], until: '2028-02-29' }),
    );
  });

  it('formats in canonical order and writes INTERVAL=1', () => {
    expect(formatRecurrence(R({ freq: 'WEEKLY', byDay: ['FR'], count: 5 }))).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=FR;COUNT=5');
    expect(formatRecurrence(R({ freq: 'MONTHLY', interval: 3, byMonthDay: 15, until: '2027-06-30' }))).toBe(
      'FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=15;UNTIL=20270630',
    );
  });
});

describe('RRULE_SHAPE', () => {
  it('is portable to a Postgres POSIX regex: anchored, no lookarounds, no \\d, no non-capturing groups', () => {
    const src = RRULE_SHAPE.source;
    expect(src.startsWith('^')).toBe(true);
    expect(src.endsWith('$')).toBe(true);
    expect(src).not.toMatch(/\\d|\(\?/);
    expect(RRULE_SHAPE.flags).toBe('');
  });

  it('matches every string formatRecurrence produces', () => {
    const days = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const;
    const samples: Recurrence[] = [...ROUND_TRIPS.map(([, r]) => r)];
    for (const interval of [1, 9, 10, 99])
      for (const end of [{}, { until: '2030-01-05' }, { count: 1 }, { count: 999 }]) {
        samples.push(R({ interval, ...end }), R({ freq: 'YEARLY', interval, ...end }), R({ freq: 'WEEKLY', interval, ...end }));
        for (const byMonthDay of [1, 9, 10, 19, 20, 29, 30, 31]) samples.push(R({ freq: 'MONTHLY', interval, byMonthDay, ...end }));
        samples.push(R({ freq: 'MONTHLY', interval, ...end }));
      }
    for (let mask = 1; mask < 128; mask++)
      samples.push(R({ freq: 'WEEKLY', byDay: days.filter((_, i) => mask & (1 << i)) }));
    for (const r of samples) {
      expect(recurrenceProblem(r, '2026-01-01')).toBeNull();
      const s = formatRecurrence(r);
      expect(s).toMatch(RRULE_SHAPE);
      expect(parseRecurrence(s)).toEqual(r);
    }
  });

  it.each(REJECTED.filter((s) => !s.endsWith('20300231')))('does not match the rejected %j', (s) => {
    expect(RRULE_SHAPE.test(s)).toBe(false);
  });
});

describe('recurrenceProblem', () => {
  it('an UNTIL before the start date is a problem', () =>
    expect(recurrenceProblem(parseRecurrence('FREQ=DAILY;INTERVAL=1;UNTIL=20261101')!, '2026-11-30')).toMatch(/until/));

  it('UNTIL on the start date is fine', () =>
    expect(recurrenceProblem(R({ until: '2026-11-30' }), '2026-11-30')).toBeNull());

  it.each<[string, Partial<Recurrence>]>([
    ['byDay', { freq: 'DAILY', byDay: ['MO'] }],
    ['byDay', { freq: 'MONTHLY', byDay: ['MO'] }],
    ['byDay', { freq: 'WEEKLY', byDay: [] }],
    ['byDay', { freq: 'WEEKLY', byDay: ['WE', 'MO'] }],
    ['byDay', { freq: 'WEEKLY', byDay: ['MO', 'MO'] }],
    ['byDay', { freq: 'WEEKLY', byDay: ['XX' as never] }],
    ['byMonthDay', { freq: 'WEEKLY', byMonthDay: 3 }],
    ['byMonthDay', { freq: 'MONTHLY', byMonthDay: 0 }],
    ['byMonthDay', { freq: 'MONTHLY', byMonthDay: 32 }],
    ['byMonthDay', { freq: 'MONTHLY', byMonthDay: 1.5 }],
    ['interval', { interval: 0 }],
    ['interval', { interval: 100 }],
    ['interval', { interval: 2.5 }],
    ['count', { count: 0 }],
    ['count', { count: 1000 }],
    ['until', { until: '2030-12-31', count: 3 }],
    ['until', { until: '2030-02-30' }],
    ['until', { until: '20301231' }],
    ['freq', { freq: 'HOURLY' as never }],
  ])('flags %s in %j', (field, p) => {
    expect(recurrenceProblem(R(p), '2026-11-30')).toMatch(new RegExp(field, 'i'));
  });

  it('a valid rule has no problem', () => {
    for (const [, r] of ROUND_TRIPS) expect(recurrenceProblem(r, '2026-11-30')).toBeNull();
  });
});
