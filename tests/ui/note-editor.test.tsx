// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import { LocalWriteError } from '../../src/data/repo';
import type { NoteRecord } from '../../src/domain/types';
import * as markdown from '../../src/notes/markdown';
import { NoteEditor } from '../../src/ui/NoteEditor';
import { createTestServices } from '../helpers/ui-services';

vi.mock('../../src/notes/markdown', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/notes/markdown')>();
  return { ...real, renderMarkdown: vi.fn(real.renderMarkdown) };
});

const NOTICE = '这篇笔记在另一台设备上改过，保存后那边的版本会存成冲突副本';

let s: Services;
let onClose: ReturnType<typeof vi.fn<() => void>>;

beforeEach(async () => {
  s = await createTestServices();
  onClose = vi.fn<() => void>();
  vi.mocked(markdown.renderMarkdown).mockClear();
});
afterEach(() => {
  delete (globalThis as { jest?: unknown }).jest;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * Fake setTimeout for the 0.8 s debounce. Testing Library's waitFor only advances fake timers it takes for Jest's,
 * so it is shown a `jest` with Vitest's clock (otherwise its own setTimeout never fires).
 */
function fake() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  (globalThis as { jest?: unknown }).jest = { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) };
}
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** A note stored with the given rev, as if it had been synced. */
async function seed(fields: Partial<NoteRecord>, rev = 3): Promise<NoteRecord> {
  const rec = await s.repo.create('notes', { kind: 'note', ...fields });
  const stored = { ...rec, rev };
  await s.db.raw.put('notes', stored);
  return stored;
}

/** What a pull does: write the record without Repo.onChange, then the engine tells its subscribers. */
async function pull(rec: NoteRecord) {
  await s.db.raw.put('notes', rec);
  await act(async () => {
    await s.engine.sync();
  });
}

const open = (id: string | null) => render(<NoteEditor repo={s.repo} engine={s.engine} noteId={id} onClose={onClose} />);
const notes = async () => (await s.repo.list('notes')).filter((n) => n.kind === 'note');

it('typing saves after 0.8 s; the first save creates the note, later ones send only what changed', async () => {
  fake();
  const create = vi.spyOn(s.repo, 'create');
  const update = vi.spyOn(s.repo, 'update');
  open(null);
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '计划' } });
  await tick(799);
  expect(create).not.toHaveBeenCalled();
  await tick(1);
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect(create.mock.calls[0][1]).toEqual({ kind: 'note', title: '计划' });
  await waitFor(() => expect(screen.getByText('已保存')).toBeInTheDocument());
  fireEvent.change(screen.getByLabelText('正文'), { target: { value: '第一步' } });
  await tick(800);
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][2]).toEqual({ body: '第一步' });
  expect(create).toHaveBeenCalledTimes(1);
  expect(await notes()).toMatchObject([{ title: '计划', body: '第一步' }]);
});

it('返回 right after typing saves at once', async () => {
  const n = await seed({ title: 't' });
  open(n.id);
  fireEvent.change(await screen.findByLabelText('正文'), { target: { value: 'hello' } });
  let storedAtClose: string | undefined;
  onClose.mockImplementation(() => {
    void s.repo.get('notes', n.id).then((r) => (storedAtClose = r?.body));
  });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect((await s.repo.get('notes', n.id))?.body).toBe('hello');
  await waitFor(() => expect(storedAtClose).toBe('hello'));
});

it('the page going hidden saves at once', async () => {
  const n = await seed({ title: 't' });
  open(n.id);
  fireEvent.change(await screen.findByLabelText('正文'), { target: { value: 'bg' } });
  const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  await waitFor(async () => expect((await s.repo.get('notes', n.id))?.body).toBe('bg'));
  vis.mockRestore();
});

