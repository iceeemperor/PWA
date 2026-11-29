import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { PurgedRecordError, RecordNotFoundError, TrashedRecordError, type Repo } from '../data/repo';
import { normaliseLabels, validateNoteFields } from '../data/validate-note-fields';
import type { NewFields, NoteFields, NoteRecord } from '../domain/types';
import { renderMarkdown, toggleTask } from '../notes/markdown';
import { initialMode, type NoteOpenMode } from '../notes/open-mode';
import type { SyncEngine } from '../sync/engine';
import { NoteActions } from './NoteActions';
import { useAutosave } from './useAutosave';
import { WriteError, writeErrorMessage } from './write-error';

export const REMOTE_CHANGE_NOTICE = '这篇笔记在另一台设备上改过，保存后那边的版本会存成冲突副本';
export const RESAVED_NOTICE = '原笔记已在别处删除，已另存为一篇新笔记';
export const LABELS_INVALID = '标签最多 20 个，每个最多 50 个字';

export interface NoteEditorProps {
  repo: Pick<Repo, 'create' | 'update' | 'remove' | 'get' | 'onChange'>;
  /** Its events are how the editor learns of records a sync run pulled (those writes bypass Repo.onChange). */
  engine: Pick<SyncEngine, 'subscribe'>;
  /** `null`: a new note, created on the first save that has a title or body (plan decision 5). */
  noteId: string | null;
  onClose: () => void;
  /** A new note was just created with this id (also when the opened one was deleted elsewhere and re-saved). */
  onCreated?: (id: string) => void;
  /** How a stored note opens (the device's choice in 设置); 'auto' when absent. */
  openMode?: () => Promise<NoteOpenMode>;
}

interface Content {
  title: string;
  body: string;
  labels: string[];
}

const sameLabels = (a: string[], b: string[]) => a.length === b.length && a.every((l, i) => l === b[i]);
const labelsText = (labels: string[]) => labels.join(' ');

/** Whether the labels pass the note field rules (the same check the Repo makes). */
function labelsValid(labels: string[]): boolean {
  try {
    validateNoteFields({
      kind: 'note',
      title: '',
      body: '',
      checklist: [],
      color: null,
      pinned: false,
      labels,
      archived: false,
      origin: null,
      encrypted: false,
      crypto: null,
    });
    return true;
  } catch {
    return false;
  }
}

const STATE_TEXT = { idle: '', saving: '保存中…', saved: '已保存', failed: '保存失败' } as const;

const isGoneError = (e: unknown) => e instanceof TrashedRecordError || e instanceof PurgedRecordError || e instanceof RecordNotFoundError;

/**
 * The note editor (plan decisions 8 and 9). Saves 0.8 s after the last keystroke, and at once on 返回, when the page
 * goes hidden and when the editor goes away; each save sends only the fields that changed, based on the rev the
 * editor last saw. A change from another device is judged against the last saved content (`seen`) and that rev,
 * not the text on screen:
 * - same title and body as `seen` (our own save coming back, or another field changed): only the rev moves;
 * - otherwise, no unsaved title or body typing: the new title and body replace the text (typed labels stay);
 * - otherwise: the typing stays, a notice says the other version will become a conflict copy, and the rev stays,
 *   so the server sees the edit as made on the old version.
 * Labels that break the field rules are left out of the save (title and body still go) and flagged under the box.
 * A note deleted elsewhere while there is unsaved typing: the visible text is saved as a new note, edited from then on.
 */
const AUTO_MODE = () => Promise.resolve<NoteOpenMode>('auto');

