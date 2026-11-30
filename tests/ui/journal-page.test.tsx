// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import { journalId } from '../../src/journal/journal-id';
import * as read from '../../src/journal/journal-read';
import { writeJournal } from '../../src/journal/journal-writes';
import { JournalPage, RECENT_RELOAD_MS } from '../../src/ui/JournalPage';
import { Shell } from '../../src/ui/Shell';
import { FAKE_USER_ID } from '../helpers/fake-auth';
import { createTestServices } from '../helpers/ui-services';

// recentJournal is counted: it is the list's read. Repo.list('journal') is not, since the editor and the page also read
// the table to find a day's entry by date when its chain has none (an imported entry under another id).
vi.mock('../../src/journal/journal-read', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/journal/journal-read')>();
  return { ...real, recentJournal: vi.fn(real.recentJournal) };
});

const U = FAKE_USER_ID;
let s: Services;

beforeEach(async () => {
  s = await createTestServices();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function Harness({ start }: { start: string }) {
  const [date, setDate] = useState(start);
  return <JournalPage services={s} date={date} onDateChange={setDate} />;
}

async function box(): Promise<HTMLElement> {
  const b = await screen.findByLabelText('日记');
  await waitFor(() => expect(b).toBeEnabled());
  return b;
}

it('前一天 / 后一天 / 今天 move the date; the date picker jumps', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-11-30T04:00:00Z');
  render(<Harness start="2026-11-30" />);
  const picker = screen.getByLabelText('日期');
  expect(picker).toHaveValue('2026-11-30');
  await userEvent.click(screen.getByRole('button', { name: '前一天' }));
  expect(picker).toHaveValue('2026-11-29');
  await userEvent.click(screen.getByRole('button', { name: '后一天' }));
  await userEvent.click(screen.getByRole('button', { name: '后一天' }));
  expect(picker).toHaveValue('2026-12-01');
  await userEvent.click(screen.getByRole('button', { name: '今天' }));
  expect(picker).toHaveValue('2026-11-30');
  fireEvent.change(picker, { target: { value: '2025-02-03' } });
  expect(picker).toHaveValue('2025-02-03');
  expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent('2025年2月3日');
  // A cleared picker keeps the day.
  fireEvent.change(picker, { target: { value: '' } });
  expect(picker).toHaveValue('2025-02-03');
});

it('switching the date saves the day being left at once, and the new day opens its own entry', async () => {
  await writeJournal(s.repo, U, '2026-11-29', '昨天写的');
  render(<Harness start="2026-11-30" />);
  fireEvent.change(await box(), { target: { value: '今天的' } });
  await userEvent.click(screen.getByRole('button', { name: '前一天' }));
  await waitFor(async () => expect((await s.repo.get('journal', await journalId(U, '2026-11-30')))?.body).toBe('今天的'));
  // 昨天 has text: it opens in preview.
  expect(await screen.findByText('昨天写的', { selector: '.note-preview p' })).toBeInTheDocument();
});

it('the editor keeps the date it was opened on, even after midnight', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-30T23:59:00+08:00'));
  render(<Shell services={s} />);
  await userEvent.click(screen.getByRole('button', { name: '日记' }));
  expect(screen.getByLabelText('日期')).toHaveValue('2026-11-30');
  const b = await box();
  vi.setSystemTime(new Date('2026-12-01T00:01:00+08:00'));
  fireEvent.change(b, { target: { value: '跨过零点' } });
  const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  vis.mockRestore();
  await waitFor(async () => expect(await s.repo.list('journal')).toMatchObject([{ date: '2026-11-30', body: '跨过零点' }]));
  expect(screen.getByLabelText('日期')).toHaveValue('2026-11-30');
});

