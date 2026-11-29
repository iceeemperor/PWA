import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import type { Repo } from '../data/repo';
import { normaliseLabels } from '../data/validate-note-fields';
import type { NewFields, NoteFields, NoteRecord } from '../domain/types';
import { renderMarkdown, toggleTask } from '../notes/markdown';
import type { SyncEngine } from '../sync/engine';
import { NoteActions } from './NoteActions';
import { useAutosave } from './useAutosave';
import { WriteError, writeErrorMessage } from './write-error';

export const REMOTE_CHANGE_NOTICE = '这篇笔记在另一台设备上改过，保存后那边的版本会存成冲突副本';

export interface NoteEditorProps {
  repo: Pick<Repo, 'create' | 'update' | 'remove' | 'get' | 'onChange'>;
  /** Its events are how the editor learns of records a sync run pulled (those writes bypass Repo.onChange). */
  engine: Pick<SyncEngine, 'subscribe'>;
  /** `null`: a new note, created on the first save that has a title or body (plan decision 5). */
  noteId: string | null;
  onClose: () => void;
  /** A new note was just created with this id. */
  onCreated?: (id: string) => void;
}

interface Content {
  title: string;
  body: string;
  labels: string[];
}

const sameLabels = (a: string[], b: string[]) => a.length === b.length && a.every((l, i) => l === b[i]);
const labelsText = (labels: string[]) => labels.join(' ');
const STATE_TEXT = { idle: '', saving: '保存中…', saved: '已保存', failed: '保存失败' } as const;

/**
 * The note editor (plan decisions 8 and 9). Saves 0.8 s after the last keystroke, and at once on 返回, when the page
 * goes hidden and when the editor goes away; each save sends only the fields that changed, based on the rev the
 * editor last saw. A change from another device is judged against the last saved content (`seen`) and that rev,
 * not the text on screen:
 * - same title and body as `seen` (our own save coming back, or another field changed): only the rev moves;
 * - otherwise, no unsaved typing: the new content replaces the text;
 * - otherwise: the typing stays, a notice says the other version will become a conflict copy, and the rev stays,
 *   so the server sees the edit as made on the old version.
 */
export function NoteEditor({ repo, engine, noteId, onClose, onCreated }: NoteEditorProps) {
  const [id, setId] = useState<string | null>(noteId);
  const [loaded, setLoaded] = useState(noteId === null);
  const [missing, setMissing] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [labels, setLabels] = useState('');
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [record, setRecord] = useState<NoteRecord | null>(null);
  const [notice, setNotice] = useState(false);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // What the save and the remote-change check work from; kept in refs so a save always sees the latest values.
  const idRef = useRef(noteId);
  const loadedRef = useRef(noteId === null);
  const cur = useRef({ title: '', body: '', labels: '' });
  const seen = useRef<Content>({ title: '', body: '', labels: [] });
  const rev = useRef(0);
  // The other device's title and body, while our unsaved typing is kept over them.
  const diverged = useRef<NoteRecord | null>(null);
  const gone = useRef(false);
  const failed = useRef(false);
  const closing = useRef(false);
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

  /** Takes a stored version as the content: shown, seen, and its rev is the base of the next save. */
  function adopt(rec: NoteRecord) {
    seen.current = { title: rec.title, body: rec.body, labels: rec.labels };
    rev.current = rec.rev;
    diverged.current = null;
    setNotice(false);
    show(rec);
  }

  const dirty = () => {
    const c = cur.current;
    const s = seen.current;
    return c.title !== s.title || c.body !== s.body || !sameLabels(normaliseLabels(c.labels), s.labels);
  };

  async function save() {
    if (gone.current || !loadedRef.current) return;
    failed.current = false;
    const { title: t, body: b } = cur.current;
    const ls = normaliseLabels(cur.current.labels);
    try {
      const nid = idRef.current;
      if (nid === null) {
        if (t.trim() === '' && b.trim() === '') return;
        const f: NewFields<'notes'> = { kind: 'note' };
        if (t !== '') f.title = t;
        if (b !== '') f.body = b;
        if (ls.length > 0) f.labels = ls;
        const rec = await repo.create('notes', f);
        idRef.current = rec.id;
        seen.current = { title: t, body: b, labels: ls };
        rev.current = rec.rev;
        setId(rec.id);
        setRecord(rec);
        callbacks.current.onCreated?.(rec.id);
      } else {
        const s = seen.current;
        const d = diverged.current;
        if (d !== null && !dirty()) {
          // The typing that was kept over the other version is undone: take that version, write nothing.
          adopt(d);
          return;
        }
        const patch: Partial<NoteFields> = {};
        // While another device's version is kept out, both texts go if they differ from it, so ours wins whole.
        if (t !== s.title || (d !== null && t !== d.title)) patch.title = t;
        if (b !== s.body || (d !== null && b !== d.body)) patch.body = b;
        if (!sameLabels(ls, s.labels)) patch.labels = ls;
        if (Object.keys(patch).length === 0) {
          setError(null);
          return;
        }
        // Recorded before the write: the re-read our own write triggers must find it already "seen".
        seen.current = { title: t, body: b, labels: ls };
        try {
          const rec = await repo.update('notes', nid, patch, { baseRev: rev.current });
          setRecord(rec);
        } catch (e) {
          seen.current = s;
          throw e;
        }
        diverged.current = null;
        setNotice(false);
      }
      setError(null);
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
    repo.get('notes', noteId).then(
      (rec) => {
        if (!live) return;
        if (!rec || rec.deleted_at !== null) {
          setMissing(true);
          return;
        }
        seen.current = { title: rec.title, body: rec.body, labels: rec.labels };
        rev.current = rec.rev;
        show(rec);
        setRecord(rec);
        setMode(rec.body.trim() === '' ? 'edit' : 'preview');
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
      if (!live || mine !== seq || gone.current) return;
      if (!rec || rec.deleted_at !== null) {
        // Deleted (here from ⋯, or elsewhere). Unsaved typing keeps the editor open: its saves fail visibly.
        if (!dirty()) {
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
      if (!dirty()) {
        adopt(rec);
        return;
      }
      diverged.current = rec;
      setNotice(true);
    };
    const offRepo = repo.onChange(() => void reload());
    const offEngine = engine.subscribe(() => void reload());
    return () => {
      live = false;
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
      {loaded &&
        (mode === 'edit' ? (
          <textarea className="note-body-input" aria-label="正文" placeholder="正文（支持 Markdown）" value={body} onChange={(e) => changeBody(e.target.value)} />
        ) : (
          <div className="note-preview" onClick={onPreviewClick} dangerouslySetInnerHTML={{ __html: html }} />
        ))}
      <input
        className="note-labels-input"
        aria-label="标签"
        placeholder="标签，用逗号或空格分开"
        disabled={!loaded}
        value={labels}
        onChange={(e) => {
          cur.current = { ...cur.current, labels: e.target.value };
          setLabels(e.target.value);
        }}
      />
      <p className="note-save-state muted" aria-live="polite">
        {STATE_TEXT[state]}
      </p>
      {error && error !== '保存失败' && <WriteError error={error} />}
      {menu && record && <NoteActions note={record} repo={repo} onClose={() => setMenu(false)} />}
    </section>
  );
}
