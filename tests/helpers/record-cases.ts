// Shared field-rule cases for the stage 7 record tables: whole content records and whether each is valid. The client
// (tests/data/validate-record-fields.test.ts) and the cloud (Task 2, tests/db/field-rules.test.ts) run the same lists,
// so the two sets of rules stay equal. Shape as the stage 5 JOURNAL_CASES: [name, fields, ok].

type Row = Record<string, unknown>;

/** A lowercase UUID made from a number, for column, option and table ids. */
export const uid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;

const col = (n: number, over: Row = {}): Row => ({ id: uid(n), name: `列${n}`, type: 'text', hidden: false, ...over });
const cols = (count: number, from: number, hidden: boolean): Row[] => Array.from({ length: count }, (_, i) => col(from + i, { hidden }));

/** One column of each of the six types, with their settings. */
export const SIX_COLUMNS: Row[] = [
  col(1, { name: '名称', type: 'text' }),
  col(2, { name: '金额', type: 'number', unit: '$', unit_position: 'before' }),
  col(3, { name: '日期', type: 'date' }),
  col(4, { name: '类型', type: 'code', legend: [{ code: '1', label: '娱乐' }, { code: '2', label: '食物' }] }),
  col(5, { name: '状态', type: 'status', options: [{ id: uid(51), label: '已付', color: 'green' }, { id: uid(52), label: '未付', color: 'red' }] }),
  col(6, { name: '报销', type: 'check' }),
];

const chart = (over: Row = {}): Row => ({ sum_column: null, group_column: null, date_column: null, period: 'month', ...over });

/** A valid table with `over` laid on top. */
export const goodRecordTable = (over: Row = {}): Row => ({ name: '开销', columns: SIX_COLUMNS, chart: chart(), ...over });
/** A valid table whose only column is `c` laid over a text column. */
const withColumn = (c: Row): Row => goodRecordTable({ columns: [col(1, c)] });

const legend = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({ code: String(i + 1), label: `含义${i + 1}` }));
const options = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({ id: uid(100 + i), label: `状态${i + 1}`, color: 'blue' }));

export const RECORD_TABLE_CASES: [name: string, fields: Row, ok: boolean][] = [
  ['the six column types', goodRecordTable(), true],
  ['no columns', goodRecordTable({ columns: [] }), true],
  ['a 100-character name', goodRecordTable({ name: '表'.repeat(100) }), true],
  ['a 100-emoji name (characters, not UTF-16 units)', goodRecordTable({ name: '😀'.repeat(100) }), true],
  ['a blank name', goodRecordTable({ name: '  ' }), false],
  ['an empty name', goodRecordTable({ name: '' }), false],
  ['a 101-character name', goodRecordTable({ name: '表'.repeat(101) }), false],
  ['a name with U+0000', goodRecordTable({ name: 'a\u0000b' }), false],
  ['30 visible columns', goodRecordTable({ columns: cols(30, 1, false) }), true],
  ['31 visible columns', goodRecordTable({ columns: cols(31, 1, false) }), false],
  ['30 visible and 30 hidden columns', goodRecordTable({ columns: [...cols(30, 1, false), ...cols(30, 101, true)] }), true],
  ['61 columns, 30 of them visible', goodRecordTable({ columns: [...cols(30, 1, false), ...cols(31, 101, true)] }), false],
  ['columns not a list', goodRecordTable({ columns: {} }), false],
  ['a repeated column id', goodRecordTable({ columns: [col(1), col(1, { name: 'b' })] }), false],
  ['an uppercase column id', withColumn({ id: 'ABCDEF00-0000-4000-8000-000000000001' }), false],
  ['a column id that is not a UUID', withColumn({ id: 'c1' }), false],
  ['a 50-character column name', withColumn({ name: '列'.repeat(50) }), true],
  ['a 51-character column name', withColumn({ name: '列'.repeat(51) }), false],
  ['an empty column name', withColumn({ name: '' }), true],
  ['an unknown column type', withColumn({ type: 'money' }), false],
  ['hidden not a boolean', withColumn({ hidden: 'no' }), false],
  ['a column with an unknown key', withColumn({ width: 3 }), false],
  ['a 10-character unit', withColumn({ type: 'number', unit: '单'.repeat(10) }), true],
  ['an 11-character unit', withColumn({ type: 'number', unit: '单'.repeat(11) }), false],
  ['unit_position after', withColumn({ type: 'number', unit: '次', unit_position: 'after' }), true],
  ['unit_position middle', withColumn({ type: 'number', unit_position: 'middle' }), false],
  ['a unit left on a column changed to text', withColumn({ type: 'text', unit: '$', unit_position: 'before' }), true],
  ['a 100-item legend', withColumn({ type: 'code', legend: legend(100) }), true],
  ['a 101-item legend', withColumn({ type: 'code', legend: legend(101) }), false],
  ['a repeated code', withColumn({ type: 'code', legend: [{ code: '1', label: 'a' }, { code: '1', label: 'b' }] }), false],
  ['the same code in two columns', goodRecordTable({ columns: [col(1, { type: 'code', legend: legend(2) }), col(2, { type: 'code', legend: legend(2) })] }), true],
  ['a blank code', withColumn({ type: 'code', legend: [{ code: ' ', label: 'a' }] }), false],
  ['an 11-character code', withColumn({ type: 'code', legend: [{ code: '1'.repeat(11), label: 'a' }] }), false],
  ['a 51-character code label', withColumn({ type: 'code', legend: [{ code: '1', label: '含'.repeat(51) }] }), false],
  ['a legend item with an extra key', withColumn({ type: 'code', legend: [{ code: '1', label: 'a', color: 'red' }] }), false],
  ['12 statuses', withColumn({ type: 'status', options: options(12) }), true],
  ['13 statuses', withColumn({ type: 'status', options: options(13) }), false],
  ['a repeated status id', withColumn({ type: 'status', options: [{ id: uid(9), label: 'a', color: 'red' }, { id: uid(9), label: 'b', color: 'blue' }] }), false],
  ['a status id that is not a UUID', withColumn({ type: 'status', options: [{ id: 's1', label: 'a', color: 'red' }] }), false],
  ['a 31-character status label', withColumn({ type: 'status', options: [{ id: uid(9), label: '状'.repeat(31), color: 'red' }] }), false],
  ['a status coloured pink', withColumn({ type: 'status', options: [{ id: uid(9), label: 'a', color: 'pink' }] }), false],
  ['every one of the eight colours', withColumn({ type: 'status', options: ['green', 'red', 'blue', 'yellow', 'orange', 'purple', 'gray', 'teal'].map((color, i) => ({ id: uid(200 + i), label: color, color })) }), true],
  ['chart period week', goodRecordTable({ chart: chart({ period: 'week' }) }), true],
  ['chart period day', goodRecordTable({ chart: chart({ period: 'day' }) }), false],
  ['chart columns chosen', goodRecordTable({ chart: chart({ sum_column: uid(2), group_column: uid(4), date_column: uid(3) }) }), true],
  ['chart sum_column pointing at a column that does not exist (decision 5: stale, not wrong)', goodRecordTable({ chart: chart({ sum_column: uid(999) }) }), true],
  ['chart sum_column that is not a UUID', goodRecordTable({ chart: chart({ sum_column: 'amount' }) }), false],
  ['chart missing a key', goodRecordTable({ chart: { sum_column: null, group_column: null, date_column: null } }), false],
  ['chart with an extra key', goodRecordTable({ chart: chart({ kind: 'pie' }) }), false],
  ['chart null', goodRecordTable({ chart: null }), false],
];

