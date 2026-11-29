// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import { occurrences, type Occurrence } from '../../src/calendar/expand';
import { setOccurrence } from '../../src/calendar/occurrence-writes';
import { LocalWriteError } from '../../src/data/repo';
import type { EventRecord } from '../../src/domain/types';
import { EventEditor } from '../../src/ui/EventEditor';
import { createTestServices } from '../helpers/ui-services';

let repo: Services['repo'];
let db: Services['db'];
let close: ReturnType<typeof vi.fn<() => void>>;

beforeEach(async () => {
  const s = await createTestServices();
  repo = s.repo;
  db = s.db;
  close = vi.fn<() => void>();
});
afterEach(() => vi.restoreAllMocks());

const open = (initial: Parameters<typeof EventEditor>[0]['initial'] = { date: '2026-11-24' }) =>
  render(<EventEditor repo={repo} initial={initial} onClose={close} />);
const save = () => userEvent.click(screen.getByRole('button', { name: '保存' }));
const setValue = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('creates an all-day event on the given day by default', async () => {
  open();
  await userEvent.type(screen.getByLabelText('标题'), '体检');
  await save();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(await repo.list('events')).toMatchObject([{ title: '体检', all_day: true, starts_at: '2026-11-24', tz: null, rrule: null }]);
});

it('focuses the title on open and closes on Escape and 取消 without saving', async () => {
  open();
  expect(screen.getByLabelText('标题')).toHaveFocus();
  await userEvent.type(screen.getByLabelText('标题'), 'x');
  await userEvent.keyboard('{Escape}');
  expect(close).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole('button', { name: '取消' }));
  expect(close).toHaveBeenCalledTimes(2);
  expect(await repo.list('events')).toEqual([]);
});

it('unticking 全天 asks for times and stores local time plus the device zone', async () => {
  open();
  await userEvent.type(screen.getByLabelText('标题'), '开会');
  await userEvent.click(screen.getByLabelText('全天'));
  expect(screen.getByLabelText('开始时间')).toHaveValue('09:00');
  setValue('开始时间', '09:30');
  setValue('结束时间', '10:30');
  await save();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(await repo.list('events')).toMatchObject([
    { all_day: false, starts_at: '2026-11-24T09:30', ends_at: '2026-11-24T10:30', tz: 'Asia/Shanghai' },
  ]);
});

it('no end time means no end', async () => {
  open();
  await userEvent.type(screen.getByLabelText('标题'), '开会');
  await userEvent.click(screen.getByLabelText('全天'));
  await save();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(await repo.list('events')).toMatchObject([{ starts_at: '2026-11-24T09:00', ends_at: null }]);
});

it('ticking 全天 again keeps only the dates', async () => {
  const e = await repo.create('events', { title: 'a', all_day: false, starts_at: '2026-11-24T09:30', ends_at: '2026-11-25T10:00', tz: 'Asia/Shanghai' });
  open(e);
  await userEvent.click(screen.getByLabelText('全天'));
  await save();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(await repo.list('events')).toMatchObject([{ all_day: true, starts_at: '2026-11-24', ends_at: '2026-11-25', tz: null }]);
});

it('an end before the start is refused with 结束不能早于开始 and nothing is saved', async () => {
  open();
  await userEvent.type(screen.getByLabelText('标题'), '开会');
  await userEvent.click(screen.getByLabelText('全天'));
  setValue('结束时间', '08:00');
  await save();
  expect(await screen.findByRole('alert')).toHaveTextContent('结束不能早于开始');
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByLabelText('标题')).toHaveValue('开会');
  expect(await repo.list('events')).toEqual([]);
});

it('a blank title is refused with 请填写标题', async () => {
  open();
  await save();
  expect(await screen.findByRole('alert')).toHaveTextContent('请填写标题');
  expect(await repo.list('events')).toEqual([]);
});

