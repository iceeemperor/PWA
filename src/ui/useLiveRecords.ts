import { useEffect, useState } from 'react';
import type { Repo } from '../data/repo';
import type { RecordOf, TableName } from '../domain/types';
import type { SyncEngine } from '../sync/engine';

/**
 * The table's records, read again after every local write (Repo.onChange) and every sync event (engine.subscribe):
 * a sync run writes pulled records without Repo.onChange (stage 1 ruling), so its events are how a list learns of
 * them. Empty until the first read. A read that fails keeps the last list. A record that did not change keeps the
 * object it had (and the list keeps its array when nothing changed), so memoised rows and useMemo skip the work.
 */
export function useLiveRecords<T extends TableName>(
  repo: Pick<Repo, 'list' | 'onChange'>,
  engine: Pick<SyncEngine, 'subscribe'>,
  t: T,
  o?: { trashed?: boolean },
): RecordOf<T>[] {
  const [records, setRecords] = useState<RecordOf<T>[]>([]);
  const trashed = o?.trashed === true;

  useEffect(() => {
    let live = true;
    let seq = 0;
    const reload = async () => {
      const mine = ++seq;
      try {
        const list = await repo.list(t, { trashed });
        // A later read already started: its list is newer.
        if (live && mine === seq) setRecords((prev) => keepUnchanged(prev, list));
      } catch (e) {
        console.error(`Could not read ${t}`, e);
      }
    };
    void reload();
    const offRepo = repo.onChange(() => void reload());
    const offEngine = engine.subscribe(() => void reload());
    return () => {
      live = false;
      offRepo();
      offEngine();
    };
  }, [repo, engine, t, trashed]);

  return records;
}

/** `next`, with every record equal to the one with its id in `prev` replaced by that object; `prev` itself if nothing changed. */
export function keepUnchanged<R extends { id: string }>(prev: R[], next: R[]): R[] {
  if (prev.length === 0) return next;
  const old = new Map(prev.map((r) => [r.id, r]));
  let same = prev.length === next.length;
  const out = next.map((r, i) => {
    const p = old.get(r.id);
    const kept = p !== undefined && sameValue(p, r) ? p : r;
    if (kept !== prev[i]) same = false;
    return kept;
  });
  return same ? prev : out;
}

/** Deep equality of plain JSON-like values (what IndexedDB hands back). */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  }
  return true;
}
