// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import type { RecordColumn } from '../../src/domain/types';
import { TodosPage } from '../../src/ui/TodosPage';
import { createTestServices } from '../helpers/ui-services';
import { C_AMOUNT, C_CODE, C_DATE, COLUMNS, setWide } from '../helpers/records-ui';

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

// 类型 with a third code for refunds.
const columns: RecordColumn[] = COLUMNS.map((c) =>
  c.id === C_CODE ? { ...c, legend: [...c.legend!, { code: '3', label: '退款' }] } : c,
);

async function makeChartTable(chart: { group?: string | null; date?: string | null; period?: 'week' | 'month' }) {
  return s.repo.create('record_tables', {
    name: '购物',
    columns,
    chart: { sum_column: C_AMOUNT, group_column: chart.group ?? null, date_column: chart.date ?? null, period: chart.period ?? 'month' },
  });
}

async function addRows(tableId: string, rows: Record<string, unknown>[]) {
  for (const cells of rows) await s.repo.create('record_rows', { table_id: tableId, cells: cells as Record<string, string | number> });
}

async function openTable() {
  render(<TodosPage services={s} onOpenDay={() => {}} />);
  await userEvent.click(screen.getByRole('tab', { name: '记录表' }));
  await userEvent.click(await screen.findByRole('button', { name: /购物/ }));
  await screen.findByRole('heading', { name: '购物' });
}

/** Each legend item as [name, percentage, amount]. */
function legend(): string[][] {
  const list = screen.getByRole('list', { name: '分类合计' });
  return within(list)
    .getAllByRole('listitem')
    .map((li) => ['.donut-name', '.donut-share', '.donut-amount'].map((sel) => li.querySelector(sel)?.textContent ?? ''));
}

it('donut: one slice per positive group; the list has 名称 百分比 and the amount in smaller text, biggest first', async () => {
  const t = await makeChartTable({ group: C_CODE });
  await addRows(t.id, [{ [C_CODE]: '2', [C_AMOUNT]: 100 }, { [C_CODE]: '1', [C_AMOUNT]: 300 }, { [C_CODE]: '2', [C_AMOUNT]: 50 }, { [C_CODE]: '9', [C_AMOUNT]: 50 }, { [C_CODE]: '1' }]);
  await openTable();

  const donut = await screen.findByRole('img', { name: /^圆环图/ });
  expect(donut.getAttribute('aria-label')).toBe('圆环图：1 乐高 60% $300，2 食物 30% $150，未定义：9 10% $50');
  const slices = donut.querySelectorAll('.donut-slice');
  expect(slices).toHaveLength(3);
  expect([...slices].map((c) => c.getAttribute('class'))).toEqual(['donut-slice slice-green', 'donut-slice slice-red', 'donut-slice slice-gray']);
  expect(legend()).toEqual([
    ['1 乐高', '60%', '$300'],
    ['2 食物', '30%', '$150'],
    ['未定义：9', '10%', '$50'],
  ]);
  expect(screen.getAllByRole('listitem').find((li) => li.textContent?.startsWith('未定义'))?.querySelector('.donut-name')).toHaveClass('rec-raw');
  expect(screen.queryByText('没有可以画的数')).toBeNull();
  // Without a group column there is no donut.
  await s.repo.update('record_tables', t.id, { chart: { ...t.chart, group_column: null } });
  await waitFor(() => expect(screen.queryByRole('img', { name: /^圆环图/ })).toBeNull());
});

it('donut: a negative group is listed as −$30 without a percentage and without a slice', async () => {
  const t = await makeChartTable({ group: C_CODE });
  await addRows(t.id, [{ [C_CODE]: '1', [C_AMOUNT]: 300 }, { [C_CODE]: '3', [C_AMOUNT]: -30 }, { [C_CODE]: '2', [C_AMOUNT]: 0.1 }, { [C_CODE]: '2', [C_AMOUNT]: 0.2 }, { [C_CODE]: '2', [C_AMOUNT]: -0.3 }]);
  await openTable();
  const donut = await screen.findByRole('img', { name: /^圆环图/ });
  expect(donut.querySelectorAll('.donut-slice')).toHaveLength(1);
  // 2 食物 adds up to 0: neither drawn nor listed.
  expect(legend()).toEqual([
    ['1 乐高', '100%', '$300'],
    ['3 退款', '', '−$30'],
  ]);
  expect(document.querySelector('.record-sum')).toHaveTextContent('合计 $270');
});

