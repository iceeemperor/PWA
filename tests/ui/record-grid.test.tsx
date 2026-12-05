// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import type { RecordColumn, RecordRowRecord } from '../../src/domain/types';
import { gridRowRenderProbe } from '../../src/ui/RecordGrid';
import { RecordTablePage } from '../../src/ui/RecordTablePage';
import { TodosPage } from '../../src/ui/TodosPage';
import { createTestServices } from '../helpers/ui-services';
import { C_AMOUNT, C_CODE, C_DATE, C_NOTE, C_PAID, C_STATUS, COLUMNS, makeTable, manyRows, queuedOps, rowsOf, S_DONE, S_WAIT, setWide } from '../helpers/records-ui';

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
  await userEvent.click(within(r).getByRole('button', { name: /^金额/ }));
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
  await userEvent.click(within(dataRows()[0]).getByRole('button', { name: /^备注/ }));
  await userEvent.type(within(dataRows()[0]).getByRole('textbox', { name: '备注' }), '生日礼物');
  fireEvent.blur(within(dataRows()[0]).getByRole('textbox', { name: '备注' }));
  await waitFor(async () => expect((await s.repo.get('record_rows', row.id))?.cells[C_NOTE]).toBe('生日礼物'));
  await userEvent.click(within(dataRows()[0]).getByRole('button', { name: /^备注/ }));
  await userEvent.type(within(dataRows()[0]).getByRole('textbox', { name: '备注' }), '不要了{Escape}');
  expect(within(dataRows()[0]).queryByRole('textbox')).toBeNull();
  ops = await queuedOps(s);
  expect(ops).toHaveLength(2);
  expect(ops[1].fields).toEqual({ cells: { [C_NOTE]: '生日礼物' } });

  // Clearing a cell sends null; a check cell toggles at once; a status is picked from a list.
  await userEvent.click(within(dataRows()[0]).getByRole('button', { name: /^备注/ }));
  await userEvent.clear(within(dataRows()[0]).getByRole('textbox', { name: '备注' }));
  await userEvent.keyboard('{Enter}');
  await waitFor(async () => expect((await s.repo.get('record_rows', row.id))?.cells[C_NOTE]).toBeUndefined());
  await userEvent.click(within(dataRows()[0]).getByRole('checkbox', { name: '已付' }));
  await waitFor(async () => expect((await s.repo.get('record_rows', row.id))?.cells[C_PAID]).toBe(true));
  await userEvent.click(within(dataRows()[0]).getByRole('button', { name: /^状态/ }));
  await userEvent.selectOptions(within(dataRows()[0]).getByRole('combobox', { name: '状态' }), '等货');
  await waitFor(async () => expect(within(dataRows()[0]).getByText('等货')).toHaveClass('rec-orange'));
  ops = await queuedOps(s);
  expect(ops.slice(2).map((o) => Object.keys(o.fields.cells as object))).toEqual([[C_NOTE], [C_PAID], [C_STATUS]]);

  // A number that is not a number stays in the cell with a message, and nothing is written.
  await userEvent.click(within(dataRows()[0]).getByRole('button', { name: /^金额/ }));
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
  fireEvent.contextMenu(within(dataRows()[0]).getByRole('button', { name: /^日期/ }));
  await userEvent.click(screen.getByRole('button', { name: '给这一格涂色' }));
  await userEvent.click(screen.getByRole('button', { name: '红色' }));
  await waitFor(async () => expect((await s.repo.get('record_rows', fresh.id))?.cell_colors).toEqual({ [C_DATE]: 'red' }));
  await waitFor(() => expect(within(dataRows()[0]).getByRole('button', { name: /^日期/ }).closest('td')).toHaveClass('rec-red'));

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

