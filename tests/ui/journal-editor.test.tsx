// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import { LocalWriteError } from '../../src/data/repo';
import type { JournalRecord } from '../../src/domain/types';
import { journalId } from '../../src/journal/journal-id';
import * as writes from '../../src/journal/journal-writes';
import type { NoteOpenMode } from '../../src/notes/open-mode';
import { JournalEditor } from '../../src/ui/JournalEditor';
import { FAKE_USER_ID } from '../helpers/fake-auth';
import { createTestServices } from '../helpers/ui-services';

vi.mock('../../src/journal/journal-writes', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/journal/journal-writes')>();
  return { ...real, writeJournal: vi.fn(real.writeJournal) };
});

const U = FAKE_USER_ID;
const DAY = '2026-11-30';
const SEP = '\n\n---\n\n';
const NOTICE = '这篇日记在另一台设备上改过，保存后那边的版本会存成冲突副本';
const RESAVED = '这一天的日记已在别处删除，已另存为一篇新日记';

let s: Services;

beforeEach(async () => {
  s = await createTestServices();
  vi.mocked(writes.writeJournal).mockClear();
});
afterEach(() => {
  delete (globalThis as { jest?: unknown }).jest;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Fake setTimeout for the 0.8 s debounce (see note-editor.test.tsx). */
function fake() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  (globalThis as { jest?: unknown }).jest = { advanceTimersByTime: (ms: number) => vi.advanceTimersByTime(ms) };
}
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
/** Back to real timers, so waiting on IndexedDB work is not cut short by a fake clock running ahead. */
function real() {
  delete (globalThis as { jest?: unknown }).jest;
  vi.useRealTimers();
}

const hide = () => {
  const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.dispatchEvent(new Event('visibilitychange'));
  vis.mockRestore();
};
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });

/** The day's entry under journalId(U, date, n), stored with the given rev as if it had been synced. */
async function seed(body: string, o: { n?: number; rev?: number; date?: string } = {}): Promise<JournalRecord> {
  const date = o.date ?? DAY;
  const rec = await s.repo.create('journal', { date, body }, { id: await journalId(U, date, o.n ?? 0) });
  const stored = { ...rec, rev: o.rev ?? 3 };
  await s.db.raw.put('journal', stored);
  return stored;
}

/** What a pull does: write without Repo.onChange, then the engine tells its subscribers. */
async function pull(...recs: JournalRecord[]) {
  for (const r of recs) await s.db.raw.put('journal', r);
  await act(async () => {
    await s.engine.sync();
  });
}

const open = (o: { date?: string; mode?: NoteOpenMode } = {}) =>
  render(
    <JournalEditor
      repo={s.repo}
      engine={s.engine}
      userId={U}
      date={o.date ?? DAY}
      openMode={() => Promise.resolve(o.mode ?? 'auto')}
    />,
  );

async function box(): Promise<HTMLElement> {
  const b = await screen.findByLabelText('日记');
  await waitFor(() => expect(b).toBeEnabled());
  return b;
}

const live = async () => (await s.repo.list('journal')).sort((a, b) => (a.id < b.id ? -1 : 1));

it('an empty day shows an empty editor and creates nothing until something is typed', async () => {
  const r = open();
  const b = await box();
  expect(b).toHaveValue('');
  fireEvent.change(b, { target: { value: '   \n' } });
  hide();
  window.dispatchEvent(new Event('pagehide'));
  r.unmount();
  await settle();
  expect(await s.repo.list('journal')).toEqual([]);
  expect(writes.writeJournal).not.toHaveBeenCalled();
});

it('typing saves after 0.8 s through writeJournal: the first save creates the day, later ones update its body', async () => {
  fake();
  open();
  const b = await box();
  fireEvent.change(b, { target: { value: '今天' } });
  await tick(799);
  expect(writes.writeJournal).not.toHaveBeenCalled();
  await tick(1);
  real();
  await waitFor(() => expect(writes.writeJournal).toHaveBeenCalledTimes(1));
  expect(vi.mocked(writes.writeJournal).mock.calls[0].slice(1)).toEqual([U, DAY, '今天', undefined]);
  await waitFor(() => expect(screen.getByText('已保存')).toBeInTheDocument());
  const first = (await live())[0];
  expect(first).toMatchObject({ id: await journalId(U, DAY, 0), date: DAY, body: '今天' });

  const update = vi.spyOn(s.repo, 'update');
  fake();
  fireEvent.change(b, { target: { value: '今天下雨' } });
  await tick(799);
  expect(update).not.toHaveBeenCalled();
  await tick(1);
  real();
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][2]).toEqual({ body: '今天下雨' });
  expect(update.mock.calls[0][3]).toEqual({ baseRev: first.rev });
  expect(await live()).toMatchObject([{ id: first.id, body: '今天下雨' }]);
});

