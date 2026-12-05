import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { buildAgenda, goalsOf, type AgendaItem, type SortMode } from '../agenda/agenda';
import type { Services } from '../app/services';
import { setOccurrence } from '../calendar/occurrence-writes';
import { addDays, deviceTimeZone, isTimeZone, localDateOf } from '../domain/time';
import type { TodoRecord } from '../domain/types';
import { GoalCard } from './GoalCard';
import { RecordsTab } from './RecordsTab';
import { PRIORITIES, PRIORITY_LABELS, TodoEditor } from './TodoEditor';
import { useLiveRecords } from './useLiveRecords';
import { WeatherLine } from './WeatherLine';
import { useWriteAttempt, WriteError } from './write-error';

export interface TodosPageProps {
  services: Services;
  /** Opens the calendar on a day (`YYYY-MM-DD`): the 日历 mark of an item that comes from the calendar. */
  onOpenDay: (date: string) => void;
  /** Tests only: the fetch the weather line uses. */
  weatherFetchFn?: typeof fetch;
  /**
   * A search hit to show: a todo opens in its editor on 近期, a goal is marked on 目标; either is scrolled to. A new
   * `seq` jumps again, also to the same item. One that is gone (deleted elsewhere meanwhile) leaves the page as it is.
   */
  focus?: { id: string; seq: number };
  /**
   * A record search hit to show on 记录表: the table, with the row's form (narrow) or the row marked (wide); `rowId` is
   * null for a table hit. A new `seq` opens it again. A table that is gone leaves the page as it is.
   */
  openRecord?: { tableId: string; rowId: string | null; seq: number };
}

/** The item a search hit asked for, as read when it was opened. */
interface Target {
  id: string;
  seq: number;
  done: boolean;
}

type Tab = 'upcoming' | 'goals' | 'records';
type Priority = TodoRecord['priority'];

const TABS: { tab: Tab; label: string }[] = [
  { tab: 'upcoming', label: '近期' },
  { tab: 'goals', label: '目标' },
  { tab: 'records', label: '记录表' },
];

/** Local meta key of the sort choice. Kept on this device only, never synced (spec 6.2). */
export const SORT_META_KEY = 'agenda_sort';
const isSortMode = (v: unknown): v is SortMode => v === 'priority' || v === 'date';

