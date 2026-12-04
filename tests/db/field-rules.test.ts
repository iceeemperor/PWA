// F4: one set of field rules everywhere. The same values go through the Repo's validator, the backup validator and
// push_change (PGlite), and all three must agree on every one of them.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateBackup } from '../../src/backup/validate';
import { validateEventFields } from '../../src/data/validate-event-fields';
import { validateTodoFields } from '../../src/data/validate-fields';
import { validateJournalFields } from '../../src/data/validate-journal-fields';
import { validateNoteFields } from '../../src/data/validate-note-fields';
import { validateOverrideFields } from '../../src/data/validate-override-fields';
import { validateRecordRowFields, validateRecordTableFields } from '../../src/data/validate-record-fields';
import { editedValue } from '../../src/domain/tables';
import { goodRecordRow, goodRecordTable, RECORD_ROW_CASES, RECORD_TABLE_CASES } from '../helpers/record-cases';
import { createTestDb, TEST_USER_A as A, type TestDb } from './harness';

type Row = Record<string, unknown>;
type Case = [field: string, value: unknown, ok: boolean];

const NUL = '\u0000';
const LONE_HI = '\uD800';
const LONE_LO = '\uDC00';
const step = (over: Row = {}) => ({ id: 's1', text: 'a step', done: false, ...over });

const CASES: Case[] = [
  ['title', 'ok', true],
  ['title', '  padded  ', true],
  ['title', '', false],
  ['title', ' ', false],
  ['title', '\u3000', false],
  ['title', '\t\n', false],
  ['title', 5, false],
  ['title', null, false],
  ['title', `a${NUL}b`, false],
  ['title', `a${LONE_HI}b`, false],
  ['title', `a${LONE_LO}`, false],
  ['title', `${LONE_LO}${LONE_HI}`, false],
  ['title', 'emoji ' + String.fromCodePoint(0x1f600) + ' ok', true],
  ['done', true, true],
  ['done', false, true],
  ['done', 'yes', false],
  ['done', 1, false],
  ['done', null, false],
  ['kind', 'goal', true],
  ['kind', 'event', false],
  ['kind', 1, false],
  ['priority', 'high', true],
  ['priority', 'urgent', false],
  ['priority', true, false],
  ['note', '', true],
  ['note', 'some text', true],
  ['note', { x: 1 }, false],
  ['note', 5, false],
  ['note', `a${NUL}`, false],
  ['note', `a${LONE_HI}b`, false],
  ['note', 'pair ' + String.fromCodePoint(0x1f600), true],
  ['due_date', null, true],
  ['due_date', '2026-02-28', true],
  ['due_date', '2028-02-29', true],
  ['due_date', '0001-01-01', true],
  ['due_date', '9999-12-31', true],
  ['due_date', '2026-02-30', false],
  ['due_date', '0000-01-01', false],
  ['due_date', '10000-01-01', false],
  ['due_date', 'today', false],
  ['due_date', '2026-1-5', false],
  ['due_date', 20260101, false],
  ['steps', [], true],
  ['steps', [step(), step({ id: 's2', text: '', done: true })], true],
  ['steps', 'x', false],
  ['steps', {}, false],
  ['steps', { a: 1 }, false],
  ['steps', null, false],
  ['steps', ['x'], false],
  ['steps', [step({ id: '' })], false],
  ['steps', [step({ id: 5 })], false],
  ['steps', [step({ text: 5 })], false],
  ['steps', [step({ done: 'no' })], false],
  ['steps', [step({ extra: 1 })], false],
  ['steps', [{ id: 's1', text: 'a' }], false],
  ['steps', [step({ text: `a${NUL}` })], false],
  ['steps', [step({ text: `a${LONE_HI}b` })], false],
  ['steps', [step({ id: `s${LONE_LO}` })], false],
  ['created_at', '2026-11-06T10:00:00.000Z', true],
  ['created_at', '2026-11-06T10:00:00.123456+00:00', true],
  ['created_at', '2000-01-01T00:00:00Z', true],
  ['created_at', '9999-12-31T23:59:59Z', true],
  ['created_at', 'infinity', false],
  ['created_at', '-infinity', false],
  ['created_at', 'now', false],
  ['created_at', '1999-12-31T23:59:59Z', false],
  ['created_at', '2000-01-01T00:30:00+01:00', false],
  ['created_at', '10000-01-01T00:00:00Z', false],
  ['created_at', '2026-11-06', false],
  ['created_at', '2026-02-30T00:00:00Z', false],
  ['created_at', 5, false],
  ['created_at', null, false],
];

const label = (c: Case) => `${c[0]} = ${JSON.stringify(c[1])} → ${c[2] ? 'ok' : 'refused'}`;

const goodTodo = (): Row => ({
  id: randomUUID(),
  kind: 'todo',
  title: 'good',
  done: false,
  priority: 'normal',
  due_date: null,
  note: '',
  steps: [],
  created_at: '2026-11-05T10:00:00.000Z',
  updated_at: '2026-11-05T10:00:00.000Z',
  deleted_at: null,
});
const backupWith = (row: Row) => ({
  format: 'productivity-app-export',
  version: 1,
  exported_at: '2026-11-05T12:00:00.000Z',
  tables: { todos: [row] },
});

function repoAccepts(field: string, value: unknown): boolean {
  try {
    validateTodoFields({ [field]: value } as never);
    return true;
  } catch {
    return false;
  }
}

let t: TestDb;
beforeAll(async () => { t = await createTestDb(); });
afterAll(async () => { await t.pg.close(); });

/** Inserts a todo through push_change with the field set. A request the database cannot even parse counts as refused. */
async function pushAccepts(field: string, value: unknown): Promise<boolean> {
  await t.asUser(A);
  const op = { op_id: randomUUID(), id: randomUUID(), kind: 'insert', base_rev: null, fields: { title: 'good', [field]: value } };
  try {
    const r = (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['todos', JSON.stringify(op)])).rows[0].r;
    return r.status === 'applied';
  } catch {
    return false;
  }
}

/** The same field through an update of a live row (types are checked on updates too). */
async function updateAccepts(field: string, value: unknown): Promise<boolean> {
  await t.asUser(A);
  const id = randomUUID();
  const ins = { op_id: randomUUID(), id, kind: 'insert', base_rev: null, fields: { title: 'good' } };
  const first = (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['todos', JSON.stringify(ins)])).rows[0].r;
  const upd = { op_id: randomUUID(), id, kind: 'update', base_rev: first.rev, fields: { [field]: value } };
  try {
    const r = (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['todos', JSON.stringify(upd)])).rows[0].r;
    return r.status === 'applied';
  } catch {
    return false;
  }
}

describe('field rules agree: Repo validator, backup validator, push_change (F4)', () => {
  it.each(CASES.map((c) => [label(c), c] as const))('%s', async (_n, [field, value, ok]) => {
    expect(repoAccepts(field, value), 'validate-fields').toBe(ok);
    expect(validateBackup(backupWith({ ...goodTodo(), [field]: value })).ok, 'validateBackup').toBe(ok);
    expect(await pushAccepts(field, value), 'push_change insert').toBe(ok);
    // created_at is set once on insert; an update ignores it whatever it holds.
    if (field !== 'created_at') expect(await updateAccepts(field, value), 'push_change update').toBe(ok);
  });
});

