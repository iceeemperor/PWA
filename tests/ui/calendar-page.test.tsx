// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import { occurrences, type Occurrence } from '../../src/calendar/expand';
import { setOccurrence } from '../../src/calendar/occurrence-writes';
import type { EventRecord } from '../../src/domain/types';
import { journalDays, monthGrid } from '../../src/calendar/month';
import { CalendarPage } from '../../src/ui/CalendarPage';
import { createTestServices } from '../helpers/ui-services';

// 2026-11-23 12:00 in Asia/Shanghai (the device zone fixed in vitest.config.ts).
const NOW = '2026-11-23T04:00:00Z';

let s: Services;
let onDayChange: ReturnType<typeof vi.fn<(d: string) => void>>;
let onNewEvent: ReturnType<typeof vi.fn<(d: string) => void>>;
let onOpenEvent: ReturnType<typeof vi.fn<(e: EventRecord) => void>>;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  s = await createTestServices();
  onDayChange = vi.fn<(d: string) => void>();
  onNewEvent = vi.fn<(d: string) => void>();
  onOpenEvent = vi.fn<(e: EventRecord) => void>();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const onOpenJournal = vi.fn<(d: string) => void>();
const page = (day: string) => (
  <CalendarPage services={s} day={day} onDayChange={onDayChange} onNewEvent={onNewEvent} onOpenEvent={onOpenEvent} onOpenJournal={onOpenJournal} />
);
const renderPage = (day = '2026-11-23') => render(page(day));

it('shows the month title, weekday header 一…日, and marks today and the selected day', () => {
  renderPage('2026-11-25');
  expect(screen.getByText('2026年11月')).toBeInTheDocument();
  expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['一', '二', '三', '四', '五', '六', '日']);
  expect(screen.getByRole('button', { name: '11月23日' })).toHaveAttribute('aria-current', 'date');
  expect(screen.getByRole('button', { name: '11月25日' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: '11月24日' })).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByRole('button', { name: '11月24日' })).not.toHaveAttribute('aria-current');
});

it('moves between months with 上个月 / 下个月 and back with 今天', async () => {
  renderPage('2026-11-30');
  await userEvent.click(screen.getByRole('button', { name: '下个月' }));
  expect(onDayChange).toHaveBeenLastCalledWith('2026-12-30');
  await userEvent.click(screen.getByRole('button', { name: '上个月' }));
  expect(onDayChange).toHaveBeenLastCalledWith('2026-10-30');
  await userEvent.click(screen.getByRole('button', { name: '今天' }));
  expect(onDayChange).toHaveBeenLastCalledWith('2026-11-23');
});

it('clamps the day to the length of the target month', async () => {
  renderPage('2026-01-31');
  await userEvent.click(screen.getByRole('button', { name: '下个月' }));
  expect(onDayChange).toHaveBeenLastCalledWith('2026-02-28');
});

it('the shown month follows day', () => {
  const { rerender } = renderPage('2026-11-23');
  rerender(page('2027-01-05'));
  expect(screen.getByText('2027年1月')).toBeInTheDocument();
});

it('a day with events shows a dot and a count in its name; selecting it lists the events with their time', async () => {
  await s.repo.create('events', { title: '会议', all_day: false, starts_at: '2026-11-23T09:00', tz: 'Asia/Shanghai' });
  await s.repo.create('events', { title: '生日', starts_at: '2026-11-23' });
  renderPage('2026-11-23');
  const cell = await screen.findByRole('button', { name: '11月23日，有 2 个事项' });
  expect(within(cell).getAllByTestId('event-dot')).toHaveLength(2);
  const list = screen.getByRole('list', { name: '11月23日的事项' });
  const items = within(list).getAllByRole('listitem');
  expect(items[0]).toHaveTextContent('全天');
  expect(items[0]).toHaveTextContent('生日');
  expect(items[1]).toHaveTextContent('09:00');
  expect(items[1]).toHaveTextContent('会议');
});

it('clicking a day calls onDayChange; clicking an event calls onOpenEvent', async () => {
  const e = await s.repo.create('events', { title: '会议', starts_at: '2026-11-23' });
  renderPage('2026-11-23');
  await userEvent.click(screen.getByRole('button', { name: '11月24日' }));
  expect(onDayChange).toHaveBeenCalledWith('2026-11-24');
  await userEvent.click(await screen.findByRole('button', { name: /会议/ }));
  expect(onOpenEvent).toHaveBeenCalledWith(expect.objectContaining({ id: e.id }));
});

it('an empty day says so', async () => {
  renderPage('2026-11-23');
  expect(await screen.findByText('这一天没有事项')).toBeInTheDocument();
});

it('shows the zone name after the time when the event zone differs from the device zone', async () => {
  await s.repo.create('events', { title: '纽约会', all_day: false, starts_at: '2026-11-22T20:00', tz: 'America/New_York' }); // 09:00 on 11-23 Shanghai
  await s.repo.create('events', { title: '本地会', all_day: false, starts_at: '2026-11-23T10:00', tz: 'Asia/Shanghai' });
  renderPage('2026-11-23');
  const ny = (await screen.findByText('纽约会')).closest('li')!;
  expect(ny).toHaveTextContent('09:00');
  expect(ny.querySelector('.event-tz')).not.toBeNull();
  expect(screen.getByText('本地会').closest('li')!.querySelector('.event-tz')).toBeNull();
});

