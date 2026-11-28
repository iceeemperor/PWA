import { describe, expect, it, vi } from 'vitest';
import { eventsByDay, eventsOnDay, monthGrid } from '../../src/calendar/month';
import { addDays } from '../../src/domain/time';
import type { EventRecord, OverrideRecord } from '../../src/domain/types';

vi.mock('../../src/domain/time', async (orig) => {
  const actual = await orig<typeof import('../../src/domain/time')>();
  return { ...actual, zonedToInstant: vi.fn(actual.zonedToInstant) };
});
const { zonedToInstant } = await import('../../src/domain/time');

const TZ = 'Asia/Shanghai';
let seq = 0;
const event = (p: Partial<EventRecord> = {}): EventRecord => ({
  id: `e${String(++seq).padStart(4, '0')}`, user_id: 'u', created_at: '2026-11-10T00:00:00Z', updated_at: '2026-11-10T00:00:00Z', rev: 1,
  deleted_at: null, purged_at: null, title: 'event', all_day: true, starts_at: '2026-11-23', ends_at: null, tz: null, note: '',
  important: false, done: false, rrule: null, ...p,
});
const timed = (p: Partial<EventRecord>) => event({ all_day: false, starts_at: '2026-11-23T09:00', tz: TZ, ...p });

describe('monthGrid', () => {
  it('November 2026 starts on Monday 10-26 and has 6 rows of 7', () => {
    const g = monthGrid(2026, 11);
    expect(g).toHaveLength(6);
    expect(g.every((r) => r.length === 7)).toBe(true);
    expect(g[0][0]).toBe('2026-10-26');
    expect(g[0][6]).toBe('2026-11-01');
    expect(g[5][6]).toBe('2026-12-06');
  });
  it('a month starting on Monday has no lead-in; one starting on Sunday has six days', () => {
    expect(monthGrid(2026, 6)[0][0]).toBe('2026-06-01'); // 2026-06-01 is a Monday
    expect(monthGrid(2026, 2)[0][0]).toBe('2026-01-26'); // 2026-02-01 is a Sunday
  });
  it('handles December and January across the year', () => {
    expect(monthGrid(2026, 12).flat()).toContain('2026-12-31');
    expect(monthGrid(2027, 1)[0][0]).toBe('2026-12-28');
  });
});

