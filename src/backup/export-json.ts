import type { LocalDb } from '../data/local-db';
import {
  BACKUP_FORMAT,
  BACKUP_TABLE_KEYS,
  BACKUP_VERSION,
  TABLES,
  type BackupFile,
  type BackupTableKey,
  type TableName,
} from '../domain/types';

const STRIPPED = ['user_id', 'rev', 'purged_at'] as const;

/** Full backup of the local database: trashed records included, tombstones left out. */
export async function buildBackup(db: LocalDb, now: () => Date = () => new Date()): Promise<BackupFile> {
  const tables = {} as Record<BackupTableKey, Record<string, unknown>[]>;
  for (const key of BACKUP_TABLE_KEYS) tables[key] = [];

  for (const table of TABLES as readonly TableName[]) {
    const rows = (await db.raw.getAll(table)) as Record<string, unknown>[];
    tables[table] = rows
      .filter((row) => row.purged_at == null)
      .map((row) => {
        const copy = { ...row };
        for (const field of STRIPPED) delete copy[field];
        return copy;
      });
  }

  // An override whose event is not in the file could never be imported (the server accepts the orphan, the file check
  // refuses it), so it is left out. The file's events are the live and trashed ones; tombstones are not exported.
  const eventIds = new Set(tables.events.map((r) => r.id));
  tables.event_overrides = tables.event_overrides.filter((r) => eventIds.has(r.event_id));

  return { format: BACKUP_FORMAT, version: BACKUP_VERSION, exported_at: now().toISOString(), tables };
}