/** 今天 / 明天 / M月D日, plus ` HH:mm` when the item has a time. `today` is the device's date. */
export function dateLabel(date: string, time: string | null, today: string): string {
  let day: string;
  if (date === today) day = '今天';
  else if (date === addDays(today, 1)) day = '明天';
  else day = `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
  return time ? `${day} ${time}` : day;
}

/** A repeating event gives one row per occurrence, so its original date is part of the key. */
const rowKey = (item: AgendaItem): string => `${item.source}-${item.id}-${item.occurrenceDate ?? ''}`;

function deviceZone(): string {
  const tz = deviceTimeZone();
  return isTimeZone(tz) ? tz : 'UTC';
}

/** The to-do area: 近期 (todos and important calendar items, merged) and 目标 (goals). */
export function TodosPage({ services, onOpenDay, weatherFetchFn, focus, openRecord }: TodosPageProps) {
  const { repo } = services;
  const [tab, setTab] = useState<Tab>('upcoming');
  const tabRefs = useRef<Record<Tab, HTMLButtonElement | null>>({ upcoming: null, goals: null, records: null });
  // Kept until the user changes tab: a tab mounted again must not jump to the same item a second time.
  const [target, setTarget] = useState<Target | null>(null);
  // The record table shown on 记录表 (null: the list of tables). Kept while the user visits the other tabs.
  const [recordOpen, setRecordOpen] = useState<{ tableId: string; rowId: string | null; seq: number } | null>(null);
  const recordSeq = useRef(0);

  useEffect(() => {
    if (!focus) return;
    let live = true;
    repo
      .get('todos', focus.id)
      .then((t) => {
        if (!live || !t || t.deleted_at !== null) return;
        setTab(t.kind === 'goal' ? 'goals' : 'upcoming');
        setTarget({ id: t.id, seq: focus.seq, done: t.done });
      })
      .catch((e) => console.error('Could not open the item', e));
    return () => {
      live = false;
    };
  }, [repo, focus]);

  useEffect(() => {
    if (!openRecord) return;
    let live = true;
    repo
      .get('record_tables', openRecord.tableId)
      .then((t) => {
        if (!live || !t || t.deleted_at !== null || t.purged_at !== null) return;
        setTab('records');
        setTarget(null);
        setRecordOpen({ tableId: openRecord.tableId, rowId: openRecord.rowId, seq: ++recordSeq.current });
      })
      .catch((e) => console.error('Could not open the table', e));
    return () => {
      live = false;
    };
  }, [repo, openRecord]);

  function pickTab(next: Tab) {
    setTab(next);
    setTarget(null);
  }

  function onTabKey(e: KeyboardEvent<HTMLButtonElement>) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const i = TABS.findIndex((t) => t.tab === tab);
    const next = TABS[(i + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length].tab;
    pickTab(next);
    tabRefs.current[next]?.focus();
  }

  return (
    <section className="page todos-page">
      <div className="tabs" role="tablist" aria-label="待办">
        {TABS.map((t) => (
          <button
            key={t.tab}
            ref={(el) => {
              tabRefs.current[t.tab] = el;
            }}
            type="button"
            role="tab"
            id={`todos-tab-${t.tab}`}
            aria-selected={tab === t.tab}
            aria-controls={`todos-panel-${t.tab}`}
            tabIndex={tab === t.tab ? 0 : -1}
            className="tab"
            onClick={() => pickTab(t.tab)}
            onKeyDown={onTabKey}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`todos-panel-${tab}`} aria-labelledby={`todos-tab-${tab}`}>
        {tab === 'upcoming' && <Upcoming services={services} onOpenDay={onOpenDay} weatherFetchFn={weatherFetchFn} target={target} />}
        {tab === 'goals' && <Goals services={services} target={target} />}
        {tab === 'records' && (
          <RecordsTab
            services={services}
            open={recordOpen}
            onOpen={(o) => setRecordOpen(o ? { ...o, seq: ++recordSeq.current } : null)}
          />
        )}
      </div>
    </section>
  );
}

function Upcoming({
  services,
  onOpenDay,
  weatherFetchFn,
  target,
}: Omit<TodosPageProps, 'focus'> & { target: Target | null }) {
  const { repo, engine, db } = services;
  const todos = useLiveRecords(repo, engine, 'todos');
  const events = useLiveRecords(repo, engine, 'events');
  const overrides = useLiveRecords(repo, engine, 'event_overrides');
  const { error, attempt } = useWriteAttempt();

  const [mode, setMode] = useState<SortMode>('priority');
  const [modeLoaded, setModeLoaded] = useState(false);
  const modeTouched = useRef(false);
  const [showDone, setShowDone] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  // A new target opens its editor (and 显示已完成 for a done one) in this very render, so the first commit has the row.
  const [seenSeq, setSeenSeq] = useState<number | null>(null);
  const scrollTo = useRef<string | null>(null);
  // The todo a search hit opened. One that 近期 does not list (due after its 14 days) is shown on top while it is edited.
  const [pinned, setPinned] = useState<string | null>(null);
  if (target && target.seq !== seenSeq) {
    setSeenSeq(target.seq);
    if (target.done) setShowDone(true);
    setEditing(target.id);
    setPinned(target.id);
    scrollTo.current = target.id;
  }

  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<Priority>('normal');
  const [date, setDate] = useState('');

  useEffect(() => {
    let live = true;
    db.getMeta<unknown>(SORT_META_KEY)
      .then((v) => {
        // A toggle made before the read finished wins.
        if (live && !modeTouched.current && isSortMode(v)) setMode(v);
      })
      .catch((e) => console.error('Could not read the sort choice', e))
      .finally(() => {
        if (live) setModeLoaded(true);
      });
    return () => {
      live = false;
    };
  }, [db]);

  function toggleMode() {
    const next: SortMode = mode === 'priority' ? 'date' : 'priority';
    modeTouched.current = true;
    setMode(next);
    // Only a convenience: a failed save keeps the choice for this session.
    db.setMeta(SORT_META_KEY, next).catch((e) => console.error('Could not save the sort choice', e));
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const t = title.trim();
    if (!t) return;
    const ok = await attempt(() => repo.create('todos', { title: t, priority, due_date: date === '' ? null : date }));
    if (ok) {
      setTitle('');
      setDate('');
      setPriority('normal');
    }
  }

  function tick(item: AgendaItem, done: boolean) {
    void attempt(() => {
      if (item.source === 'todo') return repo.update('todos', item.id, { done });
      // A repeating event's occurrence keeps its done in its own override (spec 6.3).
      if (item.occurrence) return setOccurrence(repo, item.occurrence, { done });
      return repo.update('events', item.id, { done });
    });
  }

  const tz = deviceZone();
  const now = new Date();
  const today = localDateOf(now, tz);
  // Typing in the quick form re-renders: only a data, setting or date change rebuilds (and re-expands) the list.
  // `today` stands for `now` in the deps: the list depends on the device date only.
  const agenda = useMemo(
    () => buildAgenda(todos, events, overrides, { now, tz, mode, showDone }),
    [todos, events, overrides, tz, mode, showDone, today],
  );
  const byId = new Map(todos.map((t) => [t.id, t]));
  const openCount = agenda.groups.reduce((n, g) => n + g.items.length, 0);
  const isTodo = (id: string) => (i: AgendaItem) => i.source === 'todo' && i.id === id;
  const listed = (id: string) => agenda.groups.some((g) => g.items.some(isTodo(id))) || agenda.done.some(isTodo(id));
  const pinnedTodo = pinned !== null && editing === pinned && !listed(pinned) ? byId.get(pinned) : undefined;

  // The first list is still the empty one from before the read; after it, a todo being edited that is not there any more
  // (deleted elsewhere meanwhile) leaves nothing pending, so it cannot pop open by itself if it comes back.
  const firstTodos = useRef(todos);
  useEffect(() => {
    if (todos === firstTodos.current || editing === null || todos.some((t) => t.id === editing)) return;
    setEditing(null);
    setPinned(null);
    scrollTo.current = null;
  }, [todos, editing]);

  const editorRow = (todo: TodoRecord, key: string) => (
    <li
      key={key}
      className="agenda-item editing"
      ref={(el) => {
        if (el && scrollTo.current === todo.id) {
          scrollTo.current = null;
          el.scrollIntoView({ block: 'center' });
        }
      }}
    >
      <TodoEditor todo={todo} repo={repo} onClose={() => setEditing(null)} />
    </li>
  );

  const row = (item: AgendaItem) => {
    const todo = item.source === 'todo' ? byId.get(item.id) : undefined;
    if (todo && editing === item.id) return editorRow(todo, rowKey(item));
    return (
      <AgendaRow
        key={rowKey(item)}
        item={item}
        note={todo?.note ?? ''}
        today={today}
        onTick={(done) => tick(item, done)}
        onEdit={todo ? () => setEditing(item.id) : undefined}
        onOpenDay={onOpenDay}
      />
    );
  };

  return (
    <div className="upcoming">
      <WeatherLine db={db} fetchFn={weatherFetchFn} />
      <form className="quick-add" onSubmit={add}>
        <input className="quick-title" placeholder="新待办" aria-label="新待办" value={title} onChange={(e) => setTitle(e.target.value)} />
        <div className="quick-options">
          <label className="inline-field">
            优先级
            <select value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABELS[p]}
                </option>
              ))}
            </select>
          </label>
          <label className="inline-field">
            日期
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </label>
          <button type="submit" className="primary">
            添加
          </button>
        </div>
      </form>
      <WriteError error={error} />
      <div className="agenda-toolbar">
        <button type="button" onClick={toggleMode}>
          排序：{mode === 'priority' ? '按优先级' : '按日期'}
        </button>
        <label className="check">
          <input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />
          显示已完成
        </label>
      </div>
      {modeLoaded && (
        <>
          {pinnedTodo && (
            <section className="agenda-group">
              <ul className="agenda-list">{editorRow(pinnedTodo, `pinned-${pinnedTodo.id}`)}</ul>
            </section>
          )}
          {openCount === 0 ? (
            <p className="muted empty">近期没有待办</p>
          ) : (
            agenda.groups
              .filter((g) => g.items.length > 0)
              .map((g) => (
                <section key={g.priority ?? 'all'} className="agenda-group">
                  {g.priority && <h3 className={`group-title ${g.priority}`}>{PRIORITY_LABELS[g.priority]}</h3>}
                  <ul className="agenda-list">{g.items.map(row)}</ul>
                </section>
              ))
          )}
          {showDone && (
            <section className="agenda-group" aria-label="已完成">
              <h3 className="group-title">已完成</h3>
              {agenda.done.length === 0 ? <p className="muted empty">没有已完成的项目</p> : <ul className="agenda-list">{agenda.done.map(row)}</ul>}
            </section>
          )}
        </>
      )}
    </div>
  );
}

interface AgendaRowProps {
  item: AgendaItem;
  note: string;
  today: string;
  onTick: (done: boolean) => void;
  /** Todos only: opens the editor. */
  onEdit?: () => void;
  onOpenDay: (date: string) => void;
}

function AgendaRow({ item, note, today, onTick, onEdit, onOpenDay }: AgendaRowProps) {
  const label = item.date === null ? null : dateLabel(item.date, item.time, today);
  const classes = ['agenda-item'];
  if (item.done) classes.push('done');
  if (item.overdue) classes.push('overdue');
  return (
    <li className={classes.join(' ')}>
      <label className="hit">
        <input type="checkbox" aria-label={item.title} checked={item.done} onChange={(e) => onTick(e.target.checked)} />
      </label>
      <div className="agenda-main">
        {onEdit ? (
          <button type="button" className="agenda-title" onClick={onEdit}>
            {item.title}
          </button>
        ) : (
          <span className="agenda-title">{item.title}</span>
        )}
        {note && <p className="item-note">{note}</p>}
        <div className="agenda-meta">
          <span className={`prio-dot ${item.priority}`} role="img" aria-label={`优先级${PRIORITY_LABELS[item.priority]}`} />
          {label && <span className="agenda-date">{label}</span>}
          {item.overdue && <span className="overdue-mark">已过期</span>}
          {item.source === 'event' && item.date && (
            <button type="button" className="cal-mark" aria-label={`日历：打开${label}`} onClick={() => onOpenDay(item.date!)}>
              <span className="cal-pill">日历</span>
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

function Goals({ services, target }: { services: Services; target: Target | null }) {
  const { repo, engine } = services;
  const todos = useLiveRecords(repo, engine, 'todos');
  const { error, attempt } = useWriteAttempt();
  const [title, setTitle] = useState('');
  const [doneOpen, setDoneOpen] = useState(false);
  // A done goal's target opens 已完成的目标 in this very render, before its card scrolls itself into view.
  const [seenSeq, setSeenSeq] = useState<number | null>(null);
  if (target && target.seq !== seenSeq) {
    setSeenSeq(target.seq);
    if (target.done) setDoneOpen(true);
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const t = title.trim();
    if (!t) return;
    if (await attempt(() => repo.create('todos', { title: t, kind: 'goal' }))) setTitle('');
  }

  const goals = goalsOf(todos);
  const open = goals.filter((g) => !g.done);
  const done = goals.filter((g) => g.done);
  const flashOf = (id: string) => (target?.id === id ? target.seq : undefined);

  return (
    <div className="goals">
      <form className="quick-add goal-add" onSubmit={add}>
        <input className="quick-title" placeholder="新目标" aria-label="新目标" value={title} onChange={(e) => setTitle(e.target.value)} />
        <button type="submit" className="primary">
          添加
        </button>
      </form>
      <WriteError error={error} />
      {open.length === 0 && <p className="muted empty">还没有进行中的目标</p>}
      {open.map((g) => (
        <GoalCard key={g.id} goal={g} repo={repo} flash={flashOf(g.id)} />
      ))}
      {done.length > 0 && (
        <details className="done-goals" open={doneOpen} onToggle={(e) => setDoneOpen(e.currentTarget.open)}>
          <summary>已完成的目标</summary>
          {done.map((g) => (
            <GoalCard key={g.id} goal={g} repo={repo} flash={flashOf(g.id)} />
          ))}
        </details>
      )}
    </div>
  );
}
