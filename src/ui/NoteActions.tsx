import { useEffect, useRef, useState } from 'react';
import type { Repo } from '../data/repo';
import { NOTE_COLORS } from '../data/validate-note-fields';
import type { NoteColor, NoteFields, NoteRecord } from '../domain/types';
import { useWriteAttempt, WriteError } from './write-error';

export const NOTE_COLOR_LABELS: Record<NoteColor, string> = {
  red: '红',
  orange: '橙',
  yellow: '黄',
  green: '绿',
  blue: '蓝',
  purple: '紫',
};

export interface NoteActionsProps {
  note: NoteRecord;
  repo: Pick<Repo, 'update' | 'remove'>;
  /** 编辑 shows only when given. */
  onEdit?: () => void;
  /** 升级成笔记 shows only for a memo and only when given. Called after the write went through. */
  onUpgrade?: () => void;
  onClose: () => void;
}

/**
 * The ⋯ panel of a memo or note. Every action sends only the one field it changes, based on the version the user
 * opened (`note.rev`). Delete moves the record to the trash, like the other pages (no confirmation).
 */
export function NoteActions({ note, repo, onEdit, onUpgrade, onClose }: NoteActionsProps) {
  const { error, attempt } = useWriteAttempt();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const base = useRef(note.rev);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function run(fn: () => Promise<unknown>, then?: () => void) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const ok = await attempt(fn);
    inFlight.current = false;
    setBusy(false);
    if (ok) {
      onClose();
      then?.();
    }
  }

  const patch = (p: Partial<NoteFields>) => run(() => repo.update('notes', note.id, p, { baseRev: base.current }));

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="note-actions" role="dialog" aria-label="备忘操作" onClick={(e) => e.stopPropagation()}>
        {onEdit && (
          <button type="button" disabled={busy} onClick={() => { onClose(); onEdit(); }}>
            编辑
          </button>
        )}
        <div className="note-colors" role="group" aria-label="颜色">
          {NOTE_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              className={`note-color-btn note-${c}`}
              aria-pressed={note.color === c}
              disabled={busy}
              onClick={() => void patch({ color: c })}
            >
              {NOTE_COLOR_LABELS[c]}
            </button>
          ))}
          <button type="button" className="note-color-btn" aria-pressed={note.color === null} disabled={busy} onClick={() => void patch({ color: null })}>
            默认
          </button>
        </div>
        <button type="button" disabled={busy} onClick={() => void patch({ pinned: !note.pinned })}>
          {note.pinned ? '取消置顶' : '置顶'}
        </button>
        {note.kind === 'memo' && onUpgrade && (
          <button type="button" disabled={busy} onClick={() => void run(() => repo.update('notes', note.id, { kind: 'note' }, { baseRev: base.current }), onUpgrade)}>
            升级成笔记
          </button>
        )}
        <button type="button" disabled={busy} onClick={() => void patch({ archived: !note.archived })}>
          {note.archived ? '取消归档' : '归档'}
        </button>
        <button type="button" className="danger" disabled={busy} onClick={() => void run(() => repo.remove('notes', note.id))}>
          删除
        </button>
        <WriteError error={error} />
        <button type="button" disabled={busy} onClick={onClose}>
          关闭
        </button>
      </div>
    </div>
  );
}
