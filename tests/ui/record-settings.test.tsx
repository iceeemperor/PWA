// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import type { RecordColumn } from '../../src/domain/types';
import { RecordsTab, type RecordsTabProps } from '../../src/ui/RecordsTab';
import { TodosPage } from '../../src/ui/TodosPage';
import { createTestServices } from '../helpers/ui-services';
import { C_AMOUNT, C_CODE, C_DATE, C_NOTE, C_STATUS, COLUMNS, makeTable, queuedOps, rowsOf, S_DONE, S_WAIT, setWide } from '../helpers/records-ui';

// 2026-11-23 12:00 in Asia/Shanghai.
const NOW = '2026-11-23T04:00:00Z';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
let s: Services;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  setWide(false);
  s = await createTestServices();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function openTable(name: string) {
  render(<TodosPage services={s} onOpenDay={() => {}} />);
  await userEvent.click(screen.getByRole('tab', { name: '记录表' }));
  await userEvent.click(await screen.findByRole('button', { name: new RegExp(name) }));
  await screen.findByRole('heading', { name });
}

async function openSettings(): Promise<HTMLElement> {
  await userEvent.click(screen.getByRole('button', { name: '表的操作' }));
  await userEvent.click(screen.getByRole('button', { name: '设置' }));
  return screen.findByRole('dialog', { name: '表的设置' });
}

/** The settings group of the n-th visible column (1-based). */
const columnGroup = (dialog: HTMLElement, n: number) => within(dialog).getByRole('group', { name: `第 ${n} 列` });

async function save(dialog: HTMLElement) {
  await userEvent.click(within(dialog).getByRole('button', { name: '保存' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '表的设置' })).toBeNull());
}

const tableOf = async (id: string) => (await s.repo.get('record_tables', id))!;

it('settings: rename, add a column of each type, rename, move up and down, change type without touching data', async () => {
  const t = await makeTable(s);
  const row = await s.repo.create('record_rows', { table_id: t.id, cells: { [C_DATE]: '2026-03-05', [C_CODE]: '1', [C_AMOUNT]: 300, [C_NOTE]: '积木' } });
  await openTable('购物');
  const dialog = await openSettings();

  const name = within(dialog).getByLabelText('表名');
  await userEvent.clear(name);
  await userEvent.type(name, '网购');

  const types = ['文字', '数字', '日期', '代号', '状态', '勾选'];
  for (const [i, type] of types.entries()) {
    await userEvent.click(within(dialog).getByRole('button', { name: '增加列' }));
    const g = columnGroup(dialog, 7 + i);
    expect(within(g).getByLabelText('列名')).toHaveValue('新的列');
    await userEvent.selectOptions(within(g).getByLabelText('类型'), type);
  }
  const added = columnGroup(dialog, 8);
  await userEvent.clear(within(added).getByLabelText('列名'));
  await userEvent.type(within(added).getByLabelText('列名'), '数量');
  await userEvent.type(within(added).getByLabelText('单位'), '个');
  await userEvent.selectOptions(within(added).getByLabelText('单位位置'), '在后');

  // The first column cannot go up, the last cannot go down.
  expect(within(columnGroup(dialog, 1)).getByRole('button', { name: '上移这一列' })).toBeDisabled();
  expect(within(columnGroup(dialog, 12)).getByRole('button', { name: '下移这一列' })).toBeDisabled();
  // 类型 goes down below 金额, then 备注 goes up above 状态.
  await userEvent.click(within(columnGroup(dialog, 2)).getByRole('button', { name: '下移这一列' }));
  await userEvent.click(within(columnGroup(dialog, 5)).getByRole('button', { name: '上移这一列' }));
  // 金额 (now the second) becomes a text column.
  expect(within(columnGroup(dialog, 2)).getByLabelText('列名')).toHaveValue('金额');
  await userEvent.selectOptions(within(columnGroup(dialog, 2)).getByLabelText('类型'), '文字');

  // Nothing is written before 保存.
  expect((await tableOf(t.id)).name).toBe('购物');
  await save(dialog);

  const saved = await tableOf(t.id);
  expect(saved.name).toBe('网购');
  expect(saved.columns.map((c) => [c.name, c.type])).toEqual([
    ['日期', 'date'],
    ['金额', 'text'],
    ['类型', 'code'],
    ['备注', 'text'],
    ['状态', 'status'],
    ['已付', 'check'],
    ['新的列', 'text'],
    ['数量', 'number'],
    ['新的列', 'date'],
    ['新的列', 'code'],
    ['新的列', 'status'],
    ['新的列', 'check'],
  ]);
  for (const c of saved.columns) expect(c.id).toMatch(UUID);
  expect(new Set(saved.columns.map((c) => c.id)).size).toBe(12);
  expect(saved.columns[7]).toMatchObject({ unit: '个', unit_position: 'after' });
  // 金额 keeps its unit settings (unused while it is text); the stored number is untouched and shows as grey raw text.
  expect(saved.columns[1]).toMatchObject({ id: C_AMOUNT, unit: '$', unit_position: 'before' });
  const [after] = await rowsOf(s, t.id);
  expect(after.cells).toEqual(row.cells);
  expect(after.updated_at).toBe(row.updated_at);
  expect(screen.getByRole('heading', { name: '网购' })).toBeInTheDocument();
  const [card] = within(screen.getByRole('list', { name: '记录' })).getAllByRole('button');
  expect(card.textContent).toBe('3月5日 · 300 · 1 乐高 · 积木');
});

