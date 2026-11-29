import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { isRepeating, type Occurrence } from '../calendar/expand';
import { setOccurrence } from '../calendar/occurrence-writes';
import { formatRecurrence, parseRecurrence, recurrenceProblem, type Recurrence } from '../calendar/rrule-subset';
import { InvalidRecordError, type Repo } from '../data/repo';
import { switchAllDay, validateEventFields } from '../data/validate-event-fields';
import { changedFields } from './changed-fields';
import { deviceTimeZone, isTimeZone } from '../domain/time';
import type { EventFields, EventRecord } from '../domain/types';
import { RepeatFields } from './RepeatFields';
import { ScopeDialog } from './ScopeDialog';
import { useWriteAttempt, WriteError } from './write-error';
import { zoneLabel } from './zone-label';

export interface EventEditorProps {
  repo: Repo;
  /** An existing event to edit, or the day (`YYYY-MM-DD`) of a new all-day event. */
  initial: EventRecord | { date: string };
  /**
   * The occurrence that was opened, when `initial` is a repeating event opened from one of its days. The form then
   * shows this occurrence, and saving or deleting asks which occurrences to change. Ignored when the event does not
   * repeat.
   */
  occurrence?: Occurrence;
  /** Called after a successful save or delete, and on 取消 or Escape. */
  onClose: () => void;
}

/** The Chinese words for the validation errors; anything not listed is 填写的内容有误. */
function validationMessage(e: unknown): string {
  if (e instanceof InvalidRecordError) {
    if (e.message.includes('ends_at must not be before starts_at')) return '结束不能早于开始';
    if (e.message.includes('title must not be blank')) return '请填写标题';
    if (e.message.startsWith('rrule')) return '重复设置有误';
  }
  return '填写的内容有误';
}

const isExisting = (i: EventEditorProps['initial']): i is EventRecord => 'id' in i;

/** Splits a stored `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm` into its date and time parts. */
const parts = (v: string | null): { date: string; time: string } => (v === null ? { date: '', time: '' } : { date: v.slice(0, 10), time: v.slice(11, 16) });

