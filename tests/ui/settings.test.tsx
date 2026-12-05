// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { Services } from '../../src/app/services';
import { strFromU8, unzipSync } from 'fflate';
import { buildMarkdownZip } from '../../src/backup/export-markdown';
import { saveFile } from '../../src/backup/save-file';
import { BACKUP_FORMAT, BACKUP_VERSION, type ImportSummary, type QueuedOp } from '../../src/domain/types';
import { CloudError } from '../../src/sync/cloud';
import type { SyncReport } from '../../src/sync/engine';
import { ExportReminder } from '../../src/ui/ExportReminder';
import { PRE_EXPORT_SYNC_MS, Settings } from '../../src/ui/Settings';
import { Shell } from '../../src/ui/Shell';
import { createTestServices, offlineCloud } from '../helpers/ui-services';

vi.mock('../../src/backup/save-file', () => ({ saveFile: vi.fn() }));
vi.mock('../../src/backup/export-markdown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/backup/export-markdown')>();
  return { ...actual, buildMarkdownZip: vi.fn(actual.buildMarkdownZip) };
});

const OK: SyncReport = { outcome: 'ok', pushed: 0, dropped: 0, failed: 0, pulled: 0, conflicts: 0, copies: 0, lost: 0 };
const id1 = '11111111-1111-4111-8111-111111111111';
const id2 = '22222222-2222-4222-8222-222222222222';

let services: Services;
let db: Services['db'];
let repo: Services['repo'];
let cloud: { importBackup: MockInstance<(p: unknown, r: boolean) => Promise<ImportSummary>> };
let engine: { sync: MockInstance<() => Promise<SyncReport>> };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-11-05T00:00:00Z');
  const importFn = vi.fn<(p: unknown, r: boolean) => Promise<ImportSummary>>();
  services = await createTestServices({ cloud: { ...offlineCloud(), importBackup: importFn } });
  db = services.db;
  repo = services.repo;
  cloud = { importBackup: importFn };
  engine = { sync: vi.spyOn(services.engine, 'sync').mockResolvedValue(OK) };
  vi.mocked(saveFile).mockReset().mockResolvedValue('downloaded');
  vi.mocked(buildMarkdownZip).mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/**
 * Waits for `done` by yielding event-loop turns (fake-indexeddb runs on setImmediate, which is never faked here), so
 * neither real time nor the fake clock decides the outcome. Gives up after `turns` turns.
 */
async function settle(done: () => boolean | Promise<boolean>, turns = 2000): Promise<void> {
  for (let i = 0; i < turns; i++) {
    if (await done()) return;
    await new Promise<void>((r) => setImmediate(r));
  }
  throw new Error(`not settled after ${turns} event-loop turns`);
}

async function clickText(text: string) {
  await userEvent.click(await screen.findByText(text));
}
async function choose(label: string) {
  await userEvent.click(await screen.findByLabelText(label));
}
async function pickFile(text: string) {
  const input = await screen.findByLabelText('选择备份文件');
  await userEvent.upload(input, new File([text], 'backup.json', { type: 'application/json' }));
}
function goodFile(): string {
  const now = '2026-11-01T00:00:00.000Z';
  return JSON.stringify({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exported_at: now,
    tables: {
      todos: [
        { id: id1, kind: 'todo', title: 'milk', done: false, priority: 'normal', due_date: null, note: '', steps: [], created_at: now, updated_at: now, deleted_at: null },
      ],
    },
  });
}
function renderSettings() {
  return render(<Settings services={services} />);
}