it('the page going hidden, pagehide and unmount each save at once', async () => {
  const e = await seed('a');
  const r = open({ mode: 'edit' });
  const b = await box();
  fireEvent.change(b, { target: { value: 'hidden' } });
  hide();
  await waitFor(async () => expect((await s.repo.get('journal', e.id))?.body).toBe('hidden'));
  fireEvent.change(b, { target: { value: 'pagehide' } });
  window.dispatchEvent(new Event('pagehide'));
  await waitFor(async () => expect((await s.repo.get('journal', e.id))?.body).toBe('pagehide'));
  fireEvent.change(b, { target: { value: 'unmount' } });
  r.unmount();
  await waitFor(async () => expect((await s.repo.get('journal', e.id))?.body).toBe('unmount'));
});

it('opens in preview when the day has text (auto), and follows the open setting', async () => {
  await seed('# 标题');
  const r1 = open();
  expect(await screen.findByRole('heading', { name: '标题' })).toBeInTheDocument();
  expect(screen.queryByLabelText('日记')).toBeNull();
  r1.unmount();
  const r2 = open({ mode: 'edit' });
  expect(await box()).toHaveValue('# 标题');
  r2.unmount();
  open({ mode: 'preview', date: '2026-11-29' });
  // An empty day always opens for editing.
  expect(await box()).toHaveValue('');
});

it('clicking a preview checkbox toggles that line and saves at once', async () => {
  const e = await seed('- [ ] 跑步\n- [ ] 读书');
  open();
  const boxes = await screen.findAllByRole('checkbox');
  fireEvent.click(boxes[1]);
  await waitFor(async () => expect((await s.repo.get('journal', e.id))?.body).toBe('- [ ] 跑步\n- [x] 读书'));
});

it('a remote change while clean replaces the text', async () => {
  const e = await seed('old', { rev: 3 });
  const update = vi.spyOn(s.repo, 'update');
  open({ mode: 'edit' });
  expect(await box()).toHaveValue('old');
  await pull({ ...e, body: 'remote', rev: 5 });
  await waitFor(() => expect(screen.getByLabelText('日记')).toHaveValue('remote'));
  expect(screen.queryByText(NOTICE)).toBeNull();
  fireEvent.change(screen.getByLabelText('日记'), { target: { value: 'remote!' } });
  hide();
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][2]).toEqual({ body: 'remote!' });
  expect(update.mock.calls[0][3]).toEqual({ baseRev: 5 });
});

it('a remote change while dirty keeps the typed text, shows the notice, and the save still uses the old rev', async () => {
  const e = await seed('old', { rev: 3 });
  const update = vi.spyOn(s.repo, 'update');
  open({ mode: 'edit' });
  fireEvent.change(await box(), { target: { value: 'mine' } });
  await pull({ ...e, body: 'theirs', rev: 5 });
  expect(await screen.findByText(NOTICE)).toBeInTheDocument();
  expect(screen.getByLabelText('日记')).toHaveValue('mine');
  hide();
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][2]).toEqual({ body: 'mine' });
  expect(update.mock.calls[0][3]).toEqual({ baseRev: 3 });
  await waitFor(() => expect(screen.queryByText(NOTICE)).toBeNull());
});

it('the own save coming back (same body, higher rev) only moves the rev', async () => {
  const e = await seed('old', { rev: 3 });
  const update = vi.spyOn(s.repo, 'update');
  open({ mode: 'edit' });
  fireEvent.change(await box(), { target: { value: 'mine' } });
  hide();
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByText('已保存')).toBeInTheDocument());
  await pull({ ...(await s.repo.get('journal', e.id))!, rev: 4 });
  await settle();
  expect(screen.queryByText(NOTICE)).toBeNull();
  expect(screen.getByLabelText('日记')).toHaveValue('mine');
  fireEvent.change(screen.getByLabelText('日记'), { target: { value: 'mine2' } });
  hide();
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  expect(update.mock.calls[1][3]).toEqual({ baseRev: 4 });
});

