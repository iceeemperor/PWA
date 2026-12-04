import type { groupTotals } from '../records/totals';
import { useWideScreen } from './useWideScreen';

const SIZE = 160;
const R = 60;
const WIDTH = 28;
const CIRCLE = 2 * Math.PI * R;

/** A share as a whole percentage; a share too small to round up still says it is there. */
export function percent(share: number): string {
  const p = Math.round(share * 100);
  return p === 0 ? '<1%' : `${p}%`;
}

export interface DonutChartProps {
  groups: ReturnType<typeof groupTotals>;
  /** An amount as shown (with the sum column's unit). */
  format: (x: number) => string;
}

/**
 * The share of each group (design 7.2): one slice per positive group; the list beside it (wide) or below it (narrow)
 * names every group with its share and amount, biggest first. A negative group is listed without a share and not
 * drawn; with nothing positive there is no ring, only the list and 没有可以画的数. A total too big to be a number (an
 * overflow to ±Infinity, or NaN) is listed but neither drawn nor counted in the shares.
 */
export function DonutChart({ groups, format }: DonutChartProps) {
  const wide = useWideScreen();
  // Shares over the positive, finite groups only, so an overflowed group cannot turn every share into NaN.
  const positive = groups.filter((g) => Number.isFinite(g.total) && g.total > 0);
  const whole = positive.reduce((a, g) => a + g.total, 0);
  const shares = new Map(positive.map((g) => [g.key, g.total / whole] as const));
  const shareText = (g: (typeof groups)[number]) => {
    const share = shares.get(g.key);
    return share === undefined ? '' : percent(share);
  };
  const text = (g: (typeof groups)[number]) => [g.label, shareText(g), format(g.total)].filter((x) => x !== '').join(' ');
  // Each slice starts where the one before it ended, from 12 o'clock clockwise.
  let offset = 0;
  return (
    <div className={`donut ${wide ? 'donut-side' : 'donut-below'}`}>
      {positive.length > 0 ? (
        <svg role="img" aria-label={`圆环图：${groups.map(text).join('，')}`} viewBox={`0 0 ${SIZE} ${SIZE}`} className="donut-ring">
          {positive.map((g) => {
            const len = shares.get(g.key)! * CIRCLE;
            const slice = (
              <circle
                key={g.key}
                className={`donut-slice slice-${g.color}`}
                cx={SIZE / 2}
                cy={SIZE / 2}
                r={R}
                fill="none"
                strokeWidth={WIDTH}
                strokeDasharray={`${len} ${CIRCLE - len}`}
                strokeDashoffset={-offset}
                transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
              >
                <title>{text(g)}</title>
              </circle>
            );
            offset += len;
            return slice;
          })}
        </svg>
      ) : (
        <p className="muted donut-empty">没有可以画的数</p>
      )}
      <ul className="donut-legend" aria-label="分类合计">
        {groups.map((g) => (
          <li key={g.key}>
            <span className={`donut-swatch slice-${g.color}`} aria-hidden="true" />
            <span className="donut-text">
              <span className="donut-line">
                <span className={`donut-name${g.key === 'none' || g.key.startsWith('u:') ? ' rec-raw' : ''}`}>{g.label}</span>
                <span className="donut-share">{shareText(g)}</span>
              </span>
              <span className="donut-amount">{format(g.total)}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
