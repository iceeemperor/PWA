import { useEffect, useRef, useState } from 'react';
import type { Services } from '../app/services';
import { addDays, deviceToday } from '../domain/time';
import type { JournalRecord } from '../domain/types';
import { findJournalEntry, journalChain, journalLine, recentJournal, type JournalSummary } from '../journal/journal-read';
import { readOpenMode } from '../notes/open-mode';
import type { SyncStatus } from '../sync/engine';
import { JournalEditor } from './JournalEditor';

export interface JournalPageProps {
  services: Services;
  /** The day shown (YYYY-MM-DD). The editor writes this day, whatever the clock says by then. */
  date: string;
  onDateChange: (d: string) => void;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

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
      <RecentJournal services={services} userId={userId} current={date} onOpen={onDateChange} />
    </section>
  );
}

/** Sync runs re-read the list at most this often (the last run of a burst always gets its read, after the wait). */
export const RECENT_RELOAD_MS = 2000;
const RECENT_LIMIT = 30;

/**
 * The 30 latest entries (date and first line). The list is read whole only when it may have changed:
 * - a local journal write (Repo.onChange with 'journal'; other tables are ignored): while this page shows, its editors
 *   are the only writers, so only the shown day's entry is looked at (the chain's 20 gets), plus each day left since
 *   the last such check: the editor of a day being left saves as it goes away, after the page shows the next day.
 *   The same entry with the same
 *   first line (an autosave mid-paragraph) changes nothing; a new first line is patched into its row; the day's entry
 *   appearing, going or changing id reads the list again, unless the day is older than every row of a full list;
 * - a sync run (engine events once it is not syncing): pulls can change any day, so the list is read again, at most
 *   once every RECENT_RELOAD_MS, after the wait (trailing).
 * Reads run one at a time: changes during a read give one more read, not one each.
 */
function RecentJournal({
  services,
  userId,
  current,
  onOpen,
}: {
  services: Services;
  userId: string | null;
  current: string;
  onOpen: (d: string) => void;
}) {
  const { repo, engine } = services;
  const [rows, setRows] = useState<JournalSummary[] | null>(null);
  const rowsRef = useRef<JournalSummary[] | null>(null);
  const currentRef = useRef(current);
  // Days left whose editor's last save may still land; each is checked once, at the next journal write.
  const left = useRef(new Set<string>());
  if (currentRef.current !== current) {
    left.current.add(currentRef.current);
    currentRef.current = current;
  }

  useEffect(() => {
    let live = true;
    let running = false;
    let again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const put = (next: JournalSummary[]) => {
      rowsRef.current = next;
      setRows(next);
    };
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
            const next = await recentJournal(repo, RECENT_LIMIT);
            if (live) put(next);
          } catch (e) {
            console.error('Could not read the journal', e);
          }
        } while (again && live);
      } finally {
        running = false;
      }
    };
    const checkDays = async () => {
      const dates = [currentRef.current, ...left.current].filter((d, k, all) => all.indexOf(d) === k);
      left.current.clear();
      let found: (JournalRecord | null)[];
      if (userId === null) return void reload();
      try {
        found = await Promise.all(dates.map(async (d) => findJournalEntry(repo, await journalChain(userId, d), d)));
      } catch (e) {
        console.error('Could not read the journal entry', e);
        return;
      }
      let list: JournalSummary[] | null = rowsRef.current;
      if (!live) return;
      // Not read yet (or being read): that read sees this write too, or the next one does.
      if (list === null || running) return void reload();
      let patched = false;
      for (let k = 0; k < dates.length; k++) {
        const date = dates[k];
        const entry = found[k];
        const shown: JournalSummary | undefined = list.find((r) => r.date === date);
        if (entry === null) {
          if (shown !== undefined) return void reload();
          continue;
        }
        if (shown !== undefined && shown.id === entry.id) {
          const line = journalLine(entry.body);
          if (line !== shown.line) {
            list = list.map((r) => (r === shown ? { ...r, line } : r));
            patched = true;
          }
          continue;
        }
        if (shown === undefined && list.length >= RECENT_LIMIT && entry.date < list[list.length - 1].date) continue;
        return void reload();
      }
      if (patched) put(list);
    };
    const onSync = (st: SyncStatus) => {
      if (st.state === 'syncing' || timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        void reload();
      }, RECENT_RELOAD_MS);
    };
    void reload();
    const offRepo = repo.onChange((t) => {
      // Another table's write (or the queue's alone) cannot change the list; an unknown table might.
      if (t === 'journal' || t === undefined) void checkDays();
    });
    const offEngine = engine.subscribe(onSync);
    return () => {
      live = false;
      clearTimeout(timer);
      offRepo();
      offEngine();
    };
  }, [repo, engine, userId]);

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