it('settings: deleting a column hides it; 已删除的列 restores it with its data', async () => {
  const t = await makeTable(s);
  await s.repo.create('record_rows', { table_id: t.id, cells: { [C_DATE]: '2026-03-05', [C_NOTE]: '积木' } });
  await openTable('购物');
  let dialog = await openSettings();
  expect(within(dialog).queryByRole('list', { name: '已删除的列' })).toBeNull();
  await userEvent.click(within(columnGroup(dialog, 5)).getByRole('button', { name: '删除这一列' }));
  expect(within(dialog).queryByRole('group', { name: '第 6 列' })).toBeNull();
  await save(dialog);

  expect((await tableOf(t.id)).columns.find((c) => c.id === C_NOTE)?.hidden).toBe(true);
  expect((await rowsOf(s, t.id))[0].cells[C_NOTE]).toBe('积木');
  let [card] = within(screen.getByRole('list', { name: '记录' })).getAllByRole('button');
  expect(card.textContent).toBe('3月5日');

  dialog = await openSettings();
  const deleted = within(dialog).getByRole('list', { name: '已删除的列' });
  expect(within(deleted).getByText('备注')).toBeInTheDocument();
  await userEvent.click(within(deleted).getByRole('button', { name: '恢复「备注」' }));
  expect(within(dialog).queryByRole('list', { name: '已删除的列' })).toBeNull();
  await save(dialog);

  expect((await tableOf(t.id)).columns.find((c) => c.id === C_NOTE)?.hidden).toBe(false);
  [card] = within(screen.getByRole('list', { name: '记录' })).getAllByRole('button');
  await waitFor(() => expect(card.textContent).toBe('3月5日 · 积木'));
});

const textColumn = (n: number, hidden: boolean): RecordColumn => ({
  id: `cccccccc-0000-4000-8000-${String(n).padStart(12, '0')}`,
  name: `列${n}`,
  type: 'text',
  hidden,
});

it('settings: with 30 visible columns 恢复 is disabled with 已有 30 列，先删掉一列再恢复; with 60 in all 增加列 is disabled; 彻底移除 asks with the exact text of decision 9, removes only the column definition and writes no row', async () => {
  const columns = [...Array.from({ length: 30 }, (_, i) => textColumn(i + 1, false)), ...Array.from({ length: 30 }, (_, i) => textColumn(i + 31, true))];
  const t = await makeTable(s, { columns });
  const row = await s.repo.create('record_rows', { table_id: t.id, cells: { [columns[30].id]: '旧内容', [columns[0].id]: '看得见' } });
  await openTable('购物');
  const dialog = await openSettings();

  const deleted = within(dialog).getByRole('list', { name: '已删除的列' });
  expect(within(deleted).getByRole('button', { name: '恢复「列31」' })).toBeDisabled();
  expect(within(dialog).getByText('已有 30 列，先删掉一列再恢复')).toBeInTheDocument();
  expect(within(dialog).getByRole('button', { name: '增加列' })).toBeDisabled();
  expect(within(dialog).getByText('列太多了（含已删除的列），先彻底移除一些已删除的列')).toBeInTheDocument();

  const before = (await queuedOps(s)).length;
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  await userEvent.click(within(deleted).getByRole('button', { name: '彻底移除「列31」' }));
  expect(confirm).toHaveBeenCalledWith('彻底移除『列31』？列的设置会被删除，无法恢复。各行里这一列的旧内容不会再显示，但仍保留在完整备份里。');
  expect(within(deleted).getByText('列31')).toBeInTheDocument();
  await userEvent.click(within(deleted).getByRole('button', { name: '彻底移除「列31」' }));
  expect(within(deleted).queryByText('列31')).toBeNull();
  // 59 in all, but still 30 visible: neither adding nor restoring.
  expect(within(dialog).queryByText('列太多了（含已删除的列），先彻底移除一些已删除的列')).toBeNull();
  expect(within(dialog).getByRole('button', { name: '增加列' })).toBeDisabled();
  expect(within(dialog).getByText('已有 30 列，先删掉一列再增加')).toBeInTheDocument();

  // Deleting a visible column frees a place for a restore or a new column.
  await userEvent.click(within(columnGroup(dialog, 1)).getByRole('button', { name: '删除这一列' }));
  expect(within(deleted).getByRole('button', { name: '恢复「列32」' })).toBeEnabled();
  expect(within(dialog).getByRole('button', { name: '增加列' })).toBeEnabled();
  expect(within(dialog).queryByText('已有 30 列，先删掉一列再恢复')).toBeNull();
  await save(dialog);

  const saved = await tableOf(t.id);
  expect(saved.columns).toHaveLength(59);
  expect(saved.columns.some((c) => c.id === columns[30].id)).toBe(false);
  expect(saved.columns.find((c) => c.id === columns[0].id)?.hidden).toBe(true);
  // Only the table was written: no row op, and the row keeps the removed column's old value.
  const ops = (await queuedOps(s)).slice(before);
  expect(ops.map((o) => o.table)).toEqual(['record_tables']);
  expect((await rowsOf(s, t.id))[0].cells).toEqual(row.cells);
});

