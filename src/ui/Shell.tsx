import { useRef, useState } from 'react';
import { eventDate } from '../agenda/agenda';
import { deviceTimeZone, deviceToday } from '../domain/time';
import type { Occurrence } from '../calendar/expand';
import type { EventRecord } from '../domain/types';
import type { SearchHit } from '../data/repo';
import type { Services } from '../app/services';
import { CalendarPage } from './CalendarPage';
import { EventEditor } from './EventEditor';
import { ExportReminder } from './ExportReminder';
import { JournalPage } from './JournalPage';
import { MemosPage } from './MemosPage';
import { NotesPage } from './NotesPage';
import { SearchBox } from './SearchBox';
import { SearchResults } from './SearchResults';
import { Settings } from './Settings';
import { SyncBanner } from './SyncBanner';
import { TodosPage } from './TodosPage';
import { useSyncStatus } from './useSyncStatus';

type Tab = 'todos' | 'calendar' | 'journal' | 'memos' | 'notes' | 'settings';

/** The notes page's filter. Lives here so a label or a conflict mark elsewhere can open the page already filtered. */
export interface NotesFilter {
  label: string | null;
  conflicts: boolean;
  archived: boolean;
}
const NO_FILTER: NotesFilter = { label: null, conflicts: false, archived: false };

const NAV: { tab: Tab; label: string }[] = [
  { tab: 'todos', label: '待办' },
  { tab: 'calendar', label: '日历' },
  { tab: 'journal', label: '日记' },
  { tab: 'memos', label: '备忘' },
  { tab: 'notes', label: '笔记' },
  { tab: 'settings', label: '设置' },
];

export interface ShellProps {
  services: Services;
  /** Asks before signing out with changes still queued. Defaults to window.confirm. */
  confirmFn?: (msg: string) => boolean;
}

const defaultConfirm = (msg: string) => window.confirm(msg);

/** The record read, or undefined when it is gone (trashed, purged, missing) or could not be read. */
async function stillThere<T extends { deleted_at: string | null }>(read: Promise<T | undefined>): Promise<T | undefined> {
  try {
    const r = await read;
    return r && r.deleted_at === null ? r : undefined;
  } catch (e) {
    console.error('Could not open the item', e);
    return undefined;
  }
}

