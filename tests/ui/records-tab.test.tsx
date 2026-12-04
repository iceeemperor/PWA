// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import type { RecordColumn, RecordRowRecord } from '../../src/domain/types';
import { TodosPage } from '../../src/ui/TodosPage';
import { createTestServices } from '../helpers/ui-services';
import { C_AMOUNT, C_CODE, C_DATE, C_NOTE, C_PAID, C_STATUS, COLUMNS, makeTable, rowsOf, S_DONE, setWide } from '../helpers/records-ui';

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

const renderPage = () => render(<TodosPage services={s} onOpenDay={() => {}} />);

async function openRecordsTab() {
  renderPage();
  await userEvent.click(screen.getByRole('tab', { name: '记录表' }));
}

/** The names of the listed tables, in order. */
function listedNames(): string[] {
  const list = screen.getByRole('list', { name: '记录表列表' });
  return within(list)
    .getAllByRole('listitem')
    .map((li) => li.querySelector('.record-table-name')?.textContent ?? '');
}

it('待办 has a third tab 记录表 listing tables with row count and 最近记录 (latest date-column value, else latest created_at), newest first, and editing an old row does not reorder; 新建记录表 creates one', async () => {
  const shop = await makeTable(s, { name: '购物' });
  await s.repo.create('record_rows', { table_id: shop.id, cells: { [C_DATE]: '2026-03-05', [C_AMOUNT]: 300 } });
  const old = await s.repo.create('record_rows', { table_id: shop.id, cells: { [C_DATE]: '2026-01-01', [C_AMOUNT]: 5 } });
  vi.setSystemTime('2026-11-01T04:00:00Z');
  // No date column: its newest row's created_at (local date) counts.
  const plain = await makeTable(s, { name: '想法', columns: [{ id: C_NOTE, name: '内容', type: 'text', hidden: false }] });
  await s.repo.create('record_rows', { table_id: plain.id, cells: { [C_NOTE]: '一个想法' } });
  // A trashed row does not count.
  const gone = await s.repo.create('record_rows', { table_id: plain.id, cells: { [C_NOTE]: '删掉的' } });
  await s.repo.remove('record_rows', gone.id);
  vi.setSystemTime(NOW);
  // No rows: no 最近记录, listed last.
  await makeTable(s, { name: '空表' });

  await openRecordsTab();
  expect(screen.getByRole('tab', { name: '记录表' })).toHaveAttribute('aria-selected', 'true');
  await waitFor(() => expect(listedNames()).toEqual(['想法', '购物', '空表']));
  const items = within(screen.getByRole('list', { name: '记录表列表' })).getAllByRole('listitem');
  expect(items[0]).toHaveTextContent('1 行');
  expect(items[0]).toHaveTextContent('最近记录 11月1日');
  expect(items[1]).toHaveTextContent('2 行');
  expect(items[1]).toHaveTextContent('最近记录 3月5日');
  expect(items[2]).toHaveTextContent('0 行');
  expect(items[2]).not.toHaveTextContent('最近记录');

  // Editing the amount of an old row keeps the order; changing its date reorders.
  await s.repo.update('record_rows', old.id, { cells: { [C_AMOUNT]: 6 } });
  await waitFor(() => expect(listedNames()).toEqual(['想法', '购物', '空表']));
  await s.repo.update('record_rows', old.id, { cells: { [C_DATE]: '2026-11-20' } });
  await waitFor(() => expect(listedNames()).toEqual(['购物', '想法', '空表']));
  expect(within(screen.getByRole('list', { name: '记录表列表' })).getAllByRole('listitem')[0]).toHaveTextContent('最近记录 11月20日');

  // 新建记录表: a blank name does nothing; a name creates the table and opens it.
  await userEvent.click(screen.getByRole('button', { name: '新建记录表' }));
  expect((await s.repo.list('record_tables')).length).toBe(3);
  await userEvent.type(screen.getByLabelText('新记录表的名字'), '读书');
  await userEvent.click(screen.getByRole('button', { name: '新建记录表' }));
  await waitFor(async () => expect((await s.repo.list('record_tables')).map((t) => t.name)).toContain('读书'));
  expect(await screen.findByRole('heading', { name: '读书' })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '返回记录表列表' }));
  await waitFor(() => expect(listedNames()).toContain('读书'));
});

it('a table shows its rows as cards on a narrow screen, with the row summary and coloured status tags', async () => {
  const t = await makeTable(s);
  await s.repo.create('record_rows', { table_id: t.id, cells: { [C_DATE]: '2026-03-05', [C_CODE]: '1', [C_AMOUNT]: 300, [C_STATUS]: S_DONE } });
  await s.repo.create('record_rows', { table_id: t.id, cells: { [C_DATE]: '2026-03-07', [C_CODE]: '2', [C_AMOUNT]: 12 }, row_color: 'yellow' });
  // A row of another table is not shown.
  const other = await makeTable(s, { name: '别的' });
  await s.repo.create('record_rows', { table_id: other.id, cells: { [C_CODE]: '1', [C_AMOUNT]: 999 } });

  await openRecordsTab();
  await userEvent.click(await screen.findByRole('button', { name: /购物/ }));
  expect(await screen.findByRole('heading', { name: '购物' })).toBeInTheDocument();
  expect(screen.queryByRole('table')).toBeNull();
  const cards = await within(screen.getByRole('list', { name: '记录' })).findAllByRole('button');
  expect(cards.map((c) => c.textContent)).toEqual(['3月7日 · 2 食物 · $12', '3月5日 · 1 乐高 · $300 · 已到']);
  expect(within(cards[1]).getByText('已到')).toHaveClass('rec-tag', 'rec-green');
  expect(cards[0]).toHaveClass('rec-yellow');
  expect(cards[1].className).not.toMatch(/rec-(green|red|blue|yellow|orange|purple|gray|teal)/);
});

