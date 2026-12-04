import { RECORD_COLORS } from '../domain/types';
import type { RecordColor } from '../domain/types';

export const COLOR_LABELS: Record<RecordColor, string> = {
  green: '绿色',
  red: '红色',
  blue: '蓝色',
  yellow: '黄色',
  orange: '橙色',
  purple: '紫色',
  gray: '灰色',
  teal: '青色',
};

/** A stored colour name this app knows, else null (another device may have written one it does not). */
export function knownColor(c: unknown): RecordColor | null {
  return RECORD_COLORS.includes(c as RecordColor) ? (c as RecordColor) : null;
}

/** The eight record colours as swatches, plus 不涂色 to clear (unless `noClear`). Picking calls `onPick` at once. */
export function ColorPicker({
  value,
  onPick,
  label = '选颜色',
  noClear = false,
}: {
  value: RecordColor | null;
  onPick: (c: RecordColor | null) => void;
  label?: string;
  noClear?: boolean;
}) {
  return (
    <div className="color-picker" role="group" aria-label={label}>
      {RECORD_COLORS.map((c) => (
        <button key={c} type="button" className={`swatch rec-${c}`} aria-label={COLOR_LABELS[c]} aria-pressed={value === c} onClick={() => onPick(c)} />
      ))}
      {!noClear && (
        <button type="button" className="swatch-clear" aria-pressed={value === null} onClick={() => onPick(null)}>
          不涂色
        </button>
      )}
    </div>
  );
}
