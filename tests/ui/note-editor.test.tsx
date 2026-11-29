// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
const LABELS_MSG = '标签最多 20 个，每个最多 50 个字';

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

it('the device open mode: 总是先编辑 opens a note with a body for editing; 总是先预览 opens it in preview', async () => {
  const a = await seed({ title: 'a', body: '# 你好' });
  const r = render(<NoteEditor repo={s.repo} engine={s.engine} noteId={a.id} onClose={onClose} openMode={async () => 'edit'} />);
  expect(await screen.findByLabelText('正文')).toHaveValue('# 你好');
  expect(screen.queryByRole('heading', { name: '你好' })).toBeNull();
  r.unmount();
  render(<NoteEditor repo={s.repo} engine={s.engine} noteId={a.id} onClose={onClose} openMode={async () => 'preview'} />);
  expect(await screen.findByRole('heading', { name: '你好' })).toBeInTheDocument();
});

it('an empty note opens for editing whatever the open mode, and a failed mode read counts as auto', async () => {
  const b = await seed({ title: 'b', body: '' });
  const r = render(<NoteEditor repo={s.repo} engine={s.engine} noteId={b.id} onClose={onClose} openMode={async () => 'preview'} />);
  expect(await screen.findByLabelText('正文')).toHaveValue('');
  r.unmount();
  const a = await seed({ title: 'a', body: '# 你好' });
  render(<NoteEditor repo={s.repo} engine={s.engine} noteId={a.id} onClose={onClose} openMode={() => Promise.reject(new Error('x'))} />);
  expect(await screen.findByRole('heading', { name: '你好' })).toBeInTheDocument();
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

describe('unsaved labels do not count against a remote title or body change', () => {
  it('typed labels: the remote body replaces the text, no notice, the labels stay and save on the new rev', async () => {
    // Fake timers: with real ones a slow run let the 0.8 s autosave save the labels before the pull landed, so the
    // case under test (labels still unsaved when the remote change arrives) was not reached.
    fake();
    const n = await seed({ title: 't', body: '', labels: ['旧'] }, 3);
    const update = vi.spyOn(s.repo, 'update');
    open(n.id);
    // The box is disabled until the note has loaded (a user cannot type into it before that).
    await waitFor(() => expect(screen.getByLabelText('标签')).toBeEnabled());
    fireEvent.change(screen.getByLabelText('标签'), { target: { value: '新' } });
    await pull({ ...n, title: 'their title', body: 'remote', rev: 5 });
    await waitFor(() => expect(screen.getByLabelText('正文')).toHaveValue('remote'));
    expect(screen.getByLabelText('标题')).toHaveValue('their title');
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.getByLabelText('标签')).toHaveValue('新');
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][2]).toEqual({ labels: ['新'] });
    expect(update.mock.calls[0][3]).toEqual({ baseRev: 5 });
    expect(await s.repo.get('notes', n.id)).toMatchObject({ title: 'their title', body: 'remote', labels: ['新'] });
  });

  it('invalid labels in the box: the remote body replaces the text, no notice, the box keeps them until fixed', async () => {
    const n = await seed({ title: 't', body: '', labels: ['旧'] }, 3);
    const update = vi.spyOn(s.repo, 'update');
    open(n.id);
    const bad = 'x'.repeat(51);
    await waitFor(() => expect(screen.getByLabelText('标签')).toBeEnabled());
    fireEvent.change(screen.getByLabelText('标签'), { target: { value: bad } });
    await pull({ ...n, body: 'remote', rev: 5 });
    await waitFor(() => expect(screen.getByLabelText('正文')).toHaveValue('remote'));
    expect(screen.queryByText(NOTICE)).toBeNull();
    expect(screen.getByLabelText('标签')).toHaveValue(bad);
    hide();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    // Nothing valid changed: no write, so the other device's body stays.
    expect(update).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('标签'), { target: { value: '工作' } });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][2]).toEqual({ labels: ['工作'] });
    expect(update.mock.calls[0][3]).toEqual({ baseRev: 5 });
    expect(await s.repo.get('notes', n.id)).toMatchObject({ title: 't', body: 'remote', labels: ['工作'] });
  });
});

