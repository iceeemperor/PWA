import { strToU8, zipSync } from 'fflate';
import type { CellValue, RecordColumn, RecordRowRecord, RecordTableRecord } from '../domain/types';
import { formatNumber, isDateString, sortRows, visibleColumns } from '../records/cells';

export interface NoteLike {
  id: string;
  kind: 'memo' | 'note';
  title: string;
  body: string;
  created_at: string;
  labels: string[];
  pinned: boolean;
  color: string | null;
  deleted_at: string | null;
}

export interface JournalLike {
  date: string;
  body: string;
  deleted_at: string | null;
}

const PLAIN_YAML = /^[A-Za-z_][A-Za-z0-9_ ./@+-]*$/;
const YAML_RESERVED = /^(null|true|false|yes|no|on|off|y|n)$/i;

function yamlScalar(value: string): string {
  const plain = PLAIN_YAML.test(value) && !YAML_RESERVED.test(value) && !value.endsWith(' ');
  // Ids and dates start with a digit; allow them unquoted only when they cannot read as a number.
  const idLike = /^[0-9][A-Za-z0-9_./@+-]*-[A-Za-z0-9_./@+-]*$/.test(value) && !/^[0-9.+-]+$/.test(value) && !/^[0-9.]+e[-+]?[0-9]+$/i.test(value);
  return plain || idLike ? value : JSON.stringify(value);
}

function sanitiseName(text: string, max: number): string {
  const cut = Array.from(text).slice(0, max).join('');
  // eslint-disable-next-line no-control-regex
  return cut.replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, '-').replace(/^\s+|[\s.]+$/g, '');
}

function validDate(date: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === date;
}

function frontMatter(n: NoteLike): string {
  return [
    '---',
    `id: ${yamlScalar(n.id)}`,
    `title: ${yamlScalar(n.title)}`,
    `created_at: ${yamlScalar(n.created_at)}`,
    `labels: [${n.labels.map(yamlScalar).join(', ')}]`,
    `pinned: ${n.pinned ? 'true' : 'false'}`,
    `color: ${n.color === null ? 'null' : yamlScalar(n.color)}`,
    '---',
  ].join('\n');
}

/**
 * One CSV field (stage 7 spec 9): a code as "代号 含义", a status by its name, a check as 是/否, a number without its unit,
 * a date as YYYY-MM-DD. A value that does not fit the column (changed on another device), an unknown status or code,
 * is written as stored.
 */
function csvValue(col: RecordColumn, v: CellValue | undefined): string {
  if (v === undefined) return '';
  switch (col.type) {
    case 'text':
      if (typeof v === 'string') return v;
      break;
    case 'number':
      if (typeof v === 'number' && Number.isFinite(v)) return formatNumber(v);
      break;
    case 'date':
      if (isDateString(v)) return v;
      break;
    case 'check':
      if (typeof v === 'boolean') return v ? '是' : '否';
      break;
    case 'code': {
      const entry = typeof v === 'string' ? col.legend?.find((l) => l.code === v) : undefined;
      if (entry) return entry.label === '' ? entry.code : `${entry.code} ${entry.label}`;
      break;
    }
    case 'status': {
      const opt = typeof v === 'string' ? col.options?.find((o) => o.id === v) : undefined;
      if (opt) return opt.label;
      break;
    }
  }
  return String(v);
}

/** RFC 4180: a field with a comma, quote or line break is quoted, its quotes doubled. */
function csvField(text: string): string {
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** U+FEFF, the byte order mark (written by code point so no invisible character sits in the source). */
const BOM = String.fromCharCode(0xfeff);

/** A live table's CSV: UTF-8 with a BOM (so Excel reads the Chinese), the visible columns, rows in the table's order. */
function tableCsv(t: RecordTableRecord, rows: RecordRowRecord[]): Uint8Array {
  const cols = visibleColumns(t);
  const lines = [cols.map((c) => csvField(c.name)).join(',')];
  if (cols.length > 0) for (const r of sortRows(t, rows)) lines.push(cols.map((c) => csvField(csvValue(c, r.cells[c.id]))).join(','));
  return strToU8(`${BOM}${lines.join('\r\n')}\r\n`);
}

/** A table name as a file name: characters no file system takes become _. */
function csvFileStem(name: string): string {
  // eslint-disable-next-line no-control-regex
  const stem = name.replace(/[/\\:*?"<>|\u0000-\u001f\u007f]/g, '_').replace(/^\s+|[\s.]+$/g, '');
  return stem === '' ? '_' : stem;
}

export function buildMarkdownZip(
  data: { notes: NoteLike[]; journal: JournalLike[]; record_tables?: RecordTableRecord[]; record_rows?: RecordRowRecord[] },
  scope: 'all' | 'journal',
): Uint8Array {
  const files: Record<string, Uint8Array> = {};

  if (scope === 'all') {
    const memoLines: string[] = [];
    for (const n of data.notes) {
      if (n.deleted_at !== null) continue;
      if (n.kind === 'memo') {
        memoLines.push(`- ${n.body.replace(/\r\n|\n|\r/g, ' ')}`);
        continue;
      }
      const prefix = sanitiseName(n.id, 8);
      const title = sanitiseName(n.title, 40);
      const stem = title === '' ? prefix : `${prefix}-${title}`;
      let path = `notes/${stem}.md`;
      for (let i = 2; path in files; i += 1) path = `notes/${stem}-${i}.md`;
      files[path] = strToU8(`${frontMatter(n)}\n\n${n.body}`);
    }
    if (memoLines.length > 0) files['memos.md'] = strToU8(`${memoLines.join('\n')}\n`);

    // One CSV per live table; a trashed table's rows, and trashed rows, are left out.
    const rowsOf = new Map<string, RecordRowRecord[]>();
    for (const r of data.record_rows ?? []) {
      if (r.deleted_at !== null || r.purged_at !== null) continue;
      const list = rowsOf.get(r.table_id);
      if (list) list.push(r);
      else rowsOf.set(r.table_id, [r]);
    }
    const taken = new Set<string>();
    for (const t of data.record_tables ?? []) {
      if (t.deleted_at !== null || t.purged_at !== null) continue;
      const stem = csvFileStem(t.name);
      let path = `records/${stem}.csv`;
      // Compared without case: on Windows and macOS 'A.csv' and 'a.csv' are the same file.
      for (let i = 2; taken.has(path.toLowerCase()); i += 1) path = `records/${stem}-${i}.csv`;
      taken.add(path.toLowerCase());
      files[path] = tableCsv(t, rowsOf.get(t.id) ?? []);
    }
  }

  for (const e of data.journal) {
    if (e.deleted_at !== null || !validDate(e.date)) continue;
    let path = `journal/${e.date}.md`;
    for (let i = 2; path in files; i += 1) path = `journal/${e.date}-${i}.md`;
    files[path] = strToU8(e.body);
  }

  return zipSync(files);
}