// Events (stage 2): whole records, one rule broken (or kept) per case against a valid all-day event. Three columns: the
// Repo's validator (validateEventFields), the backup validator (which runs the same function on every row of a file)
// and push_change. The first two must agree on every row, including the client-only refusals.
type EventCase = [name: string, over: Row, ok: boolean];
const TIMED: Row = { all_day: false, starts_at: '2026-11-23T09:00', tz: 'Asia/Shanghai' };
const EVENT_CASES: EventCase[] = [
  ['an all-day event', {}, true],
  ['an all-day event with an end', { ends_at: '2026-11-25' }, true],
  ['an all-day event ending the same day', { ends_at: '2026-11-23' }, true],
  ['a timed event', TIMED, true],
  ['a timed event with an end', { ...TIMED, ends_at: '2026-11-24T08:00' }, true],
  ['a timed event ending at its start', { ...TIMED, ends_at: '2026-11-23T09:00' }, true],
  ['a timed event in UTC', { ...TIMED, tz: 'UTC' }, true],
  ['a zone with a +', { ...TIMED, tz: 'Etc/GMT+5' }, true],
  ['a three-part zone with an underscore', { ...TIMED, tz: 'America/Argentina/Buenos_Aires' }, true],
  ['a leap day', { starts_at: '2028-02-29' }, true],
  ['note, important and done set', { note: 'n', important: true, done: true }, true],
  ['a padded title', { title: '  padded  ' }, true],
  ['blank title', { title: ' ' }, false],
  ['a full-width blank title', { title: '　' }, false],
  ['a tab and newline title', { title: '\t\n' }, false],
  ['a BOM title', { title: '﻿' }, false],
  ['a non-string title', { title: 5 }, false],
  ['a null title', { title: null }, false],
  ['a NUL in the title', { title: `a${NUL}b` }, false],
  ['a lone surrogate in the title', { title: `a${LONE_HI}b` }, false],
  ['a null note', { note: null }, false],
  ['a non-string note', { note: 5 }, false],
  ['a lone surrogate in the note', { note: `a${LONE_LO}` }, false],
  ['a non-boolean all_day', { all_day: 'yes' }, false],
  ['a null all_day', { all_day: null }, false],
  ['a non-boolean important', { important: 1 }, false],
  ['a null done', { done: null }, false],
  ['all-day with a time', { starts_at: '2026-11-23T09:00' }, false],
  ['all-day with a tz', { tz: 'Asia/Shanghai' }, false],
  ['timed without tz', { ...TIMED, tz: null }, false],
  ['timed with seconds or offset', { ...TIMED, starts_at: '2026-11-23T09:00:00+08:00' }, false],
  ['end before start', { ends_at: '2026-11-22' }, false],
  ['end in the other form', { ends_at: '2026-11-23T10:00' }, false],
  ['a timed end before start', { ...TIMED, ends_at: '2026-11-23T08:59' }, false],
  ['a timed end in the all-day form', { ...TIMED, ends_at: '2026-11-24' }, false],
  ['hour 24', { ...TIMED, starts_at: '2026-11-23T24:00' }, false],
  ['minute 60', { ...TIMED, starts_at: '2026-11-23T09:60' }, false],
  ['a timed start without a time', { ...TIMED, starts_at: '2026-11-23' }, false],
  ['an empty start', { starts_at: '' }, false],
  ['a null start', { starts_at: null }, false],
  ['a non-string start', { starts_at: 20261123 }, false],
  ['an unpadded date', { starts_at: '2026-1-5' }, false],
  ['a five-digit year', { starts_at: '10000-01-01' }, false],
  ['a trailing newline in the date', { starts_at: '2026-11-23\n' }, false],
  ['a tz with a space', { ...TIMED, tz: 'Asia/ Shanghai' }, false],
  ['a tz starting with a slash', { ...TIMED, tz: '/Asia' }, false],
  ['an empty tz', { ...TIMED, tz: '' }, false],
  ['an offset as the tz', { ...TIMED, tz: '+08:00' }, false],
  ['an Arabic-Indic digit in an all-day date', { starts_at: '202\u0662-11-23' }, false],
  ['an Arabic-Indic digit in a timed start', { ...TIMED, starts_at: '2026-11-23T0\u0669:00' }, false],
  ['a non-string tz', { ...TIMED, tz: 5 }, false],
  ['rrule set', { rrule: 'FREQ=DAILY' }, false],
  // Stage 3: recurrence rules, the canonical subset (src/calendar/rrule-subset.ts, the events_rrule_shape CHECK).
  ['a daily rule', { rrule: 'FREQ=DAILY;INTERVAL=1' }, true],
  ['a weekly rule on two days', { rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE' }, true],
  ['a weekly rule without BYDAY', { rrule: 'FREQ=WEEKLY;INTERVAL=1' }, true],
  ['a monthly rule with a count', { rrule: 'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=31;COUNT=12' }, true],
  ['a yearly rule with an until', { rrule: 'FREQ=YEARLY;INTERVAL=1;UNTIL=20301231' }, true],
  ['an until on the start date', { rrule: 'FREQ=DAILY;INTERVAL=1;UNTIL=20261123' }, true],
  ['the largest interval and count', { rrule: 'FREQ=DAILY;INTERVAL=99;COUNT=999' }, true],
  ['a rule on a timed event', { ...TIMED, rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=MO' }, true],
  ['an hourly rule', { rrule: 'FREQ=HOURLY;INTERVAL=1' }, false],
  ['an RRULE: prefix', { rrule: 'RRULE:FREQ=DAILY;INTERVAL=1' }, false],
  ['parts out of order', { rrule: 'INTERVAL=1;FREQ=DAILY' }, false],
  ['interval 0', { rrule: 'FREQ=DAILY;INTERVAL=0' }, false],
  ['interval 100', { rrule: 'FREQ=DAILY;INTERVAL=100' }, false],
  ['count 1000', { rrule: 'FREQ=DAILY;INTERVAL=1;COUNT=1000' }, false],
  ['until and count', { rrule: 'FREQ=DAILY;INTERVAL=1;UNTIL=20301231;COUNT=3' }, false],
  ['weekdays out of order', { rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=WE,MO' }, false],
  ['BYDAY on a daily rule', { rrule: 'FREQ=DAILY;INTERVAL=1;BYDAY=MO' }, false],
  ['the second Tuesday', { rrule: 'FREQ=MONTHLY;INTERVAL=1;BYDAY=2TU' }, false],
  ['month day 32', { rrule: 'FREQ=MONTHLY;INTERVAL=1;BYMONTHDAY=32' }, false],
  ['an until with a time', { rrule: 'FREQ=DAILY;INTERVAL=1;UNTIL=20301231T000000Z' }, false],
  ['a trailing newline in the rule', { rrule: 'FREQ=DAILY;INTERVAL=1\n' }, false],
  ['an empty rule', { rrule: '' }, false],
  ['a non-string rule', { rrule: 5 }, false],
];
// The only allowed disagreements: values whose shape the server's CHECKs accept but that the client refuses, because
// a CHECK cannot consult a calendar or the time-zone database. The client is the stricter side, never the looser one.
const CLIENT_ONLY_REFUSALS: [name: string, over: Row][] = [
  // Not a day on the calendar: the server checks only the \d{4}-\d{2}-\d{2} shape of these text columns.
  ['an impossible all-day date', { starts_at: '2026-02-30' }],
  ['an impossible end date', { ends_at: '2026-11-31' }],
  ['year 0000', { starts_at: '0000-01-01' }],
  ['an impossible date in a timed start', { ...TIMED, starts_at: '2026-02-30T09:00' }],
  ['an impossible month in a timed end', { ...TIMED, ends_at: '2026-13-01T09:00' }],
  // Shaped like a zone name, but no such zone: the server checks only the name's form.
  ['a zone that does not exist', { ...TIMED, tz: 'Mars/Base' }],
  // Z has the shape of a zone name (one letter), but Intl has no such zone.
  ['the tz Z', { ...TIMED, tz: 'Z' }],
  // Stage 3: the rule's shape is all the server checks. It cannot tell a real UNTIL date, and it does not compare
  // UNTIL with the event's start.
  ['an UNTIL that is not on the calendar', { rrule: 'FREQ=DAILY;INTERVAL=1;UNTIL=20300231' }],
  ['an UNTIL before the start', { rrule: 'FREQ=DAILY;INTERVAL=1;UNTIL=20261122' }],
  ['an UNTIL before a timed start', { ...TIMED, rrule: 'FREQ=WEEKLY;INTERVAL=1;UNTIL=20261122' }],
];

const backupEventRow = (over: Row): Row => ({
  id: randomUUID(),
  created_at: '2026-11-05T10:00:00.000Z',
  updated_at: '2026-11-05T10:00:00.000Z',
  deleted_at: null,
  ...goodEvent(over),
});
const backupWithEvent = (row: Row) => ({
  format: 'productivity-app-export',
  version: 1,
  exported_at: '2026-11-05T12:00:00.000Z',
  tables: { events: [row] },
});

const goodEvent = (over: Row): Row => ({
  title: '会', all_day: true, starts_at: '2026-11-23', ends_at: null, tz: null, note: '', important: false, done: false, rrule: null,
  ...over,
});

function eventBackupAccepts(over: Row): boolean {
  return validateBackup(backupWithEvent(backupEventRow(over))).ok;
}

function eventClientAccepts(over: Row): boolean {
  try {
    validateEventFields(goodEvent(over) as never);
    return true;
  } catch {
    return false;
  }
}

/** Inserts the whole event through push_change. A request the database cannot even parse counts as refused. */
async function eventPushAccepts(over: Row): Promise<boolean> {
  await t.asUser(A);
  const op = { op_id: randomUUID(), id: randomUUID(), kind: 'insert', base_rev: null, fields: goodEvent(over) };
  try {
    const r = (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['events', JSON.stringify(op)])).rows[0].r;
    return r.status === 'applied';
  } catch {
    return false;
  }
}

/** The same record as an update of a live all-day event (the CHECKs see the merged row). */
async function eventUpdateAccepts(over: Row): Promise<boolean> {
  await t.asUser(A);
  const id = randomUUID();
  const ins = { op_id: randomUUID(), id, kind: 'insert', base_rev: null, fields: goodEvent({}) };
  const first = (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['events', JSON.stringify(ins)])).rows[0].r;
  const upd = { op_id: randomUUID(), id, kind: 'update', base_rev: first.rev, fields: goodEvent(over) };
  try {
    const r = (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['events', JSON.stringify(upd)])).rows[0].r;
    return r.status === 'applied';
  } catch {
    return false;
  }
}

describe('event field rules agree: validateEventFields, backup validator and push_change (stage 2)', () => {
  it.each(EVENT_CASES.map((c) => [`${c[0]} → ${c[2] ? 'ok' : 'refused'}`, c] as const))('%s', async (_n, [, over, ok]) => {
    expect(eventClientAccepts(over), 'validateEventFields').toBe(ok);
    expect(eventBackupAccepts(over), 'validateBackup').toBe(ok);
    expect(await eventPushAccepts(over), 'push_change insert').toBe(ok);
    expect(await eventUpdateAccepts(over), 'push_change update').toBe(ok);
  });

  it.each(CLIENT_ONLY_REFUSALS)('expected exception: %s is refused by the client, accepted by the server', async (_n, over) => {
    expect(eventClientAccepts(over), 'validateEventFields').toBe(false);
    expect(eventBackupAccepts(over), 'validateBackup').toBe(false);
    expect(await eventPushAccepts(over), 'push_change insert').toBe(true);
    expect(await eventUpdateAccepts(over), 'push_change update').toBe(true);
  });
});

// Event overrides (stage 3): whole records against a valid override, one rule broken (or kept) per case. The columns:
// the Repo's validator (validateOverrideFields) and push_change, insert and update.
type OverrideCase = [name: string, over: Row, ok: boolean];
const goodOverride = (over: Row): Row => ({
  event_id: randomUUID(), occurrence_date: '2026-12-01', done: false, cancelled: false, title: null, starts_at: null, ends_at: null, note: null,
  ...over,
});
const OVERRIDE_CASES: OverrideCase[] = [
  ['the minimal override', {}, true],
  ['done and cancelled', { done: true, cancelled: true }, true],
  ['a moved all-day occurrence', { starts_at: '2026-12-02', ends_at: '2026-12-03' }, true],
  ['a moved timed occurrence', { starts_at: '2026-12-01T10:00', ends_at: '2026-12-01T23:59' }, true],
  ['a start only', { starts_at: '2026-12-01T10:00' }, true],
  ['an end only', { ends_at: '2026-12-01' }, true],
  ['an end at its start', { starts_at: '2026-12-01T10:00', ends_at: '2026-12-01T10:00' }, true],
  ['a padded title and an empty note', { title: '  改  ', note: '' }, true],
  ['a note with text', { note: 'some text' }, true],
  ['an emoji title', { title: 'emoji ' + String.fromCodePoint(0x1f600) }, true],
  ['a leap day', { occurrence_date: '2028-02-29' }, true],
  ['an event_id that is not a uuid', { event_id: 'nope' }, false],
  ['a null event_id', { event_id: null }, false],
  ['a numeric event_id', { event_id: 5 }, false],
  ['an empty occurrence_date', { occurrence_date: '' }, false],
  ['a null occurrence_date', { occurrence_date: null }, false],
  ['an occurrence_date with a time', { occurrence_date: '2026-12-01T09:00' }, false],
  ['an occurrence_date with a trailing newline', { occurrence_date: '2026-12-01\n' }, false],
  ['an unpadded occurrence_date', { occurrence_date: '2026-1-5' }, false],
  ['done null', { done: null }, false],
  ['done as a string', { done: 'yes' }, false],
  ['cancelled null', { cancelled: null }, false],
  ['cancelled as a number', { cancelled: 1 }, false],
  ['a blank title', { title: ' ' }, false],
  ['an empty title', { title: '' }, false],
  ['a full-width blank title', { title: '　' }, false],
  ['a tab and newline title', { title: '\t\n' }, false],
  ['a NUL in the title', { title: `a${NUL}b` }, false],
  ['a lone surrogate in the title', { title: `a${LONE_HI}b` }, false],
  ['a NUL in the note', { note: `a${NUL}` }, false],
  ['a lone surrogate in the note', { note: `a${LONE_LO}` }, false],
  ['starts_at with seconds', { starts_at: '2026-12-01T09:00:00' }, false],
  ['starts_at with an offset', { starts_at: '2026-12-01T09:00+08:00' }, false],
  ['starts_at hour 24', { starts_at: '2026-12-01T24:00' }, false],
  ['starts_at minute 60', { starts_at: '2026-12-01T09:60' }, false],
  ['an empty starts_at', { starts_at: '' }, false],
  ['an empty ends_at', { ends_at: '' }, false],
  ['a numeric ends_at', { ends_at: 20261201 }, false],
];
// Allowed disagreements: the client is stricter. The server checks only the shape of each date column on its own;
// it consults no calendar and does not compare starts_at with ends_at.
const OVERRIDE_CLIENT_ONLY_REFUSALS: [name: string, over: Row][] = [
  ['an impossible occurrence_date', { occurrence_date: '2026-02-30' }],
  ['year 0000', { occurrence_date: '0000-01-01' }],
  ['an impossible starts_at', { starts_at: '2026-02-30' }],
  ['an impossible date in a timed ends_at', { ends_at: '2026-13-01T09:00' }],
  ['an end before the start', { starts_at: '2026-12-02', ends_at: '2026-12-01' }],
  ['a timed end before the start', { starts_at: '2026-12-01T10:00', ends_at: '2026-12-01T09:59' }],
  ['start and end in different forms', { starts_at: '2026-12-01', ends_at: '2026-12-01T10:00' }],
];

// A backup holding one override and no events: the file-only reference check has nothing to compare with.
function overrideBackupAccepts(over: Row): boolean {
  const row = {
    id: randomUUID(), created_at: '2026-11-05T10:00:00.000Z', updated_at: '2026-11-05T10:00:00.000Z', deleted_at: null, ...goodOverride(over),
  };
  return validateBackup({ format: 'productivity-app-export', version: 1, exported_at: '2026-11-05T12:00:00.000Z', tables: { event_overrides: [row] } }).ok;
}

function overrideClientAccepts(over: Row): boolean {
  try {
    validateOverrideFields(goodOverride(over) as never);
    return true;
  } catch {
    return false;
  }
}

async function overridePush(op: Row): Promise<Row> {
  return (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['event_overrides', JSON.stringify(op)])).rows[0].r;
}

/** Inserts the whole override through push_change. A request the database cannot even parse counts as refused. */
async function overridePushAccepts(over: Row): Promise<boolean> {
  await t.asUser(A);
  const op = { op_id: randomUUID(), id: randomUUID(), kind: 'insert', base_rev: null, fields: goodOverride(over) };
  try {
    return (await overridePush(op)).status === 'applied';
  } catch {
    return false;
  }
}

/** The same record as an update of a live override (the CHECKs see the merged row). */
async function overrideUpdateAccepts(over: Row): Promise<boolean> {
  await t.asUser(A);
  const id = randomUUID();
  const first = await overridePush({ op_id: randomUUID(), id, kind: 'insert', base_rev: null, fields: goodOverride({}) });
  expect(first.status).toBe('applied');
  const upd = { op_id: randomUUID(), id, kind: 'update', base_rev: first.rev, fields: goodOverride(over) };
  try {
    return (await overridePush(upd)).status === 'applied';
  } catch {
    return false;
  }
}

describe('event override field rules agree: validateOverrideFields and push_change (stage 3)', () => {
  it.each(OVERRIDE_CASES.map((c) => [`${c[0]} → ${c[2] ? 'ok' : 'refused'}`, c] as const))('%s', async (_n, [, over, ok]) => {
    expect(overrideClientAccepts(over), 'validateOverrideFields').toBe(ok);
    expect(overrideBackupAccepts(over), 'validateBackup').toBe(ok);
    expect(await overridePushAccepts(over), 'push_change insert').toBe(ok);
    expect(await overrideUpdateAccepts(over), 'push_change update').toBe(ok);
  });

  it.each(OVERRIDE_CLIENT_ONLY_REFUSALS)('expected exception: %s is refused by the client, accepted by the server', async (_n, over) => {
    expect(overrideClientAccepts(over), 'validateOverrideFields').toBe(false);
    expect(overrideBackupAccepts(over), 'validateBackup').toBe(false);
    expect(await overridePushAccepts(over), 'push_change insert').toBe(true);
    expect(await overrideUpdateAccepts(over), 'push_change update').toBe(true);
  });
});

// Notes (stage 4): whole records against a valid note, one rule broken (or kept) per case. Four columns: the Repo's
// validator (validateNoteFields), the backup validator, push_change (insert and update) and the table's own CHECKs
// (a raw insert, for any other write path). All four must agree on every case; the only allowed difference is a value
// the cloud cannot tell apart from a good one (see NOTE_CLIENT_ONLY_REFUSALS).
const N1 = '00000000-0000-4000-8000-0000000000b1';
const ORIGIN: Row = { source_table: 'notes', source_id: N1, source_label: 'a', overwritten_at: '2026-11-29T00:00:00Z' };
const goodNote = (over: Row = {}): Row => ({
  kind: 'note', title: '', body: '', checklist: [], color: null, pinned: false, labels: [], archived: false, origin: null,
  encrypted: false, crypto: null, ...over,
});
type NoteCase = [name: string, over: Row, ok: boolean];
const NOTE_CASES: NoteCase[] = [
  ['the defaults', {}, true],
  ['memo with empty title', { kind: 'memo', title: '' }, true],
  ['a note with title and body', { title: '买菜', body: '牛奶\n鸡蛋' }, true],
  ['colour red', { color: 'red' }, true],
  ['colour orange', { color: 'orange' }, true],
  ['colour yellow', { color: 'yellow' }, true],
  ['colour green', { color: 'green' }, true],
  ['colour blue', { color: 'blue' }, true],
  ['colour purple', { color: 'purple' }, true],
  ['pinned and archived', { pinned: true, archived: true }, true],
  ['padded labels', { labels: [' 工作 ', '生活'] }, true],
  ['20 labels', { labels: Array.from({ length: 20 }, (_, i) => `l${i}`) }, true],
  ['a 50-character label', { labels: ['字'.repeat(50)] }, true],
  ['a 50-code-point label of emoji', { labels: [String.fromCodePoint(0x1f600).repeat(50)] }, true],
  ['labels that differ only in case', { labels: ['a', 'A'] }, true],
  ['a checklist', { checklist: [{ id: 'a', text: '', done: true }, { id: 'b', text: 'x', done: false }] }, true],
  ['an origin', { origin: ORIGIN }, true],
  ['an origin with fractional seconds and an offset', { origin: { ...ORIGIN, overwritten_at: '2026-11-29T08:00:00.123+08:00' } }, true],
  ['a body of spaces', { body: '   ' }, true],
  ['unknown kind', { kind: 'todo' }, false],
  ['a null kind', { kind: null }, false],
  ['colour outside the six', { color: 'pink' }, false],
  ['an empty colour', { color: '' }, false],
  ['an uppercase colour', { color: 'Red' }, false],
  ['a null title', { title: null }, false],
  ['a null body', { body: null }, false],
  ['body with U+0000', { body: 'a\u0000b' }, false],
  ['title with U+0000', { title: 'a\u0000b' }, false],
  ['a lone surrogate in the body', { body: `a${LONE_HI}b` }, false],
  ['labels that are not an array', { labels: 'a' }, false],
  ['labels that are null', { labels: null }, false],
  ['labels that are an object', { labels: { a: 1 } }, false],
  ['labels with a blank one', { labels: ['工作', '  '] }, false],
  ['labels with an empty one', { labels: [''] }, false],
  ['labels with a full-width blank one', { labels: ['　'] }, false],
  ['labels with a tab and newline one', { labels: ['\t\n'] }, false],
  ['labels with a BOM one', { labels: ['﻿'] }, false],
  ['a non-string label', { labels: [1] }, false],
  ['a null label', { labels: [null] }, false],
  ['labels with a duplicate', { labels: ['工作', '工作'] }, false],
  ['a 51-character label', { labels: ['字'.repeat(51)] }, false],
  ['a 51-code-point label of emoji', { labels: [String.fromCodePoint(0x1f600).repeat(51)] }, false],
  ['21 labels', { labels: Array.from({ length: 21 }, (_, i) => `l${i}`) }, false],
  ['a NUL in a label', { labels: [`a${NUL}`] }, false],
  ['checklist item without done', { checklist: [{ id: 'a', text: 'x' }] }, false],
  ['checklist item with an empty id', { checklist: [{ id: '', text: 'x', done: false }] }, false],
  ['checklist item with an extra key', { checklist: [{ id: 'a', text: 'x', done: false, y: 1 }] }, false],
  ['checklist item that is not an object', { checklist: ['x'] }, false],
  ['a checklist that is not an array', { checklist: {} }, false],
  ['a null checklist', { checklist: null }, false],
  ['a NUL in a checklist text', { checklist: [{ id: 'a', text: `a${NUL}`, done: false }] }, false],
  ['origin with an extra key', { origin: { ...ORIGIN, x: 1 } }, false],
  ['origin without a key', { origin: { source_table: 'notes', source_id: N1, source_label: 'a' } }, false],
  ['origin that is a string', { origin: 'x' }, false],
  ['origin that is an array', { origin: [] }, false],
  ['origin with an empty source_table', { origin: { ...ORIGIN, source_table: '' } }, false],
  ['origin with a source_id that is not a uuid', { origin: { ...ORIGIN, source_id: 'nope' } }, false],
  ['origin with an uppercase source_id', { origin: { ...ORIGIN, source_id: N1.toUpperCase() } }, false],
  ['origin with a numeric source_label', { origin: { ...ORIGIN, source_label: 5 } }, false],
  ['origin with a date only for overwritten_at', { origin: { ...ORIGIN, overwritten_at: '2026-11-29' } }, false],
  ['origin with no zone in overwritten_at', { origin: { ...ORIGIN, overwritten_at: '2026-11-29T00:00:00' } }, false],
  ['pinned null', { pinned: null }, false],
  ['archived null', { archived: null }, false],
  ['encrypted true', { encrypted: true }, false],
  ['encrypted null', { encrypted: null }, false],
  ['crypto set', { crypto: {} }, false],
  ['crypto as a string', { crypto: 'x' }, false],
];
// Wrong JSON types for a scalar column: push_change and the client refuse them. The table CHECKs are not asked: the
// column types do that job there (and jsonb_populate_record may coerce 5 to '5' before any CHECK runs).
const NOTE_TYPE_CASES: NoteCase[] = [
  ['a numeric kind', { kind: 1 }, false],
  ['a numeric colour', { color: 5 }, false],
  ['a numeric body', { body: 5 }, false],
  ['pinned as a number', { pinned: 1 }, false],
  ['archived as a string', { archived: 'yes' }, false],
  ['encrypted as a string', { encrypted: 'false' }, false],
];
// Values the cloud's CHECKs accept but the client refuses: a CHECK cannot consult a calendar, so a timestamp that has
// the right shape but is not a real day, or lies outside the years 2000-9999, only fails on the client.
const NOTE_CLIENT_ONLY_REFUSALS: [name: string, over: Row][] = [
  ['origin with an impossible day in overwritten_at', { origin: { ...ORIGIN, overwritten_at: '2026-02-30T00:00:00Z' } }],
  ['origin with overwritten_at before the year 2000', { origin: { ...ORIGIN, overwritten_at: '1999-12-31T23:59:59Z' } }],
];

const backupNoteRow = (over: Row): Row => ({
  id: randomUUID(), created_at: '2026-11-05T10:00:00.000Z', updated_at: '2026-11-05T10:00:00.000Z', deleted_at: null, ...goodNote(over),
});
const noteBackupAccepts = (over: Row): boolean =>
  validateBackup({ format: 'productivity-app-export', version: 1, exported_at: '2026-11-05T12:00:00.000Z', tables: { notes: [backupNoteRow(over)] } }).ok;
function noteClientAccepts(over: Row): boolean {
  try {
    validateNoteFields(goodNote(over) as never);
    return true;
  } catch {
    return false;
  }
}
async function notePush(op: Row): Promise<Row> {
  return (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['notes', JSON.stringify(op)])).rows[0].r;
}
/** Inserts the whole note through push_change. A request the database cannot even parse counts as refused. */
async function notePushAccepts(over: Row): Promise<boolean> {
  await t.asUser(A);
  try {
    return (await notePush({ op_id: randomUUID(), id: randomUUID(), kind: 'insert', base_rev: null, fields: goodNote(over) })).status === 'applied';
  } catch {
    return false;
  }
}
/** The same record as an update of a live note (the CHECKs see the merged row). */
async function noteUpdateAccepts(over: Row): Promise<boolean> {
  await t.asUser(A);
  const id = randomUUID();
  const first = await notePush({ op_id: randomUUID(), id, kind: 'insert', base_rev: null, fields: goodNote() });
  expect(first.status).toBe('applied');
  try {
    return (await notePush({ op_id: randomUUID(), id, kind: 'update', base_rev: first.rev, fields: goodNote(over) })).status === 'applied';
  } catch {
    return false;
  }
}
/** A raw insert as the table owner: only the table's own CHECKs stand in the way. */
async function noteRawAccepts(over: Row): Promise<boolean> {
  await t.asRole('postgres');
  const cols = ['kind', 'title', 'body', 'checklist', 'color', 'pinned', 'labels', 'archived', 'origin', 'encrypted', 'crypto'];
  try {
    await t.pg.query(
      `insert into notes (id, user_id, ${cols.join(', ')}) select $1, $2, ${cols.map((c) => `r.${c}`).join(', ')}
         from jsonb_populate_record(null::notes, $3::jsonb) r`,
      [randomUUID(), A, JSON.stringify(goodNote(over))]);
    return true;
  } catch {
    return false;
  }
}

describe('note field rules agree: validateNoteFields, backup validator, push_change and the table CHECKs (stage 4)', () => {
  it.each(NOTE_CASES.map((c) => [`${c[0]} → ${c[2] ? 'ok' : 'refused'}`, c] as const))('%s', async (_n, [, over, ok]) => {
    expect(noteClientAccepts(over), 'validateNoteFields').toBe(ok);
    expect(noteBackupAccepts(over), 'validateBackup').toBe(ok);
    expect(await notePushAccepts(over), 'push_change insert').toBe(ok);
    expect(await noteUpdateAccepts(over), 'push_change update').toBe(ok);
    expect(await noteRawAccepts(over), 'table CHECKs').toBe(ok);
  });

  it.each(NOTE_TYPE_CASES.map((c) => [c[0], c] as const))('a wrong type: %s is refused by the client, the backup and push_change', async (_n, [, over]) => {
    expect(noteClientAccepts(over), 'validateNoteFields').toBe(false);
    expect(noteBackupAccepts(over), 'validateBackup').toBe(false);
    expect(await notePushAccepts(over), 'push_change insert').toBe(false);
    expect(await noteUpdateAccepts(over), 'push_change update').toBe(false);
  });

  it.each(NOTE_CLIENT_ONLY_REFUSALS)('expected exception: %s is refused by the client, accepted by the server', async (_n, over) => {
    expect(noteClientAccepts(over), 'validateNoteFields').toBe(false);
    expect(noteBackupAccepts(over), 'validateBackup').toBe(false);
    expect(await notePushAccepts(over), 'push_change insert').toBe(true);
    expect(await noteUpdateAccepts(over), 'push_change update').toBe(true);
    expect(await noteRawAccepts(over), 'table CHECKs').toBe(true);
  });

  it('a tombstone with default content passes every note CHECK; a live row with a bad value does not', async () => {
    await t.asRole('postgres');
    await expect(t.pg.query(`insert into notes (id, user_id, purged_at) values ($1, $2, now())`, [randomUUID(), A])).resolves.toBeDefined();
    await expect(t.pg.query(`insert into notes (id, user_id, kind) values ($1, $2, 'bad')`, [randomUUID(), A])).rejects.toThrow(/check constraint/);
    await expect(t.pg.query(`insert into notes (id, user_id, encrypted) values ($1, $2, true)`, [randomUUID(), A])).rejects.toThrow(/check constraint/);
  });
});

// Journal (stage 5): the same four columns as for notes. JOURNAL_CASES are partial records laid over a good entry.
const goodJournal = (over: Row = {}): Row => ({ date: '2026-11-30', body: '', encrypted: false, crypto: null, ...over });
const JOURNAL_CASES: [name: string, over: Row, ok: boolean][] = [
  ['a normal entry', { date: '2026-11-30', body: '# 今天' }, true],
  ['an empty body', { date: '2026-11-30', body: '' }, true],
  ['a leap day', { date: '2028-02-29' }, true],
  ['the first day', { date: '0001-01-01' }, true],
  ['the last day of 9999', { date: '9999-12-31' }, true],
  ['30 February', { date: '2026-02-30' }, false],
  ['29 February in a common year', { date: '2027-02-29' }, false],
  ['month 13', { date: '2026-13-01' }, false],
  ['year 0', { date: '0000-01-01' }, false],
  ['a date with time', { date: '2026-11-30T08:00' }, false],
  ['a date with a trailing newline', { date: '2026-11-30\n' }, false],
  ['a date without zero padding', { date: '2026-1-5' }, false],
  ['an empty date', { date: '' }, false],
  ['a null date', { date: null }, false],
  ['a null body', { body: null }, false],
  ['encrypted true', { date: '2026-11-30', encrypted: true }, false],
  ['encrypted null', { encrypted: null }, false],
  ['crypto set', { date: '2026-11-30', crypto: {} }, false],
  ['body with U+0000', { date: '2026-11-30', body: 'a\u0000b' }, false],
];
// Wrong JSON types: push_change and the client refuse them (the table CHECKs are not asked: a column type does that job).
const JOURNAL_TYPE_CASES: [name: string, over: Row][] = [
  ['a numeric date', { date: 20261130 }],
  ['a numeric body', { body: 5 }],
  ['encrypted as a string', { encrypted: 'false' }],
];
const backupJournalRow = (over: Row): Row => ({
  id: randomUUID(), created_at: '2026-11-05T10:00:00.000Z', updated_at: '2026-11-05T10:00:00.000Z', deleted_at: null, ...goodJournal(over),
});
const journalBackupAccepts = (over: Row): boolean =>
  validateBackup({ format: 'productivity-app-export', version: 1, exported_at: '2026-11-05T12:00:00.000Z', tables: { journal: [backupJournalRow(over)] } }).ok;
function journalClientAccepts(over: Row): boolean {
  try {
    validateJournalFields(goodJournal(over) as never);
    return true;
  } catch {
    return false;
  }
}
/** The cases share one database and one date: start each probe from an empty journal (one live entry per date). */
async function clearJournal(): Promise<void> {
  await t.asRole('postgres');
  await t.pg.query('delete from journal');
}
async function journalPush(op: Row): Promise<Row> {
  return (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['journal', JSON.stringify(op)])).rows[0].r;
}
async function journalPushAccepts(over: Row): Promise<boolean> {
  await clearJournal();
  await t.asUser(A);
  try {
    return (await journalPush({ op_id: randomUUID(), id: randomUUID(), kind: 'insert', base_rev: null, fields: goodJournal(over) })).status === 'applied';
  } catch {
    return false;
  }
}
/** An update of a live entry that sits on another date (so no two live entries meet on one date). */
async function journalUpdateAccepts(over: Row): Promise<boolean> {
  await clearJournal();
  await t.asUser(A);
  const id = randomUUID();
  const first = await journalPush({ op_id: randomUUID(), id, kind: 'insert', base_rev: null, fields: goodJournal({ date: '2020-01-01' }) });
  expect(first.status).toBe('applied');
  try {
    return (await journalPush({ op_id: randomUUID(), id, kind: 'update', base_rev: first.rev, fields: goodJournal(over) })).status === 'applied';
  } catch {
    return false;
  }
}
async function journalRawAccepts(over: Row): Promise<boolean> {
  await clearJournal();
  const cols = ['date', 'body', 'encrypted', 'crypto'];
  try {
    await t.pg.query(
      `insert into journal (id, user_id, ${cols.join(', ')}) select $1, $2, ${cols.map((c) => `r.${c}`).join(', ')}
         from jsonb_populate_record(null::journal, $3::jsonb) r`,
      [randomUUID(), A, JSON.stringify(goodJournal(over))]);
    return true;
  } catch {
    return false;
  }
}

