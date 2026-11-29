import { useMemo, useRef } from 'react';
import type { Services } from '../app/services';
import type { NoteRecord } from '../domain/types';
import { firstLine } from '../notes/markdown';
import { readOpenMode } from '../notes/open-mode';
import { NoteEditor } from './NoteEditor';
import type { NotesFilter } from './Shell';
import { useLiveRecords } from './useLiveRecords';

export interface NotesPageProps {
  services: Services;
  filter: NotesFilter;
  onFilterChange: (f: NotesFilter) => void;
  /** A note's id or 'new': the editor shows; null: the list. */
  openId: string | 'new' | null;
  onOpen: (id: string | 'new' | null) => void;
}

/** Pinned first, then the most recently changed first (plan decision 12). */
export function sortNotes(list: NoteRecord[]): NoteRecord[] {
  return [...list].sort((a, b) => Number(b.pinned) - Number(a.pinned) || (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0));
}

/** What a list row calls a note: its title, else the first line of its body. */
export function noteName(n: NoteRecord): string {
  return n.title.trim() || firstLine(n.body) || '无标题';
}

/** Long Markdown notes: label chips and toggles on top, the list below; a note opens in the editor. */
export function NotesPage({ services, filter, onFilterChange, openId, onOpen }: NotesPageProps) {
  const { repo, engine } = services;
  // The openId of the latest render: a note created by an editor that has already been left (the save its unmount
  // makes, say after 查看 in the banner) must not reopen it.
  const latestOpen = useRef(openId);
  latestOpen.current = openId;

  // One editor per opening. A note the editor has just created (a new one, or a re-saved copy of one deleted
  // elsewhere) becomes openId, so returning to the tab opens it, but keeps the same editor: remounting would reload it
  // into preview mid-typing and drop its notices.
  const session = useRef({ openId, key: 0, adopted: null as string | null });
  if (openId !== session.current.openId) {
    // Also a note re-saved as a new one because the opened one was deleted elsewhere.
    const adopting = openId !== null && openId === session.current.adopted;
    session.current = { openId, key: adopting ? session.current.key : session.current.key + 1, adopted: null };
  }

  if (openId !== null) {
    const opened = openId;
    return (
      <NoteEditor
        key={session.current.key}
        repo={repo}
        engine={engine}
        noteId={openId === 'new' ? null : openId}
        openMode={() => readOpenMode(services.db)}
        onClose={() => onOpen(null)}
        onCreated={(id) => {
          // Left meanwhile (another note opened, or the list shown): the note is created, the editor stays closed.
          if (latestOpen.current !== opened) return;
          session.current.adopted = id;
          onOpen(id);
        }}
      />
    );
  }

  return <NotesList services={services} filter={filter} onFilterChange={onFilterChange} onOpen={onOpen} />;
}

/** The list, mounted only while no note is open, so the editor's saves do not reload every note. */
function NotesList({
  services,
  filter,
  onFilterChange,
  onOpen,
}: Pick<NotesPageProps, 'services' | 'filter' | 'onFilterChange' | 'onOpen'>) {
  const { repo, engine } = services;
  const all = useLiveRecords(repo, engine, 'notes');
  const notes = useMemo(() => all.filter((n) => n.kind === 'note'), [all]);
  const labels = useMemo(() => {
    const set = new Set<string>();
    for (const n of notes) if (filter.archived || !n.archived) n.labels.forEach((l) => set.add(l));
    if (filter.label !== null) set.add(filter.label);
    return [...set].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  }, [notes, filter.archived, filter.label]);
  const hasConflicts = notes.some((n) => n.origin !== null);
  const shown = useMemo(
    () =>
      sortNotes(
        notes.filter(
          (n) =>
            (filter.archived || !n.archived) &&
            (filter.label === null || n.labels.includes(filter.label)) &&
            (!filter.conflicts || n.origin !== null),
        ),
      ),
    [notes, filter],
  );

  const set = (p: Partial<NotesFilter>) => onFilterChange({ ...filter, ...p });
  const allOn = filter.label === null && !filter.conflicts;

  return (
    <section className="page notes-page">
      <div className="notes-toolbar">
        <button type="button" className="primary" onClick={() => onOpen('new')}>
          新建笔记
        </button>
        <label className="check">
          <input type="checkbox" checked={filter.archived} onChange={(e) => set({ archived: e.target.checked })} />
          显示归档
        </label>
      </div>
      {(labels.length > 0 || hasConflicts || filter.conflicts) && (
        <div className="label-chips" role="group" aria-label="筛选">
          <button type="button" className="chip" aria-pressed={allOn} onClick={() => set({ label: null, conflicts: false })}>
            全部
          </button>
          {(hasConflicts || filter.conflicts) && (
            <button type="button" className="chip" aria-pressed={filter.conflicts} onClick={() => set({ conflicts: !filter.conflicts })}>
              冲突副本
            </button>
          )}
          {labels.map((l) => (
            <button key={l} type="button" className="chip" aria-pressed={filter.label === l} onClick={() => set({ label: filter.label === l ? null : l })}>
              {l}
            </button>
          ))}
        </div>
      )}
      {shown.length === 0 ? (
        <p className="muted empty">{notes.length === 0 ? '还没有笔记' : '没有符合条件的笔记'}</p>
      ) : (
        <ul className="note-list">
          {shown.map((n) => (
            <li key={n.id} className={`note-row${n.color ? ` note-${n.color}` : ''}${n.archived ? ' archived' : ''}`}>
              <button type="button" className="note-open" onClick={() => onOpen(n.id)}>
                <span className="note-title">{noteName(n)}</span>
                <span className="note-meta">
                  {n.pinned && <span className="note-badge">置顶</span>}
                  {n.origin !== null && <span className="note-badge conflict">冲突副本</span>}
                  {n.archived && <span className="note-badge">已归档</span>}
                  {n.labels.map((l) => (
                    <span key={l} className="note-label">
                      {l}
                    </span>
                  ))}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