it('the sum shows at the top with its unit when a sum column is set', async () => {
  const t = await makeTable(s, { sum: C_AMOUNT });
  await s.repo.create('record_rows', { table_id: t.id, cells: { [C_AMOUNT]: 300 } });
  await s.repo.create('record_rows', { table_id: t.id, cells: { [C_AMOUNT]: 0.1 } });
  await s.repo.create('record_rows', { table_id: t.id, cells: { [C_AMOUNT]: 0.2 } });
  await s.repo.create('record_rows', { table_id: t.id, cells: { [C_NOTE]: '没填金额' } });
  const trashed = await s.repo.create('record_rows', { table_id: t.id, cells: { [C_AMOUNT]: 1000 } });
  await s.repo.remove('record_rows', trashed.id);
  const plain = await makeTable(s, { name: '不合计' });

  await openRecordsTab();
  await userEvent.click(await screen.findByRole('button', { name: /购物/ }));
  expect(await screen.findByText('$300.3')).toBeInTheDocument();
  expect(screen.getByText('$300.3').closest('.record-sum')).toHaveTextContent('合计 $300.3');

  await userEvent.click(screen.getByRole('button', { name: '返回记录表列表' }));
  await userEvent.click(await screen.findByRole('button', { name: new RegExp(plain.name) }));
  expect(await screen.findByRole('heading', { name: '不合计' })).toBeInTheDocument();
  expect(document.querySelector('.record-sum')).toBeNull();
});

it('cards and grid survive a column changed to another type, a hidden column, and an unknown status', async () => {
  // 金额 was turned into a date column on another device, 备注 was deleted, and the status option is gone.
  const columns: RecordColumn[] = COLUMNS.map((c) => {
    if (c.id === C_AMOUNT) return { ...c, type: 'date' };
    if (c.id === C_NOTE) return { ...c, hidden: true };
    if (c.id === C_STATUS) return { ...c, options: [] };
    return c;
  });
  const t = await makeTable(s, { columns, sum: C_AMOUNT });
  const row = await s.repo.create('record_rows', {
    table_id: t.id,
    cells: { [C_DATE]: '2026-03-05', [C_AMOUNT]: 300, [C_STATUS]: S_DONE, [C_NOTE]: '看不见', [C_CODE]: 7 },
  });

  await openRecordsTab();
  await userEvent.click(await screen.findByRole('button', { name: /购物/ }));
  const [card] = await within(await screen.findByRole('list', { name: '记录' })).findAllByRole('button');
  expect(card.textContent).toBe('3月5日 · 7 · 300 · 未知状态');
  expect(within(card).getByText('300')).toHaveClass('rec-tag', 'rec-gray', 'rec-raw');
  expect(within(card).getByText('7')).toHaveClass('rec-raw');
  expect(within(card).getByText('未知状态')).toHaveClass('rec-gray');
  // The sum column is no longer a number column: no sum.
  expect(document.querySelector('.record-sum')).toBeNull();

  // The form opens on it and saving another cell keeps every odd value.
  await userEvent.click(card);
  const form = await screen.findByRole('dialog', { name: '编辑这一行' });
  expect(within(form).queryByLabelText('备注')).toBeNull();
  expect(within(form).queryByRole('button', { name: '添加到代号表' })).toBeNull();
  await userEvent.click(within(form).getByRole('checkbox', { name: '已付' }));
  await userEvent.click(within(form).getByRole('button', { name: '保存' }));
  await waitFor(async () => expect((await rowsOf(s, t.id))[0].cells).toEqual({ ...row.cells, [C_PAID]: true }));

  // Colour names this app does not know (as a newer version on another device might write; pulled, not validated)
  // count as no colour, on the card and in the grid.
  const pulled = { ...(await rowsOf(s, t.id))[0], cell_colors: { [C_DATE]: 'not-a-colour' }, row_color: 'mauve' } as unknown as RecordRowRecord;
  await s.db.raw.put('record_rows', pulled);
  await act(async () => {
    await s.engine.sync();
  });
  const [card2] = within(screen.getByRole('list', { name: '记录' })).getAllByRole('button');
  expect(card2.className).toBe('record-card');
  expect(within(card2).getByText('3月5日').className).toBe('');

  act(() => setWide(true));
  await userEvent.click(screen.getByRole('button', { name: '返回记录表列表' }));
  await userEvent.click(await screen.findByRole('button', { name: /购物/ }));
  const grid = await screen.findByRole('table');
  expect(within(grid).queryByRole('columnheader', { name: '备注' })).toBeNull();
  const [, dataRow] = await waitFor(() => {
    const r = within(grid).getAllByRole('row');
    expect(r).toHaveLength(2);
    return r;
  });
  expect(dataRow.className).toBe('');
  expect(within(dataRow).getByRole('button', { name: /^日期/ }).closest('td')?.className).toBe('');
  expect(within(dataRow).getByText('300')).toHaveClass('rec-raw');
  expect(within(dataRow).getByText('未知状态')).toBeInTheDocument();
  expect(within(dataRow).getByText('7')).toHaveClass('rec-raw');
  expect(within(dataRow).queryByRole('button', { name: '添加到代号表' })).toBeNull();
  expect(within(dataRow).getByRole('checkbox', { name: '已付' })).toBeChecked();
});
