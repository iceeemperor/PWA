// Conflict copies of notes (stage 4, spec 8.2): push_change keeps the overwritten (or dropped) content as a new note.
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validateBackup } from '../../src/backup/validate';
import { validateNoteFields } from '../../src/data/validate-note-fields';
import { BACKUP_FORMAT, BACKUP_VERSION } from '../../src/domain/types';
import { firstLine } from '../../src/notes/markdown';
import { createTestDb, rowOf as rowOfRaw, trashAt, TEST_USER_A as A, type TestDb } from './harness';

type Row = Record<string, any>;
type Kind = 'insert' | 'update' | 'delete' | 'restore';

let t: TestDb;
let N1: string;
beforeEach(async () => { t = await createTestDb(); N1 = randomUUID(); });
afterEach(async () => { await t.pg.close(); });

/** push_change as A, with the pushing device's time zone (default Asia/Shanghai; pass null for none). */
async function push(table: string, o: { kind: Kind; id: string; base_rev?: number | null; fields?: Row; op_id?: string; tz?: string | null }): Promise<Row> {
  await t.asUser(A);
  const { tz = 'Asia/Shanghai', ...rest } = o;
  const op = { op_id: randomUUID(), base_rev: null, fields: {}, ...rest, ...(tz === null ? {} : { tz }) };
  return (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', [table, JSON.stringify(op)])).rows[0].r;
}
async function rows(table: string, where: string): Promise<Row[]> {
  await t.asRole('postgres');
  return (await t.pg.query<Row>(`select * from ${table} where ${where} order by created_at, id`)).rows;
}
const copiesOf = () => rows('notes', 'origin is not null');
const TITLE_RE = /^冲突副本：(.*)（(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})）$/;