it('donut: nothing positive shows the list and 没有可以画的数', async () => {
  const t = await makeChartTable({ group: C_CODE });
  await addRows(t.id, [{ [C_CODE]: '3', [C_AMOUNT]: -30 }, { [C_AMOUNT]: -5 }]);
  await openTable();
  expect(await screen.findByText('没有可以画的数')).toBeInTheDocument();
  expect(screen.queryByRole('img', { name: /^圆环图/ })).toBeNull();
  expect(legend()).toEqual([
    ['未分类', '', '−$5'],
    ['3 退款', '', '−$30'],
  ]);
});

it('donut: the list is to the right on a wide screen and below on a narrow one', async () => {
  const t = await makeChartTable({ group: C_CODE });
  await addRows(t.id, [{ [C_CODE]: '1', [C_AMOUNT]: 300 }]);
  await openTable();
  const box = (await screen.findByRole('img', { name: /^圆环图/ })).closest('.donut')!;
  expect(box).toHaveClass('donut-below');
  // The ring comes first in the DOM, the list after it (below, or to its right).
  expect(box.firstElementChild?.tagName.toLowerCase()).toBe('svg');
  act(() => setWide(true));
  await waitFor(() => expect(screen.getByRole('img', { name: /^圆环图/ }).closest('.donut')).toHaveClass('donut-side'));
});

it('bars: 12 periods with paging back; a negative period draws below the zero line in a lighter colour', async () => {
  const t = await makeChartTable({ date: C_DATE });
  await addRows(t.id, [
    { [C_DATE]: '2026-11-05', [C_AMOUNT]: 100 },
    { [C_DATE]: '2026-11-20', [C_AMOUNT]: 20 },
    { [C_DATE]: '2026-10-01', [C_AMOUNT]: -40 },
    { [C_DATE]: '2025-11-10', [C_AMOUNT]: 70 },
    // No date: not in the bars.
    { [C_AMOUNT]: 1000 },
  ]);
  await openTable();

  const chart = () => screen.getByRole('img', { name: /^柱状图/ });
  await screen.findByRole('img', { name: /^柱状图/ });
  const bars = () => [...chart().querySelectorAll('rect.bar')];
  const titles = () => bars().map((b) => b.querySelector('title')?.textContent);
  expect(bars()).toHaveLength(12);
  expect(titles()[0]).toBe('2025年12月 $0');
  expect(titles().slice(-2)).toEqual(['2026年10月 −$40', '2026年11月 $120']);
  expect(chart().getAttribute('aria-label')).toMatch(/^柱状图：2025年12月 \$0，/);

  const zero = Number(chart().querySelector('.bar-zero')!.getAttribute('y1'));
  const [oct, nov] = bars().slice(-2);
  expect(oct).toHaveClass('bar-neg');
  expect(Number(oct.getAttribute('y'))).toBe(zero);
  expect(Number(oct.getAttribute('height'))).toBeGreaterThan(0);
  expect(nov).not.toHaveClass('bar-neg');
  expect(Number(nov.getAttribute('y')) + Number(nov.getAttribute('height'))).toBeCloseTo(zero, 1);
  // Taller for the bigger amount.
  expect(Number(nov.getAttribute('height'))).toBeCloseTo(3 * Number(oct.getAttribute('height')), 1);

  expect(screen.getByRole('button', { name: '后 12 个月' })).toBeDisabled();
  await userEvent.click(screen.getByRole('button', { name: '前 12 个月' }));
  expect(titles()[0]).toBe('2024年12月 $0');
  expect(titles()[11]).toBe('2025年11月 $70');
  await userEvent.click(screen.getByRole('button', { name: '后 12 个月' }));
  expect(titles()[11]).toBe('2026年11月 $120');

  // Weeks start on Monday; the last bar is the week of today (Mon 2026-11-23).
  await s.repo.update('record_tables', t.id, { chart: { ...t.chart, period: 'week' } });
  await waitFor(() => expect(titles()[11]).toBe('11月23日那周 $0'));
  expect(titles()[10]).toBe('11月16日那周 $20');
  expect(screen.getByRole('button', { name: '前 12 周' })).toBeEnabled();
});

