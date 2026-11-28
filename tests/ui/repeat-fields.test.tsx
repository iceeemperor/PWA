// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { formatRecurrence, type Recurrence } from '../../src/calendar/rrule-subset';
import { RepeatFields } from '../../src/ui/RepeatFields';

/** A controlled RepeatFields; `seen` gets every value it reports. */
function Harness({ initial, startDate, seen }: { initial: Recurrence | null; startDate: string; seen: (r: Recurrence | null) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <RepeatFields
      value={value}
      startDate={startDate}
      onChange={(r) => {
        seen(r);
        setValue(r);
      }}
    />
  );
}

const mount = (initial: Recurrence | null = null, startDate = '2026-11-25') => {
  const seen = vi.fn<(r: Recurrence | null) => void>();
  render(<Harness initial={initial} startDate={startDate} seen={seen} />);
  const last = () => {
    const r = seen.mock.lastCall?.[0];
    return r ? formatRecurrence(r) : r;
  };
  return { seen, last };
};
const choose = (label: string, option: string) => userEvent.selectOptions(screen.getByLabelText(label), option);

it('offers 不重复 / 每天 / 每周 / 每月 / 每年 and starts at 不重复 with nothing else shown', () => {
  mount();
  const select = screen.getByLabelText('重复');
  expect(Array.from((select as HTMLSelectElement).options, (o) => o.text)).toEqual(['不重复', '每天', '每周', '每月', '每年']);
  expect(select).toHaveDisplayValue('不重复');
  expect(screen.queryByLabelText('结束')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('每天 gives a daily rule with interval 1 and no end', async () => {
  const { last } = mount();
  await choose('重复', '每天');
  expect(last()).toBe('FREQ=DAILY;INTERVAL=1');
  expect(screen.getByText('天')).toBeInTheDocument();
  expect(screen.getByLabelText('结束')).toHaveDisplayValue('永不');
});

it('switching to 每周 preselects the start date weekday', async () => {
  // 2026-11-25 is a Wednesday.
  const { last } = mount();
  await choose('重复', '每周');
  expect(last()).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=WE');
  expect(screen.getByRole('button', { name: '三' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: '一' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['一', '二', '三', '四', '五', '六', '日']);
});

it('weekday toggles keep MO..SU order and may be emptied (the editor refuses that on save)', async () => {
  const { last } = mount();
  await choose('重复', '每周');
  await userEvent.click(screen.getByRole('button', { name: '日' }));
  await userEvent.click(screen.getByRole('button', { name: '一' }));
  expect(last()).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,SU');
  for (const d of ['一', '三', '日']) await userEvent.click(screen.getByRole('button', { name: d }));
  expect(last()).toBe('FREQ=WEEKLY;INTERVAL=1;BYDAY=');
});

it('每月 shows 每月 X 日 from the start date', async () => {
  const { last } = mount(null, '2026-11-09');
  await choose('重复', '每月');
  expect(last()).toBe('FREQ=MONTHLY;INTERVAL=1');
  expect(screen.getByText('每月 9 日')).toBeInTheDocument();
});

it('the interval is 每 N 周, a number from 1 to 99', async () => {
  const { last } = mount();
  await choose('重复', '每周');
  const n = screen.getByLabelText('重复间隔');
  expect(n).toHaveAttribute('type', 'number');
  expect(n).toHaveAttribute('min', '1');
  expect(n).toHaveAttribute('max', '99');
  expect(screen.getByText('每')).toBeInTheDocument();
  expect(screen.getByText('周')).toBeInTheDocument();
  fireEvent.change(n, { target: { value: '3' } });
  expect(last()).toBe('FREQ=WEEKLY;INTERVAL=3;BYDAY=WE');
});

it('结束 can be 到某天 (a date) or 共几次 (1 to 999)', async () => {
  const { last } = mount();
  await choose('重复', '每天');
  const end = screen.getByLabelText('结束');
  expect(Array.from((end as HTMLSelectElement).options, (o) => o.text)).toEqual(['永不', '到某天', '共几次']);
  await choose('结束', '到某天');
  const until = screen.getByLabelText('最后一天');
  expect(until).toHaveAttribute('type', 'date');
  fireEvent.change(until, { target: { value: '2026-12-31' } });
  expect(last()).toBe('FREQ=DAILY;INTERVAL=1;UNTIL=20261231');
  await choose('结束', '共几次');
  const count = screen.getByLabelText('次数');
  expect(count).toHaveAttribute('min', '1');
  expect(count).toHaveAttribute('max', '999');
  fireEvent.change(count, { target: { value: '12' } });
  expect(last()).toBe('FREQ=DAILY;INTERVAL=1;COUNT=12');
  await choose('结束', '永不');
  expect(last()).toBe('FREQ=DAILY;INTERVAL=1');
});

it('shows a stored rule and 不重复 reports null', async () => {
  const { seen } = mount({ freq: 'YEARLY', interval: 2, byDay: null, byMonthDay: null, until: null, count: 5 });
  expect(screen.getByLabelText('重复')).toHaveDisplayValue('每年');
  expect(screen.getByLabelText('重复间隔')).toHaveValue(2);
  expect(screen.getByLabelText('次数')).toHaveValue(5);
  await choose('重复', '不重复');
  expect(seen).toHaveBeenLastCalledWith(null);
});
