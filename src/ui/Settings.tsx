import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { Services } from '../app/services';
import { buildBackup } from '../backup/export-json';
import { buildMarkdownZip } from '../backup/export-markdown';
import { importBackup } from '../backup/import';
import { recordExport } from '../backup/reminder';
import { saveFile } from '../backup/save-file';
import type { ImportSummary, OpKind, QueuedOp, TableName } from '../domain/types';
import { CloudError, type CloudErrorKind } from '../sync/cloud';
import type { SyncReport } from '../sync/engine';
import { notifyExportRecorded } from './ExportReminder';
import { useWriteAttempt, WriteError } from './write-error';
import { TrashSection } from './TrashSection';
import { NoteOpenSettings } from './NoteOpenSettings';
import { WeatherSettings } from './WeatherSettings';

type Scope = 'all' | 'journal';
type Busy = null | 'json' | 'markdown' | 'import';
type ImportView = { kind: 'summary'; summary: ImportSummary } | { kind: 'invalid'; errors: string[] } | { kind: 'error'; message: string };

const TABLE_TEXT: Record<TableName, string> = { todos: '待办', notes: '笔记', journal: '日记', events: '日历事项', event_overrides: '重复事项的某一次', record_tables: '记录表', record_rows: '记录行' };
const KIND_TEXT: Record<OpKind, string> = { insert: '新增', update: '修改', delete: '删除', restore: '还原' };
const SKIP_TEXT: Record<string, string> = {
  exists: '已存在', purged: '已被永久清除', purged_parent: '所属的事项或记录表已被永久清除',
  occurrence_taken: '同一次已有较新的记录', date_taken: '这一天已有日记',
};
const CLOUD_ERROR_TEXT: Record<CloudErrorKind, string> = {
  network: '网络连接失败',
  auth: '登录已过期，请重新登录',
  unavailable: '云端暂时无法连接',
  rejected: '云端拒绝了这次导入',
};

/** The UTC date, as in the export file names. */
function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function importErrorText(e: unknown): string {
  if (e instanceof CloudError) return `导入失败：${CLOUD_ERROR_TEXT[e.kind]}`;
  return '导入失败：发生未知错误，请稍后再试';
}

/** The one result line under 立即同步, from the report. */
export function syncResultText(r: SyncReport): string {
  let text: string;
  switch (r.outcome) {
    case 'ok':
      text = r.pushed + r.pulled === 0 ? '已同步' : `已同步：上传 ${r.pushed} 项，下载 ${r.pulled} 项`;
      break;
    case 'offline':
      text = '离线，联网后会自动补传';
      break;
    case 'unavailable':
      text = '云端暂时无法连接，稍后再试';
      break;
    case 'auth_expired':
      text = '登录已过期，请重新登录';
      break;
  }
  return r.failed > 0 ? `${text}，有 ${r.failed} 项同步失败（见下方列表）` : text;
}

/** Runs a sync and ignores how it went: exporting and importing must not depend on the cloud being reachable. */
async function syncBestEffort(engine: Services['engine']): Promise<void> {
  try {
    await engine.sync();
  } catch {
    // Offline or failing: the local data is still what gets exported.
  }
}

/**
 * How long the export click waits for its sync. navigator.share needs the click's transient user activation, which
 * WebKit lets expire quickly; a slow or hanging sync must not use it up. Settings also syncs on mount, so the click
 * usually finds the data fresh already.
 */
export const PRE_EXPORT_SYNC_MS = 1500;