it('an entry another device wrote for an empty day shows up while nothing is typed', async () => {
  open();
  expect(await box()).toHaveValue('');
  const id = await journalId(U, DAY, 0);
  const at = '2026-11-30T01:00:00.000Z';
  await pull({ id, user_id: U, date: DAY, body: '那边写的', encrypted: false, crypto: null, created_at: at, updated_at: at, rev: 1, deleted_at: null, purged_at: null });
  await waitFor(() => expect(screen.getByLabelText('日记')).toHaveValue('那边写的'));
  expect(screen.queryByText(NOTICE)).toBeNull();
});

/** The sync engine settling a merge: the pushed row goes, the merged entry (another id) comes. */
async function merge(pushed: JournalRecord, merged: JournalRecord) {
  await s.db.raw.delete('journal', pushed.id);
  await pull(merged);
}

it('the entry is merged into another id: the editor follows it without a notice', async () => {
  const at = '2026-11-30T01:00:00.000Z';
  const zeroId = await journalId(U, DAY, 0);
  // This device had the n = 0 entry in the trash, so it wrote the day under n = 1.
  await s.db.raw.put('journal', { id: zeroId, user_id: U, date: DAY, body: 'old', encrypted: false, crypto: null, created_at: at, updated_at: at, rev: 2, deleted_at: at, purged_at: null });
  const mine = await seed('mine', { n: 1, rev: 1 });
  const update = vi.spyOn(s.repo, 'update');
  open({ mode: 'edit' });
  expect(await box()).toHaveValue('mine');
  const mergedBody = 'theirs' + SEP + 'mine';
  await merge(mine, { ...mine, id: zeroId, body: mergedBody, rev: 6 });
  await waitFor(() => expect(screen.getByLabelText('日记')).toHaveValue(mergedBody));
  expect(screen.queryByText(NOTICE)).toBeNull();
  fireEvent.change(screen.getByLabelText('日记'), { target: { value: mergedBody + '!' } });
  hide();
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0].slice(1)).toEqual([zeroId, { body: mergedBody + '!' }, { baseRev: 6 }]);
  expect(await s.repo.list('journal')).toMatchObject([{ id: zeroId, body: mergedBody + '!' }]);
});

it('merged while typing: the typing lands in its own part of the merged entry, without a notice', async () => {
  const otherId = await journalId(U, DAY, 1);
  const mine = await seed('mine', { rev: 1 });
  const update = vi.spyOn(s.repo, 'update');
  open({ mode: 'edit' });
  fireEvent.change(await box(), { target: { value: 'mine more' } });
  const mergedBody = 'theirs' + SEP + 'mine';
  await merge(mine, { ...mine, id: otherId, body: mergedBody, rev: 6 });
  await waitFor(() => expect(screen.getByLabelText('日记')).toHaveValue('theirs' + SEP + 'mine more'));
  expect(screen.queryByText(NOTICE)).toBeNull();
  hide();
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0].slice(1)).toEqual([otherId, { body: 'theirs' + SEP + 'mine more' }, { baseRev: 6 }]);
});

it('the entry deleted elsewhere while there is unsaved text: the text is saved as a new entry for the same day', async () => {
  const e = await seed('saved', { rev: 3 });
  open({ mode: 'edit' });
  fireEvent.change(await box(), { target: { value: '还没存的字' } });
  await pull({ ...e, deleted_at: new Date().toISOString(), rev: 4 });
  expect(await screen.findByText(RESAVED)).toBeInTheDocument();
  const newId = await journalId(U, DAY, 1);
  expect(await s.repo.list('journal')).toMatchObject([{ id: newId, date: DAY, body: '还没存的字' }]);
  expect((await s.repo.get('journal', e.id))?.deleted_at).not.toBeNull();
  // Decision 6 is writeJournal with no baseRev once the day has no live entry.
  expect(vi.mocked(writes.writeJournal).mock.calls.at(-1)!.slice(1)).toEqual([U, DAY, '还没存的字', undefined]);
  // Later saves edit the new entry.
  fireEvent.change(screen.getByLabelText('日记'), { target: { value: '还没存的字+' } });
  hide();
  await waitFor(async () => expect((await s.repo.get('journal', newId))?.body).toBe('还没存的字+'));
  expect(await s.repo.list('journal')).toHaveLength(1);
});

