// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import { TodosPage } from '../../src/ui/TodosPage';
import { createTestServices } from '../helpers/ui-services';
import { C_AMOUNT, C_CODE, C_DATE, C_NOTE, C_PAID, C_STATUS, makeTable, queuedOps, rowsOf, S_DONE, setWide } from '../helpers/records-ui';

// 2026-11-23 12:00 in Asia/Shanghai.
const NOW = '2026-11-23T04:00:00Z';
let s: Services;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  setWide(true);
  s = await createTestServices();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function openTable(name = '购物') {
  render(<TodosPage services={s} onOpenDay={() => {}} />);
  await userEvent.click(screen.getByRole('tab', { name: '记录表' }));
  await userEvent.click(await screen.findByRole('button', { name: new RegExp(name) }));
  await screen.findByRole('heading', { name });
}

/** The grid's data rows (the header row left out). */
const dataRows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);

it('on a wide screen the table is a grid; a cell edits in place and saves that cell on Enter or blur', async () => {
  const t = await makeTable(s);
  const row = await s.repo.create('record_rows', { table_id: t.id, cells: { [C_DATE]: '2026-03-05', [C_CODE]: '1', [C_AMOUNT]: 300, [C_STATUS]: S_DONE } });
  await s.db.raw.clear('queue');
  await openTable();

  const grid = await screen.findByRole('table');
  expect(screen.queryByRole('button', { name: '添加一行' })).toBeNull();
  expect(within(grid).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['日期', '类型', '金额', '状态', '备注', '已付', '']);
  await waitFor(() => expect(dataRows()).toHaveLength(1));
  const r = dataRows()[0];
  expect(within(r).getByText('1 乐高')).toBeInTheDocument();
  expect(within(r).getByText('已到')).toHaveClass('rec-green');

  // Enter saves 金额 only.
  await userEvent.click(within(r).getByRole('button', { name: '金额' }));
  const input = within(r).getByRole('textbox', { name: '金额' });
  expect(input).toHaveValue('300');
  await userEvent.clear(input);
  await userEvent.type(input, '320{Enter}');
  await waitFor(() => expect(within(dataRows()[0]).getByText('$320')).toBeInTheDocument());
  let ops = await queuedOps(s);
  expect(ops).toHaveLength(1);
  expect(ops[0]).toMatchObject({ kind: 'update', id: row.id, fields: { cells: { [C_AMOUNT]: 320 } } });
  expect(Object.keys(ops[0].fields.cells as object)).toEqual([C_AMOUNT]);

  // Leaving the cell saves it; Escape cancels.
  await userEvent.click(within(dataRows()[0]).getByRole('button', { name: '备注' }));
  await userEvent.type(within(dataRows()[0]).getByRole('textbox', { name: '备注' }), '生日礼物');
  fireEvent.blur(within(dataRows()[0]).getByRole('textbox', { name: '备注' }));
  await waitFor(async () => expect((await s.repo.get('record_rows', row.id))?.cells[C_NOTE]).toBe('生日礼物'));
  await userEvent.click(within(dataRows()[0]).getByRole('button', { name: '备注' }));
  await userEvent.type(within(dataRows()[0]).getByRole('textbox', { name: '备注' }), '不要了{Escape}');
  expect(within(dataRows()[0]).queryByRole('textbox')).toBeNull();
  ops = await queuedOps(s);
  expect(ops).toHaveLength(2);
  expect(ops[1].fields).toEqual({ cells: { [C_NOTE]: '生日礼物' } });

  // Clearing a cell sends null; a check cell toggles at once; a status is picked from a list.
  await userEvent.click(within(dataRows()[0]).getByRole('button', { name: '备注' }));
  await userEvent.clear(within(dataRows()[0]).getByRole('textbox', { name: '备注' }));
  await userEvent.keyboard('{Enter}');
  await waitFor(async () => expect((await s.repo.get('record_rows', row.id))?.cells[C_NOTE]).toBeUndefined());
  await userEvent.click(within(dataRows()[0]).getByRole('checkbox', { name: '已付' }));
  await waitFor(async () => expect((await s.repo.get('record_rows', row.id))?.cells[C_PAID]).toBe(true));
  await userEvent.click(within(dataRows()[0]).getByRole('button', { name: '状态' }));
  await userEvent.selectOptions(within(dataRows()[0]).getByRole('combobox', { name: '状态' }), '等货');
  await waitFor(async () => expect(within(dataRows()[0]).getByText('等货')).toHaveClass('rec-orange'));
  ops = await queuedOps(s);
  expect(ops.slice(2).map((o) => Object.keys(o.fields.cells as object))).toEqual([[C_NOTE], [C_PAID], [C_STATUS]]);

  // A number that is not a number stays in the cell with a message, and nothing is written.
  await userEvent.click(within(dataRows()[0]).getByRole('button', { name: '金额' }));
  await userEvent.clear(within(dataRows()[0]).getByRole('textbox', { name: '金额' }));
  await userEvent.type(within(dataRows()[0]).getByRole('textbox', { name: '金额' }), 'abc{Enter}');
  expect(screen.getByRole('alert')).toHaveTextContent('「金额」要填数字');
  expect(within(dataRows()[0]).getByRole('textbox', { name: '金额' })).toHaveValue('abc');
  expect(await queuedOps(s)).toHaveLength(5);
});

