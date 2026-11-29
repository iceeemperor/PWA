// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import { LocalWriteError } from '../../src/data/repo';
import type { NoteRecord } from '../../src/domain/types';
import { NoteActions } from '../../src/ui/NoteActions';
import { createTestServices } from '../helpers/ui-services';

let repo: Services['repo'];
let close: ReturnType<typeof vi.fn<() => void>>;
beforeEach(async () => {
  repo = (await createTestServices()).repo;
  close = vi.fn<() => void>();
});
afterEach(() => vi.restoreAllMocks());

const show = (note: NoteRecord, p: { onEdit?: () => void; onUpgrade?: () => void } = {}) =>
  render(<NoteActions note={note} repo={repo} onClose={close} {...p} />);

it('Escape and a tap on the backdrop close the menu', async () => {
  show(await repo.create('notes', { kind: 'memo', body: 'a' }));
  await userEvent.keyboard('{Escape}');
  expect(close).toHaveBeenCalledTimes(1);
  await userEvent.click(document.querySelector('.modal-backdrop')!);
  expect(close).toHaveBeenCalledTimes(2);
});

it('取消置顶, 取消归档 and 默认 colour each send one field', async () => {
  const n = await repo.create('notes', { kind: 'memo', body: 'a', pinned: true, archived: true, color: 'red' });
  const spy = vi.spyOn(repo, 'update');
  show(n);
  await userEvent.click(screen.getByRole('button', { name: '取消置顶' }));
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
  expect(spy.mock.calls[0][2]).toEqual({ pinned: false });
  await userEvent.click(screen.getByRole('button', { name: '取消归档' }));
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
  expect(spy.mock.calls[1][2]).toEqual({ archived: false });
  await userEvent.click(screen.getByRole('button', { name: '默认' }));
  await waitFor(() => expect(spy).toHaveBeenCalledTimes(3));
  expect(spy.mock.calls[2][2]).toEqual({ color: null });
});

it('a failed write shows the alert and keeps the menu open', async () => {
  const n = await repo.create('notes', { kind: 'memo', body: 'a' });
  vi.spyOn(repo, 'update').mockRejectedValue(new LocalWriteError('x'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  show(n);
  await userEvent.click(screen.getByRole('button', { name: '置顶' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('保存失败');
  expect(close).not.toHaveBeenCalled();
});

it('编辑 and 升级成笔记 are hidden without onEdit / onUpgrade, and 升级 is hidden for a note', async () => {
  const m = await repo.create('notes', { kind: 'memo', body: 'a' });
  const { unmount } = show(m);
  expect(screen.queryByRole('button', { name: '编辑' })).toBeNull();
  expect(screen.queryByRole('button', { name: '升级成笔记' })).toBeNull();
  unmount();
  const n = await repo.create('notes', { kind: 'note', body: 'b' });
  show(n, { onEdit: () => {}, onUpgrade: () => {} });
  expect(screen.getByRole('button', { name: '编辑' })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '升级成笔记' })).toBeNull();
});
