// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import type { RecordRowRecord } from '../../src/domain/types';
import { valueOf } from '../../src/ui/RecordRowForm';
import { TodosPage } from '../../src/ui/TodosPage';
import { createTestServices } from '../helpers/ui-services';
import { C_AMOUNT, C_CODE, C_DATE, C_NOTE, C_STATUS, COLUMNS, makeTable, manyRows, queuedOps, rowsOf, S_WAIT, setWide } from '../helpers/records-ui';

// 2026-11-23 12:00 in Asia/Shanghai.
const NOW = '2026-11-23T04:00:00Z';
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

async function openTable(name = '购物') {
  render(<TodosPage services={s} onOpenDay={() => {}} />);
  await userEvent.click(screen.getByRole('tab', { name: '记录表' }));
  await userEvent.click(await screen.findByRole('button', { name: new RegExp(name) }));
  await screen.findByRole('heading', { name });
}

const cards = () => within(screen.getByRole('list', { name: '记录' })).queryAllByRole('button');
const form = () => screen.getByRole('dialog');

it('+ opens the form in column order: code chips fill the code, status buttons pick a status, the date defaults to today', async () => {
  const t = await makeTable(s);
  await openTable();
  await userEvent.click(screen.getByRole('button', { name: '添加一行' }));
  const f = screen.getByRole('dialog', { name: '新的一行' });
  const labels = [...f.querySelectorAll('.record-field-label')].map((el) => el.textContent);
  expect(labels).toEqual(['日期', '类型', '金额', '状态', '备注', '已付']);
  expect(within(f).getByLabelText('日期')).toHaveValue('2026-11-23');
  expect(within(f).getByLabelText('金额')).toHaveAttribute('inputmode', 'decimal');

  await userEvent.click(within(f).getByRole('button', { name: '2 食物' }));
  expect(within(f).getByLabelText('类型')).toHaveValue('2');
  expect(within(f).getByRole('button', { name: '2 食物' })).toHaveAttribute('aria-pressed', 'true');
  const wait = within(within(f).getByRole('group', { name: '状态' })).getByRole('button', { name: '等货' });
  expect(wait).toHaveClass('rec-orange');
  await userEvent.click(wait);
  expect(wait).toHaveAttribute('aria-pressed', 'true');
  await userEvent.type(within(f).getByLabelText('金额'), '12.5');
  await userEvent.click(within(f).getByRole('button', { name: '保存' }));

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const [row] = await rowsOf(s, t.id);
  expect(row.cells).toEqual({ [C_DATE]: '2026-11-23', [C_CODE]: '2', [C_AMOUNT]: 12.5, [C_STATUS]: S_WAIT });
  await waitFor(() => expect(cards().map((c) => c.textContent)).toEqual(['11月23日 · 2 食物 · $12.5 · 等货']));
});

it('a number that is not a number is not saved', async () => {
  const t = await makeTable(s);
  await openTable();
  await userEvent.click(screen.getByRole('button', { name: '添加一行' }));
  await userEvent.type(within(form()).getByLabelText('金额'), '12元');
  await userEvent.click(within(form()).getByRole('button', { name: '保存' }));
  expect(within(form()).getByRole('alert')).toHaveTextContent('「金额」要填数字');
  expect(await rowsOf(s, t.id)).toEqual([]);
});

it('the form saves only on 保存; closing with changes asks 放弃改动？', async () => {
  const t = await makeTable(s);
  const confirm = vi.spyOn(window, 'confirm');
  await openTable();

  // Unchanged: closes without asking (the default date is not a change).
  await userEvent.click(screen.getByRole('button', { name: '添加一行' }));
  await userEvent.click(within(form()).getByRole('button', { name: '取消' }));
  expect(confirm).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).toBeNull();

  await userEvent.click(screen.getByRole('button', { name: '添加一行' }));
  await userEvent.type(within(form()).getByLabelText('备注'), '还没保存');
  expect(await rowsOf(s, t.id)).toEqual([]);
  confirm.mockReturnValueOnce(false);
  await userEvent.click(within(form()).getByRole('button', { name: '取消' }));
  expect(confirm).toHaveBeenCalledWith('放弃改动？');
  expect(within(form()).getByLabelText('备注')).toHaveValue('还没保存');
  confirm.mockReturnValueOnce(true);
  await userEvent.keyboard('{Escape}');
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(await rowsOf(s, t.id)).toEqual([]);
});

it('the date default is the day the form was opened, even after midnight', async () => {
  const t = await makeTable(s);
  vi.setSystemTime('2026-11-23T15:59:00Z'); // 23:59 in Shanghai
  await openTable();
  await userEvent.click(screen.getByRole('button', { name: '添加一行' }));
  expect(within(form()).getByLabelText('日期')).toHaveValue('2026-11-23');
  vi.setSystemTime('2026-11-23T16:01:00Z'); // 00:01 the next day
  await userEvent.type(within(form()).getByLabelText('备注'), '跨过零点');
  expect(within(form()).getByLabelText('日期')).toHaveValue('2026-11-23');
  await userEvent.click(within(form()).getByRole('button', { name: '保存' }));
  await waitFor(async () => expect((await rowsOf(s, t.id))[0]?.cells[C_DATE]).toBe('2026-11-23'));
});