describe('journal field rules agree: validateJournalFields, backup validator, push_change and the table CHECKs (stage 5)', () => {
  it.each(JOURNAL_CASES.map((c) => [`${c[0]} → ${c[2] ? 'ok' : 'refused'}`, c] as const))('%s', async (_n, [, over, ok]) => {
    expect(journalClientAccepts(over), 'validateJournalFields').toBe(ok);
    expect(journalBackupAccepts(over), 'validateBackup').toBe(ok);
    expect(await journalPushAccepts(over), 'push_change insert').toBe(ok);
    expect(await journalUpdateAccepts(over), 'push_change update').toBe(ok);
    expect(await journalRawAccepts(over), 'table CHECKs').toBe(ok);
  });

  it.each(JOURNAL_TYPE_CASES)('a wrong type: %s is refused by the client, the backup and push_change', async (_n, over) => {
    expect(journalClientAccepts(over), 'validateJournalFields').toBe(false);
    expect(journalBackupAccepts(over), 'validateBackup').toBe(false);
    expect(await journalPushAccepts(over), 'push_change insert').toBe(false);
    expect(await journalUpdateAccepts(over), 'push_change update').toBe(false);
  });

  it('a tombstone with default content passes every journal CHECK; a live row with a bad value does not', async () => {
    await t.asRole('postgres');
    await expect(t.pg.query(`insert into journal (id, user_id, purged_at) values ($1, $2, now())`, [randomUUID(), A])).resolves.toBeDefined();
    await expect(t.pg.query(`insert into journal (id, user_id) values ($1, $2)`, [randomUUID(), A])).rejects.toThrow(/check constraint/);
    await expect(t.pg.query(`insert into journal (id, user_id, date, encrypted) values ($1, $2, '2026-11-30', true)`, [randomUUID(), A])).rejects.toThrow(/check constraint/);
  });
});