describe('eventsOnDay', () => {
  it('a multi-day all-day event shows on every day it covers', () => {
    const e = event({ starts_at: '2026-11-23', ends_at: '2026-11-25' });
    expect(['2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'].map((d) => eventsOnDay([e], [], d, TZ).length)).toEqual([0, 1, 1, 1, 0]);
  });
  it('an all-day event without an end is on its own day only', () => {
    const e = event({ starts_at: '2026-11-23' });
    expect(['2026-11-22', '2026-11-23', '2026-11-24'].map((d) => eventsOnDay([e], [], d, TZ).length)).toEqual([0, 1, 0]);
  });
  it('a timed event shows on its start day in the device zone only', () => {
    const e = timed({ starts_at: '2026-11-24T23:30', ends_at: '2026-11-25T01:00', tz: 'Asia/Shanghai' });
    // 23:30 Shanghai is 00:30 on 11-25 in Tokyo.
    expect(['2026-11-24', '2026-11-25'].map((d) => eventsOnDay([e], [], d, 'Asia/Tokyo').length)).toEqual([0, 1]);
    expect(['2026-11-24', '2026-11-25'].map((d) => eventsOnDay([e], [], d, 'Asia/Shanghai').length)).toEqual([1, 0]);
  });
  it('ignores trashed and purged events', () => {
    const list = [event({ deleted_at: '2026-11-22T00:00:00Z' }), event({ purged_at: '2026-11-22T00:00:00Z' }), event({ title: 'kept' })];
    expect(eventsOnDay(list, [], '2026-11-23', TZ).map((x) => x.occurrence.title)).toEqual(['kept']);
  });
  it('orders all-day first, then by device-zone start time, then by id', () => {
    const a = timed({ id: 'b', title: 'late', starts_at: '2026-11-23T15:00' });
    const b = timed({ id: 'z', title: 'early-z', starts_at: '2026-11-23T08:00' });
    const c = timed({ id: 'a', title: 'early-a', starts_at: '2026-11-23T08:00' });
    const d = event({ id: 'q', title: 'allday' });
    expect(eventsOnDay([a, b, c, d], [], '2026-11-23', TZ).map((x) => x.occurrence.title)).toEqual(['allday', 'early-a', 'early-z', 'late']);
  });
  it('orders by the device-zone time, not the event-zone time', () => {
    const ny = timed({ id: 'n', title: 'ny', starts_at: '2026-11-23T01:00', tz: 'America/New_York' }); // 14:00 Shanghai
    const sh = timed({ id: 's', title: 'sh', starts_at: '2026-11-23T10:00', tz: TZ });
    expect(eventsOnDay([ny, sh], [], '2026-11-23', TZ).map((x) => x.occurrence.title)).toEqual(['sh', 'ny']);
  });
  it('an event zone this device does not know falls back to the stored date and time', () => {
    const e = timed({ starts_at: '2026-11-23T09:15', tz: 'Mars/Base' });
    expect(eventsOnDay([e], [], '2026-11-23', TZ)).toHaveLength(1);
  });
  it('an invalid device zone falls back to UTC and never throws', () => {
    const e = timed({ starts_at: '2026-11-23T23:30', tz: 'Asia/Shanghai' }); // 15:30 UTC the same day
    expect(eventsOnDay([e], [], '2026-11-23', 'Not/AZone')).toHaveLength(1);
    const f = timed({ starts_at: '2026-11-23T03:00', tz: 'Asia/Shanghai' }); // 19:00 UTC on 11-22
    expect(eventsOnDay([f], [], '2026-11-22', 'Not/AZone')).toHaveLength(1);
  });
});

describe('eventsByDay', () => {
  const fixture = () => [
    event({ id: 'a1', starts_at: '2026-11-28', ends_at: '2026-12-03' }),
    event({ id: 'a2', starts_at: '2026-11-10' }),
    timed({ id: 't1', starts_at: '2026-11-10T09:00' }),
    timed({ id: 't2', starts_at: '2026-11-10T09:00', tz: 'America/New_York' }),
    timed({ id: 't3', starts_at: '2026-11-30T23:30', tz: 'Asia/Tokyo' }),
    timed({ id: 't4', starts_at: '2026-11-15T07:00', tz: 'Mars/Base' }),
    event({ id: 'x1', starts_at: '2026-11-10', deleted_at: '2026-11-11T00:00:00Z' }),
  ];
  it('matches eventsOnDay for every day of a month', () => {
    const events = fixture();
    const days = monthGrid(2026, 11).flat();
    const map = eventsByDay(events, [], days, TZ);
    for (const d of days) expect(map.get(d)!.map((x) => x.occurrence.event.id)).toEqual(eventsOnDay(events, [], d, TZ).map((x) => x.occurrence.event.id));
    expect(map.get('2026-11-10')!.map((x) => x.occurrence.event.id)).toEqual(['a2', 't1', 't2']);
  });
  it('an all-day range across a month boundary shows on both sides, within the given days', () => {
    const e = event({ starts_at: '2026-11-29', ends_at: '2026-12-02' });
    const map = eventsByDay([e], [], ['2026-11-28', '2026-11-30', '2026-12-01', '2026-12-03'], TZ);
    expect([...map].map(([d, l]) => [d, l.length])).toEqual([['2026-11-28', 0], ['2026-11-30', 1], ['2026-12-01', 1], ['2026-12-03', 0]]);
  });
  it('works out each timed occurrence\x27s zone once per build', () => {
    const events = fixture();
    vi.mocked(zonedToInstant).mockClear();
    eventsByDay(events, [], monthGrid(2026, 11).flat(), TZ);
    const timedCount = events.filter((e) => !e.all_day && !e.deleted_at).length;
    expect(vi.mocked(zonedToInstant).mock.calls.length).toBeLessThanOrEqual(timedCount);
  });
});

