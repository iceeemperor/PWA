import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';

export interface ScopeChoice {
  label: string;
  onChoose: () => void;
  danger?: boolean;
}

export interface ScopeDialogProps {
  /** The dialog's accessible name, such as 修改范围. */
  label: string;
  /** The choices, in order; a 取消 button that calls `onCancel` follows them. */
  choices: ScopeChoice[];
  onCancel: () => void;
}

/**
 * Asks which occurrences a save or delete applies to (plan decision 4). A small modal over the editor: focus starts
 * on the first choice, Tab stays inside, Escape or a tap outside the question cancels, and focus goes back to what had it (保存 or 删除) on close.
 */
export function ScopeDialog({ label, choices, onCancel }: ScopeDialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(document.activeElement);

  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const back = opener.current;
    return () => {
      // When the whole editor closes with it, the opener is already gone; the editor restores its own opener.
      if (back instanceof HTMLElement && back.isConnected) back.focus();
    };
  }, []);

  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape') {
      // Keep it from the editor's document listener, which would close the whole editor.
      e.preventDefault();
      e.stopPropagation();
      onCancel();
      return;
    }
    if (e.key !== 'Tab' || !ref.current) return;
    const items = Array.from(ref.current.querySelectorAll<HTMLButtonElement>('button'));
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  return (
    // A tap on the backdrop itself (not on the question) cancels, like Escape: phones have no Escape key.
    <div className="scope-backdrop" onClick={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="scope-dialog" role="dialog" aria-modal="true" aria-label={label} ref={ref} onKeyDown={onKeyDown}>
        {choices.map((c) => (
          <button key={c.label} type="button" className={c.danger ? 'danger' : undefined} onClick={c.onChoose}>
            {c.label}
          </button>
        ))}
        <button type="button" onClick={onCancel}>
          取消
        </button>
      </div>
    </div>
  );
}