it('closing the editor (unmount) saves what was typed', async () => {
  const n = await seed({ title: 't' });
  const r = open(n.id);
  fireEvent.change(await screen.findByLabelText('正文'), { target: { value: 'gone' } });
  r.unmount();
  await waitFor(async () => expect((await s.repo.get('notes', n.id))?.body).toBe('gone'));
});

it('a new note closed or hidden without any text is never created', async () => {
  const r = open(null);
  fireEvent.change(screen.getByLabelText('标签'), { target: { value: '工作' } });
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '   ' } });
  const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  vis.mockRestore();
  window.dispatchEvent(new Event('pagehide'));
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  r.unmount();
  await new Promise((res) => setTimeout(res, 20));
  expect(await s.repo.list('notes')).toEqual([]);
});

it('saves pass the rev the editor last saw as baseRev', async () => {
  const n = await seed({ title: 't' }, 3);
  const update = vi.spyOn(s.repo, 'update');
  open(n.id);
  fireEvent.change(await screen.findByLabelText('正文'), { target: { value: 'x' } });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][3]).toEqual({ baseRev: 3 });
});

it('a remote change while clean replaces the text', async () => {
  const n = await seed({ title: 't' }, 3);
  const update = vi.spyOn(s.repo, 'update');
  open(n.id);
  expect(await screen.findByLabelText('正文')).toHaveValue('');
  await pull({ ...n, title: 'remote title', body: 'remote', rev: 5 });
  await waitFor(() => expect(screen.getByLabelText('正文')).toHaveValue('remote'));
  expect(screen.getByLabelText('标题')).toHaveValue('remote title');
  expect(screen.queryByText(NOTICE)).toBeNull();
  fireEvent.change(screen.getByLabelText('正文'), { target: { value: 'remote!' } });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][2]).toEqual({ body: 'remote!' });
  expect(update.mock.calls[0][3]).toEqual({ baseRev: 5 });
});

it('a remote change while dirty keeps the typed text, shows the notice, and the next save still uses the old rev', async () => {
  const n = await seed({ title: 't', body: '' }, 3);
  const update = vi.spyOn(s.repo, 'update');
  open(n.id);
  fireEvent.change(await screen.findByLabelText('正文'), { target: { value: 'mine' } });
  await pull({ ...n, title: 'theirs', rev: 5 });
  expect(await screen.findByText(NOTICE)).toBeInTheDocument();
  expect(screen.getByLabelText('正文')).toHaveValue('mine');
  expect(screen.getByLabelText('标题')).toHaveValue('t');
  const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  vis.mockRestore();
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][3]).toEqual({ baseRev: 3 });
  // The whole visible text must win over the other device's version, so the title it changed goes too.
  expect(update.mock.calls[0][2]).toEqual({ title: 't', body: 'mine' });
});

it('the own save coming back (same title and body, higher rev) only moves the rev', async () => {
  const n = await seed({ title: 't', body: '' }, 3);
  const update = vi.spyOn(s.repo, 'update');
  open(n.id);
  fireEvent.change(await screen.findByLabelText('正文'), { target: { value: 'mine' } });
  // Save once (返回 is not used: the editor stays open). Hidden flushes at once.
  const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  vis.mockRestore();
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByText('已保存')).toBeInTheDocument());
  // The push settled: the server's copy (same text, a newer rev and a newer pinned) comes back.
  await pull({ ...(await s.repo.get('notes', n.id))!, pinned: true, rev: 4 });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(screen.queryByText(NOTICE)).toBeNull();
  expect(screen.getByLabelText('正文')).toHaveValue('mine');
  fireEvent.change(screen.getByLabelText('正文'), { target: { value: 'mine2' } });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  expect(update.mock.calls[1][2]).toEqual({ body: 'mine2' });
  expect(update.mock.calls[1][3]).toEqual({ baseRev: 4 });
});

