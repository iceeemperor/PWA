import { Fragment, useEffect, useRef, useState } from 'react';
import type { Services } from '../app/services';
import { SEARCH_GROUPS, type SearchGroup, type SearchHit, type SearchResult } from '../search/search';

const LABELS: Record<SearchGroup, string> = { todo: '待办', goal: '目标', event: '日历', memo: '备忘', note: '笔记', journal: '日记', record: '记录表' };
const STATUS_LABELS = { done: '已完成', archived: '已归档' } as const;
const DEBOUNCE_MS = 150;
const GROUP_LIMIT = 20;
/** Tables whose changes can alter a result (event_overrides are not searched). */
const SEARCHED_TABLES: readonly (string | null | undefined)[] = ['todos', 'events', 'notes', 'journal', 'record_tables', 'record_rows'];

/** Text with the [start, end) ranges wrapped in <mark>. Plain text nodes only: nothing is parsed as HTML. */
function Highlighted({ text, ranges }: { text: string; ranges: [number, number][] }) {
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const [s, e] of ranges) {
    const start = Math.max(s, at);
    if (e <= start || start >= text.length) continue;
    if (start > at) parts.push(text.slice(at, start));
    parts.push(<mark key={start}>{text.slice(start, Math.min(e, text.length))}</mark>);
    at = Math.min(e, text.length);
  }
  if (at < text.length) parts.push(text.slice(at));
  return (
    <>
      {parts.map((p, i) => (
        <Fragment key={i}>{p}</Fragment>
      ))}
    </>
  );
}

/**
 * The results of `query`, grouped. Searches 150 ms after the query stops changing; a change to the searched tables or a
 * sync event searches again, merged into the same wait. A result that is no longer the latest search is dropped.
 */
/** The last result shown per repo, so reopening the panel on the same query shows it at once while a fresh search runs. */
const lastShown = new WeakMap<object, { query: string; result: SearchResult }>();

export function SearchResults({ services, query, onOpen }: { services: Services; query: string; onOpen: (hit: SearchHit) => void }) {
  const { repo, engine } = services;
  const [shown, setShown] = useState<{ query: string; result: SearchResult } | null>(() => {
    const last = lastShown.get(repo);
    return last && last.query === query ? last : null;
  });
  // Expanded groups belong to the query they were opened on: another query starts collapsed.
  const [expandedState, setExpanded] = useState<{ query: string; groups: ReadonlySet<SearchGroup> }>({ query, groups: new Set() });
  const expanded = expandedState.query === query ? expandedState.groups : new Set<SearchGroup>();
  const unlimited = expanded.size > 0;
  const lastQuery = useRef<string | null>(shown ? query : null);
  // The latest search failed: said in the panel until one works.
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    let seq = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      timer = undefined;
      const mine = ++seq;
      try {
        const result = await repo.search(query, unlimited ? undefined : { limit: GROUP_LIMIT });
        if (live && mine === seq) {
          setShown({ query, result });
          setFailed(false);
          lastShown.set(repo, { query, result });
        }
      } catch (e) {
        console.error('Could not search', e);
        if (live && mine === seq) setFailed(true);
      }
    };
    const schedule = (delay: number) => {
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => void run(), delay);
    };
    // A typed query waits; expanding a group (same query) searches at once.
    schedule(lastQuery.current === query ? 0 : DEBOUNCE_MS);
    lastQuery.current = query;
    const offRepo = repo.onChange((t) => {
      if (SEARCHED_TABLES.includes(t)) schedule(DEBOUNCE_MS);
    });
    const offEngine = engine.subscribe(() => schedule(DEBOUNCE_MS));
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
      offRepo();
      offEngine();
    };
  }, [repo, engine, query, unlimited]);

  if (failed) {
    return (
      <section className="search-results" aria-label="搜索结果">
        <p className="empty">搜索出错了，请重试</p>
      </section>
    );
  }
  if (!shown) return <section className="search-results" aria-label="搜索结果" />;
  const { hits, totals } = shown.result;
  if (hits.length === 0 && shown.query === query) {
    return (
      <section className="search-results" aria-label="搜索结果">
        <p className="empty">没有找到</p>
      </section>
    );
  }

  return (
    <section className="search-results" aria-label="搜索结果">
      {SEARCH_GROUPS.map((g) => {
        const inGroup = hits.filter((h) => h.group === g);
        if (inGroup.length === 0) return null;
        const open = expanded.has(g);
        const visible = open ? inGroup : inGroup.slice(0, GROUP_LIMIT);
        const more = totals[g] - visible.length;
        return (
          <section key={g} className="search-group" aria-label={LABELS[g]}>
            <h3>{LABELS[g]}</h3>
            <ul>
              {visible.map((h) => (
                <li key={`${h.table}:${h.id}`}>
                  <button type="button" className="search-hit" onClick={() => onOpen(h)}>
                    <span className="search-title">
                      <Highlighted text={h.title} ranges={h.titleRanges} />
                      {h.group === 'event' && h.date && <span className="search-date"> {h.date}</span>}
                      {h.status && <span className="search-status">{STATUS_LABELS[h.status]}</span>}
                    </span>
                    {h.snippet !== '' && (
                      <span className="search-snippet">
                        <Highlighted text={h.snippet} ranges={h.snippetRanges} />
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
            {more > 0 && (
              <button type="button" className="link search-more" onClick={() => setExpanded({ query, groups: new Set(expanded).add(g) })}>
                还有 {more} 条
              </button>
            )}
          </section>
        );
      })}
    </section>
  );
}
