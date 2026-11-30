import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { Repo } from '../data/repo';
import type { JournalRecord } from '../domain/types';
import { findJournalEntry, journalChain } from '../journal/journal-read';
import { mergedPrefix, writeJournal } from '../journal/journal-writes';
import { renderMarkdown, toggleTask } from '../notes/markdown';
import { initialMode, type NoteOpenMode } from '../notes/open-mode';
import type { SyncEngine } from '../sync/engine';
import { AUTOSAVE_STATE_TEXT, useAutosave } from './useAutosave';
import { useWriteAttempt, WriteError, writeErrorMessage } from './write-error';

export const JOURNAL_REMOTE_NOTICE = '这篇日记在另一台设备上改过，保存后那边的版本会存成冲突副本';
export const JOURNAL_RESAVED_NOTICE = '这一天的日记已在别处删除，已另存为一篇新日记';
const TOO_MANY = '这一天的日记已被删除太多次';

export interface JournalEditorProps {
  repo: Repo;
  /** Its events are how the editor learns of records a sync run pulled (those writes bypass Repo.onChange). */
  engine: Pick<SyncEngine, 'subscribe'>;
  userId: string;
  /** The day being written. Fixed for the editor's life: the page gives each day its own editor (`key`). */
  date: string;
  /** How a day with text opens (the device's choice in 设置); 'auto' when absent. */
  openMode?: () => Promise<NoteOpenMode>;
}

const AUTO_MODE = () => Promise.resolve<NoteOpenMode>('auto');

/**
 * One day's journal entry (plan decisions 5 to 7), built like NoteEditor: saves 0.8 s after the last keystroke and at
 * once when the page goes hidden and when the editor goes away (another day, another tab); saves run one at a time
 * and read refs. The entry is found by its date, never by a kept id (decision 6): every re-read, and every save, looks
 * for the day's live entry again. Against the last saved body (`seen`) and its rev:
 * - same body as `seen` (our own save coming back, or the entry moved to another id unchanged): the id and rev move;
 * - the entry was merged (its body ends with the separator and `seen`) while there is unsaved typing: the typing is
 *   rebased onto the merge (its own part of the entry, the other part kept), the way the sync engine rebases queued
 *   edits (decision 4), with no notice;
 * - otherwise, no unsaved typing: the new body replaces the text;
 * - otherwise: the typing stays, a notice says the other version will become a conflict copy, and the rev stays.
 * A day with no entry shows an empty editor; the first non-blank text creates the entry through writeJournal.
 * The entry deleted elsewhere while there is unsaved typing: the text is saved as a new entry of the same day (the
 * next id of the chain: writeJournal with no baseRev, since the day has no live entry).
 */
