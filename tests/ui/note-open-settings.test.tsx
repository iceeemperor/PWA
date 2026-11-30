// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { LocalDb } from '../../src/data/local-db';
import { initialMode, OPEN_MODE_META_KEY, readOpenMode } from '../../src/notes/open-mode';
import { NoteOpenSettings } from '../../src/ui/NoteOpenSettings';

function fakeDb(initial: Record<string, unknown> = {}) {
  const meta = new Map(Object.entries(initial));
  const getMeta = (<T,>(k: string) => Promise.resolve(meta.get(k) as T | undefined)) as Pick<LocalDb, 'getMeta'>['getMeta'];
  return {
    getMeta,
    setMeta: vi.fn(async (k: string, v: unknown) => {
      meta.set(k, v);
    }),
  };
}

it('initialMode: auto previews a body, edit always edits, an empty body always edits', () => {
  expect(initialMode('auto', '# x')).toBe('preview');
  expect(initialMode('preview', '# x')).toBe('preview');
  expect(initialMode('edit', '# x')).toBe('edit');
  expect(initialMode('preview', '  \n')).toBe('edit');
  expect(initialMode('auto', '')).toBe('edit');
});

it('readOpenMode: a missing, unknown or unreadable value is auto', async () => {
  expect(await readOpenMode(fakeDb())).toBe('auto');
  expect(await readOpenMode(fakeDb({ [OPEN_MODE_META_KEY]: 'sideways' }))).toBe('auto');
  expect(await readOpenMode(fakeDb({ [OPEN_MODE_META_KEY]: 'edit' }))).toBe('edit');
  const broken = { getMeta: () => Promise.reject(new Error('gone')) };
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(await readOpenMode(broken)).toBe('auto');
  err.mockRestore();
});

it('shows the stored choice and saves a new one on this device', async () => {
  const db = fakeDb({ [OPEN_MODE_META_KEY]: 'preview' });
  render(<NoteOpenSettings db={db} />);
  const select = screen.getByLabelText('打开笔记和日记时');
  await waitFor(() => expect(select).toHaveValue('preview'));
  await userEvent.selectOptions(select, '总是先编辑');
  expect(select).toHaveValue('edit');
  expect(db.setMeta).toHaveBeenCalledWith(OPEN_MODE_META_KEY, 'edit');
});

it('a failed save says so', async () => {
  const db = fakeDb();
  db.setMeta.mockRejectedValueOnce(new Error('full'));
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  render(<NoteOpenSettings db={db} />);
  await userEvent.selectOptions(screen.getByLabelText('打开笔记和日记时'), '总是先预览');
  expect(await screen.findByRole('alert')).toHaveTextContent('没能保存这个选择');
  err.mockRestore();
});