describe('Settings (brief)', () => {
  beforeEach(() => {
    renderSettings();
  });

  it('export JSON syncs best-effort, saves the file with the dated name and records the export time', async () => {
    await clickText('导出完整备份');
    expect(engine.sync).toHaveBeenCalled();
    await waitFor(() => expect(saveFile).toHaveBeenCalledWith('productivity-app-backup-2026-11-05.json', expect.any(Blob)));
    await waitFor(async () => expect(await db.getMeta('last_export_at')).toBe('2026-11-05T00:00:00.000Z'));
  });

  it('export still works when the sync before it fails', async () => {
    engine.sync.mockRejectedValue(new Error('x'));
    await clickText('导出完整备份');
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
  });

  it('Markdown export offers all or journal only', async () => {
    await choose('只导出日记');
    await clickText('导出 Markdown');
    await waitFor(() => expect(buildMarkdownZip).toHaveBeenCalledWith(expect.anything(), 'journal'));
  });

  it('the Markdown zip has journal/YYYY-MM-DD.md for live entries; 只导出日记 has only those', async () => {
    await repo.create('journal', { date: '2026-11-03', body: '今天很好' });
    const gone = await repo.create('journal', { date: '2026-11-04', body: '删了' });
    await repo.remove('journal', gone.id);
    await repo.create('notes', { kind: 'note', title: 'T', body: 'b' });
    await choose('只导出日记');
    await clickText('导出 Markdown');
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
    const files = unzipSync(vi.mocked(buildMarkdownZip).mock.results[0].value as Uint8Array);
    expect(Object.keys(files)).toEqual(['journal/2026-11-03.md']);
    expect(strFromU8(files['journal/2026-11-03.md'])).toBe('今天很好');
  });

  it('the Markdown zip has records/{name}.csv for live tables; 只导出日记 leaves them out', async () => {
    const t = await repo.create('record_tables', { name: '购物', columns: [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', name: '备注', type: 'text', hidden: false }] });
    await repo.create('record_rows', { table_id: t.id, cells: { 'aaaaaaaa-0000-4000-8000-000000000001': '乐高' } });
    const gone = await repo.create('record_tables', { name: '删了' });
    await repo.remove('record_tables', gone.id);
    await clickText('导出 Markdown');
    await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(1));
    const files = unzipSync(vi.mocked(buildMarkdownZip).mock.results[0].value as Uint8Array);
    expect(Object.keys(files)).toEqual(['records/购物.csv']);
    expect(strFromU8(files['records/购物.csv'])).toContain('乐高');
    await choose('只导出日记');
    await clickText('导出 Markdown');
    await waitFor(() => expect(saveFile).toHaveBeenCalledTimes(2));
    expect(Object.keys(unzipSync(vi.mocked(buildMarkdownZip).mock.results[1].value as Uint8Array))).toEqual([]);
  });

  it('the restore-purged checkbox is unchecked by default', () => {
    expect(screen.getByLabelText('同时找回已被永久清除的记录')).not.toBeChecked();
  });

  it('importing a bad file lists the errors and never calls the cloud', async () => {
    await pickFile('{"nope":1}');
    expect(await screen.findByText(/format/)).toBeInTheDocument();
    expect(cloud.importBackup).not.toHaveBeenCalled();
  });

  it('importing a good file shows the summary with added, restored and skipped counts', async () => {
    cloud.importBackup.mockResolvedValue({ added: 2, restored: 1, skipped: { exists: 3 } });
    await pickFile(goodFile());
    expect(await screen.findByText(/新增 2 条.*找回 1 条.*跳过 3 条/)).toBeInTheDocument();
  });
});

describe('Shell and failed ops (brief)', () => {
  it('the reminder shows after 7 days without export and disappears after exporting', async () => {
    await db.setMeta('last_export_at', '2026-10-28T00:00:00.000Z');
    render(<Shell services={services} />);
    expect(await screen.findByText(/已经 8 天没有导出备份/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '设置' }));
    await clickText('导出完整备份');
    await waitFor(() => expect(screen.queryByText(/天没有导出备份/)).not.toBeInTheDocument());
  });

  it('lists failed ops with their reason', async () => {
    const op: QueuedOp = { seq: 1, op_id: id1, table: 'todos', id: id2, kind: 'insert', base_rev: null, fields: {}, failed: { reason: 'title cannot be empty' } };
    vi.spyOn(repo, 'failedOps').mockResolvedValue([op]);
    renderSettings();
    expect(await screen.findByText(/title cannot be empty/)).toBeInTheDocument();
  });
});

describe('Settings: edges', () => {
  it('a never-exported reminder says so, and its link opens the settings page', async () => {
    render(<Shell services={services} />);
    expect(await screen.findByText(/还没有导出过备份/)).toBeInTheDocument();
    expect(screen.queryByText('导出完整备份')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '去导出' }));
    expect(await screen.findByText('导出完整备份')).toBeInTheDocument();
  });

  it('no reminder within 7 days of the last export', async () => {
    await db.setMeta('last_export_at', '2026-10-30T00:00:00.000Z');
    render(<ExportReminder services={services} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/备份/)).not.toBeInTheDocument();
  });

  it('re-checks when the app comes back to the foreground (F9)', async () => {
    await db.setMeta('last_export_at', '2026-10-30T00:00:00.000Z');
    render(<ExportReminder services={services} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/备份/)).not.toBeInTheDocument();
    // The phone left the app open in the background for two days.
    vi.setSystemTime('2026-11-07T00:00:00Z');
    const state = vi.spyOn(document, 'visibilityState', 'get');
    state.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText(/备份/)).not.toBeInTheDocument();
    state.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await screen.findByText(/已经 8 天没有导出备份/)).toBeInTheDocument();
  });

  it('stops listening for visibility changes once unmounted (F9)', async () => {
    const remove = vi.spyOn(document, 'removeEventListener');
    const { unmount } = render(<ExportReminder services={services} />);
    unmount();
    expect(remove).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
  });

  it('does not record the export when saving the file fails, and says so', async () => {
    vi.mocked(saveFile).mockRejectedValue(new Error('disk full'));
    renderSettings();
    await clickText('导出完整备份');
    expect(await screen.findByText(/导出失败/)).toBeInTheDocument();
    expect(await db.getMeta('last_export_at')).toBeUndefined();
  });

  it('mounting Settings starts one best-effort sync', async () => {
    engine.sync.mockRejectedValue(new Error('offline'));
    renderSettings();
    await screen.findByText('导出完整备份');
    expect(engine.sync).toHaveBeenCalledTimes(1);
  });

  it('a sync that never resolves does not block the export: the file is saved after about 1500 ms', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime('2026-11-05T00:00:00Z');
    engine.sync.mockReturnValue(new Promise(() => {}));
    renderSettings();
    fireEvent.click(screen.getByRole('button', { name: '导出完整备份' }));
    await vi.advanceTimersByTimeAsync(PRE_EXPORT_SYNC_MS - 100);
    expect(saveFile).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    // F10: no vi.waitFor here, because under fake timers each of its polls moves the clock on, so the recorded time
    // depended on load. settle() only yields event-loop turns: the clock stays at exactly 1500 ms.
    await settle(() => vi.mocked(saveFile).mock.calls.length > 0);
    expect(saveFile).toHaveBeenCalledWith('productivity-app-backup-2026-11-05.json', expect.any(Blob));
    await settle(async () => (await db.getMeta('last_export_at')) !== undefined);
    expect(await db.getMeta('last_export_at')).toBe('2026-11-05T00:00:01.500Z');
  });

  it('a sync that wins the race leaves no timer behind', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime('2026-11-05T00:00:00Z');
    renderSettings();
    fireEvent.click(screen.getByRole('button', { name: '导出完整备份' }));
    await vi.waitFor(() => expect(saveFile).toHaveBeenCalled());
    await vi.waitFor(async () => expect(await db.getMeta('last_export_at')).toBeDefined());
    expect(vi.getTimerCount()).toBe(0);
  });

  it('export tolerates a sync that resolves offline', async () => {
    engine.sync.mockResolvedValue({ ...OK, outcome: 'offline' });
    renderSettings();
    await clickText('导出完整备份');
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
  });

  it('the JSON export is a full backup with the application/json type', async () => {
    await repo.create('todos', { title: 'milk' });
    renderSettings();
    await clickText('导出完整备份');
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
    const blob = vi.mocked(saveFile).mock.calls[0][1];
    expect(blob.type).toBe('application/json');
    const parsed = JSON.parse(await blob.text());
    expect(parsed.format).toBe(BACKUP_FORMAT);
    expect(parsed.tables.todos.map((t: { title: string }) => t.title)).toEqual(['milk']);
  });

  it('Markdown export defaults to all, saves a dated zip and does not count as a backup', async () => {
    renderSettings();
    expect(screen.getByLabelText('全部')).toBeChecked();
    await clickText('导出 Markdown');
    await waitFor(() => expect(saveFile).toHaveBeenCalledWith('productivity-app-markdown-2026-11-05.zip', expect.any(Blob)));
    expect(buildMarkdownZip).toHaveBeenCalledWith({ notes: [], journal: [], record_tables: [], record_rows: [] }, 'all');
    expect(vi.mocked(saveFile).mock.calls[0][1].type).toBe('application/zip');
    expect(await db.getMeta('last_export_at')).toBeUndefined();
  });

  it('the Markdown zip contains the live notes and memos, not the trashed ones', async () => {
    await repo.create('notes', { kind: 'note', title: '计划', body: '正文一' });
    await repo.create('notes', { kind: 'note', title: '归档的', body: '正文二', archived: true });
    await repo.create('notes', { kind: 'memo', body: '买牛奶' });
    const gone = await repo.create('notes', { kind: 'note', title: '删掉的', body: '不要' });
    await repo.remove('notes', gone.id);
    const goneMemo = await repo.create('notes', { kind: 'memo', body: '删掉的备忘' });
    await repo.remove('notes', goneMemo.id);
    renderSettings();
    await clickText('导出 Markdown');
    await waitFor(() => expect(saveFile).toHaveBeenCalled());
    const files = unzipSync(new Uint8Array(await vi.mocked(saveFile).mock.calls[0][1].arrayBuffer()));
    const names = Object.keys(files).sort();
    expect(names).toHaveLength(3);
    expect(names.filter((n) => n.startsWith('notes/') && n.endsWith('.md'))).toHaveLength(2);
    expect(names).toContain('memos.md');
    const all = names.map((n) => strFromU8(files[n])).join('\n');
    expect(all).toContain('正文一');
    expect(all).toContain('正文二');
    expect(strFromU8(files['memos.md'])).toBe('- 买牛奶\n');
    expect(all).not.toContain('不要');
    expect(all).not.toContain('删掉的备忘');
  });

  it('the import result shows 同一次已有较新的记录 for occurrence_taken', async () => {
    cloud.importBackup.mockResolvedValue({ added: 1, restored: 0, skipped: { occurrence_taken: 2 } });
    renderSettings();
    await pickFile(goodFile());
    expect(await screen.findByText(/同一次已有较新的记录 2 条/)).toBeInTheDocument();
  });

  it('the import result shows 这一天已有日记 for date_taken and lists the taken dates', async () => {
    cloud.importBackup.mockResolvedValue({ added: 1, restored: 0, skipped: { date_taken: 2 }, taken_dates: ['2026-11-01', '2026-11-30'] });
    renderSettings();
    await pickFile(goodFile());
    expect(await screen.findByText(/这一天已有日记 2 条/)).toBeInTheDocument();
    expect(screen.getByText(/2026-11-01、2026-11-30/)).toBeInTheDocument();
  });

  it('passes the restore-purged choice, groups skips by reason and syncs after importing', async () => {
    cloud.importBackup.mockResolvedValue({ added: 0, restored: 0, skipped: { exists: 3, purged: 1, purged_parent: 2 } });
    renderSettings();
    await choose('同时找回已被永久清除的记录');
    await pickFile(goodFile());
    expect(await screen.findByText(/新增 0 条，找回 0 条，跳过 6 条/)).toBeInTheDocument();
    expect(screen.getByText(/已存在 3 条/)).toBeInTheDocument();
    expect(screen.getByText(/已被永久清除 1 条/)).toBeInTheDocument();
    expect(screen.getByText(/所属的事项或记录表已被永久清除 2 条/)).toBeInTheDocument();
    expect(cloud.importBackup).toHaveBeenCalledWith(expect.anything(), true);
    await waitFor(() => expect(engine.sync).toHaveBeenCalled());
  });

  it('an import that throws shows a readable message instead of crashing', async () => {
    cloud.importBackup.mockRejectedValue(new CloudError('network'));
    renderSettings();
    await pickFile(goodFile());
    expect(await screen.findByText('导入失败：网络连接失败')).toBeInTheDocument();
    expect(screen.getByText('导出完整备份')).toBeInTheDocument();
  });

  it('an unexpected import error is shown too', async () => {
    cloud.importBackup.mockRejectedValue(new Error('boom'));
    renderSettings();
    await pickFile(goodFile());
    expect(await screen.findByText(/导入失败/)).toBeInTheDocument();
  });

  it('disables the controls while an import is running', async () => {
    let finish!: (s: ImportSummary) => void;
    cloud.importBackup.mockReturnValue(new Promise((r) => (finish = r)));
    renderSettings();
    await pickFile(goodFile());
    await waitFor(() => expect(screen.getByLabelText('选择备份文件')).toBeDisabled());
    expect(screen.getByRole('button', { name: '导出完整备份' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '导出 Markdown' })).toBeDisabled();
    expect(screen.getByLabelText('同时找回已被永久清除的记录')).toBeDisabled();
    finish({ added: 1, restored: 0, skipped: {} });
    await waitFor(() => expect(screen.getByLabelText('选择备份文件')).toBeEnabled());
  });

  it('failed ops show table and kind, and the list refreshes on repo changes', async () => {
    const spy = vi.spyOn(repo, 'failedOps').mockResolvedValue([]);
    renderSettings();
    expect(await screen.findByText('没有同步失败的改动')).toBeInTheDocument();
    spy.mockResolvedValue([
      { seq: 1, op_id: id1, table: 'todos', id: id2, kind: 'update', base_rev: 3, fields: {}, failed: { reason: 'bad priority' } },
    ]);
    await repo.create('todos', { title: 'trigger' });
    expect(await screen.findByText(/bad priority/)).toBeInTheDocument();
    expect(screen.getByText(/待办 · 修改/)).toBeInTheDocument();
  });

  it('全部重试 shows only with failed ops; it requeues them, syncs and the list re-reads', async () => {
    renderSettings();
    expect(await screen.findByText('没有同步失败的改动')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '全部重试' })).toBeNull();

    const r = await repo.create('todos', { title: 'x' });
    const [queued] = (await db.raw.getAll('queue')) as QueuedOp[];
    await db.raw.put('queue', { ...queued, failed: { reason: 'TypeError: Load failed' } });
    await repo.update('todos', r.id, { title: 'y' }); // a write, so the list re-reads
    expect(await screen.findByText('TypeError: Load failed')).toBeInTheDocument();
    engine.sync.mockClear();
    const retry = vi.spyOn(repo, 'retryFailed');

    fireEvent.click(screen.getByRole('button', { name: '全部重试' }));
    expect(await screen.findByText('没有同步失败的改动')).toBeInTheDocument();
    expect(retry).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(engine.sync).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: '全部重试' })).toBeNull();
    expect(await repo.pendingCount()).toBe(2);
  });

  it('全部重试 finishing after the page closed does not re-read or set state', async () => {
    const op: QueuedOp = { seq: 1, op_id: id1, table: 'todos', id: id2, kind: 'insert', base_rev: null, fields: {}, failed: { reason: 'x' } };
    const reads = vi.spyOn(repo, 'failedOps').mockResolvedValue([op]);
    let finish!: (n: number) => void;
    vi.spyOn(repo, 'retryFailed').mockImplementation(() => new Promise<number>((r) => (finish = r)));
    const view = renderSettings();
    fireEvent.click(await screen.findByRole('button', { name: '全部重试' }));
    await waitFor(() => expect(repo.retryFailed).toHaveBeenCalled());
    view.unmount();
    const before = reads.mock.calls.length;
    finish(1);
    await settle(() => engine.sync.mock.calls.length > 0);
    for (let i = 0; i < 20; i++) await new Promise<void>((r) => setImmediate(r));
    expect(reads.mock.calls.length).toBe(before);
  });
});