describe('eventsByDay: recurring events', () => {
  const ov = (e: EventRecord, date: string, p: Partial<OverrideRecord> = {}): OverrideRecord => ({
    id: `o${String(++seq).padStart(4, '0')}`, user_id: 'u', created_at: '2026-11-10T00:00:00Z', updated_at: '2026-11-10T00:00:00Z', rev: 1,
    deleted_at: null, purged_at: null, event_id: e.id, occurrence_date: date, done: false, cancelled: false, title: null, starts_at: null,
    ends_at: null, note: null, ...p,
  });
  const span = (from: string, to: string): string[] => {
    const out: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
    return out;
  };

  it('a daily all-day event shows on every visible day, each entry its own occurrence', () => {
    const e = event({ starts_at: '2026-11-01', rrule: 'FREQ=DAILY;INTERVAL=1' });
    const days = monthGrid(2026, 12).flat();
    const map = eventsByDay([e], [], days, TZ);
    for (const d of days) expect(map.get(d)!.map((x) => [x.occurrence.occurrenceDate, x.time])).toEqual([[d, null]]);
  });
  it('a weekly 09:00 New York event moves by an hour on a Shanghai device after the DST change', () => {
    const e = timed({ starts_at: '2027-03-01T09:00', ends_at: '2027-03-01T10:00', tz: 'America/New_York', rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO' });
    const map = eventsByDay([e], [], span('2027-03-08', '2027-03-22'), TZ);
    const shown = [...map].filter(([, l]) => l.length > 0).map(([d, l]) => [d, l[0].time]);
    expect(shown).toEqual([['2027-03-08', '22:00'], ['2027-03-15', '21:00'], ['2027-03-22', '21:00']]);
  });
  it('the month grid shows a moved occurrence on its new day and time', () => {
    const e = timed({ starts_at: '2026-11-02T09:00', tz: TZ, rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO' });
    const map = eventsByDay([e], [ov(e, '2026-11-16', { starts_at: '2026-11-18T15:30' })], monthGrid(2026, 11).flat(), TZ);
    expect(map.get('2026-11-16')).toEqual([]);
    expect(map.get('2026-11-18')!.map((x) => [x.occurrence.occurrenceDate, x.time])).toEqual([['2026-11-16', '15:30']]);
  });
  it('an occurrence moved into the visible range from outside it still shows', () => {
    const e = timed({ starts_at: '2026-01-05T09:00', tz: TZ, rrule: 'FREQ=MONTHLY;INTERVAL=1' }); // the 5th of every month
    const map = eventsByDay([e], [ov(e, '2027-02-05', { starts_at: '2026-11-20T08:00' })], monthGrid(2026, 11).flat(), TZ);
    expect(map.get('2026-11-20')!.map((x) => x.occurrence.occurrenceDate)).toEqual(['2027-02-05']);
  });
  it('a cancelled occurrence is not shown', () => {
    const e = event({ starts_at: '2026-11-01', rrule: 'FREQ=DAILY;INTERVAL=1' });
    const map = eventsByDay([e], [ov(e, '2026-11-10', { cancelled: true })], monthGrid(2026, 11).flat(), TZ);
    expect(map.get('2026-11-10')).toEqual([]);
    expect(map.get('2026-11-11')).toHaveLength(1);
  });
  it('a multi-day all-day occurrence covers each day of its own range, also one that starts before the grid', () => {
    const e = event({ starts_at: '2026-10-03', ends_at: '2026-10-05', rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=SA' }); // Sat to Mon
    const map = eventsByDay([e], [], monthGrid(2026, 11).flat(), TZ); // the grid starts on Monday 10-26
    expect(map.get('2026-10-26')!.map((x) => x.occurrence.occurrenceDate)).toEqual(['2026-10-24']);
    expect(['2026-11-07', '2026-11-08', '2026-11-09', '2026-11-10'].map((d) => map.get(d)!.length)).toEqual([1, 1, 1, 0]);
  });
  it('a done override marks that occurrence done only', () => {
    const e = event({ important: true, starts_at: '2026-11-01', rrule: 'FREQ=DAILY;INTERVAL=1' });
    const map = eventsByDay([e], [ov(e, '2026-11-10', { done: true })], monthGrid(2026, 11).flat(), TZ);
    expect(map.get('2026-11-10')![0].occurrence.done).toBe(true);
    expect(map.get('2026-11-11')![0].occurrence.done).toBe(false);
  });
  it('a trashed parent hides its occurrences and overrides everywhere', () => {
    const e = event({ starts_at: '2026-11-01', rrule: 'FREQ=DAILY;INTERVAL=1', deleted_at: '2026-11-29T00:00:00Z' });
    const map = eventsByDay([e], [ov(e, '2026-11-10', { starts_at: '2026-11-11' })], monthGrid(2026, 11).flat(), TZ);
    expect([...map.values()].every((l) => l.length === 0)).toBe(true);
  });
  it('sorts all-day first, then time, then id, then occurrence date', () => {
    const daily = timed({ id: 'b', starts_at: '2026-11-01T09:00', rrule: 'FREQ=DAILY;INTERVAL=1' });
    const moved = ov(daily, '2026-11-11', { starts_at: '2026-11-10T09:00' }); // two occurrences of b at 09:00 on 11-10
    const other = timed({ id: 'a', starts_at: '2026-11-10T09:00' });
    const allDay = event({ id: 'z', starts_at: '2026-11-10' });
    const list = eventsByDay([daily, other, allDay], [moved], monthGrid(2026, 11).flat(), TZ).get('2026-11-10')!;
    expect(list.map((x) => [x.occurrence.event.id, x.occurrence.occurrenceDate])).toEqual([['z', '2026-11-10'], ['a', '2026-11-10'], ['b', '2026-11-10'], ['b', '2026-11-11']]);
  });
  it('a garbage rrule shows the event once and nothing throws', () => {
    const e = event({ starts_at: '2026-11-10', rrule: 'FREQ=DAILY;INTERVAL=banana' });
    let map!: Map<string, unknown[]>;
    expect(() => {
      map = eventsByDay([e], [], monthGrid(2026, 11).flat(), TZ);
    }).not.toThrow();
    expect([...map].filter(([, l]) => l.length > 0).map(([d]) => d)).toEqual(['2026-11-10']);
  });
  it('expands 30 repeating events (half daily since 2000) for a 42-day grid fast (best of 3 after a warm-up, under 250 ms)', () => {
    const events = Array.from({ length: 30 }, (_, k) =>
      k % 2 === 0
        ? timed({ starts_at: '2000-01-01T08:00', tz: 'America/New_York', rrule: 'FREQ=DAILY;INTERVAL=1' })
        : event({ starts_at: '2025-03-15', rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR' }),
    );
    const days = monthGrid(2026, 11).flat();
    // A warm-up run (JIT, rrule's caches), then the best of 3, so one GC pause or a busy machine can't fail it. The
    // bound is loose (about 30 ms is typical) but still well under the ~500 ms of expanding from 2000 unoptimised.
    const map = eventsByDay(events, [], days, TZ);
    let ms = Infinity;
    for (let k = 0; k < 3; k++) {
      const t0 = performance.now();
      eventsByDay(events, [], days, TZ);
      ms = Math.min(ms, performance.now() - t0);
    }
    expect(map.get('2026-11-10')!.length).toBeGreaterThanOrEqual(15);
    expect(ms).toBeLessThan(250);
  });
});