export function JournalEditor({ repo, engine, userId, date, openMode = AUTO_MODE }: JournalEditorProps) {
  const [loaded, setLoaded] = useState(false);
  const [body, setBody] = useState('');
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [record, setRecord] = useState<JournalRecord | null>(null);
  const [notice, setNotice] = useState(false);
  const [resaved, setResaved] = useState(false);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ids = useRef<string[] | null>(null);
  const loadedRef = useRef(false);
  const cur = useRef('');
  // The body last saved or taken from the stored entry, the entry's id and its rev ('' / null / 0: the day has none).
  const seen = useRef('');
  const entryId = useRef<string | null>(null);
  const rev = useRef(0);
  // The other device's version, while our unsaved typing is kept over it.
  const diverged = useRef<JournalRecord | null>(null);
  // The entry went away under unsaved typing: the next save re-creates it and says so.
  const lost = useRef(false);
  const failed = useRef(false);
  const writing = useRef(false);
  const recheck = useRef(false);
  const reloadRef = useRef<(() => void) | null>(null);

  function show(text: string) {
    cur.current = text;
    setBody(text);
  }

  const dirty = () => cur.current !== seen.current;

  /** Takes a stored version (or the day having none) as the content. */
  function adopt(rec: JournalRecord | null) {
    entryId.current = rec?.id ?? null;
    rev.current = rec?.rev ?? 0;
    seen.current = rec?.body ?? '';
    diverged.current = null;
    setNotice(false);
    setRecord(rec);
    show(seen.current);
    // Nothing to preview: a day left empty (deleted, say) shows the empty editor.
    if (seen.current.trim() === '') setMode('edit');
  }

  /**
   * Judges the day's entry as just read against what the editor holds. Returns true when the entry went away under
   * unsaved typing (the caller saves at once, which makes the new entry).
   */
  function judge(found: JournalRecord | null): boolean {
    if (found === null) {
      if (entryId.current === null && diverged.current === null) return false;
      if (!dirty()) {
        adopt(null);
        return false;
      }
      // Deleted elsewhere (or here): the typing stays and will be saved as a new entry of the day.
      entryId.current = null;
      rev.current = 0;
      seen.current = '';
      diverged.current = null;
      lost.current = true;
      setNotice(false);
      setRecord(null);
      return true;
    }
    setRecord(found);
    if (found.body === seen.current) {
      entryId.current = found.id;
      rev.current = found.rev;
      diverged.current = null;
      setNotice(false);
      return false;
    }
    if (!dirty()) {
      adopt(found);
      return false;
    }
    const prefix = seen.current.trim() === '' ? null : mergedPrefix(found.body, seen.current);
    if (prefix !== null) {
      // A merge of what we saved with another device's entry: our typing goes after their part.
      entryId.current = found.id;
      rev.current = found.rev;
      seen.current = found.body;
      diverged.current = null;
      setNotice(false);
      show(prefix + cur.current);
      return false;
    }
    diverged.current = found;
    setNotice(true);
    return false;
  }

  async function guarded<T>(fn: () => Promise<T>): Promise<T> {
    writing.current = true;
    try {
      return await fn();
    } finally {
      writing.current = false;
      if (recheck.current) {
        recheck.current = false;
        reloadRef.current?.();
      }
    }
  }

  /** Writes the text if it changed; resolves to whether anything was written. */
  async function save(): Promise<boolean> {
    if (!loadedRef.current || ids.current === null) return false;
    failed.current = false;
    try {
      // The entry is looked for again: it may have moved (merge) or gone (deleted elsewhere) unheard of.
      judge(await findJournalEntry(repo, ids.current, date));
      const text = cur.current;
      const before = seen.current;
      const fresh = entryId.current === null && diverged.current === null;
      if (text === before || (fresh && text.trim() === '')) {
        setError(null);
        return false;
      }
      // Recorded before the write: the re-read our own write triggers must find it already "seen".
      seen.current = text;
      let rec: JournalRecord;
      try {
        rec = await guarded(() => writeJournal(repo, userId, date, text, fresh ? undefined : { baseRev: rev.current }));
      } catch (e) {
        seen.current = before;
        throw e;
      }
      entryId.current = rec.id;
      rev.current = rec.rev;
      diverged.current = null;
      setNotice(false);
      setRecord(rec);
      if (lost.current) {
        lost.current = false;
        setResaved(true);
      }
      setError(null);
      return true;
    } catch (e) {
      failed.current = true;
      setError(e instanceof Error && e.message === TOO_MANY ? TOO_MANY : writeErrorMessage(e));
      throw e;
    }
  }

  const { flush, state } = useAutosave(save, [body]);

  // The day's entry, and the open mode.
  useEffect(() => {
    let live = true;
    const openModeRead = openMode().catch((): NoteOpenMode => 'auto');
    journalChain(userId, date)
      .then(async (chain) => {
        const [rec, m] = await Promise.all([findJournalEntry(repo, chain, date), openModeRead]);
        if (!live) return;
        ids.current = chain;
        adopt(rec);
        setMode(initialMode(m, rec?.body ?? ''));
        loadedRef.current = true;
        setLoaded(true);
      })
      .catch((e) => {
        console.error('Could not read the journal entry', e);
        if (live) setError('读取失败，请重试');
      });
    return () => {
      live = false;
    };
    // Opened once: the page gives another day its own editor.
  }, []);

  // Changes from elsewhere: this device's other writes (Repo.onChange) and pulled records (engine events).
  useEffect(() => {
    if (!loaded || ids.current === null) return;
    const chain = ids.current;
    let live = true;
    let seq = 0;
    const reload = async () => {
      const mine = ++seq;
      let found: JournalRecord | null;
      try {
        found = await findJournalEntry(repo, chain, date);
      } catch (e) {
        console.error('Could not read the journal entry', e);
        return;
      }
      if (!live || mine !== seq) return;
      // Our own write is still settling: judge the entry once it has (see `guarded`).
      if (writing.current) {
        recheck.current = true;
        return;
      }
      if (judge(found)) void flush();
    };
    reloadRef.current = () => void reload();
    const offRepo = repo.onChange(() => void reload());
    const offEngine = engine.subscribe(() => void reload());
    // A change that landed between the first read and these subscriptions is not missed.
    void reload();
    return () => {
      live = false;
      reloadRef.current = null;
      offRepo();
      offEngine();
    };
  }, [repo, engine, date, loaded]);

  async function openMenu() {
    await flush();
    if (!failed.current) setMenu(true);
  }

  function changeBody(next: string) {
    cur.current = next;
    setBody(next);
  }

  function onPreviewClick(e: MouseEvent<HTMLDivElement>) {
    const box = (e.target as HTMLElement).closest('input[data-task]');
    if (!box) return;
    e.preventDefault();
    const next = toggleTask(cur.current, Number(box.getAttribute('data-task')));
    if (next === cur.current) return;
    changeBody(next);
    void flush();
  }

  // Rendered only in preview: a long body must not be parsed on every keystroke.
  const html = useMemo(() => (mode === 'preview' ? renderMarkdown(body) : ''), [mode, body]);

  return (
    <div className="journal-editor note-editor">
      <div className="journal-editor-bar">
        <button type="button" disabled={!loaded} onClick={() => setMode(mode === 'edit' ? 'preview' : 'edit')}>
          {mode === 'edit' ? '预览' : '编辑'}
        </button>
        <span className="note-save-state muted" aria-live="polite">
          {AUTOSAVE_STATE_TEXT[state]}
        </span>
        {record && (
          <button type="button" className="note-more" aria-label="更多操作" onClick={() => void openMenu()}>
            ⋯
          </button>
        )}
      </div>
      {notice && <p className="notice">{JOURNAL_REMOTE_NOTICE}</p>}
      {resaved && <p className="notice">{JOURNAL_RESAVED_NOTICE}</p>}
      {mode === 'edit' || !loaded ? (
        <textarea
          className="note-body-input"
          aria-label="日记"
          placeholder="今天想记点什么（支持 Markdown）"
          disabled={!loaded}
          value={body}
          onChange={(e) => changeBody(e.target.value)}
        />
      ) : (
        <div className="note-preview" onClick={onPreviewClick} dangerouslySetInnerHTML={{ __html: html }} />
      )}
      {error && error !== '保存失败' && <WriteError error={error} />}
      {menu && record && <JournalActions entry={record} repo={repo} onClose={() => setMenu(false)} />}
    </div>
  );
}

/** The ⋯ panel: only 删除, which moves the entry to the trash (plan decision 7). */
function JournalActions({ entry, repo, onClose }: { entry: JournalRecord; repo: Pick<Repo, 'remove'>; onClose: () => void }) {
  const { error, attempt } = useWriteAttempt();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function remove() {
    setBusy(true);
    const ok = await attempt(() => repo.remove('journal', entry.id));
    setBusy(false);
    if (ok) onClose();
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="note-actions" role="dialog" aria-label="日记操作" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
          删除
        </button>
        <WriteError error={error} />
      </div>
    </div>
  );
}
