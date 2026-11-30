import { useMemo } from 'react';
import type { Services } from '../app/services';
import { isRepeating, type Occurrence } from '../calendar/expand';
import { eventsByDay, eventsOnDay, journalDays, monthGrid, type DayEntry } from '../calendar/month';
import { deviceTimeZone, isTimeZone, localDateOf } from '../domain/time';
import type { EventRecord } from '../domain/types';
import { journalLine } from '../journal/journal-read';
import { useLiveRecords } from './useLiveRecords';
import { zoneLabel } from './zone-label';

export interface CalendarPageProps {
  services: Services;
  /** The selected day (`YYYY-MM-DD`); the month shown follows it. */
  day: string;
  onDayChange: (d: string) => void;
  /** 新建事项 for the selected day (the editor itself is wired by the shell). */
  onNewEvent: (date: string) => void;
  onOpenEvent: (e: EventRecord) => void;
  /** Opens one occurrence of a repeating event. Without it, an occurrence opens its event via onOpenEvent. */
  onOpenOccurrence?: (o: Occurrence) => void;
  /** Opens that day in 日记 (the shell switches tab). */
  onOpenJournal: (date: string) => void;
}

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];
const MAX_DOTS = 3;

function deviceZone(): string {
  const tz = deviceTimeZone();
  return isTimeZone(tz) ? tz : 'UTC';
}

const monthDay = (date: string): string => `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;

/** The same day number in the month `delta` months away, clamped to that month's length. */
function shiftMonth(day: string, delta: number): string {
  const total = Number(day.slice(0, 4)) * 12 + (Number(day.slice(5, 7)) - 1) + delta;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const prefix = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-`;
  const probe = new Date(0);
  probe.setUTCFullYear(year, month, 0); // day 0 of the next month: the last day of this one
  const d = Math.min(Number(day.slice(8, 10)), probe.getUTCDate());
  return `${prefix}${String(d).padStart(2, '0')}`;
}

const isDoneImportant = (o: Occurrence): boolean => o.event.important && o.done;
const entryKey = (x: DayEntry): string => `${x.occurrence.event.id}/${x.occurrence.occurrenceDate}`;

/** The calendar: a Monday-first month grid on top, the events of the selected day below. */
export function CalendarPage({ services, day, onDayChange, onNewEvent, onOpenEvent, onOpenOccurrence, onOpenJournal }: CalendarPageProps) {
  const events = useLiveRecords(services.repo, services.engine, 'events');
  const overrides = useLiveRecords(services.repo, services.engine, 'event_overrides');
  const journal = useLiveRecords(services.repo, services.engine, 'journal');
  const withJournal = useMemo(() => journalDays(journal), [journal]);
  // Only the selected day's first line is read; the other bodies are never looked at. null: the day has no entry (an
  // entry can have an empty first line, when its body is blank).
  const dayLine = useMemo((): string | null => {
    const entry = journal.find((j) => j.date === day && j.deleted_at === null && j.purged_at === null);
    return entry === undefined ? null : journalLine(entry.body);
  }, [journal, day]);
  const tz = deviceZone();
  const today = localDateOf(new Date(), tz);
  const year = Number(day.slice(0, 4));
  const month = Number(day.slice(5, 7));
  const weeks = useMemo(() => monthGrid(year, month), [year, month]);
  // Expanding repeating events is the costly part: it runs only when the data, the grid or the zone changes.
  const byDay = useMemo(() => eventsByDay(events, overrides, weeks.flat(), tz), [weeks, events, overrides, tz]);
  const selected = useMemo(() => byDay.get(day) ?? eventsOnDay(events, overrides, day, tz), [byDay, day, events, overrides, tz]);
  const open = (o: Occurrence): void => {
    if (onOpenOccurrence && isRepeating(o.event)) onOpenOccurrence(o);
    else onOpenEvent(o.event);
  };

  return (
    <section className="page calendar-page">
      <div className="month-bar">
        <button type="button" className="month-nav" onClick={() => onDayChange(shiftMonth(day, -1))}>
          上个月
        </button>
        <h2 className="month-title">{`${year}年${month}月`}</h2>
        <button type="button" className="month-nav" onClick={() => onDayChange(shiftMonth(day, 1))}>
          下个月
        </button>
        <button type="button" className="month-nav today-btn" onClick={() => onDayChange(today)}>
          今天
        </button>
      </div>
      <div className="month-grid" role="grid" aria-label={`${year}年${month}月`}>
        <div className="month-row" role="row">
          {WEEKDAYS.map((w) => (
            <div key={w} className="weekday" role="columnheader">
              {w}
            </div>
          ))}
        </div>
        {weeks.map((week) => (
          <div key={week[0]} className="month-row" role="row">
            {week.map((date) => {
              const list = byDay.get(date) ?? [];
              const classes = ['day-cell'];
              if (date.slice(0, 7) !== day.slice(0, 7)) classes.push('outside');
              if (date === today) classes.push('today');
              if (date === day) classes.push('selected');
              const doneCount = list.filter((x) => x.occurrence.done).length;
              const hasJournal = withJournal.has(date);
              const base =
                list.length > 0 ? `${monthDay(date)}，有 ${list.length} 个事项${doneCount > 0 ? `，其中 ${doneCount} 个已完成` : ""}` : monthDay(date);
              const name = hasJournal ? `${base}，有日记` : base;
              return (
                <div key={date} role="gridcell" className="day-slot">
                  <button
                    type="button"
                    className={classes.join(' ')}
                    aria-label={name}
                    aria-current={date === today ? 'date' : undefined}
                    aria-pressed={date === day}
                    onClick={() => onDayChange(date)}
                  >
                    <span className="day-num" aria-hidden="true">
                      {Number(date.slice(8, 10))}
                    </span>
                    <span className="dots" aria-hidden="true">
                      {list.slice(0, MAX_DOTS).map((x) => (
                        <span
                          key={entryKey(x)}
                          data-testid="event-dot"
                          className={`event-dot${x.occurrence.event.important ? ' important' : ''}${isDoneImportant(x.occurrence) ? ' done-important' : ''}`}
                        />
                      ))}
                      {hasJournal && <span data-testid="journal-dot" className="event-dot journal-dot" />}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div className="day-header">
        <h3>{monthDay(day)}</h3>
        <button type="button" className="primary" onClick={() => onNewEvent(day)}>
          新建事项
        </button>
      </div>
      <button type="button" className="journal-link" onClick={() => onOpenJournal(day)}>
        {dayLine === null ? '写日记' : dayLine === '' ? '日记' : `日记：${dayLine}`}
      </button>
      {selected.length === 0 ? (
        <p className="muted empty">这一天没有事项</p>
      ) : (
        <ul className="day-events" aria-label={`${monthDay(day)}的事项`}>
          {selected.map((x) => {
            const o = x.occurrence;
            const e = o.event;
            const foreign = !e.all_day && e.tz !== null && e.tz !== tz;
            return (
              <li key={entryKey(x)} className="day-event">
                <button type="button" className="day-event-btn" onClick={() => open(o)}>
                  <span className="event-time">
                    {e.all_day ? '全天' : (x.time ?? '')}
                    {foreign && <span className="event-tz">{zoneLabel(e.tz as string, o.starts_at)}</span>}
                  </span>
                  <span className={`event-title${o.done ? ' done' : ''}${isDoneImportant(o) ? ' done-important' : ''}`}>{o.title}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
