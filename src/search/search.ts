import { firstLine } from '../notes/markdown';
import type { EventRecord, JournalRecord, NoteRecord, TableName, TodoRecord } from '../domain/types';
import { highlightRanges, normalize, queryTerms } from './normalize';

export type SearchGroup = 'todo' | 'goal' | 'event' | 'memo' | 'note' | 'journal';
/** The order the groups are shown in (plan decision 4). */
export const SEARCH_GROUPS: readonly SearchGroup[] = ['todo', 'goal', 'event', 'memo', 'note', 'journal'];

export interface SearchHit {
  table: TableName;
  id: string;
  group: SearchGroup;
  title: string;
  titleRanges: [number, number][];
  snippet: string;
  snippetRanges: [number, number][];
  updated_at: string;
  /** An event's start date (YYYY-MM-DD) or a journal entry's date; null for the others. */
  date: string | null;
  status: 'done' | 'archived' | null;
}

export interface SearchOptions {
  /** At most this many hits per group (totals still count all). Default: no limit. */
  limit?: number;
}

/** The live (not trashed, not purged) records of the searched tables. */
export interface SearchData {
  todos: TodoRecord[];
  events: EventRecord[];
  notes: NoteRecord[];
  journal: JournalRecord[];
}

export interface SearchResult {
  hits: SearchHit[];
  totals: Record<SearchGroup, number>;
}

/**
 * Normalized searchable text per record id. Valid while the record's `rev` AND `updated_at` are the same: a local
 * edit keeps the server's `rev` (the repo only moves it on sync) and changes `updated_at`.
 */
export type SearchTextCache = Map<string, { rev: number; updated_at: string; text: string }>;

const SNIPPET_LENGTH = 60;
const SNIPPET_LEAD = 10;
const ELLIPSIS = '…';

const stepTexts = (steps: { text: string }[]) => steps.map((s) => s.text);

interface Entry {
  table: TableName;
  id: string;
  rev: number;
  group: SearchGroup;
  updated_at: string;
  /** The searched fields of plan decision 1. */
  fields: () => string[];
  title: () => string;
  /** The text the snippet is cut from: everything but the title. */
  body: () => string;
  date: string | null;
  status: 'done' | 'archived' | null;
}

function entries(data: SearchData): Entry[] {
  const out: Entry[] = [];
  for (const r of data.todos) {
    out.push({
      table: 'todos', id: r.id, rev: r.rev, group: r.kind, updated_at: r.updated_at,
      fields: () => [r.title, r.note, ...stepTexts(r.steps)],
      title: () => r.title,
      body: () => [r.note, ...stepTexts(r.steps)].filter((s) => s !== '').join('\n'),
      date: null, status: r.done ? 'done' : null,
    });
  }
  for (const r of data.events) {
    out.push({
      table: 'events', id: r.id, rev: r.rev, group: 'event', updated_at: r.updated_at,
      fields: () => [r.title, r.note],
      title: () => r.title,
      body: () => r.note,
      date: r.starts_at.slice(0, 10), status: null,
    });
  }
  for (const r of data.notes) {
    out.push({
      table: 'notes', id: r.id, rev: r.rev, group: r.kind, updated_at: r.updated_at,
      fields: () => [r.title, r.body, ...stepTexts(r.checklist), ...r.labels],
      // A memo, and a note without a title, are shown by the first line of the body.
      title: () => (r.kind === 'note' && r.title.trim() !== '' ? r.title : firstLine(r.body, SNIPPET_LENGTH)),
      body: () => [r.body, ...stepTexts(r.checklist), ...r.labels].filter((s) => s !== '').join('\n'),
      date: null, status: r.archived ? 'archived' : null,
    });
  }
  for (const r of data.journal) {
    out.push({
      table: 'journal', id: r.id, rev: r.rev, group: 'journal', updated_at: r.updated_at,
      fields: () => [r.date, r.body],
      title: () => r.date,
      body: () => r.body,
      date: r.date, status: null,
    });
  }
  return out;
}

function buildSnippet(text: string, terms: string[]): { snippet: string; ranges: [number, number][] } {
  const flat = text.replace(/[\r\n\t]/g, ' '); // same length, so ranges stay valid
  const all = highlightRanges(flat, terms);
  let start = all.length > 0 ? Math.max(0, all[0][0] - SNIPPET_LEAD) : 0;
  // Do not start in the middle of a surrogate pair.
  if (start > 0 && /[\uDC00-\uDFFF]/.test(flat[start])) start--;
  let end = Math.min(flat.length, start + SNIPPET_LENGTH);
  if (end < flat.length && /[\uD800-\uDBFF]/.test(flat[end - 1])) end++;
  const lead = start > 0 ? ELLIPSIS : '';
  const snippet = lead + flat.slice(start, end) + (end < flat.length ? ELLIPSIS : '');
  const ranges: [number, number][] = [];
  for (const [a, b] of all) {
    if (b <= start || a >= end) continue;
    ranges.push([Math.max(a, start) - start + lead.length, Math.min(b, end) - start + lead.length]);
  }
  return { snippet, ranges };
}

/**
 * Searches the live records: every term must appear somewhere in a record's fields (decision 2). Results are grouped
 * in SEARCH_GROUPS order, newest `updated_at` first inside a group. The normalized text of each record is kept in
 * `cache` by (id, rev); without one, every record is normalized on every call.
 */
export function searchRecords(data: SearchData, q: string, o?: SearchOptions, cache?: SearchTextCache): SearchResult {
  const totals = Object.fromEntries(SEARCH_GROUPS.map((g) => [g, 0])) as Record<SearchGroup, number>;
  const terms = queryTerms(q);
  if (terms.length === 0) return { hits: [], totals };
  const all = entries(data);
  const matched: Record<SearchGroup, Entry[]> = { todo: [], goal: [], event: [], memo: [], note: [], journal: [] };
  for (const e of all) {
    const cached = cache?.get(e.id);
    let text: string;
    if (cached && cached.rev === e.rev && cached.updated_at === e.updated_at) text = cached.text;
    else {
      text = normalize(e.fields().join('\n'));
      cache?.set(e.id, { rev: e.rev, updated_at: e.updated_at, text });
    }
    if (terms.every((t) => text.includes(t))) matched[e.group].push(e);
  }
  if (cache && cache.size > all.length) {
    const live = new Set(all.map((e) => e.id));
    for (const id of [...cache.keys()]) if (!live.has(id)) cache.delete(id);
  }
  const limit = o?.limit;
  const hits: SearchHit[] = [];
  for (const g of SEARCH_GROUPS) {
    const list = matched[g];
    totals[g] = list.length;
    list.sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : a.id < b.id ? -1 : 1));
    for (const e of limit === undefined ? list : list.slice(0, Math.max(0, limit))) {
      const title = e.title();
      const { snippet, ranges } = buildSnippet(e.body(), terms);
      hits.push({
        table: e.table, id: e.id, group: g, title, titleRanges: highlightRanges(title, terms),
        snippet, snippetRanges: ranges, updated_at: e.updated_at, date: e.date, status: e.status,
      });
    }
  }
  return { hits, totals };
}