it('any other invalid content says 填写的内容有误', async () => {
  open();
  await userEvent.type(screen.getByLabelText('标题'), 'x');
  await userEvent.click(screen.getByLabelText('全天'));
  setValue('开始时间', '');
  await save();
  expect(await screen.findByRole('alert')).toHaveTextContent('填写的内容有误');
});

it('a failed write says 保存失败 and keeps the form', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(repo, 'create').mockRejectedValue(new LocalWriteError('disk'));
  open();
  await userEvent.type(screen.getByLabelText('标题'), '体检');
  await save();
  expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
  expect(screen.getByLabelText('标题')).toHaveValue('体检');
  expect(close).not.toHaveBeenCalled();
});

it("editing keeps the event's own zone and shows it when it differs from the device", async () => {
  const e = await repo.create('events', { title: 'a', all_day: false, starts_at: '2026-11-24T09:30', tz: 'Europe/London' });
  open(e);
  expect(screen.getByLabelText('开始时间')).toHaveValue('09:30');
  expect(screen.getByTestId('event-zone')).toHaveTextContent(/GMT|伦敦|Europe\/London/);
  setValue('开始时间', '10:00');
  await save();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(await repo.list('events')).toMatchObject([{ starts_at: '2026-11-24T10:00', tz: 'Europe/London' }]);
});

it('shows no zone when the event is in the device zone', async () => {
  const e = await repo.create('events', { title: 'a', all_day: false, starts_at: '2026-11-24T09:30', tz: 'Asia/Shanghai' });
  open(e);
  expect(screen.queryByTestId('event-zone')).toBeNull();
});

it('important and done can be ticked; 删除 moves the event to the trash', async () => {
  const e = await repo.create('events', { title: 'a', starts_at: '2026-11-24' });
  const { unmount } = open(e);
  await userEvent.click(screen.getByLabelText('重要'));
  await userEvent.click(screen.getByLabelText('已完成'));
  await save();
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(await repo.list('events')).toMatchObject([{ important: true, done: true }]);
  unmount();
  open(e);
  await userEvent.click(screen.getByRole('button', { name: '删除' }));
  await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
  expect(await repo.list('events')).toEqual([]);
  expect(await repo.list('events', { trashed: true })).toHaveLength(1);
});

it('a new event has no 删除', () => {
  open();
  expect(screen.queryByRole('button', { name: '删除' })).toBeNull();
});

it('a new event does not repeat by default', () => {
  open();
  expect(screen.getByLabelText('重复')).toHaveDisplayValue('不重复');
});

it('saving only a title change does not overwrite a done change made underneath', async () => {
  const e = await repo.create('events', { title: 'a', starts_at: '2026-11-24' });
  open(e);
  await repo.update('events', e.id, { done: true });
  const t = screen.getByLabelText('标题');
  await userEvent.clear(t);
  await userEvent.type(t, 'b');
  await save();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(await repo.list('events')).toMatchObject([{ title: 'b', done: true }]);
});

it('saving with nothing changed writes nothing and closes', async () => {
  const e = await repo.create('events', { title: 'a', starts_at: '2026-11-24' });
  const spy = vi.spyOn(repo, 'update');
  open(e);
  await save();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(spy).not.toHaveBeenCalled();
});

it('an end date without an end time on a timed event is refused with 请填写结束时间', async () => {
  open();
  await userEvent.type(screen.getByLabelText('标题'), '开会');
  await userEvent.click(screen.getByLabelText('全天'));
  setValue('结束日期', '2026-11-25');
  await save();
  expect(await screen.findByRole('alert')).toHaveTextContent('请填写结束时间');
  expect(close).not.toHaveBeenCalled();
  expect(await repo.list('events')).toEqual([]);
});

it('returns focus to the opener on close and keeps Tab inside the dialog', async () => {
  const opener = document.createElement('button');
  document.body.appendChild(opener);
  opener.focus();
  const { unmount } = open();
  const buttons = screen.getAllByRole('button');
  buttons[buttons.length - 1].focus();
  await userEvent.tab();
  expect(screen.getByLabelText('标题')).toHaveFocus();
  await userEvent.tab({ shift: true });
  expect(screen.getAllByRole('button').at(-1)).toHaveFocus();
  unmount();
  expect(opener).toHaveFocus();
  opener.remove();
});

