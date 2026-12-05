import { describe, expect, it } from 'vitest';
import type { EventRecord, JournalRecord, NoteRecord, RecordColumn, RecordRowRecord, RecordTableRecord, TodoRecord } from '../../src/domain/types';
import { SEARCH_GROUPS, searchRecords, type SearchData, type SearchTextCache } from '../../src/search/search';

const base = (id: string, updated = '2026-11-01T00:00:00.000Z') => ({
  id,
  user_id: 'u',
  created_at: updated,
  updated_at: updated,
  rev: 1,
  deleted_at: null,
  purged_at: null,
});
const todo = (id: string, f: Partial<TodoRecord> = {}): TodoRecord => ({
  ...base(id, f.updated_at), kind: 'todo', title: 't', done: false, priority: 'normal', due_date: null, note: '', steps: [], ...f,
});
const event = (id: string, f: Partial<EventRecord> = {}): EventRecord => ({
  ...base(id, f.updated_at), title: 'e', all_day: true, starts_at: '2026-11-20', ends_at: null, tz: null, note: '',
  important: false, done: false, rrule: null, ...f,
});
const note = (id: string, f: Partial<NoteRecord> = {}): NoteRecord => ({
  ...base(id, f.updated_at), kind: 'note', title: '', body: '', checklist: [], color: null, pinned: false, labels: [],
  archived: false, origin: null, encrypted: false, crypto: null, ...f,
});
const journal = (id: string, f: Partial<JournalRecord> = {}): JournalRecord => ({
  ...base(id, f.updated_at), date: '2026-11-30', body: '', encrypted: false, crypto: null, ...f,
});
const recTable = (id: string, name: string, columns: RecordColumn[], f: Partial<RecordTableRecord> = {}): RecordTableRecord => ({
  ...base(id, f.updated_at), name, columns, chart: { sum_column: null, group_column: null, date_column: null, period: 'month' }, ...f,
});
const recRow = (id: string, table_id: string, cells: RecordRowRecord['cells'], f: Partial<RecordRowRecord> = {}): RecordRowRecord => ({
  ...base(id, f.updated_at), table_id, cells, cell_colors: {}, row_color: null, ...f,
});
const data = (d: Partial<SearchData>): SearchData => ({ todos: [], events: [], notes: [], journal: [], record_tables: [], record_rows: [], ...d });
const ids = (r: { hits: { id: string }[] }) => r.hits.map((h) => h.id);

