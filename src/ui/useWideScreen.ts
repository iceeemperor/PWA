import { useEffect, useState } from 'react';

/** The same width at which the app switches to its side navigation (styles.css). */
export const WIDE_QUERY = '(min-width: 768px)';

function wideNow(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(WIDE_QUERY).matches;
}

/** True on a screen at least as wide as the app's desktop breakpoint; follows the window as it is resized. */
export function useWideScreen(): boolean {
  const [wide, setWide] = useState(wideNow);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const m = window.matchMedia(WIDE_QUERY);
    const on = () => setWide(m.matches);
    on();
    if (typeof m.addEventListener === 'function') {
      m.addEventListener('change', on);
      return () => m.removeEventListener('change', on);
    }
    // Safari before 14.
    m.addListener?.(on);
    return () => m.removeListener?.(on);
  }, []);
  return wide;
}
