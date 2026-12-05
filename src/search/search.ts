import { eventDate } from '../agenda/agenda';
import { deviceTimeZone } from '../domain/time';
import { firstLine } from '../notes/markdown';
import { cellView, monthDay, rowSummary, visibleColumns } from '../records/cells';
import type { EventRecord, JournalRecord, NoteRecord, RecordRowRecord, RecordTableRecord, TableName, TodoRecord } from '../domain/types';
import { graphemeBounds, highlightRanges, normalize, queryTerms } from './normalize';

export type SearchGroup = 'todo' | 'goal' | 'event' | 'memo' | 'note' | 'journal' | 'record';
/** The order the groups are shown in (plan decision 4). */
export const SEARCH_GROUPS: readonly SearchGroup[] = ['todo', 'goal', 'event', 'memo', 'note', 'journal', 'record'];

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
  /** A record row's table id; null for everything else (a record table hit included). */
  parent_id: string | null;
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
  record_tables: RecordTableRecord[];
  /** Rows whose table is not in `record_tables` (trashed or gone) are not searched. */
  record_rows: RecordRowRecord[];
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
  parent_id: string | null;
  /** Listed before the other hits of its group (a record table before its rows). */
  first?: boolean;
  /**
   * A record row: at least one term must be in its own text (not only in the table name, fields[0]), and the snippet
   * is this text (the row summary) instead of the searched fields.
   */
  ownText?: () => string;
}

/** A record row's own searched text: its visible cells as shown (codes as 代号 含义, statuses by name), dates both ways. */
function rowText(t: RecordTableRecord, row: RecordRowRecord): string {
  const parts: string[] = [];
  for (const col of visibleColumns(t)) {
    const view = cellView(col, row);
    if (view.text === '') continue;
    parts.push(view.text);
    if (col.type === 'date' && !view.raw) parts.push(monthDay(view.text));
  }
  return parts.join('\n');
}

function entries(data: SearchData, tz: string): Entry[] {
  const out: Entry[] = [];
  for (const r of data.todos) {
    out.push({
      table: 'todos', id: r.id, group: r.kind, updated_at: r.updated_at,
      fields: [r.title, r.note, ...stepTexts(r.steps)],
      title: () => r.title,
      date: () => null, status: r.done ? 'done' : null, parent_id: null,
    });
  }
  for (const r of data.events) {
    out.push({
      table: 'events', id: r.id, group: 'event', updated_at: r.updated_at,
      fields: [r.title, r.note],
      title: () => r.title,
      date: () => eventDate(r, tz), status: null, parent_id: null,
    });
  }
  for (const r of data.notes) {
    out.push({
      table: 'notes', id: r.id, group: r.kind, updated_at: r.updated_at,
      fields: [r.title, r.body, ...stepTexts(r.checklist), ...r.labels],
      // A memo, and a note without a title, are shown by the first line of the body.
      title: () => (r.kind === 'note' && r.title.trim() !== '' ? r.title : firstLine(r.body, SNIPPET_LENGTH)),
      date: () => null, status: r.archived ? 'archived' : null, parent_id: null,
    });
  }
  for (const r of data.journal) {
    out.push({
      table: 'journal', id: r.id, group: 'journal', updated_at: r.updated_at,
      fields: [r.date, r.body],
      title: () => r.date,
      date: () => r.date, status: null, parent_id: null,
    });
  }
  const tables = new Map<string, RecordTableRecord>();
  for (const t of data.record_tables) if (t.deleted_at === null && t.purged_at === null) tables.set(t.id, t);
  const counts = new Map<string, number>();
  for (const r of data.record_rows) {
    const t = tables.get(r.table_id);
    if (t === undefined || r.deleted_at !== null || r.purged_at !== null) continue;
    counts.set(t.id, (counts.get(t.id) ?? 0) + 1);
    out.push({
      table: 'record_rows', id: r.id, group: 'record', updated_at: r.updated_at,
      fields: [t.name, rowText(t, r)],
      title: () => t.name,
      date: () => null, status: null, parent_id: t.id,
      ownText: () => rowSummary(t, r),
    });
  }
  // A query that lands only in a table's name finds the table once (spec 8), not each of its rows.
  for (const t of tables.values()) {
    out.push({
      table: 'record_tables', id: t.id, group: 'record', updated_at: t.updated_at,
      fields: [t.name, `${counts.get(t.id) ?? 0} 行`],
      title: () => t.name,
      date: () => null, status: null, parent_id: null, first: true,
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
    todo: [], goal: [], event: [], memo: [], note: [], journal: [], record: [],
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
    if (!terms.every((t) => text.includes(t))) continue;
    if (e.ownText) {
      // A row counts only when a term lands in its own text, after the table name and its newline.
      const ownAt = normalize(e.fields[0]).length + 1;
      if (!terms.some((t) => text.indexOf(t, ownAt) >= 0)) continue;
    } else if (e.table === 'record_tables') {
      // A table is found by its name alone; the row count after it is only its snippet.
      const name = normalize(e.fields[0]);
      if (!terms.every((t) => name.includes(t))) continue;
    }
    matched[e.group].push({ e, raw, text });
  }
  const limit = o?.limit;
  const hits: SearchHit[] = [];
  for (const g of SEARCH_GROUPS) {
    const list = matched[g];
    totals[g] = list.length;
    list.sort((a, b) =>
      a.e.first !== b.e.first ? (a.e.first ? -1 : 1) :
      a.e.updated_at < b.e.updated_at ? 1 : a.e.updated_at > b.e.updated_at ? -1 : a.e.id < b.e.id ? -1 : 1,
    );
    for (const { e, raw, text } of limit === undefined ? list : list.slice(0, Math.max(0, limit))) {
      const title = e.title();
      if (e.ownText) {
        const own = e.ownText();
        const norm = normalize(own);
        let at = -1;
        for (const t of terms) {
          const i = norm.indexOf(t);
          if (i >= 0 && (at < 0 || i < at)) at = i;
        }
        const { snippet, ranges } = buildSnippet(own, terms, at);
        hits.push({
          table: e.table, id: e.id, group: g, title, titleRanges: highlightRanges(title, terms),
          snippet, snippetRanges: ranges, updated_at: e.updated_at, date: null, status: null, parent_id: e.parent_id,
        });
        continue;
      }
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
        parent_id: e.parent_id,
      });
    }
  }
  return { hits, totals };
}