const hide = () => {
  const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  vis.mockRestore();
};

function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { wait: () => p, open };
}

it('pagehide alone saves the typed text', async () => {
  const n = await seed({ title: 't' });
  open(n.id);
  fireEvent.change(await screen.findByLabelText('正文'), { target: { value: 'ph' } });
  window.dispatchEvent(new Event('pagehide'));
  await waitFor(async () => expect((await s.repo.get('notes', n.id))?.body).toBe('ph'));
});

it('a second flush while the create is in flight gives one note and the second change as an update', async () => {
  fake();
  const g = gate();
  const realCreate = s.repo.create.bind(s.repo);
  const create = vi.spyOn(s.repo, 'create').mockImplementation(async (...a) => {
    await g.wait();
    return realCreate(...a);
  });
  const update = vi.spyOn(s.repo, 'update');
  open(null);
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '标题' } });
  await tick(800);
  expect(create).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText('正文'), { target: { value: '正文' } });
  hide();
  g.open();
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(create).toHaveBeenCalledTimes(1);
  expect(update.mock.calls[0][2]).toEqual({ body: '正文' });
  expect(await notes()).toMatchObject([{ title: '标题', body: '正文' }]);
});

it('labels that break the rules are left out: the body still saves, a message shows, fixing them saves them', async () => {
  const n = await seed({ title: 't', labels: ['旧'] });
  open(n.id);
  const many = Array.from({ length: 21 }, (_, i) => 'l' + i).join(' ');
  fireEvent.change(await screen.findByLabelText('标签'), { target: { value: many } });
  fireEvent.change(screen.getByLabelText('正文'), { target: { value: '正文还在' } });
  expect(screen.getByText(LABELS_MSG)).toBeInTheDocument();
  hide();
  await waitFor(async () => expect((await s.repo.get('notes', n.id))?.body).toBe('正文还在'));
  expect((await s.repo.get('notes', n.id))?.labels).toEqual(['旧']);
  await waitFor(() => expect(screen.getByText('已保存')).toBeInTheDocument());
  expect(screen.queryByText('保存失败')).toBeNull();
  // One label over 50 characters is refused the same way.
  fireEvent.change(screen.getByLabelText('标签'), { target: { value: 'x'.repeat(51) } });
  expect(screen.getByText(LABELS_MSG)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('标签'), { target: { value: '工作 生活' } });
  expect(screen.queryByText(LABELS_MSG)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect((await s.repo.get('notes', n.id))?.labels).toEqual(['工作', '生活']);
});

it('a new note with bad labels is still created, without the labels', async () => {
  open(null);
  fireEvent.change(screen.getByLabelText('标签'), { target: { value: 'y'.repeat(51) } });
  fireEvent.change(screen.getByLabelText('标题'), { target: { value: '有标题' } });
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(await notes()).toMatchObject([{ title: '有标题', labels: [] }]);
});

describe('the note is deleted elsewhere while there is unsaved typing', () => {
  const RESAVED = '原笔记已在别处删除，已另存为一篇新笔记';

  async function expectResaved(originalId: string, onCreated: ReturnType<typeof vi.fn>) {
    expect(await screen.findByText(RESAVED)).toBeInTheDocument();
    const copies = (await notes()).filter((x) => x.id !== originalId);
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ kind: 'note', title: 't', body: '还没存的字', origin: null });
    expect(onCreated).toHaveBeenCalledTimes(1);
    expect(onCreated).toHaveBeenCalledWith(copies[0].id);
    // Later saves edit the copy; no second copy.
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '还没存的字+' } });
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const after = (await notes()).filter((x) => x.id !== originalId);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: copies[0].id, body: '还没存的字+' });
  }

  const openWithCreated = (id: string, onCreated: (id: string) => void) =>
    render(<NoteEditor repo={s.repo} engine={s.engine} noteId={id} onClose={onClose} onCreated={onCreated} />);

  it('trashed (pulled): the text is saved as a new note at once', async () => {
    const n = await seed({ title: 't' });
    const onCreated = vi.fn();
    openWithCreated(n.id, onCreated);
    fireEvent.change(await screen.findByLabelText('正文'), { target: { value: '还没存的字' } });
    await pull({ ...n, deleted_at: new Date().toISOString(), rev: 4 });
    await expectResaved(n.id, onCreated);
    expect((await s.repo.get('notes', n.id))?.deleted_at).not.toBeNull();
  });

  it('trashed without the editor hearing of it: the next save makes a new note', async () => {
    const n = await seed({ title: 't' });
    const onCreated = vi.fn();
    openWithCreated(n.id, onCreated);
    fireEvent.change(await screen.findByLabelText('正文'), { target: { value: '还没存的字' } });
    await s.db.raw.put('notes', { ...n, deleted_at: new Date().toISOString() });
    hide();
    await expectResaved(n.id, onCreated);
  });

  it('purged: the text is saved as a new note', async () => {
    const n = await seed({ title: 't' });
    const onCreated = vi.fn();
    openWithCreated(n.id, onCreated);
    fireEvent.change(await screen.findByLabelText('正文'), { target: { value: '还没存的字' } });
    const ts = new Date().toISOString();
    await pull({ ...n, title: '', body: '', deleted_at: ts, purged_at: ts, rev: 6 });
    await expectResaved(n.id, onCreated);
  });
});

