import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildMarkdownZip, type JournalLike, type NoteLike } from '../../src/backup/export-markdown';
import type { RecordColumn, RecordRowRecord, RecordTableRecord } from '../../src/domain/types';

let n = 0;
function note(over: Partial<NoteLike> = {}): NoteLike {
  n += 1;
  return {
    id: `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`,
    kind: 'note',
    title: '',
    body: '',
    created_at: '2026-11-05T00:00:00.000Z',
    labels: [],
    pinned: false,
    color: null,
    deleted_at: null,
    ...over,
  };
}
function j(date: string, deleted_at: string | null = null): JournalLike {
  return { date, body: 'dear diary', deleted_at };
}
function unzip(bytes: Uint8Array): Record<string, string> {
  return Object.fromEntries(Object.entries(unzipSync(bytes)).map(([k, v]) => [k, strFromU8(v)]));
}

describe('buildMarkdownZip', () => {
  it('writes notes with front matter, journal by date and memos on one line each', () => {
    const files = unzip(buildMarkdownZip({ notes: [note({ id: 'abcdef12-0000-4000-8000-000000000000', kind: 'note', title: 'Plan', body: 'hello', labels: ['a'], pinned: true })], journal: [{ date: '2026-11-05', body: 'dear diary', deleted_at: null }] }, 'all'));
    expect(Object.keys(files).sort()).toEqual(['journal/2026-11-05.md', 'notes/abcdef12-Plan.md']);
    expect(files['notes/abcdef12-Plan.md']).toMatch(/^---\nid: abcdef12-0000-4000-8000-000000000000\ntitle: Plan\ncreated_at: [\s\S]*pinned: true\n[\s\S]*---\n\nhello/);
    expect(files['notes/abcdef12-Plan.md']).toContain('labels: [a]\n');
    expect(files['notes/abcdef12-Plan.md']).toContain('color: null\n');
    expect(files['journal/2026-11-05.md']).toBe('dear diary');
  });
  it('quotes a title that YAML would misread, and writes an empty one as ""', () => {
    const files = unzip(buildMarkdownZip({ notes: [note({ id: 'abcdef12-1', title: 'a: b # c' }), note({ id: 'abcdef12-2', title: '' })], journal: [] }, 'all'));
    expect(Object.values(files).find((f) => f.includes('abcdef12-1'))).toContain('\ntitle: "a: b # c"\n');
    expect(Object.values(files).find((f) => f.includes('abcdef12-2'))).toContain('\ntitle: ""\n');
  });
  it('merges memos into memos.md, one line each', () => {
    const files = unzip(buildMarkdownZip({ notes: [note({ kind: 'memo', body: 'a\nb' }), note({ kind: 'memo', body: 'c\r\nd\re' })], journal: [] }, 'all'));
    expect(files['memos.md'].trim().split('\n')).toEqual(['- a b', '- c d e']);
  });
  it('omits memos.md when there are no live memos', () => {
    const files = unzip(buildMarkdownZip({ notes: [note({ kind: 'memo', deleted_at: 'x' }), note({ kind: 'note', title: 'T' })], journal: [] }, 'all'));
    expect(Object.keys(files).some((k) => k === 'memos.md')).toBe(false);
  });
  it('journal scope contains only journal files', () => expect(Object.keys(unzip(buildMarkdownZip({ notes: [note({ kind: 'note' }), note({ kind: 'memo', body: 'm' })], journal: [j('2026-11-05')] }, 'journal')))).toEqual(['journal/2026-11-05.md']));
  it('leaves out trashed content', () => expect(Object.keys(unzip(buildMarkdownZip({ notes: [note({ kind: 'note', deleted_at: 'x' })], journal: [j('2026-11-05', 'x')] }, 'all')))).toEqual([]));
  it('sanitises titles for file names', () => expect(Object.keys(unzip(buildMarkdownZip({ notes: [note({ id: 'abcdef12-0', kind: 'note', title: 'a/b?c' })], journal: [] }, 'all')))).toEqual(['notes/abcdef12-a-b-c.md']));
  it('truncates long titles to 40 characters', () => {
    const keys = Object.keys(unzip(buildMarkdownZip({ notes: [note({ id: 'abcdef12-0', title: 'x'.repeat(60) })], journal: [] }, 'all')));
    expect(keys).toEqual([`notes/abcdef12-${'x'.repeat(40)}.md`]);
  });
  it('uses only the prefix for an empty title', () => {
    expect(Object.keys(unzip(buildMarkdownZip({ notes: [note({ id: 'abcdef12-0', title: '  ' })], journal: [] }, 'all')))).toEqual(['notes/abcdef12.md']);
  });
  it('suffixes duplicate paths instead of losing entries', () => {
    const a = note({ id: 'abcdef12-1', title: 'Same' });
    const b = note({ id: 'abcdef12-2', title: 'Same' });
    const c = note({ id: 'abcdef12-3', title: 'Same' });
    const keys = Object.keys(unzip(buildMarkdownZip({ notes: [a, b, c], journal: [] }, 'all'))).sort();
    expect(keys).toEqual(['notes/abcdef12-Same-2.md', 'notes/abcdef12-Same-3.md', 'notes/abcdef12-Same.md']);
  });
  it('quotes YAML-unsafe scalars', () => {
    const files = unzip(buildMarkdownZip({ notes: [note({ id: 'abcdef12-0', title: 'T', labels: ['a: b', 'ok', '#x'], color: '#ff0000' })], journal: [] }, 'all'));
    const text = files['notes/abcdef12-T.md'];
    expect(text).toContain('labels: ["a: b", ok, "#x"]\n');
    expect(text).toContain('color: "#ff0000"\n');
  });
  it('replaces backslashes in titles', () => {
    expect(Object.keys(unzip(buildMarkdownZip({ notes: [note({ id: 'abcdef12-0', title: 'a\\x' })], journal: [] }, 'all')))).toEqual(['notes/abcdef12-a-x.md']);
  });
  it('sanitises the id prefix too', () => {
    expect(Object.keys(unzip(buildMarkdownZip({ notes: [note({ id: 'ab/c\\d-0', title: 'T' })], journal: [] }, 'all')))).toEqual(['notes/ab-c-d-0-T.md']);
  });
  it('cuts to 40 code points before trimming trailing dots and spaces', () => {
    const title = `${'x'.repeat(38)}.. tail`;
    expect(Object.keys(unzip(buildMarkdownZip({ notes: [note({ id: 'abcdef12-0', title })], journal: [] }, 'all')))).toEqual([`notes/abcdef12-${'x'.repeat(38)}.md`]);
    expect(Object.keys(unzip(buildMarkdownZip({ notes: [note({ id: 'abcdef12-0', title: 'name. . ' })], journal: [] }, 'all')))).toEqual(['notes/abcdef12-name.md']);
  });
  it('skips journal entries with invalid dates', () => {
    const keys = Object.keys(unzip(buildMarkdownZip({ notes: [], journal: [j('../evil'), j('2026-13-01'), j('2026-02-30'), j('2026-11-5'), j('2026-11-05')] }, 'all')));
    expect(keys).toEqual(['journal/2026-11-05.md']);
  });
  it('suffixes duplicate journal dates', () => {
    const keys = Object.keys(unzip(buildMarkdownZip({ notes: [], journal: [j('2026-11-05'), j('2026-11-05'), j('2026-11-05')] }, 'all'))).sort();
    expect(keys).toEqual(['journal/2026-11-05-2.md', 'journal/2026-11-05-3.md', 'journal/2026-11-05.md']);
  });
});