it('deleted elsewhere without the editor hearing of it: the next save makes the new entry', async () => {
  const e = await seed('saved', { rev: 3 });
  open({ mode: 'edit' });
  fireEvent.change(await box(), { target: { value: '还没存的字' } });
  await s.db.raw.put('journal', { ...e, deleted_at: new Date().toISOString() });
  hide();
  expect(await screen.findByText(RESAVED)).toBeInTheDocument();
  expect(await s.repo.list('journal')).toMatchObject([{ id: await journalId(U, DAY, 1), body: '还没存的字' }]);
});

it('deleted elsewhere with nothing unsaved: the editor shows the empty day', async () => {
  const e = await seed('saved', { rev: 3 });
  open({ mode: 'edit' });
  expect(await box()).toHaveValue('saved');
  await pull({ ...e, deleted_at: new Date().toISOString(), rev: 4 });
  await waitFor(() => expect(screen.getByLabelText('日记')).toHaveValue(''));
  expect(screen.queryByText(RESAVED)).toBeNull();
  expect(await s.repo.list('journal')).toEqual([]);
});

it('⋯ → 删除 moves the entry to the trash', async () => {
  const e = await seed('写过的');
  open({ mode: 'edit' });
  fireEvent.change(await box(), { target: { value: '写过的，又改了' } });
  await userEvent.click(screen.getByRole('button', { name: '更多操作' }));
  // The menu holds only 删除.
  const dialog = await screen.findByRole('dialog', { name: '日记操作' });
  expect(Array.from(dialog.querySelectorAll('button')).map((b) => b.textContent)).toEqual(['删除']);
  await userEvent.click(screen.getByRole('button', { name: '删除' }));
  await waitFor(async () => expect((await s.repo.get('journal', e.id))?.deleted_at).not.toBeNull());
  expect((await s.repo.get('journal', e.id))?.body).toBe('写过的，又改了');
  await waitFor(() => expect(screen.getByLabelText('日记')).toHaveValue(''));
  expect(screen.queryByRole('button', { name: '更多操作' })).toBeNull();
});

it('a local write failure shows 保存失败 and keeps the text', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(s.repo, 'create').mockRejectedValue(new LocalWriteError('disk full'));
  open();
  fireEvent.change(await box(), { target: { value: '留着' } });
  hide();
  expect(await screen.findByText('保存失败')).toBeInTheDocument();
  expect(screen.getByLabelText('日记')).toHaveValue('留着');
});

it('a day whose 20 ids are all used up says so', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.mocked(writes.writeJournal).mockRejectedValueOnce(new writes.JournalChainFullError());
  open();
  fireEvent.change(await box(), { target: { value: '写不进去' } });
  hide();
  expect(await screen.findByRole('alert')).toHaveTextContent('这一天的日记已被删除太多次');
  expect(screen.getByLabelText('日记')).toHaveValue('写不进去');
});

it('a live entry of the day under an id outside the chain (an imported one) is shown, updated, and never duplicated', async () => {
  const at = '2026-11-29T00:00:00.000Z';
  const FOREIGN = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
  await s.db.raw.put('journal', {
    id: FOREIGN, user_id: U, date: DAY, body: '导入的', encrypted: false, crypto: null,
    created_at: at, updated_at: at, rev: 5, deleted_at: null, purged_at: null,
  });
  open({ mode: 'edit' });
  const b = await box();
  await waitFor(() => expect(b).toHaveValue('导入的'));
  fake();
  fireEvent.change(b, { target: { value: '导入的，又写了' } });
  await tick(800);
  real();
  await waitFor(() => expect(screen.getByText('已保存')).toBeInTheDocument());
  expect(await live()).toMatchObject([{ id: FOREIGN, body: '导入的，又写了' }]);
  const ops = (await s.db.raw.getAll('queue')) as { kind: string; id: string; base_rev: number | null }[];
  expect(ops.map((o) => [o.kind, o.id, o.base_rev])).toEqual([['update', FOREIGN, 5]]);
  expect(b).toHaveValue('导入的，又写了');
});
