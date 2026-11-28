import type { ChangeEvent } from 'react';
import { WEEKDAYS, type Freq, type Recurrence, type Weekday } from '../calendar/rrule-subset';

export interface RepeatFieldsProps {
  /** The rule as the form stands, or null for 不重复. It may be invalid while the user edits (no weekday, empty number). */
  value: Recurrence | null;
  /** The series' first day (`YYYY-MM-DD`): the weekday preselected for 每周 and the X of 每月 X 日. */
  startDate: string;
  onChange: (r: Recurrence | null) => void;
}

const FREQ_OPTIONS: { value: Freq | ''; label: string }[] = [
  { value: '', label: '不重复' },
  { value: 'DAILY', label: '每天' },
  { value: 'WEEKLY', label: '每周' },
  { value: 'MONTHLY', label: '每月' },
  { value: 'YEARLY', label: '每年' },
];
const UNIT: Record<Freq, string> = { DAILY: '天', WEEKLY: '周', MONTHLY: '月', YEARLY: '年' };
const DAY_NAMES: Record<Weekday, string> = { MO: '一', TU: '二', WE: '三', TH: '四', FR: '五', SA: '六', SU: '日' };

/** The weekday of a `YYYY-MM-DD`, or Monday when the date is not filled in. */
function weekdayOf(date: string): Weekday {
  const m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(date);
  if (!m) return 'MO';
  const js = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay(); // 0 = Sunday
  return WEEKDAYS[(js + 6) % 7];
}

/** A number input's value as a number; empty is NaN, which recurrenceProblem refuses. */
const numberOf = (e: ChangeEvent<HTMLInputElement>): number => (e.target.value === '' ? NaN : Number(e.target.value));
/** What a number input shows: nothing for a value that is not a positive number, so clearing the field stays clear. */
const shown = (n: number | null): number | '' => (n !== null && Number.isFinite(n) && n > 0 ? n : '');

type End = 'never' | 'until' | 'count';

/**
 * The repeat settings of an event (plan decision 2): 重复, 每 N 天/周/月/年, the weekdays for 每周, 每月 X 日 for 每月,
 * and 结束. Reports a Recurrence for `formatRecurrence`; it does not validate (the editor does, on save).
 */
export function RepeatFields({ value, startDate, onChange }: RepeatFieldsProps) {
  function setFreq(next: string) {
    if (next === '') return onChange(null);
    const freq = next as Freq;
    onChange({
      freq,
      interval: value?.interval ?? 1,
      byDay: freq === 'WEEKLY' ? (value?.freq === 'WEEKLY' && value.byDay ? value.byDay : [weekdayOf(startDate)]) : null,
      byMonthDay: freq === 'MONTHLY' && value?.freq === 'MONTHLY' ? value.byMonthDay : null,
      until: value?.until ?? null,
      count: value?.count ?? null,
    });
  }

  if (value === null) {
    return (
      <div className="repeat-fields">
        <label className="field">
          重复
          <select value="" onChange={(e) => setFreq(e.target.value)}>
            {FREQ_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    );
  }

  const r = value;
  const end: End = r.until !== null ? 'until' : r.count !== null ? 'count' : 'never';
  const days = r.byDay ?? [];

  function toggleDay(d: Weekday) {
    const set = new Set(days);
    if (set.has(d)) set.delete(d);
    else set.add(d);
    onChange({ ...r, byDay: WEEKDAYS.filter((w) => set.has(w)) });
  }

  function setEnd(next: End) {
    if (next === 'never') onChange({ ...r, until: null, count: null });
    else if (next === 'until') onChange({ ...r, until: r.until ?? startDate, count: null });
    else onChange({ ...r, until: null, count: r.count ?? 10 });
  }

  const monthDay = r.byMonthDay ?? (Number(startDate.slice(8, 10)) || null);

  return (
    <div className="repeat-fields">
      <div className="editor-row">
        <label className="field">
          重复
          <select value={r.freq} onChange={(e) => setFreq(e.target.value)}>
            {FREQ_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <div className="repeat-interval">
          <span>每</span>
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={99}
            step={1}
            aria-label="重复间隔"
            value={shown(r.interval)}
            onChange={(e) => onChange({ ...r, interval: numberOf(e) })}
          />
          <span>{UNIT[r.freq]}</span>
        </div>
      </div>
      {r.freq === 'WEEKLY' && (
        <div className="weekday-buttons" role="group" aria-label="每周的哪几天">
          {WEEKDAYS.map((d) => (
            <button key={d} type="button" aria-pressed={days.includes(d)} onClick={() => toggleDay(d)}>
              {DAY_NAMES[d]}
            </button>
          ))}
        </div>
      )}
      {r.freq === 'MONTHLY' && monthDay !== null && <p className="muted">每月 {monthDay} 日</p>}
      <div className="editor-row">
        <label className="field">
          结束
          <select value={end} onChange={(e) => setEnd(e.target.value as End)}>
            <option value="never">永不</option>
            <option value="until">到某天</option>
            <option value="count">共几次</option>
          </select>
        </label>
        {end === 'until' && (
          <label className="field">
            最后一天
            <input type="date" value={r.until ?? ''} onChange={(e) => onChange({ ...r, until: e.target.value === '' ? startDate : e.target.value })} />
          </label>
        )}
        {end === 'count' && (
          <div className="repeat-interval">
            <span>共</span>
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={999}
              step={1}
              aria-label="次数"
              value={shown(r.count)}
              onChange={(e) => onChange({ ...r, count: numberOf(e) })}
            />
            <span>次</span>
          </div>
        )}
      </div>
    </div>
  );
}