it('an unknown code is saved and shown grey with 添加到代号表, which adds it', async () => {
  const t = await makeTable(s);
  await openTable();
  await userEvent.click(screen.getByRole('button', { name: '添加一行' }));
  await userEvent.type(within(form()).getByLabelText('类型'), '9');
  expect(within(form()).getByRole('button', { name: '添加到代号表' })).toBeInTheDocument();
  await userEvent.click(within(form()).getByRole('button', { name: '保存' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await rowsOf(s, t.id))[0].cells[C_CODE]).toBe('9');

  const [card] = await waitFor(() => {
    const c = cards();
    expect(c).toHaveLength(1);
    return c;
  });
  expect(within(card).getByText('9')).toHaveClass('rec-gray');
  await userEvent.click(card);
  await userEvent.click(within(form()).getByRole('button', { name: '添加到代号表' }));
  await waitFor(async () => {
    const table = await s.repo.get('record_tables', t.id);
    expect(table?.columns.find((c) => c.id === C_CODE)?.legend).toEqual([
      { code: '1', label: '乐高' },
      { code: '2', label: '食物' },
      { code: '9', label: '' },
    ]);
  });
  await waitFor(() => expect(within(form()).queryByRole('button', { name: '添加到代号表' })).toBeNull());
  // The form stays open and the row is untouched.
  expect(within(form()).getByLabelText('类型')).toHaveValue('9');
});

it('tapping a card opens the form for that row; 删除 moves it to the trash; 涂色 paints the row', async () => {
  const t = await makeTable(s);
  const row = await s.repo.create('record_rows', { table_id: t.id, cells: { [C_DATE]: '2026-03-05', [C_CODE]: '1', [C_NOTE]: '旧备注' } });
  await openTable();
  const [card] = await within(screen.getByRole('list', { name: '记录' })).findAllByRole('button');
  await userEvent.click(card);
  const f = screen.getByRole('dialog', { name: '编辑这一行' });
  expect(within(f).getByLabelText('日期')).toHaveValue('2026-03-05');
  expect(within(f).getByLabelText('备注')).toHaveValue('旧备注');

  await userEvent.click(within(f).getByRole('button', { name: '涂色' }));
  await userEvent.click(within(f).getByRole('button', { name: '蓝色' }));
  await waitFor(async () => expect((await s.repo.get('record_rows', row.id))?.row_color).toBe('blue'));
  await waitFor(() => expect(cards()[0]).toHaveClass('rec-blue'));
  await userEvent.click(within(form()).getByRole('button', { name: '涂色' }));
  await userEvent.click(within(form()).getByRole('button', { name: '不涂色' }));
  await waitFor(async () => expect((await s.repo.get('record_rows', row.id))?.row_color).toBeNull());

  await userEvent.click(within(form()).getByRole('button', { name: '删除' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await s.repo.list('record_rows')).toEqual([]);
  expect((await s.repo.list('record_rows', { trashed: true })).map((r) => r.id)).toEqual([row.id]);
  await waitFor(() => expect(cards()).toHaveLength(0));
});

it('editing a row sends only the changed cells', async () => {
  const t = await makeTable(s);
  const row = await s.repo.create('record_rows', { table_id: t.id, cells: { [C_DATE]: '2026-03-05', [C_AMOUNT]: 300, [C_NOTE]: '旧备注' } });
  await s.db.raw.clear('queue');
  await openTable();
  await userEvent.click((await within(screen.getByRole('list', { name: '记录' })).findAllByRole('button'))[0]);
  const amount = within(form()).getByLabelText('金额');
  await userEvent.clear(amount);
  await userEvent.type(amount, '400');
  await userEvent.clear(within(form()).getByLabelText('备注'));
  await userEvent.click(within(form()).getByRole('button', { name: '保存' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const ops = await queuedOps(s);
  expect(ops).toHaveLength(1);
  expect(ops[0]).toMatchObject({ kind: 'update', id: row.id, fields: { cells: { [C_AMOUNT]: 400, [C_NOTE]: null } } });
  expect(Object.keys(ops[0].fields)).toEqual(['cells']);
  expect((await s.repo.get('record_rows', row.id))?.cells).toEqual({ [C_DATE]: '2026-03-05', [C_AMOUNT]: 400 });

  // Saving without a change writes nothing.
  await userEvent.click((await within(screen.getByRole('list', { name: '记录' })).findAllByRole('button'))[0]);
  await userEvent.click(within(form()).getByRole('button', { name: '保存' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await queuedOps(s)).toHaveLength(1);
});

it("a cell changed by a sync while the form was open is not overwritten by the form's old value on 保存", async () => {
  const t = await makeTable(s);
  const row = await s.repo.create('record_rows', { table_id: t.id, cells: { [C_AMOUNT]: 300, [C_NOTE]: '甲' } });
  await openTable();
  await userEvent.click((await within(screen.getByRole('list', { name: '记录' })).findAllByRole('button'))[0]);
  expect(within(form()).getByLabelText('金额')).toHaveValue('300');

  // Another device changed 金额; the pull writes without Repo.onChange and the engine tells its subscribers.
  const pulled: RecordRowRecord = { ...row, cells: { [C_AMOUNT]: 999, [C_NOTE]: '甲' }, rev: row.rev + 1 };
  await s.db.raw.put('record_rows', pulled);
  await act(async () => {
    await s.engine.sync();
  });

  const note = within(form()).getByLabelText('备注');
  await userEvent.clear(note);
  await userEvent.type(note, '乙');
  await userEvent.click(within(form()).getByRole('button', { name: '保存' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect((await s.repo.get('record_rows', row.id))?.cells).toEqual({ [C_AMOUNT]: 999, [C_NOTE]: '乙' });
});

it('an open form survives the phone being turned to a wide layout', async () => {
  const t = await makeTable(s);
  await openTable();
  await userEvent.click(screen.getByRole('button', { name: '添加一行' }));
  await userEvent.type(within(form()).getByLabelText('备注'), '转屏前写的');
  act(() => setWide(true));
  expect(screen.getByRole('table')).toBeInTheDocument();
  expect(within(form()).getByLabelText('备注')).toHaveValue('转屏前写的');
  await userEvent.click(within(form()).getByRole('button', { name: '保存' }));
  await waitFor(async () => expect((await rowsOf(s, t.id))[0]?.cells[C_NOTE]).toBe('转屏前写的'));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('the code chips are a group named after their column', async () => {
  await makeTable(s);
  await openTable();
  await userEvent.click(screen.getByRole('button', { name: '添加一行' }));
  const chips = within(form()).getByRole('group', { name: '类型的代号' });
  expect(within(chips).getAllByRole('button').map((b) => b.textContent)).toEqual(['1 乐高', '2 食物']);
});

it('a number is plain decimal digits: 0x10, 0b11, 1e3 and Infinity are not numbers', () => {
  const col = { id: C_AMOUNT, name: '金额', type: 'number' as const, hidden: false };
  for (const t of ['0x10', '0b11', '0o7', '1e3', 'Infinity', '-', '.', '1.2.3', '1 2']) {
    expect(valueOf(col, t), t).toEqual({ error: '「金额」要填数字' });
  }
  for (const [t, n] of [['12', 12], [' -3.5 ', -3.5], ['+2', 2], ['.5', 0.5], ['5.', 5], ['007', 7], ['0', 0]] as const) {
    expect(valueOf(col, t), t).toEqual({ value: n });
  }
});

it('with the form open on a wide screen, Escape in a grid cell or the grid row menu leaves the form open', async () => {
  const t = await makeTable(s);
  await s.repo.create('record_rows', { table_id: t.id, cells: { [C_NOTE]: '甲' } });
  await openTable();
  await userEvent.click(screen.getByRole('button', { name: '添加一行' }));
  await userEvent.type(within(form()).getByLabelText('备注'), '还没保存');
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  act(() => setWide(true));
  const row = () => within(screen.getByRole('table')).getAllByRole('row')[1];
  await waitFor(() => expect(row()).toBeInTheDocument());

  await userEvent.click(within(row()).getByRole('button', { name: /^金额/ }));
  await userEvent.keyboard('{Escape}');
  expect(within(row()).queryByRole('textbox')).toBeNull();
  expect(screen.getByRole('dialog', { name: '新的一行' })).toBeInTheDocument();

  await userEvent.click(within(row()).getByRole('button', { name: '这一行的操作' }));
  await userEvent.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: '行操作' })).toBeNull();
  expect(screen.getByRole('dialog', { name: '新的一行' })).toBeInTheDocument();
  expect(confirm).not.toHaveBeenCalled();
});

it('the cards show the newest 200 rows; 显示更多 adds 200 more', async () => {
  const t = await makeTable(s, { columns: [COLUMNS[0], COLUMNS[4]] });
  await manyRows(s, t.id, 250);
  await openTable();
  await waitFor(() => expect(cards()).toHaveLength(200));
  expect(cards()[0]).toHaveTextContent('第249行');
  await userEvent.click(screen.getByRole('button', { name: '显示更多' }));
  expect(cards()).toHaveLength(250);
  expect(screen.queryByRole('button', { name: '显示更多' })).toBeNull();
});