it('two quick submits create exactly one event', async () => {
  open();
  await userEvent.type(screen.getByLabelText('标题'), '体检');
  const form = screen.getByRole('dialog');
  fireEvent.submit(form);
  fireEvent.submit(form);
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(await repo.list('events')).toHaveLength(1);
});

// --- Stage 3: repeat settings and the 仅这一次 / 全部 scope ---

const WEEKLY_MO = 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO';
/** A weekly Monday 09:00–10:00 event from Monday 2026-11-23, in the device zone. */
const weekly = () =>
  repo.create('events', { title: '例会', all_day: false, starts_at: '2026-11-23T09:00', ends_at: '2026-11-23T10:00', tz: 'Asia/Shanghai', rrule: WEEKLY_MO });
const occurrenceOn = async (e: EventRecord, date: string): Promise<Occurrence> => {
  const [o] = occurrences(e, await repo.list('event_overrides'), date, date);
  return o;
};
const openOccurrence = (e: EventRecord, o: Occurrence) => render(<EventEditor repo={repo} initial={e} occurrence={o} onClose={close} />);
const retitle = async (t: string) => {
  const input = screen.getByLabelText('标题');
  await userEvent.clear(input);
  await userEvent.type(input, t);
};
const scope = (name: '修改范围' | '删除范围') => screen.getByRole('dialog', { name });
const choose = (name: '修改范围' | '删除范围', button: string) => userEvent.click(within(scope(name)).getByRole('button', { name: button }));

