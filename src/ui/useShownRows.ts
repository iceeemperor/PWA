import { useMemo, useState } from 'react';

/** How many rows a record table shows at first, and how many more each 「显示更多」 adds. */
export const ROWS_STEP = 200;

/**
 * The first rows of `ordered` to show, and `more` (null when all are shown) to show ROWS_STEP more. A focused row (a
 * search hit) further down is shown too: the count grows by whole steps until it is in.
 */
export function useShownRows<R extends { id: string }>(ordered: R[], focusRowId: string | null): { shown: R[]; more: (() => void) | null } {
  const [limit, setLimit] = useState(ROWS_STEP);
  const focusAt = focusRowId === null ? -1 : ordered.findIndex((r) => r.id === focusRowId);
  const n = Math.max(limit, Math.ceil((focusAt + 1) / ROWS_STEP) * ROWS_STEP);
  const shown = useMemo(() => (ordered.length <= n ? ordered : ordered.slice(0, n)), [ordered, n]);
  return { shown, more: ordered.length > n ? () => setLimit(n + ROWS_STEP) : null };
}
