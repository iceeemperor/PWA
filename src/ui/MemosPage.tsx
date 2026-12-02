import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { Services } from '../app/services';
import type { NoteRecord } from '../domain/types';
import { NoteActions } from './NoteActions';
import { useLiveRecords } from './useLiveRecords';
import { useWriteAttempt, WriteError } from './write-error';

export interface MemosPageProps {
  services: Services;
  /** Opens a note in the notes page (after a memo was upgraded). */
  onOpenNote: (id: string) => void;
  /**
   * A search hit: opens that memo in its editor (turning on 显示归档 for an archived one). A new `seq` opens it again.
   * One that is gone (deleted elsewhere meanwhile) opens nothing.
   */
  openMemo?: { id: string; seq: number };
}

/** Pinned first, then newest first. */
export function sortMemos(list: NoteRecord[]): NoteRecord[] {
  return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
}

/** Quick capture: an always-there input on top, memo cards below. Tapping a card copies its text. */
export function MemosPage({ services, onOpenNote, openMemo }: MemosPageProps) {
  const { repo, engine } = services;
  const notes = useLiveRecords(repo, engine, 'notes');
  const { error, attempt } = useWriteAttempt();
  const [text, setText] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [menu, setMenu] = useState<string | null>(null);
  const [editing, setEditing] = useState<NoteRecord | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  useEffect(() => {
    if (!openMemo) return;
    let live = true;
    repo
      .get('notes', openMemo.id)
      .then((n) => {
        if (!live || !n || n.deleted_at !== null || n.kind !== 'memo') return;
        if (n.archived) setShowArchived(true);
        setMenu(null);
        setEditing(n);
      })
      .catch((e) => console.error('Could not open the memo', e));
    return () => {
      live = false;
    };
  }, [repo, openMemo]);

  function say(msg: string) {
    clearTimeout(toastTimer.current);
    setToast(msg);
    toastTimer.current = setTimeout(() => setToast(null), 2000);
  }

  async function add(e: FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body) return;
    if (await attempt(() => repo.create('notes', { kind: 'memo', body }))) setText('');
  }

  async function copy(body: string) {
    try {
      await navigator.clipboard.writeText(body);
      say('已复制');
    } catch {
      say('复制失败');
    }
  }

  const memos = useMemo(
    () => sortMemos(notes.filter((n) => n.kind === 'memo' && (showArchived || !n.archived))),
    [notes, showArchived],
  );
  const menuNote = menu === null ? undefined : notes.find((n) => n.id === menu);

  return (
    <section className="page memos-page">
      <form className="quick-add" onSubmit={add}>
        <input
          className="quick-title"
          placeholder="记一句，回车保存"
          aria-label="记一句"
          enterKeyHint="done"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </form>
      <WriteError error={error} />
      <div className="agenda-toolbar">
        <label className="check">
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
          显示归档
        </label>
      </div>
      {memos.length === 0 ? (
        <p className="muted empty">还没有备忘</p>
      ) : (
        <ul className="memo-list">
          {memos.map((m) => (
            <li key={m.id} className={`memo-card${m.color ? ` note-${m.color}` : ''}${m.archived ? ' archived' : ''}`}>
              <button type="button" className="memo-copy" onClick={() => void copy(m.body)}>
                <span className="memo-body">{m.body}</span>
              </button>
              {m.pinned && <span className="memo-pin" aria-label="已置顶">置顶</span>}
              <button type="button" className="memo-more" aria-label="更多操作" onClick={() => setMenu(m.id)}>
                ⋯
              </button>
            </li>
          ))}
        </ul>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
      {menuNote && (
        <NoteActions
          note={menuNote}
          repo={repo}
          onEdit={() => setEditing(menuNote)}
          onUpgrade={() => onOpenNote(menuNote.id)}
          onClose={() => setMenu(null)}
        />
      )}
      {editing && <MemoEditor key={editing.id} note={editing} repo={repo} onClose={() => setEditing(null)} />}
    </section>
  );
}

function MemoEditor({ note, repo, onClose }: { note: NoteRecord; repo: Services['repo']; onClose: () => void }) {
  const [body, setBody] = useState(note.body);
  const { error, setError, attempt } = useWriteAttempt();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  // The version the user opened: the write is based on it, so a change made elsewhere meanwhile is noticed.
  const opened = useRef(note);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Like 取消, Escape does nothing while a save is in flight.
      if (e.key === 'Escape' && !inFlight.current) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (inFlight.current) return;
    const b = body.trim();
    if (!b) {
      setError('内容不能为空');
      return;
    }
    if (b === opened.current.body) {
      onClose();
      return;
    }
    inFlight.current = true;
    setBusy(true);
    const ok = await attempt(() => repo.update('notes', note.id, { body: b }, { baseRev: opened.current.rev }));
    inFlight.current = false;
    setBusy(false);
    if (ok) onClose();
  }

  return (
    <div className="modal-backdrop">
      <form className="event-editor memo-editor" role="dialog" aria-modal="true" aria-label="编辑备忘" onSubmit={save}>
        <label className="field">
          备忘内容
          <textarea rows={5} autoFocus value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <WriteError error={error} />
        <div className="editor-actions">
          <button type="submit" className="primary" disabled={busy}>
            保存
          </button>
          <button type="button" onClick={onClose} disabled={busy}>
            取消
          </button>
        </div>
      </form>
    </div>
  );
}