describe('buildMarkdownZip: record tables', () => {
  const common = (id: string, created = '2026-11-01T00:00:00.000Z') => ({
    id, user_id: 'u', created_at: created, updated_at: created, rev: 1, deleted_at: null as string | null, purged_at: null as string | null,
  });
  const columns: RecordColumn[] = [
    { id: 'c-date', name: '日期', type: 'date', hidden: false },
    { id: 'c-code', name: '类型', type: 'code', hidden: false, legend: [{ code: '1', label: '乐高' }, { code: '2', label: '食物' }] },
    { id: 'c-amt', name: '金额', type: 'number', hidden: false, unit: '$', unit_position: 'before' },
    { id: 'c-st', name: '状态', type: 'status', hidden: false, options: [{ id: 's1', label: '已到', color: 'green' }] },
    { id: 'c-note', name: '备注', type: 'text', hidden: false },
    { id: 'c-paid', name: '已付', type: 'check', hidden: false },
    { id: 'c-old', name: '旧列', type: 'text', hidden: true },
  ];
  const table = (id: string, name: string, f: Partial<RecordTableRecord> = {}): RecordTableRecord => ({
    ...common(id), name, columns, chart: { sum_column: null, group_column: null, date_column: null, period: 'month' }, ...f,
  });
  const row = (id: string, table_id: string, cells: RecordRowRecord['cells'], f: Partial<RecordRowRecord> = {}): RecordRowRecord => ({
    ...common(id), table_id, cells, cell_colors: {}, row_color: null, ...f,
  });
  const BOM = '\uFEFF';
  // strFromU8 drops a leading BOM; this keeps it, so the tests see it.
  const unzip = (bytes: Uint8Array): Record<string, string> =>
    Object.fromEntries(Object.entries(unzipSync(bytes)).map(([k, v]) => [k, new TextDecoder('utf-8', { ignoreBOM: true }).decode(v)]));

  it('the Markdown zip has records/{name}.csv with a BOM, visible columns, 代号 含义, 状态名, 是/否, plain numbers; bad file name characters become _ and duplicates get -2', () => {
    const shop = table('t1', '购物');
    const rows = [
      row('r1', 't1', { 'c-date': '2026-03-05', 'c-code': '1', 'c-amt': 30, 'c-st': 's1', 'c-note': 'a, "b"\nc', 'c-paid': true, 'c-old': 'secret' }),
      row('r2', 't1', { 'c-date': '2026-03-06', 'c-code': '2', 'c-amt': 0.1 + 0.2, 'c-paid': false }),
      row('gone', 't1', { 'c-note': 'trashed row' }, { deleted_at: '2026-11-02T00:00:00.000Z' }),
    ];
    const files = unzip(buildMarkdownZip({
      notes: [], journal: [],
      record_tables: [shop, table('t2', 'a/b:c?'), table('t3', 'a/b:c?'), table('t4', '删了', { deleted_at: '2026-11-02T00:00:00.000Z' })],
      record_rows: [...rows, row('r4', 't4', { 'c-note': 'x' })],
    }, 'all'));
    expect(Object.keys(files).sort()).toEqual(['records/a_b_c_-2.csv', 'records/a_b_c_.csv', 'records/购物.csv']);
    // Newest date first, as the table shows them; RFC 4180 quoting; CRLF line ends.
    expect(files['records/购物.csv']).toBe(
      `${BOM}日期,类型,金额,状态,备注,已付\r\n` +
      '2026-03-06,2 食物,0.3,,,否\r\n' +
      '2026-03-05,1 乐高,30,已到,"a, ""b""\nc",是\r\n',
    );
    expect(files['records/a_b_c_.csv']).toBe(`${BOM}日期,类型,金额,状态,备注,已付\r\n`);
  });

  it('a table named like a Windows device (CON, nul, Com1, LPT9) gets a _ after its name', () => {
    const names = ['CON', 'nul', 'Com1', 'LPT9', 'console'];
    const files = unzip(buildMarkdownZip({ notes: [], journal: [], record_tables: names.map((n, i) => table(`t${i}`, n)), record_rows: [] }, 'all'));
    expect(Object.keys(files).sort()).toEqual(['records/CON_.csv', 'records/Com1_.csv', 'records/LPT9_.csv', 'records/console.csv', 'records/nul_.csv']);
  });

  it('a table name whose part before the first dot is a Windows device (con.txt, NUL.a.b) gets a _ right after that first part', () => {
    const names = ['con.txt', 'NUL.a.b', 'aux.', 'console.txt'];
    const files = unzip(buildMarkdownZip({ notes: [], journal: [], record_tables: names.map((n, i) => table(`t${i}`, n)), record_rows: [] }, 'all'));
    // 'aux.' loses its trailing dot first, so it is plain aux.
    expect(Object.keys(files).sort()).toEqual(['records/NUL_.a.b.csv', 'records/aux_.csv', 'records/con_.txt.csv', 'records/console.txt.csv']);
  });

  it('the 只导出日记 scope has no records', () => {
    const files = unzip(buildMarkdownZip({ notes: [], journal: [j('2026-11-05')], record_tables: [table('t1', '购物')], record_rows: [] }, 'journal'));
    expect(Object.keys(files)).toEqual(['journal/2026-11-05.md']);
  });

  it('the CSV survives a hidden column, a changed type and an unknown status', () => {
    const broken = table('t1', '账', {
      columns: [
        { id: 'c-amt', name: '金额', type: 'date', hidden: false }, // was a number
        { id: 'c-st', name: '状态', type: 'status', hidden: false, options: [] }, // its status was deleted
        { id: 'c-code', name: '类型', type: 'code', hidden: false, legend: [] }, // its code was deleted
        { id: 'c-note', name: '备注', type: 'check', hidden: false }, // was text
        { id: 'c-paid', name: '已付', type: 'number', hidden: true }, // deleted
      ],
    });
    const files = unzip(buildMarkdownZip({
      notes: [], journal: [], record_tables: [broken],
      record_rows: [row('r', 't1', { 'c-amt': 42, 'c-st': 's-gone', 'c-code': '9', 'c-note': '文字', 'c-paid': 1 })],
    }, 'all'));
    expect(files['records/账.csv']).toBe(`${BOM}金额,状态,类型,备注\r\n42,未知状态,9,文字\r\n`);
  });
});