it('an unknown event zone still shows, with its stored time and the zone id', async () => {
  // The repo refuses an unknown zone, but a synced record from a newer device can carry one.
  const real = await s.repo.create('events', { title: '火星', all_day: false, starts_at: '2026-11-23T09:15', tz: 'Asia/Shanghai' });
  vi.spyOn(s.repo, 'list').mockResolvedValue([{ ...real, tz: 'Mars/Base' }] as never);
  renderPage('2026-11-23');
  const li = (await screen.findByText('火星')).closest('li')!;
  expect(li).toHaveTextContent('09:15');
  expect(li.querySelector('.event-tz')).toHaveTextContent('Mars/Base');
});

it('an important and done event is struck through on the calendar and in the list', async () => {
  await s.repo.create('events', { title: '交报告', starts_at: '2026-11-23', important: true, done: true });
  await s.repo.create('events', { title: '普通', starts_at: '2026-11-23', done: true });
  renderPage('2026-11-23');
  const title = await screen.findByText('交报告');
  expect(title).toHaveClass('done-important');
  expect(screen.getByText('普通')).not.toHaveClass('done-important');
  const cell = screen.getByRole('button', { name: '11月23日，有 2 个事项，其中 2 个已完成' });
  const dots = within(cell).getAllByTestId('event-dot');
  expect(dots.filter((d) => d.classList.contains('done-important'))).toHaveLength(1);
  expect(dots.filter((d) => d.classList.contains('important'))).toHaveLength(1);
});

it('does not show trashed events', async () => {
  const e = await s.repo.create('events', { title: '已删', starts_at: '2026-11-23' });
  await s.repo.remove('events', e.id);
  renderPage('2026-11-23');
  expect(await screen.findByText('这一天没有事项')).toBeInTheDocument();
  expect(screen.queryByText('已删')).toBeNull();
});

it('新建事项 calls onNewEvent with the selected day', async () => {
  renderPage('2026-11-25');
  await userEvent.click(screen.getByRole('button', { name: '新建事项' }));
  expect(onNewEvent).toHaveBeenCalledWith('2026-11-25');
});

it('fits 360px: the grid has no horizontal scroll', () => {
  const css = readFileSync('src/ui/styles.css', 'utf8');
  expect(css).toMatch(/\.month-grid\s*\{[^}]*grid-template-columns:\s*repeat\(7,\s*minmax\(0,\s*1fr\)\)/);
  expect(css).toMatch(/\.day-cell\s*\{[^}]*min-height:\s*44px/);
});

it('the day cell name says how many events are done', async () => {
  await s.repo.create('events', { title: 'a', starts_at: '2026-11-23', done: true });
  await s.repo.create('events', { title: 'b', starts_at: '2026-11-23' });
  renderPage('2026-11-23');
  expect(await screen.findByRole('button', { name: '11月23日，有 2 个事项，其中 1 个已完成' })).toBeInTheDocument();
});

it('the done-important dot has a line through it and the important dot uses the brand colour', () => {
  const css = readFileSync('src/ui/styles.css', 'utf8');
  expect(css).toMatch(/\.event-dot\.done-important::after\s*\{[^}]*height:/);
  expect(css).toMatch(/\.event-dot\.important\s*\{[^}]*var\(--brand\)/);
});

it('12月 → 1月 wraps the year', async () => {
  renderPage('2026-12-15');
  await userEvent.click(screen.getByRole('button', { name: '下个月' }));
  expect(onDayChange).toHaveBeenLastCalledWith('2027-01-15');
});

it('上个月 from January wraps back to December', async () => {
  renderPage('2027-01-15');
  await userEvent.click(screen.getByRole('button', { name: '上个月' }));
  expect(onDayChange).toHaveBeenLastCalledWith('2026-12-15');
});

it('clamps to 29 February in a leap year', async () => {
  renderPage('2028-01-31');
  await userEvent.click(screen.getByRole('button', { name: '下个月' }));
  expect(onDayChange).toHaveBeenLastCalledWith('2028-02-29');
});

it('a repeating event shows on each of its days; clicking one calls onOpenOccurrence with that occurrence', async () => {
  const e = await s.repo.create('events', { title: '周会', all_day: false, starts_at: '2026-11-02T10:00', tz: 'Asia/Shanghai', rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO' });
  const onOpenOccurrence = vi.fn<(o: Occurrence) => void>();
  render(<CalendarPage services={s} day="2026-11-23" onDayChange={onDayChange} onNewEvent={onNewEvent} onOpenEvent={onOpenEvent} onOpenOccurrence={onOpenOccurrence} onOpenJournal={onOpenJournal} />);
  for (const d of ['11月2日', '11月9日', '11月16日', '11月23日', '11月30日']) expect(await screen.findByRole('button', { name: `${d}，有 1 个事项` })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '11月24日' })).toBeInTheDocument();
  const item = within(screen.getByRole('list', { name: '11月23日的事项' })).getByRole('listitem');
  expect(item).toHaveTextContent('10:00');
  await userEvent.click(within(item).getByRole('button', { name: /周会/ }));
  expect(onOpenOccurrence).toHaveBeenCalledWith(expect.objectContaining({ occurrenceDate: '2026-11-23', event: expect.objectContaining({ id: e.id }) }));
  expect(onOpenEvent).not.toHaveBeenCalled();
});