it('+ 新的一行 adds a row at the top of the grid; right-click or ⋯ paints a cell or a row, or deletes the row', async () => {
  const t = await makeTable(s);
  // A later date sorts first: the new row is still put on top.
  await s.repo.create('record_rows', { table_id: t.id, cells: { [C_DATE]: '2026-12-31', [C_NOTE]: '以后的' } });
  await openTable();
  await waitFor(() => expect(dataRows()).toHaveLength(1));
  await userEvent.click(screen.getByRole('button', { name: '+ 新的一行' }));
  await waitFor(() => expect(dataRows()).toHaveLength(2));
  const rows = await rowsOf(s, t.id);
  const fresh = rows.find((r) => r.cells[C_NOTE] === undefined)!;
  expect(fresh.cells).toEqual({ [C_DATE]: '2026-11-23' });
  expect(within(dataRows()[0]).getByText('2026-11-23')).toBeInTheDocument();
  expect(within(dataRows()[1]).getByText('以后的')).toBeInTheDocument();

  // Right-click a cell: paint that cell.
  fireEvent.contextMenu(within(dataRows()[0]).getByRole('button', { name: '日期' }));
  await userEvent.click(screen.getByRole('button', { name: '给这一格涂色' }));
  await userEvent.click(screen.getByRole('button', { name: '红色' }));
  await waitFor(async () => expect((await s.repo.get('record_rows', fresh.id))?.cell_colors).toEqual({ [C_DATE]: 'red' }));
  await waitFor(() => expect(within(dataRows()[0]).getByRole('button', { name: '日期' }).closest('td')).toHaveClass('rec-red'));

  // ⋯ paints the row.
  await userEvent.click(within(dataRows()[0]).getByRole('button', { name: '这一行的操作' }));
  expect(screen.queryByRole('button', { name: '给这一格涂色' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: '给这一行涂色' }));
  await userEvent.click(screen.getByRole('button', { name: '绿色' }));
  await waitFor(async () => expect((await s.repo.get('record_rows', fresh.id))?.row_color).toBe('green'));
  await waitFor(() => expect(dataRows()[0]).toHaveClass('rec-green'));

  // ⋯ deletes the row.
  await userEvent.click(within(dataRows()[0]).getByRole('button', { name: '这一行的操作' }));
  await userEvent.click(screen.getByRole('button', { name: '删除这一行' }));
  await waitFor(() => expect(dataRows()).toHaveLength(1));
  expect((await s.repo.list('record_rows', { trashed: true })).map((r) => r.id)).toEqual([fresh.id]);
});

it('an unknown code in the grid is grey with 添加到代号表, which adds it', async () => {
  const t = await makeTable(s);
  await s.repo.create('record_rows', { table_id: t.id, cells: { [C_CODE]: '9' } });
  await openTable();
  await waitFor(() => expect(dataRows()).toHaveLength(1));
  expect(within(dataRows()[0]).getByText('9')).toHaveClass('rec-gray');
  await userEvent.click(within(dataRows()[0]).getByRole('button', { name: '添加到代号表' }));
  await waitFor(async () => expect((await s.repo.get('record_tables', t.id))?.columns[1].legend?.at(-1)).toEqual({ code: '9', label: '' }));
  expect((await rowsOf(s, t.id))[0].cells).toEqual({ [C_CODE]: '9' });
  await waitFor(() => expect(within(dataRows()[0]).queryByRole('button', { name: '添加到代号表' })).toBeNull());
});