// Record tables and rows (stage 7): the shared cases of tests/helpers/record-cases.ts, whole records. Each goes through
// the client validator, the backup validator, push_change (insert of a new id, and update of a live record) and a raw
// insert (the table CHECKs). RECORD_ROW_CLIENT_ONLY_CASES (NaN, Infinity) are not sent: JSON cannot carry them.
type RecordTableName = 'record_tables' | 'record_rows';
const RECORD_COLS: Record<RecordTableName, string[]> = {
  record_tables: ['name', 'columns', 'chart'],
  record_rows: ['table_id', 'cells', 'cell_colors', 'row_color'],
};
const recordGood = (table: RecordTableName): Row => (table === 'record_tables' ? goodRecordTable() : goodRecordRow());
function recordClientAccepts(table: RecordTableName, fields: Row): boolean {
  try {
    if (table === 'record_tables') validateRecordTableFields(fields as never);
    else validateRecordRowFields(fields as never);
    return true;
  } catch {
    return false;
  }
}
const recordBackupAccepts = (table: RecordTableName, fields: Row): boolean =>
  validateBackup({ format: 'productivity-app-export', version: 1, exported_at: '2026-11-05T12:00:00.000Z', tables: {
    [table]: [{ id: randomUUID(), created_at: '2026-11-05T10:00:00.000Z', updated_at: '2026-11-05T10:00:00.000Z', deleted_at: null, ...fields }],
  } }).ok;