describe('the grid writes only what the user changed', () => {
  /** What a pull does: write without Repo.onChange, then the engine tells its subscribers. */
  async function pull(row: RecordRowRecord) {
    await s.db.raw.put('record_rows', row);
    await act(async () => {
      await s.engine.sync();
    });
  }

  it('a cell a sync changed while its editor was open is not overwritten when the editor is left unchanged', async () => {
    const t = await makeTable(s);
    const row = await s.repo.create('record_rows', { table_id: t.id, cells: { [C_AMOUNT]: 300 } });
    await s.db.raw.clear('queue');
    await openTable();
    await waitFor(() => expect(dataRows()).toHaveLength(1));
    await userEvent.click(within(dataRows()[0]).getByRole('button', { name: /^金额/ }));
    await pull({ ...row, cells: { [C_AMOUNT]: 999 }, rev: row.rev + 1 });
    fireEvent.blur(within(dataRows()[0]).getByRole('textbox', { name: '金额' }));
    await waitFor(() => expect(within(dataRows()[0]).queryByRole('textbox')).toBeNull());
    expect(await queuedOps(s)).toEqual([]);
    expect((await s.repo.get('record_rows', row.id))?.cells[C_AMOUNT]).toBe(999);
  });

  it('click and blur on a raw value in a date column keeps it', async () => {
    const t = await makeTable(s);
    const row = await s.repo.create('record_rows', { table_id: t.id, cells: { [C_DATE]: '下周' } });
    await s.db.raw.clear('queue');
    await openTable();
    await waitFor(() => expect(dataRows()).toHaveLength(1));
    await userEvent.click(within(dataRows()[0]).getByRole('button', { name: /^日期/ }));
    // Shown as text, not in a date field that would blank it.
    const input = within(dataRows()[0]).getByRole('textbox', { name: '日期' });
    expect(input).toHaveValue('下周');
    fireEvent.blur(input);
    await waitFor(() => expect(within(dataRows()[0]).queryByRole('textbox')).toBeNull());
    expect(await queuedOps(s)).toEqual([]);
    expect((await s.repo.get('record_rows', row.id))?.cells[C_DATE]).toBe('下周');
  });

  it('click and blur on a raw number in a text column, or on an unknown status, writes nothing', async () => {
    const t = await makeTable(s);
    const row = await s.repo.create('record_rows', { table_id: t.id, cells: { [C_NOTE]: 300, [C_CODE]: 5, [C_STATUS]: 'gone' } });
    await s.db.raw.clear('queue');
    await openTable();
    await waitFor(() => expect(dataRows()).toHaveLength(1));
    for (const name of ['备注', '类型']) {
      await userEvent.click(within(dataRows()[0]).getByRole('button', { name: new RegExp(`^${name}`) }));
      fireEvent.blur(within(dataRows()[0]).getByRole('textbox', { name }));
      await waitFor(() => expect(within(dataRows()[0]).queryByRole('textbox')).toBeNull());
    }
    await userEvent.click(within(dataRows()[0]).getByRole('button', { name: /^状态/ }));
    fireEvent.blur(within(dataRows()[0]).getByRole('combobox', { name: '状态' }));
    await waitFor(() => expect(within(dataRows()[0]).queryByRole('combobox')).toBeNull());
    expect(await queuedOps(s)).toEqual([]);
    expect((await s.repo.get('record_rows', row.id))?.cells).toEqual({ [C_NOTE]: 300, [C_CODE]: 5, [C_STATUS]: 'gone' });
  });

  it('a status chosen with the keyboard is saved on Enter, not on every arrow key', async () => {
    const t = await makeTable(s);
    const row = await s.repo.create('record_rows', { table_id: t.id, cells: { [C_STATUS]: S_DONE } });
    await s.db.raw.clear('queue');
    await openTable();
    await waitFor(() => expect(dataRows()).toHaveLength(1));
    await userEvent.click(within(dataRows()[0]).getByRole('button', { name: /^状态/ }));
    const select = within(dataRows()[0]).getByRole('combobox', { name: '状态' });
    fireEvent.keyDown(select, { key: 'ArrowDown' });
    fireEvent.change(select, { target: { value: S_WAIT } });
    expect(within(dataRows()[0]).getByRole('combobox', { name: '状态' })).toHaveValue(S_WAIT);
    expect(await queuedOps(s)).toEqual([]);
    fireEvent.keyDown(within(dataRows()[0]).getByRole('combobox', { name: '状态' }), { key: 'Enter' });
    await waitFor(async () => expect((await s.repo.get('record_rows', row.id))?.cells[C_STATUS]).toBe(S_WAIT));
    expect(await queuedOps(s)).toHaveLength(1);
  });

  it('a second cell saved while the first is still being written is saved too', async () => {
    const t = await makeTable(s);
    const row = await s.repo.create('record_rows', { table_id: t.id, cells: { [C_AMOUNT]: 300 } });
    await openTable();
    await waitFor(() => expect(dataRows()).toHaveLength(1));
    const update = s.repo.update.bind(s.repo);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.spyOn(s.repo, 'update').mockImplementationOnce(async (...args: Parameters<Services['repo']['update']>) => {
      await gate;
      return update(...args);
    });
    await userEvent.click(within(dataRows()[0]).getByRole('button', { name: /^金额/ }));
    await userEvent.clear(within(dataRows()[0]).getByRole('textbox', { name: '金额' }));
    await userEvent.type(within(dataRows()[0]).getByRole('textbox', { name: '金额' }), '1{Enter}');
    await userEvent.click(within(dataRows()[0]).getByRole('button', { name: /^备注/ }));
    await userEvent.type(within(dataRows()[0]).getByRole('textbox', { name: '备注' }), '乙{Enter}');
    release();
    await waitFor(async () => expect((await s.repo.get('record_rows', row.id))?.cells).toEqual({ [C_AMOUNT]: 1, [C_NOTE]: '乙' }));
    await waitFor(() => expect(within(dataRows()[0]).queryByRole('textbox')).toBeNull());
  });

  it('a cell being edited is saved when the page goes away without a blur', async () => {
    const t = await makeTable(s);
    const row = await s.repo.create('record_rows', { table_id: t.id, cells: {} });
    const view = render(<TodosPage services={s} onOpenDay={() => {}} />);
    await userEvent.click(screen.getByRole('tab', { name: '记录表' }));
    await userEvent.click(await screen.findByRole('button', { name: /购物/ }));
    await waitFor(() => expect(dataRows()).toHaveLength(1));
    await userEvent.click(within(dataRows()[0]).getByRole('button', { name: /^备注/ }));
    await userEvent.type(within(dataRows()[0]).getByRole('textbox', { name: '备注' }), '半截');
    view.unmount();
    await waitFor(async () => expect((await s.repo.get('record_rows', row.id))?.cells[C_NOTE]).toBe('半截'));
  });
});