it('opened from the nav the next day, 日记 shows the new today; a day the user picked is kept', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-30T22:00:00+08:00'));
  render(<Shell services={s} />);
  const nav = within(screen.getByRole('navigation', { name: '主导航' }));
  await userEvent.click(nav.getByRole('button', { name: '日记' }));
  expect(screen.getByLabelText('日期')).toHaveValue('2026-11-30');
  await box();
  await userEvent.click(nav.getByRole('button', { name: '待办' }));
  // The PWA is resumed the next morning.
  vi.setSystemTime(new Date('2026-12-01T08:00:00+08:00'));
  await userEvent.click(nav.getByRole('button', { name: '日记' }));
  expect(screen.getByLabelText('日期')).toHaveValue('2026-12-01');
  await box();
  // A day picked by hand stays, whatever the clock says.
  await userEvent.click(screen.getByRole('button', { name: '前一天' }));
  expect(screen.getByLabelText('日期')).toHaveValue('2026-11-30');
  await userEvent.click(nav.getByRole('button', { name: '待办' }));
  vi.setSystemTime(new Date('2026-12-02T08:00:00+08:00'));
  await userEvent.click(nav.getByRole('button', { name: '日记' }));
  expect(screen.getByLabelText('日期')).toHaveValue('2026-11-30');
  await box();
});

it('the recent list shows the last 30 entries newest first with their first line, and opens one', async () => {
  // 32 days, one of them in the trash.
  for (let i = 1; i <= 32; i++) {
    const d = `2026-10-${String(i).padStart(2, '0')}`.replace('2026-10-32', '2026-11-01');
    await writeJournal(s.repo, U, d, `## 第${i}天\n正文`);
  }
  await s.repo.remove('journal', await journalId(U, '2026-10-31'));
  const list = vi.spyOn(s.repo, 'list');
  render(<Harness start="2026-11-30" />);
  const recent = await screen.findByRole('list', { name: '最近的日记' });
  await waitFor(() => expect(within(recent).getAllByRole('button')).toHaveLength(30));
  const rows = within(recent).getAllByRole('button').map((b) => b.textContent);
  expect(rows[0]).toBe('2026-11-01第32天');
  expect(rows[1]).toBe('2026-10-30第30天');
  expect(rows[29]).toBe('2026-10-02第2天');
  expect(list).toHaveBeenCalledWith('journal');
  await userEvent.click(within(recent).getByRole('button', { name: /2026-10-05/ }));
  expect(screen.getByLabelText('日期')).toHaveValue('2026-10-05');
  expect(await screen.findByRole('heading', { name: '第5天' })).toBeInTheDocument();
  expect(within(recent).getByRole('button', { name: /2026-10-05/ })).toHaveAttribute('aria-current', 'true');
});

it('the recent list follows a save in the editor', async () => {
  render(<Harness start="2026-11-30" />);
  expect(await screen.findByText('还没有日记')).toBeInTheDocument();
  fireEvent.change(await box(), { target: { value: '第一篇\n第二行' } });
  await act(async () => {
    window.dispatchEvent(new Event('pagehide'));
  });
  const recent = await screen.findByRole('list', { name: '最近的日记' });
  await waitFor(() => expect(within(recent).getByRole('button')).toHaveTextContent('2026-11-30第一篇'));
});

