// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import type { NotesFilter } from '../../src/ui/Shell';
import { NotesPage } from '../../src/ui/NotesPage';
import { createTestServices } from '../helpers/ui-services';

let s: Services;
beforeEach(async () => {
  s = await createTestServices();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const NO_FILTER: NotesFilter = { label: null, conflicts: false, archived: false };

/** NotesPage with its state held the way the Shell holds it. */
function Host({ initial = NO_FILTER, openId: initialOpen = null }: { initial?: NotesFilter; openId?: string | 'new' | null }) {
  const [filter, setFilter] = useState(initial);
  const [openId, setOpenId] = useState<string | 'new' | null>(initialOpen);
  return <NotesPage services={s} filter={filter} onFilterChange={setFilter} openId={openId} onOpen={setOpenId} />;
}

const titles = () => screen.getAllByRole('listitem').map((li) => li.querySelector('.note-title')?.textContent);
const ORIGIN = {
  source_table: 'notes',
  source_id: '11111111-1111-4111-8111-111111111111',
  source_label: '计划',
  overwritten_at: '2026-11-28T10:00:00.000Z',
};

it('lists notes pinned first then by updated_at; a note without title shows its first line; memos are not listed', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-11-23T04:00:00Z');
  await s.repo.create('notes', { kind: 'note', title: '旧的' });
  vi.setSystemTime('2026-11-23T06:00:00Z');
  await s.repo.create('notes', { kind: 'note', body: '## 没有标题的笔记\n第二行' });
  vi.setSystemTime('2026-11-23T05:00:00Z');
  const older = await s.repo.create('notes', { kind: 'note', title: '后来改过' });
  vi.setSystemTime('2026-11-23T07:00:00Z');
  await s.repo.update('notes', older.id, { body: 'x' });
  vi.setSystemTime('2026-11-23T01:00:00Z');
  await s.repo.create('notes', { kind: 'note', title: '置顶', pinned: true });
  await s.repo.create('notes', { kind: 'note', title: '归档', archived: true });
  await s.repo.create('notes', { kind: 'memo', body: '一条备忘' });
  vi.useRealTimers();
  render(<Host />);
  await screen.findByText('旧的');
  expect(titles()).toEqual(['置顶', '后来改过', '没有标题的笔记', '旧的']);
  expect(screen.queryByText('一条备忘')).toBeNull();
  expect(screen.queryByText('归档')).toBeNull();
  await userEvent.click(screen.getByLabelText('显示归档'));
  expect(await screen.findByText('归档')).toBeInTheDocument();
});

it('label chips filter the list; 冲突副本 shows only notes with origin, each marked 冲突副本', async () => {
  await s.repo.create('notes', { kind: 'note', title: '工作笔记', labels: ['工作'] });
  await s.repo.create('notes', { kind: 'note', title: '生活笔记', labels: ['生活'] });
  await s.repo.create('notes', { kind: 'note', title: '计划', origin: ORIGIN });
  render(<Host />);
  await screen.findByText('工作笔记');
  expect(titles()).toHaveLength(3);
  const chips = screen.getByRole('group', { name: '筛选' });
  await userEvent.click(within(chips).getByRole('button', { name: '工作' }));
  expect(titles()).toEqual(['工作笔记']);
  await userEvent.click(within(chips).getByRole('button', { name: '全部' }));
  expect(titles()).toHaveLength(3);
  await userEvent.click(within(chips).getByRole('button', { name: '冲突副本' }));
  expect(titles()).toEqual(['计划']);
  const item = screen.getAllByRole('listitem')[0];
  expect(within(item).getByText('冲突副本')).toBeInTheDocument();
});

it('opens filtered to conflict copies when the filter says so', async () => {
  await s.repo.create('notes', { kind: 'note', title: '原来的' });
  await s.repo.create('notes', { kind: 'note', title: '副本', origin: ORIGIN });
  render(<Host initial={{ ...NO_FILTER, conflicts: true }} />);
  await screen.findByText('副本');
  expect(titles()).toEqual(['副本']);
});

it('新建笔记 then 返回 without typing leaves no note behind', async () => {
  render(<Host />);
  await userEvent.click(screen.getByRole('button', { name: '新建笔记' }));
  expect(screen.getByLabelText('标题')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '返回' }));
  expect(await screen.findByRole('button', { name: '新建笔记' })).toBeInTheDocument();
  await new Promise((r) => setTimeout(r, 20));
  expect(await s.repo.list('notes')).toEqual([]);
});

it('tapping a note opens it; 返回 goes back to the list', async () => {
  await s.repo.create('notes', { kind: 'note', title: '读书', body: '' });
  render(<Host />);
  await userEvent.click(await screen.findByText('读书'));
  expect(await screen.findByLabelText('标题')).toHaveValue('读书');
  await userEvent.click(screen.getByRole('button', { name: '返回' }));
  expect(await screen.findByText('读书')).toBeInTheDocument();
});

it('a new note keeps its editor once created (no remount, stays in edit mode)', async () => {
  render(<Host openId="new" />);
  await userEvent.type(screen.getByLabelText('正文'), '第一行');
  expect(await screen.findByText('已保存', {}, { timeout: 3000 })).toBeInTheDocument();
  // Still the same editor, still editing (a remount would open the now non-empty note in preview).
  await userEvent.type(screen.getByLabelText('正文'), '!');
  await userEvent.click(screen.getByRole('button', { name: '返回' }));
  await screen.findByRole('button', { name: '新建笔记' });
  await waitFor(async () => expect(await s.repo.list('notes')).toMatchObject([{ kind: 'note', body: '第一行!' }]));
  expect(await s.repo.list('notes')).toHaveLength(1);
});

it('a note re-saved as new (deleted elsewhere) keeps the same editor and its notice', async () => {
  const n = await s.repo.create('notes', { kind: 'note', title: 't' });
  render(<Host openId={n.id} />);
  await userEvent.type(await screen.findByLabelText('正文'), 'abc');
  await s.db.raw.put('notes', { ...n, deleted_at: new Date().toISOString() });
  await userEvent.click(screen.getByLabelText('标题'));
  window.dispatchEvent(new Event('pagehide'));
  expect(await screen.findByText('原笔记已在别处删除，已另存为一篇新笔记')).toBeInTheDocument();
  expect(screen.getByLabelText('正文')).toHaveValue('abc');
});

it('the list does not reload notes while the editor is open and saving', async () => {
  const n = await s.repo.create('notes', { kind: 'note', title: '开着的' });
  const list = vi.spyOn(s.repo, 'list');
  render(<Host openId={n.id} />);
  await userEvent.type(await screen.findByLabelText('正文'), '字');
  await userEvent.click(screen.getByRole('button', { name: '返回' }));
  await waitFor(async () => expect((await s.repo.get('notes', n.id))?.body).toBe('字'));
  // Only the list shown after 返回 reads the notes.
  const before = list.mock.calls.length;
  expect(await screen.findByText('开着的')).toBeInTheDocument();
  expect(before).toBeLessThanOrEqual(1);
});