describe('notes: conflict copies', () => {
  it('a stale body edit keeps the old body as a conflict copy', async () => {
    const a = await push('notes', { kind: 'insert', id: N1, fields: { kind: 'note', title: '周报', body: 'v1' } });
    await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v2 from phone' } });
    const r = await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v2 from pc' } });
    expect(r).toMatchObject({ status: 'applied', conflict: true, copies: 1 });
    const copies = await copiesOf();
    expect(copies).toHaveLength(1);
    expect(copies[0]).toMatchObject({ kind: 'note', body: 'v2 from phone', labels: [], pinned: false, archived: false, color: null,
      checklist: [], deleted_at: null, purged_at: null, user_id: A,
      origin: { source_table: 'notes', source_id: N1, source_label: '周报' } });
    expect(copies[0].title).toMatch(/^冲突副本：周报（\d{4}-\d{2}-\d{2} \d{2}:\d{2}）$/);
    expect(copies[0].id).not.toBe(N1);
    expect(await rowOfRaw(t, N1, 'notes')).toMatchObject({ body: 'v2 from pc' });
  });

  it('a copy keeps the labels of the note it was copied from, but not its colour, pin or archive', async () => {
    const a = await push('notes', { kind: 'insert', id: N1,
      fields: { kind: 'note', title: '周报', body: 'v1', labels: ['工作', '周报'], color: 'red', pinned: true, archived: true } });
    await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v2 from phone' } });
    await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v2 from pc' } });
    expect(await copiesOf()).toMatchObject([{ body: 'v2 from phone', labels: ['工作', '周报'], color: null, pinned: false, archived: false }]);
  });

  it('a copy of an edit to a trashed note keeps the stored labels', async () => {
    const a = await push('notes', { kind: 'insert', id: N1, fields: { title: 't', body: 'v1', labels: ['生活'] } });
    await push('notes', { kind: 'delete', id: N1, base_rev: a.rev, fields: {} });
    expect(await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'late edit' } }))
      .toMatchObject({ status: 'dropped_trashed', copies: 1 });
    expect(await copiesOf()).toMatchObject([{ body: 'late edit', labels: ['生活'] }]);
  });

  it('a plain update (right base_rev) makes no copy and reports copies 0', async () => {
    const a = await push('notes', { kind: 'insert', id: N1, fields: { body: 'v1' } });
    const r = await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v2' } });
    expect(r).toMatchObject({ status: 'applied', conflict: false, copies: 0 });
    expect(await copiesOf()).toHaveLength(0);
    expect(await push('notes', { kind: 'insert', id: randomUUID(), fields: {} })).toMatchObject({ copies: 0 });
  });

  it('no copy when the overwritten value is the same, or only pinned/labels/color/archived changed', async () => {
    const a = await push('notes', { kind: 'insert', id: N1, fields: { title: 't', body: 'same', checklist: [{ id: 'a', text: 'x', done: false }] } });
    await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'moved on' } });
    // stale, but the pushed body equals the one in the cloud now, and the stale title / checklist equal the old ones
    expect(await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'moved on', title: 't' } }))
      .toMatchObject({ conflict: true, copies: 0 });
    // stale, only non-content fields
    expect(await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { pinned: true, labels: ['x'], color: 'red', archived: true } }))
      .toMatchObject({ status: 'applied', conflict: true, copies: 0 });
    // stale, a content field that was not pushed does not count even though the cloud changed it
    expect(await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { pinned: false } }))
      .toMatchObject({ conflict: true, copies: 0 });
    expect(await copiesOf()).toHaveLength(0);
  });

  it('a stale title or checklist change also makes a copy, with all three old values', async () => {
    const list = [{ id: 'a', text: '买', done: true }];
    const a = await push('notes', { kind: 'insert', id: N1, fields: { title: 'old', body: 'b', checklist: list } });
    await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { title: 'phone', body: 'b2' } });
    const r = await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { checklist: [] } });
    expect(r).toMatchObject({ conflict: true, copies: 1 });
    const [c] = await copiesOf();
    expect(c).toMatchObject({ body: 'b2', checklist: list, origin: { source_label: 'phone' } });
    expect(c.title).toMatch(/^冲突副本：phone（/);
    // one push makes at most one copy even when all three fields differ
    const r2 = await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { title: 'z', body: 'y', checklist: [{ id: 'q', text: '', done: false }] } });
    expect(r2).toMatchObject({ conflict: true, copies: 1 });
    expect(await copiesOf()).toHaveLength(2);
  });

  it('the title falls back to the first body line, then 无标题; the time is in the pushed tz, UTC when unknown', async () => {
    const mk = async (fields: Row, tz?: string | null) => {
      const id = randomUUID();
      const a = await push('notes', { kind: 'insert', id, fields });
      await push('notes', { kind: 'update', id, base_rev: a.rev, fields: { pinned: true } });
      const r = await push('notes', { kind: 'update', id, base_rev: a.rev, fields: { body: 'new' }, tz });
      expect(r).toMatchObject({ copies: 1 });
      return (await copiesOf()).find(c => c.origin.source_id === id)!;
    };
    const c1 = await mk({ title: '', body: '\n\n  ## 第一行 内容  \n第二行' });
    expect(c1.origin.source_label).toBe('第一行 内容');
    expect(c1.title).toMatch(/^冲突副本：第一行 内容（/);
    const c2 = await mk({ title: '', body: '- [ ] ' + 'x'.repeat(30) });
    expect(c2.origin.source_label).toBe('x'.repeat(20));
    const c3 = await mk({ title: '', body: '   \n\t' });
    expect(c3.origin.source_label).toBe('无标题');
    expect(c3.title).toMatch(/^冲突副本：无标题（/);
    const c4 = await mk({ title: '   ', body: 'text' });
    expect(c4.origin.source_label).toBe('text');

    // The time: now() in the pushed zone. Shanghai is UTC+8 all year; compare with the UTC copies of the same instant.
    const sh = await mk({ title: 'tz' }, 'Asia/Shanghai');
    const utc = await mk({ title: 'tz' }, 'UTC');
    const bad = await mk({ title: 'tz' }, 'Not/AZone');
    const none = await mk({ title: 'tz' }, null);
    const ms = (title: string, off: number) => {
      const m = TITLE_RE.exec(title)!;
      return Date.parse(`${m[2]}T${m[3]}:00Z`) - off * 3600_000;
    };
    expect(Math.abs(ms(sh.title, 8) - ms(utc.title, 0))).toBeLessThanOrEqual(120_000);
    expect(Math.abs(ms(bad.title, 0) - ms(utc.title, 0))).toBeLessThanOrEqual(120_000);
    expect(Math.abs(ms(none.title, 0) - ms(utc.title, 0))).toBeLessThanOrEqual(120_000);
    expect(Math.abs(ms(utc.title, 0) - Date.now())).toBeLessThan(5 * 60_000);
  });

  it('replaying the same op_id returns the same result and makes no second copy', async () => {
    const a = await push('notes', { kind: 'insert', id: N1, fields: { title: 't', body: 'v1' } });
    await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v2' } });
    const op_id = randomUUID();
    const first = await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v3' }, op_id });
    const again = await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v3' }, op_id });
    expect(first).toMatchObject({ conflict: true, copies: 1 });
    expect(again).toEqual(first);
    expect(await copiesOf()).toHaveLength(1);
  });

  it('a copy is a plain insert: editing the copy later never makes a copy of a copy', async () => {
    const a = await push('notes', { kind: 'insert', id: N1, fields: { title: 't', body: 'v1' } });
    await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v2' } });
    await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v3' } });
    const [c] = await copiesOf();
    const r = await push('notes', { kind: 'update', id: c.id, base_rev: Number(c.rev), fields: { body: 'edited copy' } });
    expect(r).toMatchObject({ status: 'applied', conflict: false, copies: 0 });
    expect(await copiesOf()).toHaveLength(1);
    expect(await rows('notes', 'true')).toHaveLength(2);
    expect(await rowOfRaw(t, c.id, 'notes')).toMatchObject({ body: 'edited copy' });
  });

  it('an edit to a trashed note is dropped and its new content saved as a copy', async () => {
    const a = await push('notes', { kind: 'insert', id: N1, fields: { title: 'T', body: 'old' } });
    await trashAt(t, N1, 1, 'notes');
    const r = await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'late edit' } });
    expect(r).toMatchObject({ status: 'dropped_trashed', copies: 1 });
    const [c] = await copiesOf();
    expect(c).toMatchObject({ title: expect.stringMatching(/^冲突副本：T（/), body: 'late edit', origin: { source_id: N1, source_label: 'T' } });
    expect(await rowOfRaw(t, N1, 'notes')).toMatchObject({ body: 'old', title: 'T' });
    // an edit that changes nothing, a delete and a restore-shaped op make no copy
    expect(await push('notes', { kind: 'update', id: N1, fields: { body: 'old' } })).toMatchObject({ status: 'dropped_trashed', copies: 0 });
    expect(await push('notes', { kind: 'update', id: N1, fields: { pinned: true } })).toMatchObject({ status: 'dropped_trashed', copies: 0 });
    expect(await push('notes', { kind: 'delete', id: N1 })).toMatchObject({ copies: 0 });
    expect(await copiesOf()).toHaveLength(1);
  });

  it('an edit to a purged note is dropped_purged and its content saved as a copy', async () => {
    const a = await push('notes', { kind: 'insert', id: N1, fields: { title: 'gone', body: 'old' } });
    await trashAt(t, N1, 31, 'notes');
    await t.asRole('postgres');
    await t.pg.query('select purge_expired()');
    expect((await rowOfRaw(t, N1, 'notes')).purged_at).not.toBeNull();

    // label from the op's title
    const r1 = await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { title: 'Mine', body: 'after purge' } });
    expect(r1).toMatchObject({ status: 'dropped_purged', copies: 1 });
    // label from the op body's first line
    const r2 = await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: '> quoted line\nrest' } });
    expect(r2).toMatchObject({ status: 'dropped_purged', copies: 1 });
    // an insert op for a purged id, no title and no body: 无标题 (the checklist is the content)
    const r3 = await push('notes', { kind: 'insert', id: N1, fields: { checklist: [{ id: 'a', text: 'x', done: false }] } });
    expect(r3).toMatchObject({ status: 'dropped_purged', copies: 1 });
    const cs = await copiesOf();
    expect(cs.map(c => c.origin.source_label)).toEqual(['Mine', 'quoted line', '无标题']);
    expect(cs[0]).toMatchObject({ body: 'after purge' });
    expect(cs[2]).toMatchObject({ checklist: [{ id: 'a', text: 'x', done: false }], body: '' });
    // the tombstone is untouched
    expect(await rowOfRaw(t, N1, 'notes')).toMatchObject({ title: '', body: '', purged_at: expect.anything() });
  });

  it('an invalid field in a dropped edit makes no copy and still drops', async () => {
    await push('notes', { kind: 'insert', id: N1, fields: { title: 'T', body: 'old' } });
    await trashAt(t, N1, 1, 'notes');
    const r = await push('notes', { kind: 'update', id: N1, fields: { body: 'ok', checklist: [{ id: '', text: 1 }] } });
    expect(r).toMatchObject({ status: 'dropped_trashed', copies: 0 });
    expect(await push('notes', { kind: 'update', id: N1, fields: { title: 5 } })).toMatchObject({ status: 'dropped_trashed', copies: 0 });
    expect(await copiesOf()).toHaveLength(0);
  });

  it('todos and events never get copies, even on a conflict', async () => {
    const T1 = randomUUID();
    const a = await push('todos', { kind: 'insert', id: T1, fields: { title: 'x', note: 'v1' } });
    await push('todos', { kind: 'update', id: T1, base_rev: a.rev, fields: { note: 'v2' } });
    const r = await push('todos', { kind: 'update', id: T1, base_rev: a.rev, fields: { note: 'v3' } });
    expect(r).toMatchObject({ status: 'applied', conflict: true, copies: 0 });
    expect(await rows('todos', 'true')).toHaveLength(1);

    await trashAt(t, T1, 1);
    expect(await push('todos', { kind: 'update', id: T1, fields: { note: 'late' } })).toMatchObject({ status: 'dropped_trashed', copies: 0 });
    expect(await rows('todos', 'true')).toHaveLength(1);

    const E1 = randomUUID();
    const e = await push('events', { kind: 'insert', id: E1, fields: { title: 'ev', all_day: true, starts_at: '2026-11-30' } });
    await push('events', { kind: 'update', id: E1, base_rev: e.rev, fields: { title: 'ev2' } });
    expect(await push('events', { kind: 'update', id: E1, base_rev: e.rev, fields: { title: 'ev3' } }))
      .toMatchObject({ conflict: true, copies: 0 });
    expect(await rows('events', 'true')).toHaveLength(1);
    expect(await rows('notes', 'true')).toHaveLength(0);
  });

  it('a copy is always kind note, even from a memo (stale edit, trashed, purged)', async () => {
    const a = await push('notes', { kind: 'insert', id: N1, fields: { kind: 'memo', title: 'm', body: 'v1' } });
    await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v2' } });
    expect(await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v3' } })).toMatchObject({ copies: 1 });
    await trashAt(t, N1, 1, 'notes');
    expect(await push('notes', { kind: 'update', id: N1, fields: { body: 'late' } })).toMatchObject({ status: 'dropped_trashed', copies: 1 });
    await trashAt(t, N1, 31, 'notes');
    await t.asRole('postgres');
    await t.pg.query('select purge_expired()');
    expect(await push('notes', { kind: 'update', id: N1, fields: { body: 'later' } })).toMatchObject({ status: 'dropped_purged', copies: 1 });
    const cs = await copiesOf();
    expect(cs).toHaveLength(3);
    expect(cs.map(c => c.kind)).toEqual(['note', 'note', 'note']);
  });

  it('a title with surrounding spaces is used trimmed in the copy title and the label', async () => {
    const a = await push('notes', { kind: 'insert', id: N1, fields: { title: '  周报  ', body: 'v1' } });
    await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v2' } });
    await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v3' } });
    const [c] = await copiesOf();
    expect(c.origin.source_label).toBe('周报');
    expect(TITLE_RE.exec(c.title)?.[1]).toBe("周报");
  });

  it('every push_change result has copies, invalid ones included', async () => {
    expect(await push('notes', { kind: 'update', id: randomUUID(), fields: {} })).toMatchObject({ status: 'invalid', copies: 0 });
    expect(await push('notes', { kind: 'insert', id: randomUUID(), fields: { kind: 'bogus' } })).toMatchObject({ status: 'invalid', copies: 0 });
  });

  it('conflict_copy cannot be called by a signed-in user or anon', async () => {
    for (const as of ['authenticated', 'anon'] as const) {
      if (as === 'anon') await t.asRole('anon'); else await t.asUser(A);
      await expect(t.pg.query(`select conflict_copy($1, 'notes', $2, '{}'::jsonb, 'UTC')`, [A, N1])).rejects.toThrow(/permission denied/);
    }
  });
});

