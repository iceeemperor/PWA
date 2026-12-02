// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import { MemosPage } from '../../src/ui/MemosPage';
import { createTestServices } from '../helpers/ui-services';

let s: Services;
let onOpenNote: ReturnType<typeof vi.fn<(id: string) => void>>;

beforeEach(async () => {
  s = await createTestServices();
  onOpenNote = vi.fn<(id: string) => void>();
});
afterEach(() => vi.restoreAllMocks());

const renderPage = () => render(<MemosPage services={s} onOpenNote={onOpenNote} />);
const memo = (body: string, extra: Record<string, unknown> = {}) => s.repo.create('notes', { kind: 'memo', body, ...extra });

async function openMenu(body: string) {
  const card = (await screen.findByText(body)).closest('li') as HTMLElement;
  await userEvent.click(within(card).getByRole('button', { name: '更多操作' }));
  return card;
}

it('typing and pressing Enter saves a memo; a blank one is not saved', async () => {
  renderPage();
  await userEvent.type(screen.getByLabelText('记一句'), '  {Enter}');
  expect(await s.repo.list('notes')).toEqual([]);
  await userEvent.type(screen.getByLabelText('记一句'), '买牛奶{Enter}');
  await waitFor(async () => expect(await s.repo.list('notes')).toMatchObject([{ kind: 'memo', body: '买牛奶', title: '' }]));
  expect(screen.getByLabelText('记一句')).toHaveValue('');
});

it('pinned memos come first, then newest first; archived ones only with 显示归档', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-11-23T04:00:00Z');
  await memo('旧');
  vi.setSystemTime('2026-11-23T05:00:00Z');
  await memo('新');
  vi.setSystemTime('2026-11-23T03:00:00Z');
  await memo('置顶的', { pinned: true });
  await memo('归档的', { archived: true });
  vi.useRealTimers();
  renderPage();
  await screen.findByText('新');
  expect(screen.getAllByRole('listitem').map((li) => li.querySelector('.memo-body')?.textContent)).toEqual(['置顶的', '新', '旧']);
  expect(screen.queryByText('归档的')).toBeNull();
  await userEvent.click(screen.getByLabelText('显示归档'));
  expect(await screen.findByText('归档的')).toBeInTheDocument();
});

it('tapping a card copies its body and says 已复制', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText } });
  await memo('买牛奶');
  renderPage();
  await userEvent.click(await screen.findByText('买牛奶'));
  expect(writeText).toHaveBeenCalledWith('买牛奶');
  expect(await screen.findByRole('status')).toHaveTextContent('已复制');
});

it('a failed copy says 复制失败', async () => {
  Object.assign(navigator, { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('no')) } });
  await memo('买牛奶');
  renderPage();
  await userEvent.click(await screen.findByText('买牛奶'));
  expect(await screen.findByRole('status')).toHaveTextContent('复制失败');
});

it('⋯ → 置顶 sends only pinned; 颜色 → 蓝 sends only color', async () => {
  await memo('a');
  const spy = vi.spyOn(s.repo, 'update');
  renderPage();
  await openMenu('a');
  await userEvent.click(screen.getByRole('button', { name: '置顶' }));
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
  expect(spy.mock.calls[0][2]).toEqual({ pinned: true });
  await openMenu('a');
  await userEvent.click(screen.getByRole('button', { name: '蓝' }));
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
  expect(spy.mock.calls[1][2]).toEqual({ color: 'blue' });
  expect(await s.repo.list('notes')).toMatchObject([{ pinned: true, color: 'blue' }]);
});

it('⋯ → 编辑 changes the body with baseRev of the opened version; an empty body is refused', async () => {
  const m = await memo('a');
  const spy = vi.spyOn(s.repo, 'update');
  renderPage();
  await openMenu('a');
  await userEvent.click(screen.getByRole('button', { name: '编辑' }));
  // Changed underneath after the editor opened.
  await s.repo.update('notes', m.id, { pinned: true });
  spy.mockClear();
  const box = screen.getByRole('textbox', { name: '备忘内容' });
  await userEvent.clear(box);
  await userEvent.click(screen.getByRole('button', { name: '保存' }));
  expect(spy).not.toHaveBeenCalled();
  expect(screen.getByRole('alert')).toBeInTheDocument();
  await userEvent.type(box, 'b');
  await userEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
  expect(spy.mock.calls[0][2]).toEqual({ body: 'b' });
  expect(spy.mock.calls[0][3]).toEqual({ baseRev: m.rev });
  expect(await s.repo.list('notes')).toMatchObject([{ body: 'b', pinned: true }]);
});

it('Escape closes the editor without saving', async () => {
  await memo('a');
  renderPage();
  await openMenu('a');
  await userEvent.click(screen.getByRole('button', { name: '编辑' }));
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('textbox', { name: '备忘内容' })).toBeNull();
});