it('without onOpenOccurrence, clicking an occurrence opens its event', async () => {
  const e = await s.repo.create('events', { title: '周会', starts_at: '2026-11-02', rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO' });
  renderPage('2026-11-23');
  await userEvent.click(await screen.findByRole('button', { name: /周会/ }));
  expect(onOpenEvent).toHaveBeenCalledWith(expect.objectContaining({ id: e.id }));
});

it("an occurrence's override shows live: a ticked one is struck and counted, a cancelled one disappears, a renamed one shows its title", async () => {
  const e = await s.repo.create('events', { title: '晨跑', starts_at: '2026-11-01', important: true, rrule: 'FREQ=DAILY;INTERVAL=1' });
  renderPage('2026-11-23');
  await screen.findByRole('button', { name: '11月23日，有 1 个事项' });
  const occ = (date: string) => occurrences(e, [], date, date)[0];
  await setOccurrence(s.repo, occ('2026-11-23'), { done: true });
  await setOccurrence(s.repo, occ('2026-11-24'), { cancelled: true });
  await setOccurrence(s.repo, occ('2026-11-25'), { title: '慢跑' });
  const cell = await screen.findByRole('button', { name: '11月23日，有 1 个事项，其中 1 个已完成' });
  expect(within(cell).getByTestId('event-dot')).toHaveClass('done-important');
  expect(screen.getByText('晨跑')).toHaveClass('done-important');
  expect(screen.getByRole('button', { name: '11月24日' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '11月22日，有 1 个事项' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '11月25日，有 1 个事项' })).toBeInTheDocument();
});

it('days with a live journal entry show a dot and say so in their label; trashed entries do not count', async () => {
  await s.repo.create('journal', { date: '2026-11-10', body: '好天气' });
  const gone = await s.repo.create('journal', { date: '2026-11-11', body: '删掉的' });
  await s.repo.remove('journal', gone.id);
  renderPage('2026-11-23');
  expect(await screen.findByRole('button', { name: '11月10日，有日记' })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: '11月11日' })).toBeInTheDocument();
  expect(screen.getAllByTestId('journal-dot')).toHaveLength(1);
});

it('the selected day shows 日记：<第一行> or 写日记, and tapping it opens that day in 日记', async () => {
  await s.repo.create('journal', { date: '2026-11-10', body: '\n  好天气\n第二行' });
  const { rerender } = renderPage('2026-11-10');
  await userEvent.click(await screen.findByRole('button', { name: '日记：好天气' }));
  expect(onOpenJournal).toHaveBeenLastCalledWith('2026-11-10');
  rerender(page('2026-11-12'));
  await userEvent.click(await screen.findByRole('button', { name: '写日记' }));
  expect(onOpenJournal).toHaveBeenLastCalledWith('2026-11-12');
});

it('a day whose entry has no first line to show says 日记, not 写日记', async () => {
  await s.repo.create('journal', { date: '2026-11-10', body: '   \n\t' });
  await s.repo.create('journal', { date: '2026-11-11', body: '---\n' });
  const { rerender } = renderPage('2026-11-10');
  await userEvent.click(await screen.findByRole('button', { name: '日记' }));
  expect(onOpenJournal).toHaveBeenLastCalledWith('2026-11-10');
  expect(screen.queryByRole('button', { name: '写日记' })).toBeNull();
  rerender(page('2026-11-11'));
  expect(await screen.findByRole('button', { name: /^日记/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '写日记' })).toBeNull();
});

it('rendering the month with 1000 journal entries, until the journal dot shows, takes under 100 ms', async () => {
  const body = '今天发生了很多事情，写下来留个记录。'.repeat(20); // a few hundred characters
  for (let i = 0; i < 1000; i++) {
    await s.repo.create('journal', { date: new Date(Date.UTC(2024, 2, 1 + i)).toISOString().slice(0, 10), body });
  }
  const timeOnce = async (): Promise<number> => {
    const t0 = performance.now();
    const view = renderPage('2026-11-23');
    await screen.findAllByTestId('journal-dot', undefined, { interval: 1 });
    const ms = performance.now() - t0;
    view.unmount();
    return ms;
  };
  // A warm-up (JIT, first IndexedDB read), then the best of 3, so one GC pause or a busy machine can't fail it.
  await timeOnce();
  let ms = Infinity;
  for (let k = 0; k < 3; k++) ms = Math.min(ms, await timeOnce());
  expect(ms).toBeLessThan(100);
}, 60000);