it('最近记录 uses the sort date column; with all its dates empty it falls back to the newest row\'s created_at; changing a row\'s date reorders the list', async () => {
  const C_DATE2 = 'aaaaaaaa-0000-4000-8000-000000000009';
  const columns: RecordColumn[] = [...COLUMNS, { id: C_DATE2, name: '到货', type: 'date', hidden: false }];
  const shop = await makeTable(s, { name: '购物', columns });
  const r = await s.repo.create('record_rows', { table_id: shop.id, cells: { [C_DATE]: '2026-03-05', [C_DATE2]: '2026-11-01' } });
  vi.setSystemTime('2026-06-01T04:00:00Z');
  const other = await makeTable(s, { name: '别的' });
  await s.repo.create('record_rows', { table_id: other.id, cells: { [C_DATE2]: '2026-10-01' } });
  vi.setSystemTime(NOW);

  render(<TodosPage services={s} onOpenDay={() => {}} />);
  await userEvent.click(screen.getByRole('tab', { name: '记录表' }));
  const items = () => within(screen.getByRole('list', { name: '记录表列表' })).getAllByRole('listitem');
  // 别的: its sort date column (日期) is empty everywhere, so its created_at (6月1日) counts, not 到货.
  await waitFor(() => expect(items().map((li) => li.textContent)).toEqual(['别的1 行最近记录 6月1日', '购物1 行最近记录 3月5日']));

  // 到货 moved above 日期 becomes the sort date column.
  await userEvent.click(screen.getByRole('button', { name: /购物/ }));
  await screen.findByRole('heading', { name: '购物' });
  const dialog = await openSettings();
  await userEvent.click(within(columnGroup(dialog, 7)).getByRole('button', { name: '上移这一列' }));
  for (let n = 6; n >= 2; n--) await userEvent.click(within(columnGroup(dialog, n)).getByRole('button', { name: '上移这一列' }));
  expect(within(columnGroup(dialog, 1)).getByLabelText('列名')).toHaveValue('到货');
  await save(dialog);
  await userEvent.click(screen.getByRole('button', { name: '返回记录表列表' }));
  await waitFor(() => expect(items().map((li) => li.textContent)).toEqual(['购物1 行最近记录 11月1日', '别的1 行最近记录 6月1日']));

  // Changing the row's date reorders.
  await s.repo.update('record_rows', r.id, { cells: { [C_DATE2]: '2026-05-01' } });
  await waitFor(() => expect(items().map((li) => li.textContent)).toEqual(['别的1 行最近记录 6月1日', '购物1 行最近记录 5月1日']));
});