/** A valid row with `over` laid on top. */
export const goodRecordRow = (over: Row = {}): Row => ({
  table_id: uid(1000), cells: { [uid(1)]: '午饭', [uid(2)]: 32.5 }, cell_colors: {}, row_color: null, ...over,
});

export const RECORD_ROW_CASES: [name: string, fields: Row, ok: boolean][] = [
  ['a number, a text and a boolean', goodRecordRow({ cells: { a: 1, b: 'x', c: true } }), true],
  ['no cells', goodRecordRow({ cells: {} }), true],
  ['a negative and a fractional number', goodRecordRow({ cells: { a: -0.25 } }), true],
  ['the default table_id (all zeros)', goodRecordRow({ table_id: '00000000-0000-0000-0000-000000000000' }), true],
  ['a table_id that is not a UUID', goodRecordRow({ table_id: 't1' }), false],
  ['an uppercase table_id', goodRecordRow({ table_id: 'ABCDEF00-0000-4000-8000-000000000001' }), false],
  ['a 2000-character text', goodRecordRow({ cells: { a: '字'.repeat(2000) } }), true],
  ['a 2001-character text', goodRecordRow({ cells: { a: '字'.repeat(2001) } }), false],
  ['a text with U+0000', goodRecordRow({ cells: { a: 'a\u0000b' } }), false],
  ['an empty text', goodRecordRow({ cells: { a: '' } }), true],
  ['a 40-character key', goodRecordRow({ cells: { ['k'.repeat(40)]: 1 } }), true],
  ['a 41-character key', goodRecordRow({ cells: { ['k'.repeat(41)]: 1 } }), false],
  ['an empty key', goodRecordRow({ cells: { '': 1 } }), false],
  ['a null cell (a stored row never keeps one)', goodRecordRow({ cells: { a: null } }), false],
  ['a cell holding an object', goodRecordRow({ cells: { a: { v: 1 } } }), false],
  ['a cell holding a list', goodRecordRow({ cells: { a: [1] } }), false],
  ['cells as a list', goodRecordRow({ cells: [1, 2] }), false],
  ['cells null', goodRecordRow({ cells: null }), false],
  ['a cell colour', goodRecordRow({ cell_colors: { a: 'teal' } }), true],
  ['a cell coloured pink', goodRecordRow({ cell_colors: { a: 'pink' } }), false],
  ['a null cell colour', goodRecordRow({ cell_colors: { a: null } }), false],
  ['a cell colour under a 41-character key', goodRecordRow({ cell_colors: { ['k'.repeat(41)]: 'red' } }), false],
  ['cell_colors as a list', goodRecordRow({ cell_colors: ['red'] }), false],
  ['row_color null', goodRecordRow({ row_color: null }), true],
  ['row_color gray', goodRecordRow({ row_color: 'gray' }), true],
  ['row_color pink', goodRecordRow({ row_color: 'pink' }), false],
];

/**
 * Cases JSON cannot carry (JSON.stringify turns NaN and Infinity into null), so only the client runs them; the cloud
 * never sees such a number.
 */
export const RECORD_ROW_CLIENT_ONLY_CASES: [name: string, fields: Row, ok: boolean][] = [
  ['NaN', goodRecordRow({ cells: { a: Number.NaN } }), false],
  ['Infinity', goodRecordRow({ cells: { a: Number.POSITIVE_INFINITY } }), false],
  ['-Infinity', goodRecordRow({ cells: { a: Number.NEGATIVE_INFINITY } }), false],
];