it('a save that writes nothing does not say 已保存', async () => {
  const n = await seed({ title: 't', body: '' });
  open(n.id);
  await userEvent.click(await screen.findByRole('button', { name: '更多操作' }));
  expect(screen.getByRole('dialog')).toBeInTheDocument();
  expect(document.querySelector('.note-save-state')?.textContent).toBe('');
  hide();
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(document.querySelector('.note-save-state')?.textContent).toBe('');
});

it('a pull that lands right after the first read is not missed', async () => {
  const n = await seed({ title: 't', body: '' });
  const realGet = s.repo.get.bind(s.repo);
  vi.spyOn(s.repo, 'get').mockImplementationOnce(async (t, id) => {
    const rec = await realGet(t, id);
    // Written without telling anyone, before the editor has subscribed.
    await s.db.raw.put('notes', { ...n, body: 'remote', rev: 5 });
    return rec;
  });
  open(n.id);
  await waitFor(() => expect(screen.getByLabelText('正文')).toHaveValue('remote'));
});

it('a re-read while an own save is in flight neither reverts the text nor raises the notice', async () => {
  const n = await seed({ title: 't', body: 'old' }, 3);
  const g = gate();
  const realUpdate = s.repo.update.bind(s.repo);
  const update = vi.spyOn(s.repo, 'update').mockImplementation(async (...a) => {
    await g.wait();
    return realUpdate(...a);
  });
  open(n.id);
  await userEvent.click(await screen.findByRole('button', { name: '编辑' }));
  fireEvent.change(screen.getByLabelText('正文'), { target: { value: 'new' } });
  hide();
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  // The stored record still says 'old' (the write has not happened yet) when the engine event arrives.
  await act(async () => {
    await s.engine.sync();
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(screen.getByLabelText('正文')).toHaveValue('new');
  expect(screen.queryByText(NOTICE)).toBeNull();
  g.open();
  await waitFor(async () => expect((await s.repo.get('notes', n.id))?.body).toBe('new'));
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(screen.getByLabelText('正文')).toHaveValue('new');
  expect(screen.queryByText(NOTICE)).toBeNull();
});