async function recordPush(table: RecordTableName, op: Row): Promise<Row> {
  return (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', [table, JSON.stringify(op)])).rows[0].r;
}
async function recordPushAccepts(table: RecordTableName, fields: Row): Promise<boolean> {
  await t.asUser(A);
  try {
    return (await recordPush(table, { op_id: randomUUID(), id: randomUUID(), kind: 'insert', base_rev: null, fields })).status === 'applied';
  } catch {
    return false;
  }
}
/**
 * The record as an update of a live good record. For a row, cells and cell_colors merge by key (decision 2), so what
 * the update must give is the client's merge of the same edit onto the same record: a null cell clears that key and
 * the edit is fine. Returns whether it applied and the content stored after it.
 */
async function recordUpdate(table: RecordTableName, fields: Row): Promise<{ applied: boolean; stored: Row | null }> {
  await t.asUser(A);
  const id = randomUUID();
  const first = await recordPush(table, { op_id: randomUUID(), id, kind: 'insert', base_rev: null, fields: recordGood(table) });
  expect(first.status).toBe('applied');
  try {
    const r = await recordPush(table, { op_id: randomUUID(), id, kind: 'update', base_rev: first.rev, fields });
    return { applied: r.status === 'applied', stored: r.record ? Object.fromEntries(RECORD_COLS[table].map((c) => [c, (r.record as Row)[c]])) : null };
  } catch {
    return { applied: false, stored: null };
  }
}
/** The client's whole record after this edit (Repo.update's merge), and whether the client accepts it. */
function recordClientUpdate(table: RecordTableName, fields: Row): { ok: boolean; merged: Row } {
  const base = recordGood(table);
  const merged = { ...base };
  for (const [k, v] of Object.entries(fields)) merged[k] = editedValue(table, k, base[k], v);
  return { ok: recordClientAccepts(table, merged), merged };
}
async function recordRawAccepts(table: RecordTableName, fields: Row): Promise<boolean> {
  await t.asRole('postgres');
  const cols = RECORD_COLS[table];
  try {
    await t.pg.query(
      `insert into ${table} (id, user_id, ${cols.join(', ')}) select $1, $2, ${cols.map((c) => `r.${c}`).join(', ')}
         from jsonb_populate_record(null::${table}, $3::jsonb) r`,
      [randomUUID(), A, JSON.stringify(fields)]);
    return true;
  } catch {
    return false;
  }
}

describe.each([
  ['record_tables', RECORD_TABLE_CASES],
  ['record_rows', RECORD_ROW_CASES],
] as const)('%s field rules agree: the client validator, backup validator, push_change and the table CHECKs (stage 7)', (table, cases) => {
  it.each(cases.map((c) => [`${c[0]} → ${c[2] ? 'ok' : 'refused'}`, c] as const))('%s', async (_n, [, fields, ok]) => {
    expect(recordClientAccepts(table, fields), 'client validator').toBe(ok);
    expect(recordBackupAccepts(table, fields), 'validateBackup').toBe(ok);
    expect(await recordPushAccepts(table, fields), 'push_change insert').toBe(ok);
    expect(await recordRawAccepts(table, fields), 'table CHECKs').toBe(ok);
    const client = recordClientUpdate(table, fields);
    const update = await recordUpdate(table, fields);
    expect(update.applied, 'push_change update').toBe(client.ok);
    if (client.ok) expect(update.stored, 'stored after the update').toEqual(client.merged);
  });
});

describe('record field rules: odd shapes', () => {
  it('a null cell is refused on a new row but clears the key in an update (decision 2)', () => {
    expect(RECORD_ROW_CASES.find((c) => c[0].startsWith('a null cell ('))?.[2]).toBe(false);
    expect(recordClientUpdate('record_rows', goodRecordRow({ cells: { a: null } })).ok).toBe(true);
  });
  it('a tombstone with default content passes every record CHECK; a live record with a bad value does not', async () => {
    await t.asRole('postgres');
    await expect(t.pg.query(`insert into record_tables (id, user_id, purged_at) values ($1, $2, now())`, [randomUUID(), A])).resolves.toBeDefined();
    await expect(t.pg.query(`insert into record_tables (id, user_id) values ($1, $2)`, [randomUUID(), A])).rejects.toThrow(/check constraint/);
    await expect(t.pg.query(`insert into record_tables (id, user_id, name, columns) values ($1, $2, 't', '{}')`, [randomUUID(), A])).rejects.toThrow(/check constraint/);
    await expect(t.pg.query(`insert into record_rows (id, user_id, purged_at) values ($1, $2, now())`, [randomUUID(), A])).resolves.toBeDefined();
    await expect(t.pg.query(`insert into record_rows (id, user_id, row_color) values ($1, $2, 'pink')`, [randomUUID(), A])).rejects.toThrow(/check constraint/);
  });
  it('a cell number beyond the double range (JavaScript reads it as Infinity) is refused; the largest double is not', async () => {
    // JSON.stringify cannot write 1e400, so the JSON text is built by hand.
    const rowJson = (n: string) => `{"table_id":"${goodRecordRow().table_id}","cells":{"a":${n}},"cell_colors":{},"row_color":null}`;
    const pushRaw = async (n: string) => {
      await t.asUser(A);
      const opJson = `{"op_id":"${randomUUID()}","id":"${randomUUID()}","kind":"insert","base_rev":null,"fields":${rowJson(n)}}`;
      return (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['record_rows', opJson])).rows[0].r.status;
    };
    const rawInsert = async (n: string) => {
      await t.asRole('postgres');
      return t.pg.query(`insert into record_rows (id, user_id, table_id, cells) select $1, $2, r.table_id, r.cells
         from jsonb_populate_record(null::record_rows, $3::jsonb) r`, [randomUUID(), A, rowJson(n)]);
    };
    expect(JSON.parse('1e400')).toBe(Number.POSITIVE_INFINITY);
    for (const n of ['1e400', '-1e400', '1.7976931348623159e308']) {
      expect(await pushRaw(n), n).toBe('invalid');
      await expect(rawInsert(n), n).rejects.toThrow(/check constraint/);
    }
    for (const n of ['1.7976931348623157e308', '-1.7976931348623157e308', '5e-324']) {
      expect(await pushRaw(n), n).toBe('applied');
      await expect(rawInsert(n), n).resolves.toBeDefined();
    }
  });

  it('a wrong JSON type is refused by push_change: a numeric name or table_id, a list row_color, cells as text', async () => {
    expect(await recordPushAccepts('record_tables', goodRecordTable({ name: 5 }))).toBe(false);
    expect(await recordPushAccepts('record_rows', goodRecordRow({ row_color: ['red'] }))).toBe(false);
    expect(await recordPushAccepts('record_rows', goodRecordRow({ cells: '{}' }))).toBe(false);
    expect(await recordPushAccepts('record_rows', goodRecordRow({ table_id: 7 }))).toBe(false);
  });
});