describe('searchRecords', () => {
  it('every term must appear, in any field of the record', () => {
    const d = data({ todos: [todo('a', { title: '周报', note: '周五交' })] });
    expect(ids(searchRecords(d, '周报 周五'))).toEqual(['a']);
    expect(ids(searchRecords(d, '周报 周六'))).toEqual([]);
  });

  it('full-width, half-width and case all match', () => {
    const d = data({ todos: [todo('a', { title: 'ＰＷＡ 部署' })] });
    for (const q of ['pwa', 'Pwa', 'ｐｗａ']) expect(ids(searchRecords(d, q))).toEqual(['a']);
    expect(searchRecords(d, 'pwa').hits[0].titleRanges).toEqual([[0, 3]]);
  });

  it('searches the fields of decision 1 and nothing else', () => {
    const d = data({
      todos: [
        todo('goal', { kind: 'goal', title: 'x', steps: [{ id: 's', text: 'stepword', done: false }] }),
        todo('prio', { title: 'plain', priority: 'high' }),
      ],
      events: [event('ev', { note: 'eventnote' })],
      notes: [
        note('memo', { kind: 'memo', body: 'memobody' }),
        note('n-title', { title: 'notetitle' }),
        note('n-body', { body: 'notebody' }),
        note('n-check', { checklist: [{ id: 'c', text: 'checkword', done: false }] }),
        note('n-label', { labels: ['labelword'] }),
      ],
      journal: [journal('j', { body: 'journalbody' })],
    });
    const hit = (q: string) => ids(searchRecords(d, q));
    expect(hit('stepword')).toEqual(['goal']);
    expect(hit('eventnote')).toEqual(['ev']);
    expect(hit('memobody')).toEqual(['memo']);
    expect(hit('notetitle')).toEqual(['n-title']);
    expect(hit('notebody')).toEqual(['n-body']);
    expect(hit('checkword')).toEqual(['n-check']);
    expect(hit('labelword')).toEqual(['n-label']);
    expect(hit('journalbody')).toEqual(['j']);
    expect(hit('2026-11-30')).toEqual(['j']);
    expect(hit('high')).toEqual([]);
    expect(hit('2026-11-20')).toEqual([]); // an event's start is not searched text
  });

  it('groups in the fixed order, newest first inside a group, with totals and the per-group limit', () => {
    const d = data({
      journal: [journal('j', { body: 'k' })],
      notes: [note('n1', { body: 'k' }), note('m', { kind: 'memo', body: 'k' })],
      events: [event('ev', { title: 'k' })],
      todos: [
        todo('g', { kind: 'goal', title: 'k' }),
        todo('t1', { title: 'k', updated_at: '2026-11-01T00:00:00.000Z' }),
        todo('t2', { title: 'k', updated_at: '2026-11-03T00:00:00.000Z' }),
        todo('t3', { title: 'k', updated_at: '2026-11-02T00:00:00.000Z' }),
      ],
    });
    const all = searchRecords(d, 'k');
    expect(ids(all)).toEqual(['t2', 't3', 't1', 'g', 'ev', 'm', 'n1', 'j']);
    expect(all.hits.map((h) => h.group)).toEqual(['todo', 'todo', 'todo', 'goal', 'event', 'memo', 'note', 'journal']);
    expect(SEARCH_GROUPS).toEqual(['todo', 'goal', 'event', 'memo', 'note', 'journal', 'record']);
    const limited = searchRecords(d, 'k', { limit: 2 });
    expect(ids(limited)).toEqual(['t2', 't3', 'g', 'ev', 'm', 'n1', 'j']);
    expect(limited.totals).toEqual({ todo: 3, goal: 1, event: 1, memo: 1, note: 1, journal: 1, record: 0 });
  });

  it('done todos and goals say done; archived memos and notes say archived', () => {
    const d = data({
      todos: [todo('t', { title: 'k', done: true }), todo('g', { kind: 'goal', title: 'k', done: true }), todo('o', { title: 'k' })],
      notes: [note('m', { kind: 'memo', body: 'k', archived: true }), note('n', { body: 'k', archived: true })],
    });
    const status = Object.fromEntries(searchRecords(d, 'k').hits.map((h) => [h.id, h.status]));
    expect(status).toEqual({ t: 'done', g: 'done', o: null, m: 'archived', n: 'archived' });
  });

  it('titles and dates: memo and untitled note by the first line, journal by date, event with its start date', () => {
    const d = data({
      notes: [note('m', { kind: 'memo', body: '# 买牛奶\n第二行' }), note('n', { title: '', body: 'first\nsecond' })],
      events: [event('e', { title: 'k', starts_at: '2026-11-20T09:30', all_day: false })],
      journal: [journal('j', { date: '2026-11-30', body: 'k' })],
    });
    expect(searchRecords(d, '第二行').hits[0]).toMatchObject({ id: 'm', title: '买牛奶', date: null });
    expect(searchRecords(d, 'second').hits[0]).toMatchObject({ id: 'n', title: 'first' });
    expect(searchRecords(d, 'k').hits.map((h) => [h.id, h.title, h.date])).toEqual([
      ['e', 'k', '2026-11-20'],
      ['j', '2026-11-30', '2026-11-30'],
    ]);
  });

  it('the snippet sits around the first hit outside the title, with an ellipsis where text was cut', () => {
    const body = 'x'.repeat(5000) + 'NEEDLE' + 'y'.repeat(5000);
    const hit = searchRecords(data({ journal: [journal('j', { body })] }), 'needle').hits[0];
    expect(hit.snippet.startsWith('…')).toBe(true);
    expect(hit.snippet.endsWith('…')).toBe(true);
    expect(hit.snippet).toContain('NEEDLE');
    expect(hit.snippet.length).toBeGreaterThan(55);
    expect(hit.snippet.length).toBeLessThan(70);
    const [[a, b]] = hit.snippetRanges;
    expect(hit.snippet.slice(a, b)).toBe('NEEDLE');
  });

  it('without a hit outside the title the snippet is the start of the text, newlines flattened', () => {
    const hit = searchRecords(data({ todos: [todo('a', { title: 'needle', note: 'line1\nline2' })] }), 'needle').hits[0];
    expect(hit.snippet).toBe('line1 line2');
    expect(hit.snippetRanges).toEqual([]);
    expect(hit.titleRanges).toEqual([[0, 6]]);
  });

  it('a blank query or one of only spaces returns nothing', () => {
    const d = data({ todos: [todo('a', { title: 'x' })] });
    for (const q of ['', '   ', '　']) {
      const r = searchRecords(d, q);
      expect(r.hits).toEqual([]);
      expect(Object.values(r.totals).every((n) => n === 0)).toBe(true);
    }
  });

  it('regex characters are plain text', () => {
    const d = data({ todos: [todo('a', { title: 'axb' }), todo('b', { title: 'a.b' })] });
    expect(ids(searchRecords(d, 'a.b'))).toEqual(['b']);
    expect(ids(searchRecords(d, '('))).toEqual([]);
  });

  it('the cache follows the raw text, not rev or updated_at, and drops records that are gone', () => {
    const cache: SearchTextCache = new Map();
    searchRecords(data({ todos: [todo('a', { title: 'old' })] }), 'old', {}, cache);
    expect(cache.get('a')).toEqual({ raw: 'old\n', text: 'old\n' });
    // identical rev and updated_at, different content: the edit is still seen
    expect(ids(searchRecords(data({ todos: [todo('a', { title: 'new' })] }), 'new', {}, cache))).toEqual(['a']);
    expect(ids(searchRecords(data({ todos: [todo('a', { title: 'new' })] }), 'old', {}, cache))).toEqual([]);
    // unchanged text keeps its entry
    const entry = cache.get('a');
    searchRecords(data({ todos: [todo('a', { title: 'new' })] }), 'new', {}, cache);
    expect(cache.get('a')).toBe(entry);
    // gone records are dropped on every call, a blank query too
    searchRecords(data({ todos: [todo('b', { title: 'x' })] }), '', {}, cache);
    expect([...cache.keys()]).not.toContain('a');
    searchRecords(data({}), 'x', {}, cache);
    expect(cache.size).toBe(0);
  });

  it('snippet edges never cut a combining mark or a ZWJ emoji', () => {
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}';
    const unit = 'é' + family;
    for (let pad = 0; pad < 8; pad++) {
      const body = 'z'.repeat(700 + pad) + unit.repeat(40) + 'NEEDLE' + unit.repeat(40);
      const hit = searchRecords(data({ journal: [journal('j', { body })] }), 'needle').hits[0];
      const inner = hit.snippet.replace(/…/g, '');
      expect(inner).toContain('NEEDLE');
      expect(/^[́‍\uDC00-\uDFFF]/.test(inner)).toBe(false);
      expect(/[‍\uD800-\uDBFF]$/.test(inner)).toBe(false);
      const [[a, b]] = hit.snippetRanges;
      expect(hit.snippet.slice(a, b)).toBe('NEEDLE');
    }
    // the wanted start (10 before the hit) falls between a base and its combining mark
    const body = 'z'.repeat(900) + 'x'.repeat(8) + 'é' + 'x' + 'NEEDLE' + 'z'.repeat(900);
    const hit = searchRecords(data({ journal: [journal('j', { body })] }), 'needle').hits[0];
    expect(/^…́/.test(hit.snippet)).toBe(false);
  });

  it("a timed event's date is its start day in the device zone; all-day and zone-less ones keep their own", () => {
    const d = data({
      events: [
        event('ny', { title: 'k', all_day: false, starts_at: '2026-11-20T23:30', tz: 'America/New_York' }),
        event('ad', { title: 'k', starts_at: '2026-11-20', updated_at: '2026-10-01T00:00:00.000Z' }),
      ],
    });
    const dates = (tz?: string) => Object.fromEntries(searchRecords(d, 'k', { tz }).hits.map((h) => [h.id, h.date]));
    expect(dates('Asia/Shanghai')).toEqual({ ny: '2026-11-21', ad: '2026-11-20' });
    expect(dates('America/New_York')).toEqual({ ny: '2026-11-20', ad: '2026-11-20' });
    // Without a zone: the device's (Asia/Shanghai in the tests).
    expect(dates()).toEqual({ ny: '2026-11-21', ad: '2026-11-20' });
  });

  it('a 300-character query over 1000 long entries returns quickly and finds only what holds all its words', () => {
    const para = '今天的天气不错，去公园散步，然后写了一点代码 and some english words about the weather. ';
    const entries = Array.from({ length: 1000 }, (_, i) => journal(`j${i}`, { date: `2024-01-01`, body: para.repeat(40) }));
    entries[7] = { ...entries[7], body: entries[7].body + 'x'.repeat(300) };
    const d = data({ journal: entries });
    const cache: SearchTextCache = new Map();
    searchRecords(d, 'warm', { limit: 20 }, cache);
    const long = 'x'.repeat(300);
    const t0 = performance.now();
    const r = searchRecords(d, long, { limit: 20 }, cache);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(ids(r)).toEqual(['j7']);
    const t1 = performance.now();
    const none = searchRecords(d, 'y'.repeat(150) + ' ' + 'z'.repeat(149), { limit: 20 }, cache);
    expect(performance.now() - t1).toBeLessThan(500);
    expect(none.hits).toEqual([]);
  });

  it('1000 journal entries of a few thousand characters are searched in under 50 ms (cache warm)', () => {
    const para = '今天的天气不错，去公园散步，然后写了一点代码 and some english words about the weather. ';
    const entries = Array.from({ length: 1000 }, (_, i) =>
      journal(`j${i}`, {
        date: `${2023 + Math.floor(i / 365)}-01-01`,
        body: para.repeat(40) + (i % 10 === 0 ? 'needle' : ''),
        updated_at: new Date(Date.UTC(2023, 0, 1) + i * 86400000).toISOString(),
      }),
    );
    const d = data({ journal: entries, todos: Array.from({ length: 500 }, (_, i) => todo(`t${i}`, { title: `todo ${i}` })) });
    const cache: SearchTextCache = new Map();
    const run = (q: string) => {
      const t0 = performance.now();
      const r = searchRecords(d, q, { limit: 20 }, cache);
      return [performance.now() - t0, r] as const;
    };
    run('needle'); // warm up: fills the cache and the JIT
    const best = Math.min(...[1, 2, 3].map(() => run('needle')[0]));
    const [, r] = run('needle');
    expect(r.totals.journal).toBe(100);
    expect(r.hits).toHaveLength(20);
    expect(best).toBeLessThan(50);
    // a term in every entry: the limit keeps the work for the shown hits small
    expect(Math.min(...[1, 2, 3].map(() => run('天气')[0]))).toBeLessThan(50);
    // unlimited (the expanded group): a term in every one of the 1000 entries, the hit late in the text
    const late = data({ journal: entries.map((e) => ({ ...e, body: e.body + ' ' + para.repeat(5) + 'tailword' })) });
    const lateCache: SearchTextCache = new Map();
    const runAll = (q: string) => {
      const t0 = performance.now();
      const res = searchRecords(late, q, undefined, lateCache);
      return [performance.now() - t0, res] as const;
    };
    runAll('tailword');
    const bestAll = Math.min(...[1, 2, 3].map(() => runAll('tailword')[0]));
    const [, every] = runAll('tailword');
    expect(every.hits).toHaveLength(1000);
    expect(every.hits[0].snippet).toContain('tailword');
    expect(bestAll).toBeLessThan(400); // about 50 ms alone (400+ ms before windowing); loose because the full suite runs files in parallel
  });
});

