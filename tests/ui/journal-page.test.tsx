// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import { journalId } from '../../src/journal/journal-id';
import { writeJournal } from '../../src/journal/journal-writes';
import { JournalPage } from '../../src/ui/JournalPage';
import { Shell } from '../../src/ui/Shell';
import { FAKE_USER_ID } from '../helpers/fake-auth';
import { createTestServices } from '../helpers/ui-services';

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