it('sets a weekly rule on Monday and Wednesday, every 2 weeks, ending after 10 times', async () => {
  open(); // 2026-11-24 is a Tuesday
  await userEvent.type(screen.getByLabelText('标题'), '游泳');
  await userEvent.selectOptions(screen.getByLabelText('重复'), '每周');
  setValue('重复间隔', '2');
  await userEvent.click(screen.getByRole('button', { name: '二' }));
  await userEvent.click(screen.getByRole('button', { name: '一' }));
  await userEvent.click(screen.getByRole('button', { name: '三' }));
  await userEvent.selectOptions(screen.getByLabelText('结束'), '共几次');
  setValue('次数', '10');
  await save();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(await repo.list('events')).toMatchObject([{ title: '游泳', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10' }]);
});

it('a weekly rule needs at least one weekday', async () => {
  open();
  await userEvent.type(screen.getByLabelText('标题'), '游泳');
  await userEvent.selectOptions(screen.getByLabelText('重复'), '每周');
  await userEvent.click(screen.getByRole('button', { name: '二' }));
  await save();
  expect(await screen.findByRole('alert')).toHaveTextContent('请至少选一天');
  expect(close).not.toHaveBeenCalled();
  expect(await repo.list('events')).toEqual([]);
});

it('a repeat rule the start date does not allow says 重复设置有误', async () => {
  open();
  await userEvent.type(screen.getByLabelText('标题'), '游泳');
  await userEvent.selectOptions(screen.getByLabelText('重复'), '每天');
  await userEvent.selectOptions(screen.getByLabelText('结束'), '到某天');
  setValue('最后一天', '2026-11-01');
  await save();
  expect(await screen.findByRole('alert')).toHaveTextContent('重复设置有误');
  expect(await repo.list('events')).toEqual([]);
});

it('editing an event that already repeats keeps its rule when only the title changes', async () => {
  const e = await weekly();
  const spy = vi.spyOn(repo, 'update');
  const { unmount } = open(e);
  expect(screen.getByLabelText('重复')).toHaveDisplayValue('每周');
  expect(screen.getByRole('button', { name: '一' })).toHaveAttribute('aria-pressed', 'true');
  await retitle('周会');
  await save();
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(spy.mock.calls[0][2]).toEqual({ title: '周会' });
  unmount();

  // The same through an occurrence and 修改全部.
  const now = (await repo.get('events', e.id))!;
  openOccurrence(now, await occurrenceOn(now, '2026-11-30'));
  await retitle('周例会');
  await save();
  await choose('修改范围', '修改全部');
  await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
  expect(spy.mock.calls[1][2]).toEqual({ title: '周例会' });
  expect(await repo.list('events')).toMatchObject([{ title: '周例会', rrule: WEEKLY_MO }]);
});

it('changing the repeat settings puts the new rule in the patch; 不重复 clears it', async () => {
  const e = await weekly();
  const { unmount } = open(e);
  await userEvent.click(screen.getByRole('button', { name: '五' }));
  await save();
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(await repo.get('events', e.id)).toMatchObject({ rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,FR' });
  unmount();
  open((await repo.get('events', e.id))!);
  await userEvent.selectOptions(screen.getByLabelText('重复'), '不重复');
  await save();
  await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
  expect(await repo.get('events', e.id)).toMatchObject({ rrule: null });
});

it('saving an occurrence asks 仅这一次 / 全部; 仅这一次 writes only the changed fields to the override', async () => {
  const e = await weekly();
  openOccurrence(e, await occurrenceOn(e, '2026-11-30'));
  expect(screen.getByLabelText('开始日期')).toHaveValue('2026-11-30');
  await retitle('例会（改）');
  setValue('开始时间', '09:30');
  await save();
  const dialog = scope('修改范围');
  expect(within(dialog).getAllByRole('button').map((b) => b.textContent)).toEqual(['只改这一次', '修改全部', '取消']);
  expect(close).not.toHaveBeenCalled();
  await choose('修改范围', '只改这一次');
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(await repo.list('event_overrides')).toMatchObject([
    { event_id: e.id, occurrence_date: '2026-11-30', title: '例会（改）', starts_at: '2026-11-30T09:30', ends_at: null, note: null, cancelled: false },
  ]);
  expect(await repo.get('events', e.id)).toMatchObject({ title: '例会', starts_at: '2026-11-23T09:00', rrule: WEEKLY_MO });
});

it('仅这一次 refuses settings that belong to the whole series', async () => {
  const e = await weekly();
  openOccurrence(e, await occurrenceOn(e, '2026-11-30'));
  await userEvent.click(screen.getByLabelText('重要'));
  await save();
  await choose('修改范围', '只改这一次');
  expect(await screen.findByRole('alert')).toHaveTextContent('「重要」只能选「修改全部」；只改这一次能改标题、日期、时间和备注');
  expect(close).not.toHaveBeenCalled();
  expect(await repo.list('event_overrides')).toEqual([]);
  expect(await repo.get('events', e.id)).toMatchObject({ important: false });
});

it('仅这一次 names every series-only setting that was changed', async () => {
  const e = await weekly();
  openOccurrence(e, await occurrenceOn(e, '2026-11-30'));
  await userEvent.click(screen.getByLabelText('全天'));
  await userEvent.click(screen.getByRole('button', { name: '五' }));
  await save();
  await choose('修改范围', '只改这一次');
  expect(await screen.findByRole('alert')).toHaveTextContent('「全天」「重复」只能选「修改全部」');
  expect(await repo.list('event_overrides')).toEqual([]);
});

it('a tap outside the scope question cancels it and keeps the form', async () => {
  const e = await weekly();
  openOccurrence(e, await occurrenceOn(e, '2026-11-30'));
  await retitle('x');
  await save();
  const dialog = scope('修改范围');
  await userEvent.click(dialog.parentElement!);
  expect(screen.queryByRole('dialog', { name: '修改范围' })).toBeNull();
  expect(screen.getByLabelText('标题')).toHaveValue('x');
  expect(close).not.toHaveBeenCalled();
  // A tap on the question itself (not on a choice) leaves it open.
  await save();
  await userEvent.click(scope('修改范围'));
  expect(screen.getByRole('dialog', { name: '修改范围' })).toBeInTheDocument();
});

it('全部 changes the event itself and keeps existing overrides', async () => {
  const e = await weekly();
  await setOccurrence(repo, await occurrenceOn(e, '2026-12-07'), { title: '只这次' });
  openOccurrence(e, await occurrenceOn(e, '2026-11-30'));
  setValue('开始时间', '10:00');
  setValue('结束时间', '11:00');
  await userEvent.click(screen.getByLabelText('重要'));
  await save();
  await choose('修改范围', '修改全部');
  await waitFor(() => expect(close).toHaveBeenCalled());
  // The series moves by the change, from its own first day: it does not jump to the occurrence's date.
  expect(await repo.get('events', e.id)).toMatchObject({ starts_at: '2026-11-23T10:00', ends_at: '2026-11-23T11:00', important: true, rrule: WEEKLY_MO });
  expect(await repo.list('event_overrides')).toMatchObject([{ occurrence_date: '2026-12-07', title: '只这次' }]);
});

it('取消 in the scope question writes nothing and keeps the form', async () => {
  const e = await weekly();
  const spy = vi.spyOn(repo, 'update');
  openOccurrence(e, await occurrenceOn(e, '2026-11-30'));
  await retitle('x');
  await save();
  await choose('修改范围', '取消');
  expect(screen.queryByRole('dialog', { name: '修改范围' })).toBeNull();
  expect(screen.getByLabelText('标题')).toHaveValue('x');
  expect(close).not.toHaveBeenCalled();
  expect(spy).not.toHaveBeenCalled();
});

it('deleting an occurrence asks 仅删除这一次 / 删除整个重复事项', async () => {
  const e = await weekly();
  const { unmount } = openOccurrence(e, await occurrenceOn(e, '2026-11-30'));
  await userEvent.click(screen.getByRole('button', { name: '删除' }));
  expect(within(scope('删除范围')).getAllByRole('button').map((b) => b.textContent)).toEqual(['仅删除这一次', '删除整个重复事项', '取消']);
  await choose('删除范围', '仅删除这一次');
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(await repo.list('event_overrides')).toMatchObject([{ occurrence_date: '2026-11-30', cancelled: true }]);
  expect(await repo.list('events')).toHaveLength(1);
  unmount();

  openOccurrence(e, await occurrenceOn(e, '2026-12-07'));
  await userEvent.click(screen.getByRole('button', { name: '删除' }));
  await choose('删除范围', '删除整个重复事项');
  await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
  expect(await repo.list('events')).toEqual([]);
  expect(await repo.list('events', { trashed: true })).toHaveLength(1);
});

it('a non-repeating event is saved and deleted without the scope question', async () => {
  const e = await repo.create('events', { title: 'a', starts_at: '2026-11-24' });
  const { unmount } = openOccurrence(e, await occurrenceOn(e, '2026-11-24'));
  await retitle('b');
  await save();
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('dialog', { name: '修改范围' })).toBeNull();
  expect(await repo.get('events', e.id)).toMatchObject({ title: 'b' });
  unmount();
  openOccurrence(e, await occurrenceOn(e, '2026-11-24'));
  await userEvent.click(screen.getByRole('button', { name: '删除' }));
  await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
  expect(await repo.list('events')).toEqual([]);
  expect(await repo.list('event_overrides')).toEqual([]);
});

it('已完成 on an occurrence writes that occurrence at once, without the scope question', async () => {
  const e = await weekly();
  openOccurrence(e, await occurrenceOn(e, '2026-11-30'));
  await userEvent.click(screen.getByLabelText('已完成'));
  await waitFor(async () => expect(await repo.list('event_overrides')).toMatchObject([{ occurrence_date: '2026-11-30', done: true }]));
  expect(screen.queryByRole('dialog', { name: '修改范围' })).toBeNull();
  expect(close).not.toHaveBeenCalled();
  expect(await repo.get('events', e.id)).toMatchObject({ done: false });
  // Saving with nothing else changed writes nothing more and asks nothing.
  const spy = vi.spyOn(repo, 'update');
  await save();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(spy).not.toHaveBeenCalled();
});

it('an event whose tz is unknown on this device shows the notice and offers 改用本机时区', async () => {
  const e = await repo.create('events', { title: 'a', all_day: false, starts_at: '2026-11-24T09:30', tz: 'Asia/Shanghai' });
  await db.raw.put('events', { ...(await db.raw.get('events', e.id)), tz: 'Mars/Base' });
  const stored = (await repo.get('events', e.id))!;
  const { unmount } = open(stored);
  expect(screen.getByText('这个事项的时区「Mars/Base」在这台设备上不可用')).toBeInTheDocument();
  await retitle('b');
  await save();
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(await repo.get('events', e.id)).toMatchObject({ title: 'b', tz: 'Mars/Base' });
  unmount();

  open((await repo.get('events', e.id))!);
  await userEvent.click(screen.getByRole('button', { name: '改用本机时区' }));
  expect(screen.queryByText(/在这台设备上不可用/)).toBeNull();
  await save();
  await waitFor(() => expect(close).toHaveBeenCalledTimes(2));
  expect(await repo.get('events', e.id)).toMatchObject({ starts_at: '2026-11-24T09:30', tz: 'Asia/Shanghai' });
});

it('the scope dialog is keyboard-usable and traps focus like the editor', async () => {
  const e = await weekly();
  openOccurrence(e, await occurrenceOn(e, '2026-11-30'));
  await retitle('周会');
  const saveButton = screen.getByRole('button', { name: '保存' });
  saveButton.focus();
  await userEvent.keyboard('{Enter}');
  const dialog = scope('修改范围');
  expect(dialog).toHaveAttribute('aria-modal', 'true');
  const [once, all, cancel] = within(dialog).getAllByRole('button');
  expect(once).toHaveFocus();
  await userEvent.tab();
  expect(all).toHaveFocus();
  await userEvent.tab();
  expect(cancel).toHaveFocus();
  await userEvent.tab();
  expect(once).toHaveFocus();
  await userEvent.tab({ shift: true });
  expect(cancel).toHaveFocus();
  // Escape closes only the question, and focus goes back to 保存.
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: '修改范围' })).toBeNull();
  expect(close).not.toHaveBeenCalled();
  expect(saveButton).toHaveFocus();
  // Choosing by keyboard works.
  await userEvent.keyboard('{Enter}');
  await userEvent.tab();
  await userEvent.keyboard('{Enter}');
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(await repo.get('events', e.id)).toMatchObject({ title: '周会' });
});

// --- Fix round 1 ---

it('a note-only 修改全部 on an overridden occurrence leaves the series title alone', async () => {
  const e = await weekly();
  await setOccurrence(repo, await occurrenceOn(e, '2026-11-30'), { title: '只这次' });
  openOccurrence(e, await occurrenceOn(e, '2026-11-30'));
  expect(screen.getByLabelText('标题')).toHaveValue('只这次');
  await userEvent.type(screen.getByLabelText('备注'), '带电脑');
  const spy = vi.spyOn(repo, 'update');
  await save();
  await choose('修改范围', '修改全部');
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(spy.mock.calls[0][2]).toEqual({ note: '带电脑' });
  expect(await repo.get('events', e.id)).toMatchObject({ title: '例会', note: '带电脑' });
});

it('an overridden, moved occurrence saved with no edits asks nothing and writes nothing', async () => {
  const e = await weekly();
  await setOccurrence(repo, await occurrenceOn(e, '2026-11-30'), { title: '只这次', starts_at: '2026-12-01T15:00', ends_at: '2026-12-01T16:00' });
  openOccurrence(e, await occurrenceOn(e, '2026-11-30'));
  const update = vi.spyOn(repo, 'update');
  const create = vi.spyOn(repo, 'create');
  await save();
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(screen.queryByRole('dialog', { name: '修改范围' })).toBeNull();
  expect(update).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
});

it('修改全部 refuses a move to another date and writes nothing', async () => {
  const e = await weekly();
  openOccurrence(e, await occurrenceOn(e, '2026-11-30'));
  setValue('开始日期', '2026-12-01');
  setValue('结束日期', '2026-12-01');
  const update = vi.spyOn(repo, 'update');
  await save();
  await choose('修改范围', '修改全部');
  expect(await screen.findByRole('alert')).toHaveTextContent('修改全部时不能改日期，请在重复设置里改');
  expect(close).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  expect(await repo.list('event_overrides')).toEqual([]);
  expect(await repo.get('events', e.id)).toMatchObject({ starts_at: '2026-11-23T09:00', ends_at: '2026-11-23T10:00' });
});

it('a time-only 修改全部 changes every occurrence time and keeps the weekdays and UNTIL', async () => {
  const rrule = 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE;UNTIL=20261216';
  const e = await repo.create('events', { title: '例会', all_day: false, starts_at: '2026-11-23T09:00', ends_at: '2026-11-23T10:00', tz: 'Asia/Shanghai', rrule });
  const datesBefore = occurrences(e, [], '2026-11-01', '2027-01-31').map((o) => o.occurrenceDate);
  openOccurrence(e, await occurrenceOn(e, '2026-12-02'));
  setValue('开始时间', '14:00');
  setValue('结束时间', '15:30');
  await save();
  await choose('修改范围', '修改全部');
  await waitFor(() => expect(close).toHaveBeenCalled());
  const now = (await repo.get('events', e.id))!;
  expect(now).toMatchObject({ starts_at: '2026-11-23T14:00', ends_at: '2026-11-23T15:30', rrule });
  const after = occurrences(now, [], '2026-11-01', '2027-01-31');
  expect(after.map((o) => o.occurrenceDate)).toEqual(datesBefore);
  expect(datesBefore).toEqual(['2026-11-23', '2026-11-25', '2026-11-30', '2026-12-02', '2026-12-07', '2026-12-09', '2026-12-14', '2026-12-16']);
  for (const o of after) {
    expect(o.starts_at.slice(11)).toBe('14:00');
    expect(o.ends_at?.slice(11)).toBe('15:30');
  }
});

it('只改这一次 can still move this occurrence to another date', async () => {
  const e = await weekly();
  openOccurrence(e, await occurrenceOn(e, '2026-11-30'));
  setValue('开始日期', '2026-12-01');
  setValue('结束日期', '2026-12-01');
  await save();
  await choose('修改范围', '只改这一次');
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(await repo.list('event_overrides')).toMatchObject([{ occurrence_date: '2026-11-30', starts_at: '2026-12-01T09:00', ends_at: '2026-12-01T10:00' }]);
  expect(await repo.get('events', e.id)).toMatchObject({ starts_at: '2026-11-23T09:00' });
});

it('Escape in the scope dialog stays there: it does not reach the document, and the editor ignores a handled Escape', async () => {
  const e = await weekly();
  openOccurrence(e, await occurrenceOn(e, '2026-11-30'));
  await retitle('周会');
  await save();
  const reached = vi.fn();
  const listen = (ev: KeyboardEvent) => reached(ev.key);
  document.addEventListener('keydown', listen);
  try {
    fireEvent.keyDown(within(scope('修改范围')).getByRole('button', { name: '只改这一次' }), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '修改范围' })).toBeNull());
    expect(reached).not.toHaveBeenCalled();
  } finally {
    document.removeEventListener('keydown', listen);
  }
  // In a real browser React has re-rendered (the dialog is gone) before a bubbling event reaches the document.
  // An Escape that something already handled must not close the editor then.
  const handled = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  handled.preventDefault();
  document.dispatchEvent(handled);
  expect(close).not.toHaveBeenCalled();
  expect(screen.getByRole('dialog', { name: '编辑事项' })).toBeInTheDocument();
  expect(screen.getByLabelText('标题')).toHaveValue('周会');
  // An unhandled Escape still closes it.
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  expect(close).toHaveBeenCalledTimes(1);
});