describe('searchRecords: record tables', () => {
  const columns: RecordColumn[] = [
    { id: 'c-date', name: '日期', type: 'date', hidden: false },
    { id: 'c-code', name: '类型', type: 'code', hidden: false, legend: [{ code: '1', label: '乐高' }, { code: '2', label: '食物' }] },
    { id: 'c-amt', name: '金额', type: 'number', hidden: false, unit: '$', unit_position: 'before' },
    { id: 'c-st', name: '状态', type: 'status', hidden: false, options: [{ id: 's1', label: '已到', color: 'green' }] },
    { id: 'c-note', name: '备注', type: 'text', hidden: false },
    { id: 'c-secret', name: '旧列', type: 'text', hidden: true },
  ];
  const shop = recTable('t-shop', '购物', columns);
  const rows = [
    recRow('r-lego', 't-shop', { 'c-date': '2026-03-05', 'c-code': '1', 'c-amt': 30, 'c-st': 's1', 'c-note': '城堡' }),
    recRow('r-food', 't-shop', { 'c-date': '2026-03-06', 'c-code': '2', 'c-amt': 12.5, 'c-secret': 'hiddenword' }),
  ];
  const d = data({ record_tables: [shop], record_rows: rows });

  it('record rows are searched by table name plus their own text, codes by code and meaning, statuses by name', () => {
    expect(ids(searchRecords(d, '购物 乐高'))).toEqual(['r-lego']);
    expect(ids(searchRecords(d, '食物'))).toEqual(['r-food']);
    expect(ids(searchRecords(d, '已到'))).toEqual(['r-lego']);
    expect(ids(searchRecords(d, '$12.5'))).toEqual(['r-food']); // a number as shown, with its unit
    expect(ids(searchRecords(d, '2026-03-05'))).toEqual(['r-lego']); // a date as in the grid
    expect(ids(searchRecords(d, '3月6日'))).toEqual(['r-food']); // and as on a card
    expect(ids(searchRecords(d, '城堡 食物'))).toEqual([]);
    const hit = searchRecords(d, '购物 乐高').hits[0];
    expect(hit).toMatchObject({ table: 'record_rows', group: 'record', parent_id: 't-shop', title: '购物', titleRanges: [[0, 2]] });
    expect(hit.snippet).toBe('3月5日 · 1 乐高 · $30 · 已到 · 城堡');
    expect(hit.snippetRanges).toEqual([[9, 11]]);
  });

  it('a query matched only by the table name gives one hit for the table, not one per row', () => {
    const r = searchRecords(d, '购物');
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0]).toMatchObject({ table: 'record_tables', id: 't-shop', group: 'record', parent_id: null, title: '购物', snippet: '2 行' });
    expect(r.totals.record).toBe(1);
    // A term in a row's own text too makes that row a hit, listed after the table.
    const both = data({ record_tables: [shop], record_rows: [...rows, recRow('r-word', 't-shop', { 'c-note': '网上购物' })] });
    expect(ids(searchRecords(both, '购物'))).toEqual(['t-shop', 'r-word']);
    // A table without rows is still found by its name.
    expect(ids(searchRecords(data({ record_tables: [recTable('t-empty', '读书', columns)] }), '读书'))).toEqual(['t-empty']);
  });

  it('rows of a trashed table and trashed rows are not found; hidden columns are not searched', () => {
    expect(ids(searchRecords(d, 'hiddenword'))).toEqual([]);
    expect(ids(searchRecords(d, '旧列'))).toEqual([]);
    // The table is not in the live list (trashed): its rows are not found either.
    expect(ids(searchRecords(data({ record_rows: rows }), '乐高'))).toEqual([]);
    expect(ids(searchRecords(data({ record_tables: [{ ...shop, deleted_at: '2026-11-01T00:00:00.000Z' }], record_rows: rows }), '乐高'))).toEqual([]);
    const trashedRow = { ...rows[0], deleted_at: '2026-11-01T00:00:00.000Z' };
    expect(ids(searchRecords(data({ record_tables: [shop], record_rows: [trashedRow] }), '乐高'))).toEqual([]);
  });

  it('a column whose type changed or a status that is gone is searched as shown, never throws', () => {
    const changed = recTable('t-x', '账', [
      { id: 'c-amt', name: '金额', type: 'date', hidden: false },
      { id: 'c-st', name: '状态', type: 'status', hidden: false, options: [] },
    ]);
    const r = data({ record_tables: [changed], record_rows: [recRow('r', 't-x', { 'c-amt': 42, 'c-st': 'gone' })] });
    expect(ids(searchRecords(r, '42'))).toEqual(['r']);
    expect(searchRecords(r, '42').hits[0].snippet).toBe('42 · 未知状态');
  });
});