it('a grid cell is named by its column and its value', async () => {
  const t = await makeTable(s);
  await s.repo.create('record_rows', { table_id: t.id, cells: { [C_AMOUNT]: 300 } });
  await openTable();
  await waitFor(() => expect(dataRows()).toHaveLength(1));
  expect(within(dataRows()[0]).getByRole('button', { name: '金额 $300' })).toBeInTheDocument();
  expect(within(dataRows()[0]).getByRole('button', { name: '备注（空）' })).toBeInTheDocument();
});

it('the row menu takes the focus, keeps Tab inside, and gives the focus back to ⋯ on Escape', async () => {
  const columns: RecordColumn[] = COLUMNS;
  const t = await makeTable(s, { columns });
  await s.repo.create('record_rows', { table_id: t.id, cells: {} });
  await openTable();
  await waitFor(() => expect(dataRows()).toHaveLength(1));
  const more = within(dataRows()[0]).getByRole('button', { name: '这一行的操作' });
  await userEvent.click(more);
  const menu = screen.getByRole('dialog', { name: '行操作' });
  expect(within(menu).getByRole('button', { name: '给这一行涂色' })).toHaveFocus();
  // 给这一行涂色, 删除这一行, 取消: Tab from the last wraps to the first, Shift+Tab from the first to the last.
  await userEvent.tab();
  await userEvent.tab();
  expect(within(menu).getByRole('button', { name: '取消' })).toHaveFocus();
  await userEvent.tab();
  expect(within(menu).getByRole('button', { name: '给这一行涂色' })).toHaveFocus();
  await userEvent.tab({ shift: true });
  expect(within(menu).getByRole('button', { name: '取消' })).toHaveFocus();
  // Opening the colours moves the focus to the first colour.
  await userEvent.click(within(menu).getByRole('button', { name: '给这一行涂色' }));
  expect(within(screen.getByRole('dialog', { name: '行操作' })).getByRole('button', { name: '绿色' })).toHaveFocus();
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(within(dataRows()[0]).getByRole('button', { name: '这一行的操作' })).toHaveFocus();
});

