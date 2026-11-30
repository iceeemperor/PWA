import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';

export type AutosaveState = 'idle' | 'saving' | 'saved' | 'failed';

/** What an editor shows under the text for each state. */
export const AUTOSAVE_STATE_TEXT: Record<AutosaveState, string> = { idle: '', saving: '保存中…', saved: '已保存', failed: '保存失败' };

/**
 * Calls `save` `delayMs` after the last change of `deps` (not on mount), and at once on `flush()`, when the page goes
 * hidden (visibilitychange), on pagehide and on unmount. Saves run one at a time, in order: a flush during a save runs
 * after it, so `save` always sees the state left by the one before. `save` reads the latest values itself (refs);
 * a save that throws sets `failed` and the error is logged. A save that resolves to `false` wrote nothing: the state
 * goes back to what it was (so a no-op never says 已保存). `flush()` never rejects.
 */
export function useAutosave(save: () => Promise<boolean | void>, deps: DependencyList, delayMs = 800): { flush(): Promise<void>; state: AutosaveState } {
  const [state, setStateRaw] = useState<AutosaveState>('idle');
  const stateRef = useRef<AutosaveState>('idle');
  const setState = (s: AutosaveState) => {
    stateRef.current = s;
    setStateRaw(s);
  };
  const saveRef = useRef(save);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const live = useRef(true);
  const first = useRef(true);

  useEffect(() => {
    saveRef.current = save;
  });

  const flush = useCallback((): Promise<void> => {
    clearTimeout(timer.current);
    timer.current = undefined;
    const run = chain.current.then(async () => {
      const before = stateRef.current;
      if (live.current) setState('saving');
      try {
        const wrote = await saveRef.current();
        if (live.current) setState(wrote === false ? before : 'saved');
      } catch (e) {
        console.error('Autosave failed', e);
        if (live.current) setState('failed');
      }
    });
    chain.current = run;
    return run;
  }, []);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), delayMs);
  }, deps);

  useEffect(() => {
    live.current = true;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') void flush();
    };
    const onPageHide = () => void flush();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      // The component is going away: nothing can show the state any more, but the write must still be issued.
      live.current = false;
      void flush();
    };
  }, [flush]);

  return { flush, state };
}
