import { useEffect, useState } from 'react';
import type { Services } from '../app/services';
import { addDays, deviceTimeZone, isTimeZone, localDateOf } from '../domain/time';
import { recentJournal, type JournalSummary } from '../journal/journal-read';
import { readOpenMode } from '../notes/open-mode';
import { JournalEditor } from './JournalEditor';

export interface JournalPageProps {
  services: Services;
  /** The day shown (YYYY-MM-DD). The editor writes this day, whatever the clock says by then. */
  date: string;
  onDateChange: (d: string) => void;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const deviceToday = (): string => {
  const tz = deviceTimeZone();
  return localDateOf(new Date(), isTimeZone(tz) ? tz : 'UTC');
};

/** 2026年11月30日 */
function dayTitle(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${y}年${m}月${d}日`;
}

/**
 * The journal (plan decision 5): a date bar, the day's editor (one editor per day: moving to another day saves the
 * one being left at once, as the editor goes away), and the most recent entries below.
 */
export function JournalPage({ services, date, onDateChange }: JournalPageProps) {
  const { repo, engine, auth } = services;
  const userId = auth.getUserId();

  return (
    <section className="page journal-page">
      <div className="journal-date-bar">
        <button type="button" onClick={() => onDateChange(addDays(date, -1))}>
          前一天
        </button>
        <input
          type="date"
          aria-label="日期"
          value={date}
          onChange={(e) => {
            if (DATE_RE.test(e.target.value)) onDateChange(e.target.value);
          }}
        />
        <button type="button" onClick={() => onDateChange(addDays(date, 1))}>
          后一天
        </button>
        <button type="button" onClick={() => onDateChange(deviceToday())}>
          今天
        </button>
      </div>
      <h2 className="journal-title">{dayTitle(date)}</h2>
      {userId !== null && (
        <JournalEditor key={date} repo={repo} engine={engine} userId={userId} date={date} openMode={() => readOpenMode(services.db)} />
      )}
      <RecentJournal services={services} current={date} onOpen={onDateChange} />
    </section>
  );
}

/**
 * The 30 latest entries (date and first line). Re-read after local writes and sync runs, one read at a time: a burst
 * of changes while a read runs gives one more read, not one each.
 */
function RecentJournal({ services, current, onOpen }: { services: Services; current: string; onOpen: (d: string) => void }) {
  const { repo, engine } = services;
  const [rows, setRows] = useState<JournalSummary[] | null>(null);

  useEffect(() => {
    let live = true;
    let running = false;
    let again = false;
    const reload = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        do {
          again = false;
          try {
            const next = await recentJournal(repo);
            if (live) setRows(next);
          } catch (e) {
            console.error('Could not read the journal', e);
          }
        } while (again && live);
      } finally {
        running = false;
      }
    };
    void reload();
    const offRepo = repo.onChange(() => void reload());
    const offEngine = engine.subscribe(() => void reload());
    return () => {
      live = false;
      offRepo();
      offEngine();
    };
  }, [repo, engine]);

  if (rows === null) return null;
  return (
    <div className="journal-recent">
      <h3>最近的日记</h3>
      {rows.length === 0 ? (
        <p className="muted empty">还没有日记</p>
      ) : (
        <ul className="journal-recent-list" aria-label="最近的日记">
          {rows.map((r) => (
            <li key={r.id}>
              <button type="button" className="journal-recent-row" aria-current={r.date === current || undefined} onClick={() => onOpen(r.date)}>
                <span className="journal-recent-date">{r.date}</span>
                <span className="journal-recent-line">{r.line}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