it('a bad number put back to the starting text closes the editor without the old 要填数字 message', async () => {
  const t = await makeTable(s);
  await s.repo.create('record_rows', { table_id: t.id, cells: { [C_AMOUNT]: 300 } });
  await s.db.raw.clear('queue');
  await openTable();
  await waitFor(() => expect(dataRows()).toHaveLength(1));
  await userEvent.click(within(dataRows()[0]).getByRole('button', { name: /^金额/ }));
  const input = within(dataRows()[0]).getByRole('textbox', { name: '金额' });
  await userEvent.type(input, 'x{Enter}');
  expect(screen.getByRole('alert')).toHaveTextContent('「金额」要填数字');
  await userEvent.type(input, '{Backspace}{Enter}');
  expect(within(dataRows()[0]).queryByRole('textbox')).toBeNull();
  expect(screen.queryByText('「金额」要填数字')).toBeNull();
  expect(await queuedOps(s)).toEqual([]);
});

describe('a long table', () => {
  const SHORT = [COLUMNS[0], COLUMNS[4]];

  it('shows the newest 200 rows; 显示更多 adds 200 more until all are shown', async () => {
    const t = await makeTable(s, { columns: SHORT });
    await manyRows(s, t.id, 450);
    await openTable();
    await waitFor(() => expect(dataRows()).toHaveLength(200));
    expect(within(dataRows()[0]).getByText('第449行')).toBeInTheDocument();
    expect(within(dataRows()[199]).getByText('第250行')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '显示更多' }));
    expect(dataRows()).toHaveLength(400);
    await userEvent.click(screen.getByRole('button', { name: '显示更多' }));
    expect(dataRows()).toHaveLength(450);
    expect(screen.queryByRole('button', { name: '显示更多' })).toBeNull();
  });

  it('a search hit on the 350th newest row is shown and marked', async () => {
    const t = await makeTable(s, { columns: SHORT });
    const rows = await manyRows(s, t.id, 450);
    render(<RecordTablePage services={s} tableId={t.id} focusRowId={rows[100].id} onBack={() => {}} />);
    await waitFor(() => expect(dataRows()).toHaveLength(400));
    expect(screen.getByText('第100行').closest('tr')).toHaveClass('focused');
    expect(screen.getByRole('button', { name: '显示更多' })).toBeInTheDocument();
  });

  it('opening and typing in one cell, or a sync status event, re-renders no other row', async () => {
    const t = await makeTable(s, { columns: SHORT });
    const rows = await manyRows(s, t.id, 3);
    await openTable();
    await waitFor(() => expect(dataRows()).toHaveLength(3));
    const rendered: string[] = [];
    gridRowRenderProbe.onRender = (id) => rendered.push(id);
    try {
      await userEvent.click(within(dataRows()[0]).getByRole('button', { name: /^备注/ }));
      await userEvent.type(within(dataRows()[0]).getByRole('textbox', { name: '备注' }), '加{Escape}');
      expect(rendered.length).toBeGreaterThan(0);
      expect(new Set(rendered)).toEqual(new Set([rows[2].id]));
      rendered.length = 0;
      await act(async () => {
        await s.engine.sync();
      });
      expect(rendered).toEqual([]);
    } finally {
      gridRowRenderProbe.onRender = null;
    }
  });
});
