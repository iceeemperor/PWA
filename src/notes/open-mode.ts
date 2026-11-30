import type { LocalDb } from '../data/local-db';

/**
 * How a note or a journal day opens (user request after the stage 4 device check; the journal follows it too, stage 5): 'auto' is plan decision 9 (preview when the body is
 * not empty, else edit); 'edit' and 'preview' always open that way (an empty body still opens in edit: there is
 * nothing to preview). Kept per device in meta, like the todo sort choice; not synced, not in backups.
 */
export type NoteOpenMode = 'auto' | 'edit' | 'preview';

export const OPEN_MODE_META_KEY = 'note_open_mode';

export const isNoteOpenMode = (v: unknown): v is NoteOpenMode => v === 'auto' || v === 'edit' || v === 'preview';

/** The stored choice; 'auto' when none is stored or it cannot be read. */
export async function readOpenMode(db: Pick<LocalDb, 'getMeta'>): Promise<NoteOpenMode> {
  try {
    const v = await db.getMeta<unknown>(OPEN_MODE_META_KEY);
    return isNoteOpenMode(v) ? v : 'auto';
  } catch (e) {
    console.error('Could not read the note open mode', e);
    return 'auto';
  }
}

export function saveOpenMode(db: Pick<LocalDb, 'setMeta'>, m: NoteOpenMode): Promise<void> {
  return db.setMeta(OPEN_MODE_META_KEY, m);
}

/** The mode a note or journal day with this body opens in. */
export function initialMode(m: NoteOpenMode, body: string): 'edit' | 'preview' {
  if (body.trim() === '') return 'edit';
  return m === 'edit' ? 'edit' : 'preview';
}
