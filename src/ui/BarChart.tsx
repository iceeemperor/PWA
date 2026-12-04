import { monthDay } from '../records/cells';
import type { periodTotals } from '../records/totals';

const W = 360;
const TOP = 8;
const PLOT = 150;
const H = TOP + PLOT + 22;

/** A period's full name from its key: 2026年11月 for a month (YYYY-MM), 11月23日那周 for a week (its Monday). */
export function periodName(key: string): string {
  if (key.length === 7) return `${Number(key.slice(0, 4))}年${Number(key.slice(5, 7))}月`;
  return `${monthDay(key)}那周`;
}

export interface BarChartProps {
  periods: ReturnType<typeof periodTotals>;
  /** An amount as shown (with the sum column's unit). */
  format: (x: number) => string;
  period: 'week' | 'month';
  /** Show the periods before / after these; `atLatest` turns 后 off (the last period holds today). */
  onOlder: () => void;
  onNewer: () => void;
  atLatest: boolean;
}

/**
 * One bar per period (design 7.3), oldest on the left. A negative period goes down from the zero line in a lighter
 * colour; a total too big to be a number draws no bar. Weekly labels are written under every other bar so they do not run into each other.
 */
export function BarChart({ periods, format, period, onOlder, onNewer, atLatest }: BarChartProps) {
  // A total that overflowed (±Infinity or NaN) is not drawn and does not set the scale.
  const finite = periods.map((p) => p.total).filter((x) => Number.isFinite(x));
  const max = Math.max(0, ...finite);
  const min = Math.min(0, ...finite);
  const range = max - min || 1;
  // All zero (or nothing drawable): the zero line sits at the bottom.
  const zero = max === 0 && min === 0 ? TOP + PLOT : TOP + (max / range) * PLOT;
  const step = W / Math.max(periods.length, 1);
  const unit = period === 'week' ? '周' : '个月';
  const n = periods.length;
  return (
    <div className="bars">
      <svg
        role="img"
        aria-label={`柱状图：${periods.map((p) => `${periodName(p.key)} ${format(p.total)}`).join('，')}`}
        viewBox={`0 0 ${W} ${H}`}
        className="bars-chart"
      >
        {periods.map((p, i) => {
          if (!Number.isFinite(p.total)) return null;
          const h = (Math.abs(p.total) / range) * PLOT;
          return (
            <rect
              key={p.key}
              className={p.total < 0 ? 'bar bar-neg' : 'bar'}
              x={i * step + step * 0.15}
              width={step * 0.7}
              y={p.total < 0 ? zero : zero - h}
              height={h}
            >
              <title>{`${periodName(p.key)} ${format(p.total)}`}</title>
            </rect>
          );
        })}
        <line className="bar-zero" x1={0} x2={W} y1={zero} y2={zero} />
        {periods.map((p, i) =>
          period === 'week' && (n - 1 - i) % 2 === 1 ? null : (
            <text key={p.key} className="bar-label" x={i * step + step / 2} y={H - 6} textAnchor="middle">
              {p.label}
            </text>
          ),
        )}
      </svg>
      <div className="bars-paging">
        <button type="button" aria-label={`前 12 ${unit}`} onClick={onOlder}>
          ←
        </button>
        <button type="button" aria-label={`后 12 ${unit}`} disabled={atLatest} onClick={onNewer}>
          →
        </button>
      </div>
    </div>
  );
}