it('settings: edit a code list (add, rename, reorder, remove) and status options with a colour from the 8', async () => {
  const t = await makeTable(s);
  await openTable('购物');
  const dialog = await openSettings();

  const codes = within(columnGroup(dialog, 2)).getByRole('list', { name: '代号表' });
  const codeItem = (n: number) => within(codes).getByRole('group', { name: `代号 ${n}` });
  await userEvent.click(within(columnGroup(dialog, 2)).getByRole('button', { name: '添加代号' }));
  await userEvent.type(within(codeItem(3)).getByLabelText('代号'), '3');
  await userEvent.type(within(codeItem(3)).getByLabelText('含义'), '日用');
  await userEvent.clear(within(codeItem(2)).getByLabelText('含义'));
  await userEvent.type(within(codeItem(2)).getByLabelText('含义'), '吃的');
  await userEvent.click(within(codeItem(3)).getByRole('button', { name: '上移这个代号' }));
  // The focus moves with the item.
  expect(within(codeItem(2)).getByLabelText('代号')).toHaveValue('3');
  expect(within(codeItem(2)).getByRole('button', { name: '上移这个代号' })).toHaveFocus();
  await userEvent.click(within(codeItem(1)).getByRole('button', { name: '删除这个代号' }));

  // A repeated code is refused with a message, and nothing is written.
  await userEvent.click(within(columnGroup(dialog, 2)).getByRole('button', { name: '添加代号' }));
  await userEvent.type(within(codeItem(3)).getByLabelText('代号'), '3');
  await userEvent.click(within(dialog).getByRole('button', { name: '保存' }));
  expect(within(dialog).getByRole('alert')).toHaveTextContent('「类型」里的代号「3」重复了');
  await userEvent.click(within(codeItem(3)).getByRole('button', { name: '删除这个代号' }));

  const statuses = within(columnGroup(dialog, 4)).getByRole('list', { name: '状态' });
  const statusItem = (n: number) => within(statuses).getByRole('group', { name: `状态 ${n}` });
  await userEvent.click(within(columnGroup(dialog, 4)).getByRole('button', { name: '添加状态' }));
  const name = within(statusItem(3)).getByLabelText('状态名');
  await userEvent.clear(name);
  await userEvent.type(name, '退货');
  await userEvent.click(within(statusItem(3)).getByRole('button', { name: '红色' }));
  expect(within(statusItem(3)).getByRole('button', { name: '红色' })).toHaveAttribute('aria-pressed', 'true');
  await userEvent.click(within(statusItem(1)).getByRole('button', { name: '蓝色' }));
  await userEvent.click(within(statusItem(2)).getByRole('button', { name: '删除这个状态' }));
  await save(dialog);

  const saved = await tableOf(t.id);
  expect(saved.columns.find((c) => c.id === C_CODE)?.legend).toEqual([
    { code: '3', label: '日用' },
    { code: '2', label: '吃的' },
  ]);
  const options = saved.columns.find((c) => c.id === C_STATUS)!.options!;
  expect(options.map((o) => [o.label, o.color])).toEqual([
    ['已到', 'blue'],
    ['退货', 'red'],
  ]);
  expect(options[0].id).toBe(S_DONE);
  expect(options[1].id).toMatch(UUID);
  expect(options.some((o) => o.id === S_WAIT)).toBe(false);
});

it('settings: pick 合计哪一列 / 按哪一列分类 / 按哪一列看时间 and 每周/每月; a broken choice shows （已失效）', async () => {
  const t = await makeTable(s);
  await openTable('购物');
  let dialog = await openSettings();
  const sum = within(dialog).getByLabelText('合计哪一列');
  expect(within(sum).getAllByRole('option').map((o) => o.textContent)).toEqual(['不合计', '金额']);
  expect(within(within(dialog).getByLabelText('按哪一列分类')).getAllByRole('option').map((o) => o.textContent)).toEqual(['不分类', '类型', '状态']);
  expect(within(within(dialog).getByLabelText('按哪一列看时间')).getAllByRole('option').map((o) => o.textContent)).toEqual(['不看', '日期']);
  await userEvent.selectOptions(sum, '金额');
  await userEvent.selectOptions(within(dialog).getByLabelText('按哪一列分类'), '状态');
  await userEvent.selectOptions(within(dialog).getByLabelText('按哪一列看时间'), '日期');
  await userEvent.selectOptions(within(dialog).getByLabelText('柱状图按'), '每周');
  await save(dialog);
  expect((await tableOf(t.id)).chart).toEqual({ sum_column: C_AMOUNT, group_column: C_STATUS, date_column: C_DATE, period: 'week' });

  // Another device made the choices stale: 金额 became text, 状态 was deleted, the date column is gone altogether.
  const columns = COLUMNS.filter((c) => c.id !== C_DATE).map((c) => (c.id === C_AMOUNT ? { ...c, type: 'text' as const } : c.id === C_STATUS ? { ...c, hidden: true } : c));
  await s.repo.update('record_tables', t.id, { columns });
  await waitFor(() => expect(document.querySelector('.record-sum')).toBeNull());
  dialog = await openSettings();
  const selected = (label: string) => {
    const sel = within(dialog).getByLabelText(label) as HTMLSelectElement;
    return sel.options[sel.selectedIndex].textContent;
  };
  expect(selected('合计哪一列')).toBe('金额（已失效）');
  expect(selected('按哪一列分类')).toBe('状态（已失效）');
  expect(selected('按哪一列看时间')).toBe('（已失效）');
  // Choosing again clears it; a stale choice left alone is kept as it is.
  await userEvent.selectOptions(within(dialog).getByLabelText('合计哪一列'), '不合计');
  await save(dialog);
  expect((await tableOf(t.id)).chart).toEqual({ sum_column: null, group_column: C_STATUS, date_column: C_DATE, period: 'week' });
});