describe('Settings: sync now', () => {
  async function ready() {
    renderSettings();
    // Settings syncs once on mount; let that finish so the click's call is the only one counted.
    await settle(() => engine.sync.mock.calls.length > 0);
    const btn = await screen.findByRole('button', { name: '立即同步' });
    engine.sync.mockClear();
    return btn;
  }
  const rep = (p: Partial<SyncReport>): SyncReport => ({ ...OK, ...p });
  const cases: [string, Partial<SyncReport>, string][] = [
    ['ok, nothing moved', {}, '已同步'],
    ['ok, counts', { pushed: 2, pulled: 3 }, '已同步：上传 2 项，下载 3 项'],
    ['ok, only pulled', { pulled: 1 }, '已同步：上传 0 项，下载 1 项'],
    ['offline', { outcome: 'offline' }, '离线，联网后会自动补传'],
    ['unavailable', { outcome: 'unavailable' }, '云端暂时无法连接，稍后再试'],
    ['auth_expired', { outcome: 'auth_expired' }, '登录已过期，请重新登录'],
    ['ok with failed', { pushed: 1, failed: 2 }, '已同步：上传 1 项，下载 0 项，有 2 项同步失败（见下方列表）'],
    ['ok, zero counts with failed', { failed: 1 }, '已同步，有 1 项同步失败（见下方列表）'],
    ['offline with failed', { outcome: 'offline', failed: 3 }, '离线，联网后会自动补传，有 3 项同步失败（见下方列表）'],
  ];
  it.each(cases)('shows the result line: %s', async (_n, partial, text) => {
    const btn = await ready();
    engine.sync.mockResolvedValueOnce(rep(partial));
    await userEvent.click(btn);
    expect((await screen.findByText(text)).textContent).toBe(text);
  });

  it('shows a fallback line when sync rejects', async () => {
    const btn = await ready();
    engine.sync.mockRejectedValueOnce(new Error('boom'));
    await userEvent.click(btn);
    expect(await screen.findByText('同步失败，请稍后再试')).toBeTruthy();
    expect((screen.getByRole('button', { name: '立即同步' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('disables the button while running and ignores a second click', async () => {
    const btn = await ready();
    let release!: (r: SyncReport) => void;
    engine.sync.mockReturnValueOnce(new Promise<SyncReport>((r) => (release = r)));
    await userEvent.click(btn);
    const running = (await screen.findByRole('button', { name: '正在同步…' })) as HTMLButtonElement;
    expect(running.disabled).toBe(true);
    fireEvent.click(running);
    fireEvent.click(running);
    expect(engine.sync).toHaveBeenCalledTimes(1);
    release(rep({ pulled: 1 }));
    expect(await screen.findByText('已同步：上传 0 项，下载 1 项')).toBeTruthy();
    expect((screen.getByRole('button', { name: '立即同步' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('clears the previous result when a new run starts', async () => {
    const btn = await ready();
    await userEvent.click(btn);
    await screen.findByText('已同步');
    let release!: (r: SyncReport) => void;
    engine.sync.mockReturnValueOnce(new Promise<SyncReport>((r) => (release = r)));
    await userEvent.click(screen.getByRole('button', { name: '立即同步' }));
    expect(screen.queryByText('已同步')).toBeNull();
    release(OK);
    await screen.findByText('已同步');
  });

  it('places the 同步 section before 导出完整备份', async () => {
    await ready();
    const h = screen.getByRole('heading', { name: '同步' });
    const exp = screen.getByRole('button', { name: '导出完整备份' });
    expect(h.compareDocumentPosition(exp) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('放弃 a failed change', () => {
  const CONFIRM = '放弃后这项改动不会上传，本机会恢复成云端的版本';
  let real: Services;
  let pulls: number;

  async function setup() {
    const row = (title: string) => ({
      id: id1, user_id: 'u', kind: 'todo', title, done: false, priority: 'normal', due_date: null, note: '', steps: [],
      created_at: '2026-11-01T00:00:00.000Z', updated_at: '2026-11-01T00:00:00.000Z', deleted_at: null, purged_at: null, rev: 1,
    });
    pulls = 0;
    const cloud = {
      ...offlineCloud(),
      pull: async (since: number) => {
        pulls++;
        return { rows: since < 1 ? [{ table: 'todos' as const, row: row('云端的版本') }] : [], has_more: false };
      },
    };
    real = await createTestServices({ cloud });
    await real.db.raw.put('todos', row('云端的版本'));
    await real.db.setMeta('cursor', 1);
    await real.repo.update('todos', id1, { title: '本机的修改' });
    const [op] = (await real.db.raw.getAll('queue')) as QueuedOp[];
    await real.db.raw.put('queue', { ...op, failed: { reason: 'bad priority' } });
    return op.seq;
  }
  const open = (confirmFn: (m: string) => boolean) => render(<Settings services={real} confirmFn={confirmFn} />);

  it('asks first, then discards, resets the cursor, syncs, and the server version comes back', async () => {
    await setup();
    const confirmFn = vi.fn(() => true);
    open(confirmFn);
    const btn = await screen.findByRole('button', { name: '放弃' });
    await userEvent.click(btn);
    expect(confirmFn).toHaveBeenCalledWith(CONFIRM);
    expect(await screen.findByText('没有同步失败的改动')).toBeInTheDocument();
    await settle(async () => (await real.repo.get('todos', id1))?.title === '云端的版本');
    expect(await real.db.getMeta('cursor')).toBe(1);
    expect(await real.db.raw.getAll('queue')).toEqual([]);
  });

  it('shows 已放弃，正在从云端恢复… while it runs and ignores a second tap', async () => {
    await setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const discard = vi.spyOn(real.repo, 'discardFailed');
    vi.spyOn(real.engine, 'sync').mockImplementation(async () => {
      await gate;
      return OK;
    });
    open(() => true);
    const btn = await screen.findByRole('button', { name: '放弃' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(await screen.findByText('已放弃，正在从云端恢复…')).toBeInTheDocument();
    release();
    await waitFor(() => expect(screen.queryByText('已放弃，正在从云端恢复…')).toBeNull());
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it('cancelling the question keeps the failed op', async () => {
    await setup();
    const discard = vi.spyOn(real.repo, 'discardFailed');
    open(() => false);
    await userEvent.click(await screen.findByRole('button', { name: '放弃' }));
    expect(discard).not.toHaveBeenCalled();
    expect(await real.repo.failedOps()).toHaveLength(1);
    expect(screen.getByText('bad priority')).toBeInTheDocument();
    expect(await real.db.getMeta('cursor')).toBe(1);
    expect((await real.repo.get('todos', id1))?.title).toBe('本机的修改');
  });

  it('a sync already running when 放弃 is pressed does not leave the record missing', async () => {
    await setup();
    // Hold the mount sync's pull in flight; it must finish before the discard touches anything.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inner = real.cloud.pull;
    (real.cloud as { pull: typeof inner }).pull = async (...a) => {
      await gate;
      return inner(...a);
    };
    const discard = vi.spyOn(real.repo, 'discardFailed');
    open(() => true);
    const btn = await screen.findByRole('button', { name: '放弃' });
    fireEvent.click(btn);
    await settle(() => false, 20).catch(() => {});
    expect(discard).not.toHaveBeenCalled(); // still draining the running sync
    release();
    await settle(async () => (await real.repo.get('todos', id1))?.title === '云端的版本');
    expect(discard).toHaveBeenCalledWith(expect.any(Number), { resetCursor: true });
    expect(await real.db.getMeta('cursor')).toBe(1);
  });

  it('after a failed discard sync is not run again', async () => {
    await setup();
    vi.spyOn(real.repo, 'discardFailed').mockRejectedValue(new Error('x'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const sync = vi.spyOn(real.engine, 'sync').mockResolvedValue(OK);
    open(() => true);
    await userEvent.click(await screen.findByRole('button', { name: '放弃' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    // one mount sync + one drain before the discard, and none after it failed
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it('a failing discard shows the write error', async () => {
    await setup();
    vi.spyOn(real.repo, 'discardFailed').mockRejectedValue(new Error('x'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    open(() => true);
    await userEvent.click(await screen.findByRole('button', { name: '放弃' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('操作失败，请重试');
  });
});