describe('notes: what the server writes passes the client rules', () => {
  it('a server-made copy row passes validateNoteFields and the backup row schema (overwritten_at in particular)', async () => {
    const a = await push('notes', { kind: 'insert', id: N1, fields: { title: '周报', body: 'v1' } });
    await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v2' } });
    await push('notes', { kind: 'update', id: N1, base_rev: a.rev, fields: { body: 'v3' } });
    const [c] = await copiesOf();
    expect(c.origin.overwritten_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(() => validateNoteFields({
      kind: c.kind, title: c.title, body: c.body, checklist: c.checklist, color: c.color, pinned: c.pinned,
      labels: c.labels, archived: c.archived, origin: c.origin, encrypted: c.encrypted, crypto: c.crypto,
    })).not.toThrow();
    const file = {
      format: BACKUP_FORMAT, version: BACKUP_VERSION, exported_at: new Date().toISOString(),
      tables: { notes: [{
        id: c.id, created_at: c.created_at.toISOString(), updated_at: c.updated_at.toISOString(), deleted_at: null,
        kind: c.kind, title: c.title, body: c.body, checklist: c.checklist, color: c.color, pinned: c.pinned,
        labels: c.labels, archived: c.archived, origin: c.origin, encrypted: c.encrypted, crypto: c.crypto,
      }] },
    };
    const res = validateBackup(file);
    expect(res.ok ? [] : res.errors).toEqual([]);
  });
});

describe('journal entries: conflict copies (stage 5)', () => {
  it('a copy of an overwritten entry is a note titled by the date, with the old body, no checklist or labels, and passes the client rules', async () => {
    const J1 = randomUUID();
    const a = await push('journal', { kind: 'insert', id: J1, fields: { date: '2026-11-30', body: 'v1' } });
    await push('journal', { kind: 'update', id: J1, base_rev: a.rev, fields: { body: 'v2 from phone' } });
    const r = await push('journal', { kind: 'update', id: J1, base_rev: a.rev, fields: { body: 'v2 from pc' } });
    expect(r).toMatchObject({ status: 'applied', conflict: true, copies: 1, merged: false });
    const [c, ...rest] = await copiesOf();
    expect(rest).toHaveLength(0);
    expect(c).toMatchObject({ kind: 'note', body: 'v2 from phone', checklist: [], labels: [], color: null, pinned: false,
      archived: false, origin: { source_table: 'journal', source_id: J1, source_label: '2026-11-30' } });
    expect(TITLE_RE.exec(c.title)?.[1]).toBe('2026-11-30');
    expect(() => validateNoteFields({
      kind: c.kind, title: c.title, body: c.body, checklist: c.checklist, color: c.color, pinned: c.pinned,
      labels: c.labels, archived: c.archived, origin: c.origin, encrypted: c.encrypted, crypto: c.crypto,
    })).not.toThrow();
  });
});

describe('the SQL first-line rule equals firstLine in src/notes/markdown.ts', () => {
  const inputs = [
    '', '   ', '\n\n x \n y', '# 标题', '## ## 双重', '> - [ ] 任务 一', '1. 第一', '2) 第二', '10. ten', '- [x] done', '- [X] DONE',
    '#no space', '-no space', '*', '- ', '+ + +', '[ ]', '[ ] x', '####### seven', '123 abc', '1.5 apples',
    '\u00A0\u3000 spaced \uFEFF', 'a'.repeat(25), '😀'.repeat(25), '- ' + '字'.repeat(21), 'line1\r\nline2', '\r\n\r\n  # crlf', '\t- tab',
    '> > nested', '- [ ] - [x] odd', 'x\u2028y', '\u2028z',
  ];
  it('gives the same label for every input', async () => {
    await t.asRole('postgres');
    // conflict_copy turns the label into the copy's origin.source_label; drive it directly as the owner
    for (const body of inputs) {
      const id = randomUUID();
      await t.pg.query(`select conflict_copy($1, 'notes', $2, $3::jsonb, 'UTC')`, [A, id, JSON.stringify({ title: '', body, kind: 'note', checklist: [] })]);
      const row = (await t.pg.query<Row>(`select origin from notes where origin ->> 'source_id' = $1`, [id])).rows[0];
      expect(row.origin.source_label, JSON.stringify(body)).toBe(firstLine(body) || '无标题');
    }
  });
});