it('opens in preview when the body is not empty, in edit mode when it is', async () => {
  const a = await seed({ title: 'a', body: '# 你好' });
  const r = open(a.id);
  expect(await screen.findByRole('heading', { name: '你好' })).toBeInTheDocument();
  expect(screen.queryByLabelText('正文')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: '编辑' }));
  expect(screen.getByLabelText('正文')).toHaveValue('# 你好');
  r.unmount();
  const b = await seed({ title: 'b', body: '' });
  open(b.id);
  expect(await screen.findByLabelText('正文')).toHaveValue('');
  expect(screen.getByRole('button', { name: '预览' })).toBeInTheDocument();
});

it('clicking a preview checkbox toggles that line in the body and saves at once', async () => {
  const n = await seed({ title: 't', body: '- [ ] a\n- [ ] b' });
  const update = vi.spyOn(s.repo, 'update');
  open(n.id);
  await screen.findByText('b');
  const box = document.querySelector('input[data-task="1"]') as HTMLInputElement;
  fireEvent.click(box);
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][2]).toEqual({ body: '- [ ] a\n- [x] b' });
  await waitFor(() => expect((document.querySelector('input[data-task="1"]') as HTMLInputElement).checked).toBe(true));
  expect((document.querySelector('input[data-task="0"]') as HTMLInputElement).checked).toBe(false);
});

it('标签 input stores normalised labels', async () => {
  const n = await seed({ title: 't' });
  open(n.id);
  fireEvent.change(await screen.findByLabelText('标签'), { target: { value: '工作，生活 工作' } });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect((await s.repo.get('notes', n.id))?.labels).toEqual(['工作', '生活']);
});

it('a local write failure shows 保存失败 and keeps the text', async () => {
  const n = await seed({ title: 't' });
  vi.spyOn(s.repo, 'update').mockRejectedValue(new LocalWriteError('full'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  open(n.id);
  fireEvent.change(await screen.findByLabelText('正文'), { target: { value: 'keep me' } });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  expect(await screen.findByText('保存失败')).toBeInTheDocument();
  expect(screen.getByLabelText('正文')).toHaveValue('keep me');
  // The text is not lost: the editor stays open.
  expect(onClose).not.toHaveBeenCalled();
});

it('typing into a 100k-character body does not render markdown', async () => {
  const n = await seed({ title: 't', body: '' });
  open(n.id);
  const big = 'x'.repeat(100_000);
  fireEvent.change(await screen.findByLabelText('正文'), { target: { value: big } });
  fireEvent.change(screen.getByLabelText('正文'), { target: { value: big + 'y' } });
  expect(markdown.renderMarkdown).not.toHaveBeenCalled();
});

it('⋯ shows the actions without 编辑 and 升级; 删除 closes the editor', async () => {
  const n = await seed({ title: 't', body: '' });
  open(n.id);
  await userEvent.click(await screen.findByRole('button', { name: '更多操作' }));
  expect(screen.queryByRole('button', { name: '编辑' })).toBeNull();
  expect(screen.queryByRole('button', { name: '升级成笔记' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: '删除' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(await s.repo.list('notes')).toEqual([]);
});

it('undoing the typing kept over a remote change takes the remote version and writes nothing', async () => {
  const n = await seed({ title: 't', body: 'old' }, 3);
  const update = vi.spyOn(s.repo, 'update');
  open(n.id);
  await userEvent.click(await screen.findByRole('button', { name: '编辑' }));
  fireEvent.change(screen.getByLabelText('正文'), { target: { value: 'old!' } });
  await pull({ ...n, body: 'theirs', rev: 5 });
  expect(await screen.findByText(NOTICE)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('正文'), { target: { value: 'old' } });
  const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  vis.mockRestore();
  await waitFor(() => expect(screen.getByLabelText('正文')).toHaveValue('theirs'));
  expect(screen.queryByText(NOTICE)).toBeNull();
  fireEvent.change(screen.getByLabelText('正文'), { target: { value: 'theirs+' } });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][2]).toEqual({ body: 'theirs+' });
  expect(update.mock.calls[0][3]).toEqual({ baseRev: 5 });
});