/** syncBestEffort, but gives up waiting after `ms`. The timer is cleared when the sync settles first. */
async function syncBounded(engine: Services['engine'], ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([syncBestEffort(engine), new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

export interface SettingsProps {
  services: Services;
  /** Only tests pass this, to stub the city search. */
  weatherFetchFn?: typeof fetch;
  /** Asks before discarding a failed change. Defaults to window.confirm; tests pass a stub. */
  confirmFn?: (msg: string) => boolean;
}

const defaultConfirm = (msg: string) => window.confirm(msg);
const DISCARD_CONFIRM = '放弃后这项改动不会上传，本机会恢复成云端的版本';

export function Settings({ services, weatherFetchFn, confirmFn = defaultConfirm }: SettingsProps) {
  const { db, repo, cloud, engine } = services;
  const [busy, setBusy] = useState<Busy>(null);
  const [scope, setScope] = useState<Scope>('all');
  const [restorePurged, setRestorePurged] = useState(false);
  const [exportMsg, setExportMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [importView, setImportView] = useState<ImportView | null>(null);
  const [failed, setFailed] = useState<QueuedOp[]>([]);
  const [failedLoaded, setFailedLoaded] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const syncGuard = useRef(false);
  const [discarding, setDiscarding] = useState(false);
  const discardGuard = useRef(false);
  const { error: discardError, attempt: attemptDiscard } = useWriteAttempt();
  // Same live-flag pattern as the failed-list loader: work that finishes after the page closed sets no state.
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  // Freshen the local data while the user reads the page, so the export click has little left to wait for.
  useEffect(() => {
    void syncBestEffort(engine);
  }, [engine]);

  useEffect(() => {
    let live = true;
    let seq = 0;
    const reload = async () => {
      const mine = ++seq;
      try {
        const ops = await repo.failedOps();
        if (!live || mine !== seq) return;
        setFailed(ops);
        setFailedLoaded(true);
      } catch {
        // Keep the last list.
      }
    };
    void reload();
    const offRepo = repo.onChange(() => void reload());
    const offEngine = engine.subscribe(() => void reload());
    return () => {
      live = false;
      offRepo();
      offEngine();
    };
  }, [repo, engine]);

  /** Puts every failed op back in the queue and syncs; ops the server refuses again come back to the list. */
  async function retryAll() {
    setRetrying(true);
    try {
      await repo.retryFailed();
      await syncBestEffort(engine);
    } catch {
      // The list stays as it is; the user can try again.
    } finally {
      if (live.current) {
        setRetrying(false);
        const ops = await repo.failedOps().catch(() => null);
        if (live.current && ops) setFailed(ops);
      }
    }
  }

  /**
   * Drops one failed change. The local copy goes with it when nothing else is queued for the record; the cursor is
   * reset so the full pull brings the cloud's version back (only rows newer than the local copy are applied).
   */
  async function discardOne(seq: number) {
    if (discardGuard.current) return;
    if (!confirmFn(DISCARD_CONFIRM)) return;
    discardGuard.current = true;
    setDiscarding(true);
    try {
      // Let any running sync finish first (the engine is single-flight), so it cannot raise the cursor after the reset.
      await syncBestEffort(engine);
      const ok = await attemptDiscard(() => repo.discardFailed(seq, { resetCursor: true }));
      if (ok) await syncBestEffort(engine);
    } finally {
      discardGuard.current = false;
      if (live.current) {
        setDiscarding(false);
        const ops = await repo.failedOps().catch(() => null);
        if (live.current && ops) setFailed(ops);
      }
    }
  }

  /** Manual sync. Lists and the banner refresh through engine.subscribe, so only the result line is set here. */
  async function syncNow() {
    if (syncGuard.current) return;
    syncGuard.current = true;
    setSyncing(true);
    setSyncMsg(null);
    let text: string;
    try {
      text = syncResultText(await engine.sync());
    } catch {
      text = '同步失败，请稍后再试';
    } finally {
      syncGuard.current = false;
    }
    if (live.current) {
      setSyncMsg(text);
      setSyncing(false);
    }
  }

  async function exportJson() {
    setBusy('json');
    setExportMsg(null);
    try {
      // Best effort first, so the backup includes what other devices pushed (spec 7.1 exports the local database),
      // but bounded so the share sheet still gets the click's user activation.
      await syncBounded(engine, PRE_EXPORT_SYNC_MS);
      const backup = await buildBackup(db);
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const how = await saveFile(`productivity-app-backup-${today()}.json`, blob);
      // Only a file that was handed to the user counts as an export.
      await recordExport(db);
      notifyExportRecorded();
      setExportMsg({ ok: true, text: how === 'shared' ? '备份已交给系统分享面板' : '备份文件已开始下载' });
    } catch {
      setExportMsg({ ok: false, text: '导出失败，请重试' });
    } finally {
      setBusy(null);
    }
  }

  async function exportMarkdown() {
    setBusy('markdown');
    setExportMsg(null);
    try {
      // Live notes, memos, journal entries and record tables only (archived notes are normal content).
      const notes = await repo.list('notes');
      const journal = await repo.list('journal');
      const record_tables = await repo.list('record_tables');
      const record_rows = await repo.list('record_rows');
      const zip = buildMarkdownZip({ notes, journal, record_tables, record_rows }, scope);
      const blob = new Blob([zip as BlobPart], { type: 'application/zip' });
      await saveFile(`productivity-app-markdown-${today()}.zip`, blob);
      // Not recorded as an export: only the full JSON backup can be imported back (spec 7.1).
      setExportMsg({ ok: true, text: 'Markdown 压缩包已导出' });
    } catch {
      setExportMsg({ ok: false, text: '导出失败，请重试' });
    } finally {
      setBusy(null);
    }
  }

  async function onPick(e: ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setBusy('import');
    setImportView(null);
    try {
      const text = await file.text();
      const result = await importBackup(cloud, text, { restorePurged });
      if (!result.ok) {
        setImportView({ kind: 'invalid', errors: result.errors });
      } else {
        setImportView({ kind: 'summary', summary: result.summary });
        // Pull the imported rows down so they show on this device.
        await syncBestEffort(engine);
      }
    } catch (err) {
      setImportView({ kind: 'error', message: importErrorText(err) });
    } finally {
      // Picking the same file again must fire another change.
      input.value = '';
      setBusy(null);
    }
  }

  const disabled = busy !== null;

  return (
    <section className="page settings">
      <h2>设置</h2>

      <div className="card">
        <h3>同步</h3>
        <button type="button" className="sync-now" disabled={syncing} onClick={() => void syncNow()}>
          {syncing ? '正在同步…' : '立即同步'}
        </button>
        {syncMsg && (
          <p className="muted" role="status">
            {syncMsg}
          </p>
        )}
      </div>

      <WeatherSettings db={db} fetchFn={weatherFetchFn} />

      <NoteOpenSettings db={db} />

      <div className="card">
        <h3>导出</h3>
        <p className="muted">完整备份包含回收站里的记录，可用于恢复。</p>
        <button type="button" className="primary" disabled={disabled} onClick={() => void exportJson()}>
          导出完整备份
        </button>

        <fieldset className="scope" disabled={disabled}>
          <legend>Markdown 范围（只用于阅读，不能导入）</legend>
          <label>
            <input type="radio" name="md-scope" value="all" checked={scope === 'all'} onChange={() => setScope('all')} />
            全部
          </label>
          <label>
            <input type="radio" name="md-scope" value="journal" checked={scope === 'journal'} onChange={() => setScope('journal')} />
            只导出日记
          </label>
        </fieldset>
        <button type="button" disabled={disabled} onClick={() => void exportMarkdown()}>
          导出 Markdown
        </button>
        {exportMsg && (
          <p className={exportMsg.ok ? 'muted' : 'error'} role={exportMsg.ok ? 'status' : 'alert'}>
            {exportMsg.text}
          </p>
        )}
      </div>

      <div className="card">
        <h3>导入备份</h3>
        <p className="muted">导入是恢复：云端已有的记录不会被覆盖。</p>
        <label className="check">
          <input type="checkbox" checked={restorePurged} disabled={disabled} onChange={(e) => setRestorePurged(e.target.checked)} />
          同时找回已被永久清除的记录
        </label>
        <label className="field">
          选择备份文件
          <input type="file" accept="application/json,.json" disabled={disabled} onChange={(e) => void onPick(e)} />
        </label>
        {busy === 'import' && <p className="muted">正在导入…</p>}
        {importView && <ImportResultView view={importView} />}
      </div>

      <TrashSection services={services} />

      <div className="card">
        <h3>同步失败</h3>
        {discarding && (
          <p className="muted" role="status">
            已放弃，正在从云端恢复…
          </p>
        )}
        <WriteError error={discardError} />
        {failedLoaded && failed.length === 0 ? (
          <p className="muted">没有同步失败的改动</p>
        ) : (
          <>
            {failed.length > 0 && (
              <button type="button" disabled={retrying} onClick={() => void retryAll()}>
                全部重试
              </button>
            )}
            <ul className="failed-list">
              {failed.map((op) => (
                <li key={op.seq}>
                  <span className="muted">
                    {`${TABLE_TEXT[op.table] ?? op.table} · ${KIND_TEXT[op.kind] ?? op.kind}`}
                  </span>
                  <span>{op.failed?.reason}</span>
                  <button type="button" disabled={discarding} onClick={() => void discardOne(op.seq)}>
                    放弃
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}

function ImportResultView({ view }: { view: ImportView }) {
  if (view.kind === 'error') {
    return (
      <p className="error" role="alert">
        {view.message}
      </p>
    );
  }
  if (view.kind === 'invalid') {
    return (
      <div role="alert">
        <p className="error">文件没有通过校验，没有导入任何数据：</p>
        <ul className="error-list">
          {view.errors.map((e, i) => (
            <li key={i}>{e}</li>
          ))}
        </ul>
      </div>
    );
  }
  const { added, restored, skipped, taken_dates } = view.summary;
  const reasons = Object.entries(skipped).filter(([, n]) => n > 0);
  const skippedTotal = reasons.reduce((sum, [, n]) => sum + n, 0);
  return (
    <div role="status">
      <p>
        {`导入完成：新增 ${added} 条，找回 ${restored} 条，跳过 ${skippedTotal} 条`}
      </p>
      {reasons.length > 0 && (
        <ul className="skip-list">
          {reasons.map(([reason, n]) => (
            <li key={reason}>
              {`${SKIP_TEXT[reason] ?? reason} ${n} 条`}
              {reason === 'date_taken' && taken_dates && taken_dates.length > 0 && `：${taken_dates.join('、')}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