export function NoteEditor({ repo, engine, noteId, onClose, onCreated, openMode = AUTO_MODE }: NoteEditorProps) {
  const [id, setId] = useState<string | null>(noteId);
  const [loaded, setLoaded] = useState(noteId === null);
  const [missing, setMissing] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [labels, setLabels] = useState('');
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [record, setRecord] = useState<NoteRecord | null>(null);
  const [notice, setNotice] = useState(false);
  const [resaved, setResaved] = useState(false);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // What the save and the remote-change check work from; kept in refs so a save always sees the latest values.
  const idRef = useRef(noteId);
  const loadedRef = useRef(noteId === null);
  const cur = useRef({ title: '', body: '', labels: '' });
  const seen = useRef<Content>({ title: '', body: '', labels: [] });
  const rev = useRef(0);
  // The other device's version, while our unsaved typing is kept over it.
  const diverged = useRef<NoteRecord | null>(null);
  const gone = useRef(false);
  const failed = useRef(false);
  const closing = useRef(false);
  // A write of ours is in flight: a re-read meanwhile is redone once it settles.
  const writing = useRef(false);
  const recheck = useRef(false);
  const reloadRef = useRef<(() => void) | null>(null);
  const callbacks = useRef({ onClose, onCreated });
  useEffect(() => {
    callbacks.current = { onClose, onCreated };
  });

  function show(c: Content) {
    cur.current = { title: c.title, body: c.body, labels: labelsText(c.labels) };
    setTitle(c.title);
    setBody(c.body);
    setLabels(labelsText(c.labels));
  }

  /**
   * Takes a stored version as the content: its title and body are shown, it is seen, and its rev is the base of the
   * next save. Labels typed in the box (maybe not yet valid) stay, and the next save sends them only if they differ
   * from the record's; a box still holding the saved labels follows the record's.
   */
  function adoptText(rec: NoteRecord) {
    const untouched = sameLabels(normaliseLabels(cur.current.labels), seen.current.labels);
    seen.current = { title: rec.title, body: rec.body, labels: rec.labels };
    rev.current = rec.rev;
    diverged.current = null;
    setNotice(false);
    if (untouched) show(rec);
    else {
      cur.current = { ...cur.current, title: rec.title, body: rec.body };
      setTitle(rec.title);
      setBody(rec.body);
    }
  }

  /** The labels a save writes: the typed ones when they pass the field rules, else the saved ones stay. */
  const labelsToSave = (): string[] => {
    const ls = normaliseLabels(cur.current.labels);
    return labelsValid(ls) ? ls : seen.current.labels;
  };

  /** Unsaved title or body typing: what a remote change is judged on (labels never make a conflict copy). */
  const textDirty = () => {
    const c = cur.current;
    const s = seen.current;
    return c.title !== s.title || c.body !== s.body;
  };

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

  /** Creates a note from the visible text. False (nothing written) when title and body are blank (decision 5). */
  async function createFromScreen(): Promise<boolean> {
    const { title: t, body: b } = cur.current;
    if (t.trim() === '' && b.trim() === '') return false;
    const ls = labelsToSave();
    const f: NewFields<'notes'> = { kind: 'note' };
    if (t !== '') f.title = t;
    if (b !== '') f.body = b;
    if (ls.length > 0) f.labels = ls;
    const rec = await guarded(() => repo.create('notes', f));
    idRef.current = rec.id;
    seen.current = { title: t, body: b, labels: ls };
    rev.current = rec.rev;
    diverged.current = null;
    setNotice(false);
    setId(rec.id);
    setRecord(rec);
    callbacks.current.onCreated?.(rec.id);
    return true;
  }

  /** Writes what changed; resolves to whether anything was written. */
  async function save(): Promise<boolean> {
    if (gone.current || !loadedRef.current) return false;
    failed.current = false;
    try {
      const nid = idRef.current;
      if (nid === null) {
        const wrote = await createFromScreen();
        setError(null);
        return wrote;
      }
      if (diverged.current !== null && !textDirty()) {
        // The typing that was kept over the other version is undone: take that version (only labels may still go).
        adoptText(diverged.current);
      }
      const { title: t, body: b } = cur.current;
      const ls = labelsToSave();
      const s = seen.current;
      const d = diverged.current;
      const patch: Partial<NoteFields> = {};
      // While another device's version is kept out, both texts go if they differ from it, so ours wins whole.
      if (t !== s.title || (d !== null && t !== d.title)) patch.title = t;
      if (b !== s.body || (d !== null && b !== d.body)) patch.body = b;
      if (!sameLabels(ls, s.labels)) patch.labels = ls;
      if (Object.keys(patch).length === 0) {
        setError(null);
        return false;
      }
      // Recorded before the write: the re-read our own write triggers must find it already "seen".
      seen.current = { title: t, body: b, labels: ls };
      try {
        const rec = await guarded(() => repo.update('notes', nid, patch, { baseRev: rev.current }));
        setRecord(rec);
      } catch (e) {
        seen.current = s;
        if (!isGoneError(e)) throw e;
        // Deleted elsewhere: the visible text becomes a new note, and the editor edits that one from now on.
        // Saves are serialised, so a second flush finds idRef already moved and updates the new note.
        if (!(await createFromScreen())) {
          gone.current = true;
          callbacks.current.onClose();
          return false;
        }
        setResaved(true);
        setError(null);
        return true;
      }
      diverged.current = null;
      setNotice(false);
      setError(null);
      return true;
    } catch (e) {
      failed.current = true;
      setError(writeErrorMessage(e));
      throw e;
    }
  }

  const { flush, state } = useAutosave(save, [title, body, labels]);

  // The stored note.
  useEffect(() => {
    if (noteId === null) return;
    let live = true;
    // The open mode never fails (readOpenMode falls back to 'auto'); a caller's rejection counts as 'auto' too.
    const openModeRead = openMode().catch((): NoteOpenMode => 'auto');
    Promise.all([repo.get('notes', noteId), openModeRead]).then(
      ([rec, m]) => {
        if (!live) return;
        if (!rec || rec.deleted_at !== null) {
          setMissing(true);
          return;
        }
        seen.current = { title: rec.title, body: rec.body, labels: rec.labels };
        rev.current = rec.rev;
        show(rec);
        setRecord(rec);
        setMode(initialMode(m, rec.body));
        loadedRef.current = true;
        setLoaded(true);
      },
      (e) => {
        console.error('Could not read the note', e);
        if (live) setMissing(true);
      },
    );
    return () => {
      live = false;
    };
    // Opened once; a later noteId (the id this editor just created) is the same note.
  }, []);

  // Changes from elsewhere: this device's other writes (Repo.onChange) and pulled records (engine events).
  useEffect(() => {
    if (id === null || !loaded) return;
    let live = true;
    let seq = 0;
    const reload = async () => {
      const mine = ++seq;
      let rec: NoteRecord | undefined;
      try {
        rec = await repo.get('notes', id);
      } catch (e) {
        console.error('Could not read the note', e);
        return;
      }
      // A stale subscription: the editor moved on to a re-saved copy (idRef changes before the re-render).
      if (!live || mine !== seq || gone.current || idRef.current !== id) return;
      // Our own write is still settling: judge the record once it has (see `guarded`).
      if (writing.current) {
        recheck.current = true;
        return;
      }
      if (!rec || rec.deleted_at !== null) {
        // Deleted (here from ⋯, or elsewhere). Unsaved typing is saved at once, which keeps it as a new note.
        if (textDirty()) void flush();
        else {
          gone.current = true;
          callbacks.current.onClose();
        }
        return;
      }
      setRecord(rec);
      const s = seen.current;
      if (rec.title === s.title && rec.body === s.body) {
        rev.current = rec.rev;
        diverged.current = null;
        setNotice(false);
        // Labels changed elsewhere follow along while the box holds the saved ones.
        if (!sameLabels(rec.labels, s.labels) && sameLabels(normaliseLabels(cur.current.labels), s.labels)) {
          seen.current = { ...s, labels: rec.labels };
          cur.current = { ...cur.current, labels: labelsText(rec.labels) };
          setLabels(labelsText(rec.labels));
        }
        return;
      }
      if (!textDirty()) {
        // Unsaved labels alone do not hold the other version out: its title and body come in, the labels stay.
        adoptText(rec);
        return;
      }
      diverged.current = rec;
      setNotice(true);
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
  }, [repo, engine, id, loaded]);

  async function back() {
    if (closing.current) return;
    closing.current = true;
    await flush();
    closing.current = false;
    // A failed save keeps the editor open, so the text is not lost.
    if (failed.current) return;
    gone.current = true;
    callbacks.current.onClose();
  }

  async function openMenu() {
    await flush();
    if (!failed.current) setMenu(true);
  }

  function changeBody(next: string) {
    cur.current = { ...cur.current, body: next };
    setBody(next);
  }

  function onPreviewClick(e: MouseEvent<HTMLDivElement>) {
    const box = (e.target as HTMLElement).closest('input[data-task]');
    if (!box) return;
    e.preventDefault();
    const next = toggleTask(cur.current.body, Number(box.getAttribute('data-task')));
    if (next === cur.current.body) return;
    changeBody(next);
    void flush();
  }

  const labelsBad = useMemo(() => !labelsValid(normaliseLabels(labels)), [labels]);

  // Rendered only in preview: a long body must not be parsed on every keystroke.
  const html = useMemo(() => (mode === 'preview' ? renderMarkdown(body) : ''), [mode, body]);

  if (missing) {
    return (
      <section className="page note-editor">
        <div className="note-editor-bar">
          <button type="button" onClick={() => onClose()}>
            返回
          </button>
        </div>
        <p className="muted empty">找不到这篇笔记</p>
      </section>
    );
  }

  return (
    <section className="page note-editor">
      <div className="note-editor-bar">
        <button type="button" onClick={() => void back()}>
          返回
        </button>
        <input
          className="note-title-input"
          aria-label="标题"
          placeholder="标题"
          disabled={!loaded}
          value={title}
          onChange={(e) => {
            cur.current = { ...cur.current, title: e.target.value };
            setTitle(e.target.value);
          }}
        />
        <button type="button" disabled={!loaded} onClick={() => setMode(mode === 'edit' ? 'preview' : 'edit')}>
          {mode === 'edit' ? '预览' : '编辑'}
        </button>
        {record && (
          <button type="button" className="note-more" aria-label="更多操作" onClick={() => void openMenu()}>
            ⋯
          </button>
        )}
      </div>
      {notice && <p className="notice">{REMOTE_CHANGE_NOTICE}</p>}
      {resaved && <p className="notice">{RESAVED_NOTICE}</p>}
      {loaded &&
        (mode === 'edit' ? (
          <textarea className="note-body-input" aria-label="正文" placeholder="正文（支持 Markdown）" value={body} onChange={(e) => changeBody(e.target.value)} />
        ) : (
          <div className="note-preview" onClick={onPreviewClick} dangerouslySetInnerHTML={{ __html: html }} />
        ))}
      <input
        className="note-labels-input"
        aria-label="标签"
        aria-invalid={labelsBad || undefined}
        placeholder="标签，用逗号或空格分开"
        disabled={!loaded}
        value={labels}
        onChange={(e) => {
          cur.current = { ...cur.current, labels: e.target.value };
          setLabels(e.target.value);
        }}
      />
      {labelsBad && (
        <p className="error" role="alert">
          {LABELS_INVALID}
        </p>
      )}
      <p className="note-save-state muted" aria-live="polite">
        {STATE_TEXT[state]}
      </p>
      {error && error !== '保存失败' && <WriteError error={error} />}
      {menu && record && <NoteActions note={record} repo={repo} onClose={() => setMenu(false)} />}
    </section>
  );
}