describe('push_change ignores what it does not write (F4, Task 5 minor)', () => {
  it('garbage in server-managed and unknown keys does not make an op invalid', async () => {
    const id = randomUUID();
    await t.asUser(A);
    const op = {
      op_id: randomUUID(), id, kind: 'insert', base_rev: null,
      fields: { title: 'kept', rev: 'abc', user_id: 'not-a-uuid', purged_at: 'nope', updated_at: 'zzz', deleted_at: 7, id: 5, bogus: { x: 1 } },
    };
    const r = (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['todos', JSON.stringify(op)])).rows[0].r;
    expect(r).toMatchObject({ status: 'applied' });
    expect(r.record).toMatchObject({ id, title: 'kept', user_id: A, purged_at: null, deleted_at: null });
    const upd = { op_id: randomUUID(), id, kind: 'update', base_rev: r.rev, fields: { done: true, created_at: 'garbage', rev: [] } };
    const u = (await t.pg.query<{ r: Row }>('select push_change($1, $2::jsonb) as r', ['todos', JSON.stringify(upd)])).rows[0].r;
    expect(u).toMatchObject({ status: 'applied', record: { done: true } });
  });
});

describe('table CHECKs back the rules up for any other write path (F4)', () => {
  const insertRaw = async (over: string) => {
    await t.asRole('postgres');
    return t.pg.query(`insert into todos (id, user_id, title${over ? ', ' + over.split('=')[0] : ''}) values ($1, $2, 'good'${over ? ', ' + over.split('=').slice(1).join('=') : ''})`, [randomUUID(), A]);
  };
  it.each([
    ["steps='\"x\"'::jsonb"],
    ["steps='{}'::jsonb"],
    ["due_date='10000-01-01'"],
    ["created_at='infinity'"],
    ["created_at='1999-12-31T23:59:59Z'"],
    ["created_at='10000-01-01T00:00:00Z'"],
  ])('%s is refused', async (over) => {
    await expect(insertRaw(over)).rejects.toThrow(/check constraint/);
  });
  it('a blank title is refused on a live row, allowed on a tombstone', async () => {
    await t.asRole('postgres');
    await expect(t.pg.query(`insert into todos (id, user_id, title) values ($1, $2, ' ')`, [randomUUID(), A])).rejects.toThrow(/check constraint/);
    await expect(t.pg.query(`insert into todos (id, user_id, title) values ($1, $2, E'\\u3000')`, [randomUUID(), A])).rejects.toThrow(/check constraint/);
    await expect(t.pg.query(`insert into todos (id, user_id, title, purged_at) values ($1, $2, ' ', now())`, [randomUUID(), A])).resolves.toBeDefined();
  });
  it('good values pass', async () => {
    await expect(insertRaw("due_date='9999-12-31'")).resolves.toBeDefined();
    await expect(insertRaw("created_at='2000-01-01T00:00:00Z'")).resolves.toBeDefined();
  });
});

describe('push_fields_problem is internal (F4)', () => {
  it('neither anon nor authenticated may execute it', async () => {
    await t.asRole('postgres');
    for (const role of ['anon', 'authenticated']) {
      const r = await t.pg.query<{ ok: boolean }>(
        `select has_function_privilege($1, 'public.push_fields_problem(text, jsonb, text[])', 'execute') as ok`, [role]);
      expect(r.rows[0].ok, role).toBe(false);
    }
  });
});