const LOCAL = /^([0-9]{4})-([0-9]{2})-([0-9]{2})(?:T([0-9]{2}):([0-9]{2}))?$/;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
/** A local date or date-time as floating-UTC milliseconds; only differences between two of them are used. */
function floating(v: string): number {
  const m = LOCAL.exec(v);
  if (!m) throw new InvalidRecordError('starts_at must be a local date or date-time');
  return Date.UTC(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 0, m[5] ? +m[5] : 0);
}
function localOf(t: number, allDay: boolean): string {
  const d = new Date(t);
  const date = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  return allDay ? date : `${date}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/** The fields one occurrence can change on its own (spec 5.1.1). */
const ONCE_KEYS = ['title', 'starts_at', 'ends_at', 'note'] as const;
type OncePatch = Partial<Pick<EventFields, (typeof ONCE_KEYS)[number]>>;

/**
 * Edits or creates one calendar event, as a modal panel. Times are shown and edited exactly as stored: local time in
 * the event's own zone. Decision: an end time with no end date takes the start date; an end date with no end time
 * (timed event) is ignored, because a timed end needs a time. A failed check or write keeps the form as typed.
 *
 * Opened on one occurrence of a repeating event, the form shows that occurrence; 保存 and 删除 then ask whether to
 * change only this one or the whole series (plan decision 4), and 已完成 writes this occurrence at once.
 */
export function EventEditor({ repo, initial, occurrence, onClose }: EventEditorProps) {
  const existing = isExisting(initial) ? initial : null;
  // Only an occurrence of an event that really repeats is edited as one; anything else edits the event itself.
  const occ = existing && occurrence && isRepeating(occurrence.event) ? occurrence : null;
  const deviceTz = deviceTimeZone();
  const titleRef = useRef<HTMLInputElement>(null);
  const [title, setTitle] = useState(occ?.title ?? existing?.title ?? '');
  const [note, setNote] = useState(occ?.note ?? existing?.note ?? '');
  const [important, setImportant] = useState(existing?.important ?? false);
  const [done, setDone] = useState(occ ? occ.done : (existing?.done ?? false));
  const [allDay, setAllDay] = useState(existing?.all_day ?? true);
  const [tz, setTz] = useState<string | null>(existing ? existing.tz : null);
  const start = parts(occ ? occ.starts_at : existing ? existing.starts_at : (initial as { date: string }).date);
  const end = parts(occ ? occ.ends_at : (existing?.ends_at ?? null));
  const [startDate, setStartDate] = useState(start.date);
  const [startTime, setStartTime] = useState(start.time);
  const [endDate, setEndDate] = useState(end.date);
  const [endTime, setEndTime] = useState(end.time);
  const [rule, setRule] = useState<Recurrence | null>(existing?.rrule ? parseRecurrence(existing.rrule) : null);
  // The rule goes into a patch only once the user has changed the repeat settings, so editing other fields never
  // rewrites it (an unparseable stored rule shows as 不重复 and is otherwise left alone).
  const [repeatTouched, setRepeatTouched] = useState(false);
  const [scope, setScope] = useState<'save' | 'delete' | null>(null);
  const { error, setError, attempt } = useWriteAttempt();
  const [busy, setBusy] = useState(false);

  const formRef = useRef<HTMLFormElement>(null);
  const opener = useRef<Element | null>(document.activeElement);
  const inFlight = useRef(false);
  const before = useRef<EventRecord | null>(existing);
  const scopeOpen = useRef(false);
  scopeOpen.current = scope !== null;

  useEffect(() => {
    titleRef.current?.focus();
    const back = opener.current;
    return () => {
      if (back instanceof HTMLElement) back.focus();
    };
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // With the scope question open, Escape closes only the question. ScopeDialog stops and prevents its Escape;
      // `defaultPrevented` also covers a browser where React has already re-rendered (scopeOpen false) by now.
      if (e.key === 'Escape' && !e.defaultPrevented && !scopeOpen.current) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  /** The event fields as the form stands now. */
  function fields(): EventFields {
    let ends: string | null;
    if (allDay) ends = endDate === '' ? null : endDate;
    else ends = endTime === '' ? null : `${endDate === '' ? startDate : endDate}T${endTime}`;
    return {
      title: title.trim(),
      all_day: allDay,
      starts_at: allDay ? startDate : `${startDate}T${startTime}`,
      ends_at: ends,
      tz: allDay ? null : tz,
      note,
      important,
      // An occurrence's 已完成 is its own (written at once); the repeating event's own done is left as stored.
      done: occ && before.current ? before.current.done : done,
      rrule: repeatTouched ? (rule === null ? null : formatRecurrence(rule)) : (before.current?.rrule ?? null),
    };
  }

  /** The first day of the series: what 每周 preselects, what 每月 X 日 shows and what 结束 is checked against. */
  const seriesStart = occ && before.current ? before.current.starts_at.slice(0, 10) : startDate;

  /** The fields that differ from what this occurrence shows now (for 只改这一次). */
  function oncePatch(f: EventFields): OncePatch {
    const out: OncePatch = {};
    if (!occ) return out;
    for (const k of ONCE_KEYS) if (f[k] !== occ[k]) (out as Record<string, unknown>)[k] = f[k];
    return out;
  }

  /** The names of the changed settings only the whole series can have (refused for 只改这一次), in form order. */
  function seriesOnlyChanges(f: EventFields): string[] {
    const b = before.current!;
    const out: string[] = [];
    if (f.all_day !== b.all_day) out.push('全天');
    if (f.tz !== b.tz && f.all_day === b.all_day) out.push('时区');
    if (f.important !== b.important) out.push('重要');
    if (f.rrule !== b.rrule) out.push('重复');
    return out;
  }

  /**
   * The event's fields for 修改全部, or 'date-moved' when the edit moves this occurrence's start to another day.
   * Edits are measured against what this occurrence shows (its override values included), so only what the user
   * changed reaches the series: an untouched override title or moved time is never copied onto it. A changed start
   * time or length applies to the series on its own first day; moving the date is refused, because it would not move
   * the weekdays, the month day or UNTIL with it (only 只改这一次 may move a date).
   */
  function seriesFields(f: EventFields): EventFields | 'date-moved' {
    const b = before.current!;
    const o = occ!;
    const shown = switchAllDay({ ...b, starts_at: o.starts_at, ends_at: o.ends_at }, f.all_day, deviceTz);
    const own = switchAllDay(b, f.all_day, deviceTz);
    let starts_at = own.starts_at;
    let ends_at = own.ends_at;
    const startChanged = f.starts_at !== shown.starts_at;
    if (startChanged || f.ends_at !== shown.ends_at) {
      if (f.starts_at.slice(0, 10) !== shown.starts_at.slice(0, 10)) return 'date-moved';
      // The series keeps its own first day; the start time is the typed one only when the user changed it.
      starts_at = f.all_day ? own.starts_at : `${own.starts_at.slice(0, 10)}T${(startChanged ? f.starts_at : own.starts_at).slice(11, 16)}`;
      // The length is the one the form now shows.
      ends_at = f.ends_at === null ? null : localOf(floating(starts_at) + (floating(f.ends_at) - floating(f.starts_at)), f.all_day);
    }
    return {
      ...f,
      title: f.title !== o.title ? f.title : b.title,
      note: f.note !== o.note ? f.note : b.note,
      starts_at,
      ends_at,
      done: b.done,
    };
  }

  function toggleAllDay(to: boolean) {
    const t = switchAllDay(fields(), to, deviceTz);
    const s = parts(t.starts_at);
    const e = parts(t.ends_at);
    setAllDay(t.all_day);
    setTz(t.tz);
    setStartDate(s.date);
    setStartTime(s.time);
    setEndDate(e.date);
    setEndTime(e.time);
  }

  async function run(fn: () => Promise<unknown>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const ok = await attempt(fn);
    setBusy(false);
    inFlight.current = false;
    if (ok) onClose();
  }

  /** A simple focus loop: Tab from the last control goes to the first, Shift+Tab from the first to the last. */
  function trapTab(e: ReactKeyboardEvent<HTMLFormElement>) {
    if (e.key !== 'Tab' || !formRef.current) return;
    const items = Array.from(formRef.current.querySelectorAll<HTMLElement>('input, select, textarea, button')).filter((el) => !(el as HTMLInputElement).disabled);
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  /** Validates `merged`. For an edit, `patch` names the changed keys: a stored zone this device does not know is then
   * checked for its shape only, unless the edit changes it (plan decision 8). */
  function check(merged: EventFields, patch?: object): boolean {
    try {
      validateEventFields(merged, patch ? { changed: new Set(Object.keys(patch)) } : {});
      return true;
    } catch (e) {
      setError(validationMessage(e));
      return false;
    }
  }

  function save(ev: FormEvent) {
    ev.preventDefault();
    if (inFlight.current || scopeOpen.current) return;
    if (!allDay && endDate !== '' && endTime === '') {
      setError('请填写结束时间');
      return;
    }
    if (repeatTouched && rule !== null) {
      if (rule.freq === 'WEEKLY' && (rule.byDay ?? []).length === 0) {
        setError('请至少选一天');
        return;
      }
      if (recurrenceProblem(rule, seriesStart) !== null) {
        setError('重复设置有误');
        return;
      }
    }
    const f = fields();
    const b = before.current;
    if (!existing || !b) {
      if (check(f)) void run(() => repo.create('events', f));
      return;
    }
    if (occ) {
      // The form as typed must be a valid event on this occurrence's day before either scope is offered.
      if (!check({ ...f, rrule: null }, changedFields<EventFields>(b, f))) return;
      let all: Partial<EventFields> | 'date-moved';
      try {
        const sf = seriesFields(f);
        all = sf === 'date-moved' ? sf : changedFields<EventFields>(b, sf);
      } catch (e) {
        setError(validationMessage(e));
        return;
      }
      // A date move always changes this occurrence, so the question is still asked (只改这一次 may move it).
      if (all !== 'date-moved' && Object.keys(oncePatch(f)).length === 0 && Object.keys(all).length === 0) {
        onClose();
        return;
      }
      setError(null);
      setScope('save');
      return;
    }
    const patch = changedFields<EventFields>(b, f);
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    if (check(f, patch)) void run(() => repo.update('events', existing.id, patch));
  }

  /** 只改这一次: only the title, times and note that differ from this occurrence go into its override. */
  function saveOnce() {
    setScope(null);
    const f = fields();
    const seriesOnly = seriesOnlyChanges(f);
    if (seriesOnly.length > 0) {
      setError(`${seriesOnly.map((n) => `「${n}」`).join('')}只能选「修改全部」；只改这一次能改标题、日期、时间和备注`);
      return;
    }
    const patch = oncePatch(f);
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    void run(() => setOccurrence(repo, occ!, patch));
  }

  /** 修改全部: changes the event itself; existing overrides are kept (spec 5.1.1). */
  function saveAll() {
    setScope(null);
    const sf = seriesFields(fields());
    if (sf === 'date-moved') {
      setError('修改全部时不能改日期，请在重复设置里改');
      return;
    }
    const patch = changedFields<EventFields>(before.current!, sf);
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    if (check(sf, patch)) void run(() => repo.update('events', existing!.id, patch));
  }

  function remove() {
    if (!existing || inFlight.current) return;
    if (occ) setScope('delete');
    else void run(() => repo.remove('events', existing.id));
  }

  /** 已完成 on an occurrence is a direct action: it writes this occurrence's override at once, with no scope question. */
  function toggleDone(next: boolean) {
    setDone(next);
    if (!occ) return;
    void attempt(() => setOccurrence(repo, occ, { done: next })).then((ok) => {
      if (!ok) setDone(!next);
    });
  }

  const unknownZone = !allDay && tz !== null && !isTimeZone(tz);
  const foreignZone = !allDay && tz !== null && tz !== deviceTz && !unknownZone;

  return (
    <div className="modal-backdrop">
      <form
        className="todo-editor event-editor"
        role="dialog"
        aria-modal="true"
        aria-label="编辑事项"
        ref={formRef}
        onSubmit={save}
        onKeyDown={trapTab}
        inert={scope !== null}
      >
        <label className="field">
          标题
          <input ref={titleRef} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="hit">
          <input type="checkbox" checked={allDay} onChange={(e) => toggleAllDay(e.target.checked)} />
          全天
        </label>
        {allDay ? (
          <div className="editor-row">
            <label className="field">
              日期
              <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </label>
            <label className="field">
              结束日期
              <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
            </label>
          </div>
        ) : (
          <>
            <div className="editor-row">
              <label className="field">
                开始日期
                <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
              </label>
              <label className="field">
                开始时间
                <input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
              </label>
            </div>
            <div className="editor-row">
              <label className="field">
                结束日期
                <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} />
              </label>
              <label className="field">
                结束时间
                <input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
              </label>
            </div>
            {unknownZone && (
              <div className="zone-notice">
                <p>这个事项的时区「{tz}」在这台设备上不可用</p>
                <button type="button" onClick={() => setTz(deviceTz)}>
                  改用本机时区
                </button>
              </div>
            )}
            {foreignZone && (
              <p className="muted" data-testid="event-zone">
                时区：{zoneLabel(tz, `${startDate}T${startTime || '00:00'}`)}
              </p>
            )}
          </>
        )}
        <div className="editor-row">
          <label className="hit">
            <input type="checkbox" checked={important} onChange={(e) => setImportant(e.target.checked)} />
            重要
          </label>
          <label className="hit">
            <input type="checkbox" checked={done} onChange={(e) => toggleDone(e.target.checked)} />
            已完成
          </label>
        </div>
        <RepeatFields
          value={rule}
          startDate={seriesStart}
          onChange={(r) => {
            setRule(r);
            setRepeatTouched(true);
          }}
        />
        <label className="field">
          备注
          <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <WriteError error={error} />
        <div className="editor-actions">
          <button type="submit" className="primary" disabled={busy}>
            保存
          </button>
          <button type="button" onClick={onClose} disabled={busy}>
            取消
          </button>
          {existing && (
            <button type="button" className="danger" disabled={busy} onClick={remove}>
              删除
            </button>
          )}
        </div>
      </form>
      {scope === 'save' && (
        <ScopeDialog
          label="修改范围"
          choices={[
            { label: '只改这一次', onChoose: saveOnce },
            { label: '修改全部', onChoose: saveAll },
          ]}
          onCancel={() => setScope(null)}
        />
      )}
      {scope === 'delete' && existing && occ && (
        <ScopeDialog
          label="删除范围"
          choices={[
            {
              label: '仅删除这一次',
              danger: true,
              onChoose: () => {
                setScope(null);
                void run(() => setOccurrence(repo, occ, { cancelled: true }));
              },
            },
            {
              label: '删除整个重复事项',
              danger: true,
              onChoose: () => {
                setScope(null);
                void run(() => repo.remove('events', existing.id));
              },
            },
          ]}
          onCancel={() => setScope(null)}
        />
      )}
    </div>
  );
}