/** Every attribute of every element in the page's SVGs. */
function svgAttributes(): string[] {
  return [...document.querySelectorAll('svg, svg *')].flatMap((el) => [...el.attributes].map((a) => `${a.name}=${a.value}`));
}

it('a total that overflows is listed but not drawn, and no NaN reaches the SVGs', async () => {
  const t = await makeChartTable({ group: C_CODE, date: C_DATE });
  await addRows(t.id, [
    { [C_CODE]: '2', [C_DATE]: '2026-10-05', [C_AMOUNT]: 1e308 },
    { [C_CODE]: '2', [C_DATE]: '2026-10-06', [C_AMOUNT]: 1e308 },
    { [C_CODE]: '1', [C_DATE]: '2026-11-05', [C_AMOUNT]: 100 },
  ]);
  await openTable();
  const donut = await screen.findByRole('img', { name: /^圆环图/ });
  expect(donut.querySelectorAll('.donut-slice')).toHaveLength(1);
  expect(legend()).toEqual([
    ['2 食物', '', '$∞'],
    ['1 乐高', '100%', '$100'],
  ]);
  const bars = [...screen.getByRole('img', { name: /^柱状图/ }).querySelectorAll('rect.bar')];
  expect(bars).toHaveLength(11);
  expect(bars.map((b) => b.querySelector('title')?.textContent)).not.toContain('2026年10月 $∞');
  expect(svgAttributes().filter((a) => /NaN|Infinity/.test(a))).toEqual([]);
});

/** The bar chart's zero line and the bottom of its plot (the viewBox height less the label band). */
function zeroLine() {
  const chart = screen.getByRole('img', { name: /^柱状图/ });
  const zero = Number(chart.querySelector('.bar-zero')!.getAttribute('y1'));
  const bars = [...chart.querySelectorAll('rect.bar')];
  return { zero, bars };
}

it('bars: all zero puts the zero line at the bottom', async () => {
  const t = await makeChartTable({ date: C_DATE });
  await addRows(t.id, [{ [C_DATE]: '2026-11-05', [C_AMOUNT]: 0 }]);
  await openTable();
  await screen.findByRole('img', { name: /^柱状图/ });
  const { zero, bars } = zeroLine();
  // Every bar is flat and sits on the line, which is below the whole plot area.
  for (const b of bars) {
    expect(Number(b.getAttribute('height'))).toBe(0);
    expect(Number(b.getAttribute('y'))).toBe(zero);
  }
  expect(zero).toBe(158);
});

it('bars: only negative periods hang from a zero line at the top', async () => {
  const t = await makeChartTable({ date: C_DATE });
  await addRows(t.id, [{ [C_DATE]: '2026-11-05', [C_AMOUNT]: -40 }, { [C_DATE]: '2026-09-05', [C_AMOUNT]: -10 }]);
  await openTable();
  await screen.findByRole('img', { name: /^柱状图/ });
  const { zero, bars } = zeroLine();
  expect(zero).toBe(8);
  const [sep, , nov] = bars.slice(-3);
  for (const b of [sep, nov]) {
    expect(b).toHaveClass('bar-neg');
    expect(Number(b.getAttribute('y'))).toBe(zero);
  }
  expect(Number(nov.getAttribute('height'))).toBeCloseTo(150, 5);
  expect(Number(sep.getAttribute('height'))).toBeCloseTo(37.5, 5);
});

it('bars: only positive periods stand on a zero line at the bottom', async () => {
  const t = await makeChartTable({ date: C_DATE });
  await addRows(t.id, [{ [C_DATE]: '2026-11-05', [C_AMOUNT]: 40 }, { [C_DATE]: '2026-09-05', [C_AMOUNT]: 10 }]);
  await openTable();
  await screen.findByRole('img', { name: /^柱状图/ });
  const { zero, bars } = zeroLine();
  expect(zero).toBe(158);
  const [sep, , nov] = bars.slice(-3);
  for (const b of [sep, nov]) {
    expect(b).not.toHaveClass('bar-neg');
    expect(Number(b.getAttribute('y')) + Number(b.getAttribute('height'))).toBeCloseTo(zero, 5);
  }
  expect(Number(nov.getAttribute('height'))).toBeCloseTo(150, 5);
  expect(Number(sep.getAttribute('height'))).toBeCloseTo(37.5, 5);
});