it('settings: 删除这张表 moves it to the trash', async () => {
  const t = await makeTable(s);
  await openTable('购物');
  const dialog = await openSettings();
  await userEvent.click(within(dialog).getByRole('button', { name: '删除这张表' }));
  await waitFor(async () => expect((await s.repo.list('record_tables', { trashed: true })).map((x) => x.id)).toEqual([t.id]));
  expect(await screen.findByRole('list', { name: '记录表列表' })).toBeInTheDocument();
  expect(screen.queryByText('购物')).toBeNull();
});

it('a new table opens its settings at once; its empty state has a 设置 link; closing with unsaved changes asks 放弃改动？', async () => {
  render(<TodosPage services={s} onOpenDay={() => {}} />);
  await userEvent.click(screen.getByRole('tab', { name: '记录表' }));
  await userEvent.type(screen.getByLabelText('新记录表的名字'), '读书');
  await userEvent.click(screen.getByRole('button', { name: '新建记录表' }));
  let dialog = await screen.findByRole('dialog', { name: '表的设置' });
  expect(within(dialog).getByLabelText('表名')).toHaveValue('读书');
  await userEvent.click(within(dialog).getByRole('button', { name: '取消' }));
  expect(screen.queryByRole('dialog', { name: '表的设置' })).toBeNull();

  expect(screen.getByText('这张表还没有列')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '设置' }));
  dialog = await screen.findByRole('dialog', { name: '表的设置' });
  await userEvent.click(within(dialog).getByRole('button', { name: '增加列' }));
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  await userEvent.click(within(dialog).getByRole('button', { name: '取消' }));
  expect(confirm).toHaveBeenCalledWith('放弃改动？');
  expect(screen.getByRole('dialog', { name: '表的设置' })).toBeInTheDocument();
  await userEvent.click(within(dialog).getByRole('button', { name: '取消' }));
  expect(screen.queryByRole('dialog', { name: '表的设置' })).toBeNull();
  expect((await s.repo.list('record_tables'))[0].columns).toEqual([]);

  // Leaving and coming back does not open the settings again.
  await userEvent.click(screen.getByRole('button', { name: '返回记录表列表' }));
  await userEvent.click(await screen.findByRole('button', { name: /读书/ }));
  await screen.findByRole('heading', { name: '读书' });
  expect(screen.queryByRole('dialog', { name: '表的设置' })).toBeNull();
});

it('a new table shows its settings only the first time it opens, also when it is opened again without going back first (a search hit)', async () => {
  let seq = 0;
  let reopen: RecordsTabProps['onOpen'] = () => {};
  function Harness() {
    const [open, setOpen] = useState<RecordsTabProps['open']>(null);
    const onOpen: RecordsTabProps['onOpen'] = (o) => setOpen(o ? { ...o, seq: ++seq } : null);
    reopen = onOpen;
    return <RecordsTab services={s} open={open} onOpen={onOpen} />;
  }
  render(<Harness />);
  await userEvent.type(screen.getByLabelText('新记录表的名字'), '读书');
  await userEvent.click(screen.getByRole('button', { name: '新建记录表' }));
  const dialog = await screen.findByRole('dialog', { name: '表的设置' });
  await userEvent.click(within(dialog).getByRole('button', { name: '取消' }));
  const [t] = await s.repo.list('record_tables');
  // Opened again straight from elsewhere (a new seq remounts the page).
  act(() => reopen({ tableId: t.id, rowId: null }));
  await screen.findByRole('heading', { name: '读书' });
  expect(screen.queryByRole('dialog', { name: '表的设置' })).toBeNull();
});
