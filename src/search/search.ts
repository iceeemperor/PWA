import { eventDate } from '../agenda/agenda';
import { deviceTimeZone } from '../domain/time';
import { firstLine } from '../notes/markdown';
import type { EventRecord, JournalRecord, NoteRecord, TableName, TodoRecord } from '../domain/types';
import { graphemeBounds, highlightRanges, normalize, queryTerms } from './normalize';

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
  /**
   * An event's start date (YYYY-MM-DD; a timed one's in the device zone, the day the calendar shows it on) or a journal
   * entry's date; null for the others.
   */
  date: string | null;
  status: 'done' | 'archived' | null;
}

export interface SearchOptions {
  /** At most this many hits per group (totals still count all). Default: no limit. */
  limit?: number;
  /** The zone a timed event's start date is taken in. Default: the device's. */
  tz?: string;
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
 * Per record id: the joined raw searchable text and its normalized form. An entry is reused only when the raw text is
 * identical, so no version number is trusted (a local edit keeps `rev`, and `updated_at` can repeat).
 */
export type SearchTextCache = Map<string, { raw: string; text: string }>;

const SNIPPET_LENGTH = 60;
const SNIPPET_LEAD = 10;
const ELLIPSIS = '…';
/** Bodies up to this long are highlighted whole; longer ones only around the first hit. */
const WHOLE_BODY_MAX = 600;
const WINDOW_BEFORE = 40;
const WINDOW_AFTER = 120;
const CHUNK = 128;

const stepTexts = (steps: { text: string }[]) => steps.map((s) => s.text);

interface Entry {
  table: TableName;
  id: string;
  group: SearchGroup;
  updated_at: string;
  /** The searched fields of plan decision 1, the title (or date) first; the rest is the snippet text. */
  fields: string[];
  title: () => string;
  /** Worked out for shown hits only (an event's needs its zone). */
  date: () => string | null;
  status: 'done' | 'archived' | null;
}

function entries(data: SearchData, tz: string): Entry[] {
  const out: Entry[] = [];
  for (const r of data.todos) {
    out.push({
      table: 'todos', id: r.id, group: r.kind, updated_at: r.updated_at,
      fields: [r.title, r.note, ...stepTexts(r.steps)],
      title: () => r.title,
      date: () => null, status: r.done ? 'done' : null,
    });
  }
  for (const r of data.events) {
    out.push({
      table: 'events', id: r.id, group: 'event', updated_at: r.updated_at,
      fields: [r.title, r.note],
      title: () => r.title,
      date: () => eventDate(r, tz), status: null,
    });
  }
  for (const r of data.notes) {
    out.push({
      table: 'notes', id: r.id, group: r.kind, updated_at: r.updated_at,
      fields: [r.title, r.body, ...stepTexts(r.checklist), ...r.labels],
      // A memo, and a note without a title, are shown by the first line of the body.
      title: () => (r.kind === 'note' && r.title.trim() !== '' ? r.title : firstLine(r.body, SNIPPET_LENGTH)),
      date: () => null, status: r.archived ? 'archived' : null,
    });
  }
  for (const r of data.journal) {
    out.push({
      table: 'journal', id: r.id, group: 'journal', updated_at: r.updated_at,
      fields: [r.date, r.body],
      title: () => r.date,
      date: () => r.date, status: null,
    });
  }
  return out;
}

/** Where, in the ORIGINAL `body`, the character at normalized offset `target` roughly is (chunk-wise estimate). */
function originalOffset(body: string, target: number): number {
  let seen = 0;
  for (let at = 0; at < body.length; at += CHUNK) {
    const n = normalize(body.slice(at, at + CHUNK)).length;
    if (seen + n > target) return at + Math.min(target - seen, CHUNK);
    seen += n;
  }
  return body.length;
}

/**
 * The snippet of `body` (about 60 characters around the first hit, or its start without one) with its highlights.
 * `hit` is the offset of the first match in the NORMALIZED body, or -1. Long bodies are only looked at in a window
 * around that place, never whole; the cut edges lie on grapheme boundaries.
 */
function buildSnippet(body: string, terms: string[], hit: number): { snippet: string; ranges: [number, number][] } {
  const flat = body.replace(/[\r\n\t]/g, ' '); // same length, so offsets stay valid
  let base = 0;
  let local = flat;
  if (flat.length > WHOLE_BODY_MAX) {
    if (hit < 0) {
      local = flat.slice(0, WINDOW_AFTER);
    } else {
      const o = originalOffset(flat, hit);
      base = Math.max(0, o - WINDOW_BEFORE);
      if (base > 0 && /[\uDC00-\uDFFF]/.test(flat[base])) base--;
      local = flat.slice(base, o + WINDOW_AFTER);
    }
  }
  let all = hit >= 0 ? highlightRanges(local, terms) : [];
  if (hit >= 0 && all.length === 0 && local !== flat) {
    // The estimate missed (it is only chunk-accurate): look at the whole text once.
    base = 0;
    local = flat;
    all = highlightRanges(local, terms);
  }
  const bounds = graphemeBounds(local);
  const wantStart = all.length > 0 ? Math.max(0, all[0][0] - SNIPPET_LEAD) : 0;
  let start = 0;
  for (const b of bounds) {
    if (b > wantStart) break;
    start = b;
  }
  const wantEnd = Math.min(local.length, start + SNIPPET_LENGTH);
  let end = local.length;
  for (const b of bounds) {
    if (b >= wantEnd) {
      end = b;
      break;
    }
  }
  const lead = base + start > 0 ? ELLIPSIS : '';
  const tail = base + end < flat.length ? ELLIPSIS : '';
  const ranges: [number, number][] = [];
  for (const [a, b] of all) {
    if (b <= start || a >= end) continue;
    ranges.push([Math.max(a, start) - start + lead.length, Math.min(b, end) - start + lead.length]);
  }
  return { snippet: lead + local.slice(start, end) + tail, ranges };
}

/**
 * Searches the live records: every term must appear somewhere in a record's fields (decision 2). Results are grouped
 * in SEARCH_GROUPS order, newest `updated_at` first inside a group. The normalized text of each record is kept in
 * `cache` while its raw text is unchanged; without one, every record is normalized on every call.
 */
export function searchRecords(data: SearchData, q: string, o?: SearchOptions, cache?: SearchTextCache): SearchResult {
  const totals = Object.fromEntries(SEARCH_GROUPS.map((g) => [g, 0])) as Record<SearchGroup, number>;
  const all = entries(data, o?.tz ?? deviceTimeZone());
  if (cache && cache.size > 0) {
    const live = new Set(all.map((e) => e.id));
    for (const id of [...cache.keys()]) if (!live.has(id)) cache.delete(id);
  }
  const terms = queryTerms(q);
  if (terms.length === 0) return { hits: [], totals };
  const matched: Record<SearchGroup, { e: Entry; raw: string; text: string }[]> = {
    todo: [], goal: [], event: [], memo: [], note: [], journal: [],
  };
  for (const e of all) {
    const raw = e.fields.join('\n');
    const cached = cache?.get(e.id);
    let text: string;
    if (cached && cached.raw === raw) text = cached.text;
    else {
      text = normalize(raw);
      cache?.set(e.id, { raw, text });
    }
    if (terms.every((t) => text.includes(t))) matched[e.group].push({ e, raw, text });
  }
  const limit = o?.limit;
  const hits: SearchHit[] = [];
  for (const g of SEARCH_GROUPS) {
    const list = matched[g];
    totals[g] = list.length;
    list.sort((a, b) =>
      a.e.updated_at < b.e.updated_at ? 1 : a.e.updated_at > b.e.updated_at ? -1 : a.e.id < b.e.id ? -1 : 1,
    );
    for (const { e, raw, text } of limit === undefined ? list : list.slice(0, Math.max(0, limit))) {
      const title = e.title();
      // The snippet text is everything after the first field; in the normalized text it starts after the normalized
      // first field and its newline.
      const bodyAt = normalize(e.fields[0]).length + 1;
      let first = -1;
      for (const t of terms) {
        const at = text.indexOf(t, bodyAt);
        if (at >= 0 && (first < 0 || at < first)) first = at;
      }
      const { snippet, ranges } = buildSnippet(raw.slice(e.fields[0].length + 1), terms, first < 0 ? -1 : first - bodyAt);
      hits.push({
        table: e.table, id: e.id, group: g, title, titleRanges: highlightRanges(title, terms),
        snippet, snippetRanges: ranges, updated_at: e.updated_at, date: e.date(), status: e.status,
      });
    }
  }
  return { hits, totals };
}