it('⋯ → 升级成笔记 sets kind to note and opens it', async () => {
  const m = await memo('a');
  const spy = vi.spyOn(s.repo, 'update');
  renderPage();
  await openMenu('a');
  await userEvent.click(screen.getByRole('button', { name: '升级成笔记' }));
  await waitFor(() => expect(onOpenNote).toHaveBeenCalledWith(m.id));
  expect(spy.mock.calls[0][2]).toEqual({ kind: 'note' });
  expect(await s.repo.list('notes')).toMatchObject([{ kind: 'note' }]);
});

it('⋯ → 归档 archives and hides the card', async () => {
  await memo('a');
  renderPage();
  await openMenu('a');
  await userEvent.click(screen.getByRole('button', { name: '归档' }));
  await waitFor(() => expect(screen.queryByText('a')).toBeNull());
  expect(await s.repo.list('notes')).toMatchObject([{ archived: true }]);
});

it('⋯ → 删除 moves it to the trash', async () => {
  await memo('a');
  renderPage();
  await openMenu('a');
  await userEvent.click(screen.getByRole('button', { name: '删除' }));
  await waitFor(() => expect(screen.queryByText('a')).toBeNull());
  expect(await s.repo.list('notes')).toEqual([]);
  expect(await s.repo.list('notes', { trashed: true })).toHaveLength(1);
});

it('a coloured memo carries its colour class; the editor is a modal dialog', async () => {
  await memo('a', { color: 'green' });
  renderPage();
  expect((await screen.findByText('a')).closest('li')).toHaveClass('note-green');
  await openMenu('a');
  await userEvent.click(screen.getByRole('button', { name: '编辑' }));
  expect(screen.getByRole('dialog', { name: '编辑备忘' })).toHaveAttribute('aria-modal', 'true');
});

it('Escape does not close the editor while a save is in flight', async () => {
  await memo('a');
  let release: () => void = () => {};
  const real = s.repo.update.bind(s.repo) as (...a: unknown[]) => Promise<unknown>;
  vi.spyOn(s.repo, 'update').mockImplementation(((...a: unknown[]) =>
    new Promise((res) => {
      release = () => res(real(...a));
    })) as unknown as typeof s.repo.update);
  renderPage();
  await openMenu('a');
  await userEvent.click(screen.getByRole('button', { name: '编辑' }));
  await userEvent.type(screen.getByRole('textbox', { name: '备忘内容' }), 'b');
  await userEvent.click(screen.getByRole('button', { name: '保存' }));
  await userEvent.keyboard('{Escape}');
  expect(screen.getByRole('dialog', { name: '编辑备忘' })).toBeInTheDocument();
  release();
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑备忘' })).toBeNull());
});

it('openMemo opens that memo in its editor, turning on 显示归档 for an archived one; a new seq opens it again', async () => {
  const a = await memo('甲');
  const b = await memo('乙', { archived: true });
  const page = (id: string, seq: number) => <MemosPage services={s} onOpenNote={onOpenNote} openMemo={{ id, seq }} />;
  const r = render(page(a.id, 1));
  const dialog = await screen.findByRole('dialog', { name: '编辑备忘' });
  expect(within(dialog).getByRole('textbox', { name: '备忘内容' })).toHaveValue('甲');
  expect(screen.getByRole('checkbox', { name: '显示归档' })).not.toBeChecked();

  r.rerender(page(b.id, 2));
  await waitFor(() => expect(screen.getByRole('textbox', { name: '备忘内容' })).toHaveValue('乙'));
  expect(screen.getByRole('checkbox', { name: '显示归档' })).toBeChecked();

  await userEvent.click(screen.getByRole('button', { name: '取消' }));
  r.rerender(page(b.id, 2));
  expect(screen.queryByRole('dialog', { name: '编辑备忘' })).toBeNull();
  r.rerender(page(b.id, 3));
  expect(await screen.findByRole('dialog', { name: '编辑备忘' })).toBeInTheDocument();
});

it('openMemo on a memo deleted meanwhile opens nothing and shows no error', async () => {
  const a = await memo('甲');
  await s.repo.remove('notes', a.id);
  const errors = vi.spyOn(console, 'error');
  const get = vi.spyOn(s.repo, 'get');
  render(<MemosPage services={s} onOpenNote={onOpenNote} openMemo={{ id: a.id, seq: 1 }} />);
  await waitFor(() => expect(get).toHaveBeenCalled());
  await screen.findByText('还没有备忘');
  expect(screen.queryByRole('dialog', { name: '编辑备忘' })).toBeNull();
  expect(errors).not.toHaveBeenCalled();
});
