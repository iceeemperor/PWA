import { useEffect, useRef, useState } from 'react';
import type { LocalDb } from '../data/local-db';
import { isNoteOpenMode, readOpenMode, saveOpenMode, type NoteOpenMode } from '../notes/open-mode';

const CHOICES: { value: NoteOpenMode; label: string }[] = [
  { value: 'auto', label: '有内容时先预览' },
  { value: 'preview', label: '总是先预览' },
  { value: 'edit', label: '总是先编辑' },
];

/** 设置 → 笔记: how a note or a journal day opens on this device (an empty one always opens for editing). */
export function NoteOpenSettings({ db }: { db: Pick<LocalDb, 'getMeta' | 'setMeta'> }) {
  const [mode, setMode] = useState<NoteOpenMode>('auto');
  const [failed, setFailed] = useState(false);
  const touched = useRef(false);

  useEffect(() => {
    let live = true;
    void readOpenMode(db).then((m) => {
      // A choice made before the read finished wins.
      if (live && !touched.current) setMode(m);
    });
    return () => {
      live = false;
    };
  }, [db]);

  function choose(v: string) {
    if (!isNoteOpenMode(v)) return;
    touched.current = true;
    setMode(v);
    setFailed(false);
    saveOpenMode(db, v).catch((e) => {
      console.error('Could not save the note open mode', e);
      setFailed(true);
    });
  }

  return (
    <div className="card">
      <h3>笔记</h3>
      <label className="field">
        打开笔记和日记时
        <select value={mode} onChange={(e) => choose(e.target.value)}>
          {CHOICES.map((c) => (
            <option key={c.value} value={c.value}>
              {c.label}
            </option>
          ))}
        </select>
      </label>
      <p className="muted">只对这台设备有效。空白的笔记和日记总是直接编辑。</p>
      {failed && <p role="alert">没能保存这个选择</p>}
    </div>
  );
}