describe('the recent list reads the journal only when the list may have changed', () => {
  const hide = () => {
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    vis.mockRestore();
  };
  const journalReads = () => vi.mocked(read.recentJournal).mock.calls.length;

  async function openWithEntry() {
    await writeJournal(s.repo, U, '2026-11-29', '昨天');
    await writeJournal(s.repo, U, '2026-11-30', '第一行\n正文');
    vi.mocked(read.recentJournal).mockClear();
    render(<Harness start="2026-11-30" />);
    const recent = await screen.findByRole('list', { name: '最近的日记' });
    await waitFor(() => expect(within(recent).getAllByRole('button')).toHaveLength(2));
    await waitFor(() => expect(journalReads()).toBe(1));
    return { recent };
  }

  it('writes to other tables are ignored', async () => {
    await openWithEntry();
    await act(async () => {
      await s.repo.create('todos', { title: '买菜' });
      await s.repo.create('notes', { kind: 'memo', body: '备忘' });
      // A marker: a journal write after them, whose new first line is patched in without a read.
      await writeJournal(s.repo, U, '2026-11-30', '标记\n正文');
    });
    await waitFor(() => expect(screen.getByRole('button', { name: /2026-11-30标记/ })).toBeInTheDocument());
    expect(journalReads()).toBe(1);
  });

  it('an own save keeping the first line reads nothing; a new first line is patched into its row without a read', async () => {
    const { recent } = await openWithEntry();
    // The day has text, so it opens in preview.
    await userEvent.click(await screen.findByRole('button', { name: '编辑' }));
    const b = await screen.findByLabelText('日记');
    fireEvent.change(b, { target: { value: '第一行\n正文，又写了一些' } });
    hide();
    await waitFor(async () => expect((await s.repo.get('journal', await journalId(U, '2026-11-30')))?.body).toBe('第一行\n正文，又写了一些'));
    // The next save is the marker: once its new first line shows, the earlier save has been handled too, without a read.
    fireEvent.change(b, { target: { value: '换了标题\n正文' } });
    hide();
    await waitFor(() => expect(within(recent).getAllByRole('button')[0]).toHaveTextContent('2026-11-30换了标题'));
    expect(journalReads()).toBe(1);
  });

  it('deleting the shown day reads the list again', async () => {
    const { recent } = await openWithEntry();
    await userEvent.click(await screen.findByRole('button', { name: '更多操作' }));
    await userEvent.click(await screen.findByRole('button', { name: '删除' }));
    await waitFor(() => expect(within(recent).getAllByRole('button')).toHaveLength(1));
    expect(journalReads()).toBe(2);
  });

  it('sync runs read the list at most once every 2 s, after the wait', async () => {
    await openWithEntry();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await act(async () => {
      await s.engine.sync();
      await s.engine.sync();
      await s.engine.sync();
    });
    await act(() => vi.advanceTimersByTimeAsync(RECENT_RELOAD_MS - 1));
    expect(journalReads()).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    // vi.waitFor moves the fake clock itself, so nothing here waits on real time.
    await vi.waitFor(() => expect(journalReads()).toBe(2));
    // The burst gave one read; the next burst gives one more.
    await act(async () => {
      await s.engine.sync();
      await s.engine.sync();
    });
    await act(() => vi.advanceTimersByTimeAsync(RECENT_RELOAD_MS));
    await vi.waitFor(() => expect(journalReads()).toBe(3));
  });

  it('a new entry typed on a day being left reaches the list without a sync', async () => {
    vi.mocked(read.recentJournal).mockClear();
    render(<Harness start="2026-11-30" />);
    expect(await screen.findByText('还没有日记')).toBeInTheDocument();
    fireEvent.change(await box(), { target: { value: '离开前写的\n第二行' } });
    // Before the 0.8 s autosave: the editor of 11-30 saves as it goes away, after the page shows 11-29.
    await userEvent.click(screen.getByRole('button', { name: '前一天' }));
    const recent = await screen.findByRole('list', { name: '最近的日记' });
    await waitFor(() => expect(within(recent).getByRole('button')).toHaveTextContent('2026-11-30离开前写的'));
    expect(journalReads()).toBeGreaterThan(0);
  });

  it('a new first line typed on a day being left is patched into its row without a sync', async () => {
    const { recent } = await openWithEntry();
    await userEvent.click(await screen.findByRole('button', { name: '编辑' }));
    fireEvent.change(await box(), { target: { value: '离开前改的\n正文' } });
    await userEvent.click(screen.getByRole('button', { name: '前一天' }));
    await waitFor(() => expect(within(recent).getAllByRole('button')[0]).toHaveTextContent('2026-11-30离开前改的'));
    expect(journalReads()).toBe(1);
  });
});