/** The signed-in frame: sync state on top, bottom navigation on phones, side navigation from 768px. */
export function Shell({ services, confirmFn = defaultConfirm }: ShellProps) {
  const { repo, engine, auth } = services;
  const [tab, setTab] = useState<Tab>('todos');
  const [day, setDay] = useState(deviceToday);
  // The journal page's day: today when the app opens, then wherever the user (or the calendar) moved it. Never moved
  // by the clock while the page is open, so an entry opened at 23:59 keeps its day past midnight. `setOn` is the day it
  // was set on: when 日记 is opened from the navigation and the date was "today" then, it becomes today again (a PWA
  // resumed the next morning would otherwise open yesterday).
  const [journal, setJournal] = useState(() => {
    const today = deviceToday();
    return { date: today, setOn: today };
  });
  const journalDate = journal.date;
  const setJournalDate = (date: string) => setJournal({ date, setOn: deviceToday() });
  /** Shows a page by a way other than a search hit: the navigation, a banner link. */
  function showPage(next: Tab) {
    // The page would stay hidden behind the result panel (the query is kept), and a slow hit read must not pull the
    // user away again.
    setPanelOpen(false);
    hitSeq.current++;
    setTab(next);
  }
  function openTab(next: Tab) {
    // A page opened from the navigation shows no search hit, so coming back to 待办 or 备忘 does not jump again.
    setTodoFocus(undefined);
    setMemoFocus(undefined);
    setRecordFocus(undefined);
    if (next === 'journal' && tab !== 'journal' && journal.date === journal.setOn) {
      const today = deviceToday();
      if (today !== journal.date) setJournal({ date: today, setOn: today });
    }
    showPage(next);
  }
  // What the event editor shows: a new event's day, an event, or one occurrence of a repeating event.
  const [editing, setEditing] = useState<{ initial: EventRecord | { date: string }; occurrence?: Occurrence } | null>(null);
  // The note the notes page shows: an id, 'new' for a blank one, or none. Set before switching to the 笔记 tab.
  const [openNoteId, setOpenNoteId] = useState<string | 'new' | null>(null);
  const [notesFilter, setNotesFilter] = useState<NotesFilter>(NO_FILTER);
  // The search text, and whether its result panel replaces the page. Opening a hit closes the panel and keeps the text.
  const [query, setQuery] = useState('');
  const [panelOpen, setPanelOpen] = useState(false);
  const showPanel = panelOpen && query.trim() !== '';
  // The item a todo, goal or memo hit asks its page to show. `seq` grows with every hit, so the same hit jumps again.
  const [todoFocus, setTodoFocus] = useState<{ id: string; seq: number } | undefined>(undefined);
  const [memoFocus, setMemoFocus] = useState<{ id: string; seq: number } | undefined>(undefined);
  // The record table (and row, null for a table hit) a record hit asks 待办 → 记录表 to show.
  const [recordFocus, setRecordFocus] = useState<{ tableId: string; rowId: string | null; seq: number } | undefined>(undefined);
  const hitSeq = useRef(0);
  /**
   * Opens a hit where it lives (plan decision 9). Leaving a page unmounts its editor, which saves what it holds as when
   * leaving it any other way. A hit deleted meanwhile (elsewhere) opens its page only.
   */
  async function openHit(hit: SearchHit) {
    setPanelOpen(false);
    const seq = ++hitSeq.current;
    // An event editor left open would sit over the other page.
    if (hit.group !== 'event') setEditing(null);
    switch (hit.group) {
      case 'todo':
      case 'goal':
        // Only the latest hit is shown when 待办 mounts again.
        setRecordFocus(undefined);
        setTodoFocus({ id: hit.id, seq });
        setTab('todos');
        return;
      case 'record':
        setTodoFocus(undefined);
        setRecordFocus(hit.parent_id === null ? { tableId: hit.id, rowId: null, seq } : { tableId: hit.parent_id, rowId: hit.id, seq });
        setTab('todos');
        return;
      case 'memo':
        setMemoFocus({ id: hit.id, seq });
        setTab('memos');
        return;
      case 'journal':
        if (hit.date) setJournalDate(hit.date);
        setTab('journal');
        return;
      case 'event': {
        const event = await stillThere(repo.get('events', hit.id));
        // Another hit opened meanwhile wins.
        if (seq !== hitSeq.current) return;
        // The day the calendar shows it on (a timed event's start in the device zone), as the hit's label says.
        const date = event ? eventDate(event, deviceTimeZone()) : hit.date;
        if (date) setDay(date);
        // The event itself: a repeating one opens its series.
        if (event) setEditing({ initial: event });
        setTab('calendar');
        return;
      }
      case 'note': {
        const note = await stillThere(repo.get('notes', hit.id));
        if (seq !== hitSeq.current) return;
        setOpenNoteId(note ? note.id : null);
        setTab('notes');
        return;
      }
    }
  }
  const { status } = useSyncStatus(repo, engine);
  const signingOut = useRef(false);
  const [signOutBusy, setSignOutBusy] = useState(false);

  async function signOut() {
    // A second tap while one is in flight (slow read, open confirm) is ignored.
    if (signingOut.current) return;
    signingOut.current = true;
    setSignOutBusy(true);
    try {
      // Read the queue at click time: the banner's cached count can lag a write made a moment ago.
      // If the read fails the count is unknown, so ask anyway with a count-free message
      // (a stale last-known count could say 0 and mislead).
      let pending: number | null;
      try {
        pending = await repo.pendingCount();
      } catch {
        pending = null;
      }
      if (pending === null || pending > 0) {
        const what = pending === null ? '可能还有改动' : `还有 ${pending} 项改动`;
        const ok = confirmFn(`${what}没有上传到云端。退出后它们仍保存在本机，下次登录会继续上传。确定退出登录？`);
        if (!ok) return;
      }
      await auth.signOut();
    } finally {
      signingOut.current = false;
      setSignOutBusy(false);
    }
  }

  return (
    <div className="shell">
      <nav className="nav" aria-label="主导航">
        <div className="nav-brand">个人效率</div>
        {NAV.map((n) => (
          <button
            key={n.tab}
            type="button"
            className="nav-item"
            aria-current={tab === n.tab ? 'page' : undefined}
            onClick={() => openTab(n.tab)}
          >
            {n.label}
          </button>
        ))}
      </nav>
      <div className="main">
        <header className="topbar">
          <SearchBox
            value={query}
            onChange={(q) => {
              setQuery(q);
              setPanelOpen(true);
            }}
            onFocus={() => setPanelOpen(true)}
            onClear={() => {
              setQuery('');
              setPanelOpen(false);
            }}
          />
          <SyncBanner
            status={status}
            onShowConflicts={() => {
              // Unmounting an open editor saves what it holds, as when leaving it any other way.
              setOpenNoteId(null);
              setNotesFilter({ label: null, conflicts: true, archived: false });
              showPage('notes');
            }}
            onDismiss={(kind) => engine.dismissNotices(kind)}
          />
          <button type="button" className="link" disabled={signOutBusy} onClick={() => void signOut()}>
            退出登录
          </button>
        </header>
        <main className="content">
          <ExportReminder services={services} onOpenSettings={tab === 'settings' ? undefined : () => showPage('settings')} />
          {showPanel && <SearchResults services={services} query={query} onOpen={(hit) => void openHit(hit)} />}
          {/* Hidden, not unmounted, while the search panel shows: clearing the search returns to the page as it was. */}
          <div hidden={showPanel}>
            {tab === 'todos' && (
              <TodosPage
                services={services}
                focus={todoFocus}
                openRecord={recordFocus}
                onOpenDay={(date) => {
                  setDay(date);
                  setTab('calendar');
                }}
              />
            )}
            {tab === 'calendar' && (
              <CalendarPage
                services={services}
                day={day}
                onDayChange={setDay}
                onNewEvent={(date) => setEditing({ initial: { date } })}
                onOpenEvent={(e) => setEditing({ initial: e })}
                onOpenOccurrence={(o) => setEditing({ initial: o.event, occurrence: o })}
                onOpenJournal={(date) => {
                  setJournalDate(date);
                  setTab('journal');
                }}
              />
            )}
            {tab === 'journal' && <JournalPage services={services} date={journalDate} onDateChange={setJournalDate} />}
            {tab === 'memos' && (
              <MemosPage
                services={services}
                openMemo={memoFocus}
                onOpenNote={(id) => {
                  setOpenNoteId(id);
                  setTab('notes');
                }}
              />
            )}
            {tab === 'notes' && (
              <NotesPage services={services} filter={notesFilter} onFilterChange={setNotesFilter} openId={openNoteId} onOpen={setOpenNoteId} />
            )}
            {tab === 'settings' && <Settings services={services} />}
            {editing && (
              <EventEditor
                key={'id' in editing.initial ? `${editing.initial.id}/${editing.occurrence?.occurrenceDate ?? ''}` : editing.initial.date}
                repo={repo}
                initial={editing.initial}
                occurrence={editing.occurrence}
                onClose={() => setEditing(null)}
              />
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
