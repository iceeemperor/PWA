// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import { addDays, deviceToday } from '../../src/domain/time';
import { Shell } from '../../src/ui/Shell';
import { C_AMOUNT, C_CODE, C_NOTE, makeTable, setWide } from '../helpers/records-ui';
import { createTestServices } from '../helpers/ui-services';

let s: Services;
let scrolled: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  s = await createTestServices();
  // jsdom has no scrollIntoView.
  scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled as unknown as Element['scrollIntoView'];
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Only the timers are faked (search debounce, autosave, highlight); IndexedDB and React run on real scheduling. */
function fakeTimers() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}
async function elapse(ms = 150) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
/** Waits for `check` to pass, turning the fake clock by 0 ms (fake-indexeddb runs on setTimeout); no real time is waited. */
async function until(check: () => unknown) {
  let last: unknown;
  for (let i = 0; i < 500; i++) {
    try {
      await check();
      return;
    } catch (e) {
      last = e;
    }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await new Promise((r) => setImmediate(r));
  }
  throw last;
}
const box = () => screen.getByLabelText('搜索');
const panel = () => screen.getByRole('region', { name: '搜索结果' });
const nav = (name: string) => within(screen.getByRole('navigation', { name: '主导航' })).getByRole('button', { name });

/** Searches `q` (or shows the panel again when the box already holds it) and clicks the hit whose name matches `hit`. */
async function openHit(q: string, hit: RegExp) {
  if ((box() as HTMLInputElement).value === q) fireEvent.focus(box());
  else fireEvent.change(box(), { target: { value: q } });
  await elapse();
  await until(() => within(panel()).getByRole('button', { name: hit }));
  fireEvent.click(within(panel()).getByRole('button', { name: hit }));
  expect(screen.queryByRole('region', { name: '搜索结果' })).toBeNull();
}

describe('opening a search hit', () => {
  it('a todo hit opens 待办 → 近期 with that todo in its editor, turning on 显示已完成 for a done one', async () => {
    await s.repo.create('todos', { title: '写周报' });
    await s.repo.create('todos', { title: '旧周报', done: true });
    fakeTimers();
    render(<Shell services={s} />);
    fireEvent.click(nav('日历'));

    await openHit('周报', /写周报/);
    await until(() => expect(within(screen.getByRole('form', { name: '编辑待办' })).getByLabelText('标题')).toHaveValue('写周报'));
    expect(nav('待办')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('tab', { name: '近期' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('显示已完成')).not.toBeChecked();
    expect(scrolled).toHaveBeenCalledWith({ block: 'center' });
    expect(scrolled.mock.contexts.at(-1)).toBe(screen.getByRole('form', { name: '编辑待办' }).closest('li'));

    // From the 目标 tab, a done todo: back to 近期 with 显示已完成 on.
    fireEvent.click(screen.getByRole('tab', { name: '目标' }));
    await openHit('周报', /旧周报/);
    await until(() => expect(within(screen.getByRole('form', { name: '编辑待办' })).getByLabelText('标题')).toHaveValue('旧周报'));
    expect(screen.getByRole('tab', { name: '近期' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('显示已完成')).toBeChecked();
    expect(screen.getAllByRole('form', { name: '编辑待办' })).toHaveLength(1);
  });

  it('a goal hit opens 目标 and marks that card for 2 s, opening 已完成的目标 for a done goal', async () => {
    await s.repo.create('todos', { kind: 'goal', title: '跑步计划' });
    await s.repo.create('todos', { kind: 'goal', title: '吉他计划', done: true });
    fakeTimers();
    render(<Shell services={s} />);
    const card = (title: string) => screen.getByRole('heading', { name: title }).closest('article') as HTMLElement;

    await openHit('计划', /吉他计划/);
    await until(() => expect(card('吉他计划')).toHaveClass('flash'));
    expect(screen.getByRole('tab', { name: '目标' })).toHaveAttribute('aria-selected', 'true');
    expect(card('吉他计划').closest('details')).toHaveProperty('open', true);
    expect(card('跑步计划')).not.toHaveClass('flash');
    expect(scrolled.mock.contexts.at(-1)).toBe(card('吉他计划'));
    await elapse(1999);
    expect(card('吉他计划')).toHaveClass('flash');
    await elapse(1);
    expect(card('吉他计划')).not.toHaveClass('flash');

    // The same hit again marks it again.
    await openHit('计划', /吉他计划/);
    await until(() => expect(card('吉他计划')).toHaveClass('flash'));
  });

  it('an event hit opens the calendar on its start day with the event editor; a repeating one opens the series', async () => {
    await s.repo.create('events', { title: '体检 预约', starts_at: '2026-11-20', all_day: true });
    await s.repo.create('events', { title: '晨跑 预约', starts_at: '2026-11-01', all_day: true, rrule: 'FREQ=DAILY;INTERVAL=1' });
    fakeTimers();
    render(<Shell services={s} />);

    await openHit('预约', /体检/);
    await until(() => expect(screen.getByRole('dialog', { name: '编辑事项' })).toBeInTheDocument());
    expect(nav('日历')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { name: '11月20日' })).toBeInTheDocument();
    expect(screen.getByDisplayValue('体检 预约')).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('dialog', { name: '编辑事项' })).getByRole('button', { name: '取消' }));

    await openHit('预约', /晨跑/);
    await until(() => expect(screen.getByDisplayValue('晨跑 预约')).toBeInTheDocument());
    expect(screen.getByRole('heading', { name: '11月1日' })).toBeInTheDocument();
    // The series: the form shows the event's own start, not one occurrence's day.
    expect(within(screen.getByRole('dialog', { name: '编辑事项' })).getByDisplayValue('2026-11-01')).toBeInTheDocument();
  });

  it('an event deleted after the search leaves the calendar on its day without an editor', async () => {
    const e = await s.repo.create('events', { title: '体检', starts_at: '2026-11-20', all_day: true });
    fakeTimers();
    const errors = vi.spyOn(console, 'error');
    render(<Shell services={s} />);
    fireEvent.change(box(), { target: { value: '体检' } });
    await elapse();
    await until(() => within(panel()).getByRole('button', { name: /体检/ }));
    await act(async () => {
      await s.repo.remove('events', e.id);
    });
    fireEvent.click(within(panel()).getByRole('button', { name: /体检/ }));
    await until(() => expect(nav('日历')).toHaveAttribute('aria-current', 'page'));
    expect(screen.getByRole('heading', { name: '11月20日' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '编辑事项' })).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });

  it('a memo hit opens 备忘 with that memo in its editor, showing archived ones when needed', async () => {
    await s.repo.create('notes', { kind: 'memo', body: '买牛奶 清单' });
    await s.repo.create('notes', { kind: 'memo', body: '买面包 清单', archived: true });
    fakeTimers();
    render(<Shell services={s} />);

    await openHit('清单', /买牛奶/);
    await until(() => expect(within(screen.getByRole('dialog', { name: '编辑备忘' })).getByLabelText('备忘内容')).toHaveValue('买牛奶 清单'));
    expect(nav('备忘')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByLabelText('显示归档')).not.toBeChecked();

    // Another memo while the editor is open: the editor shows that one.
    await openHit('清单', /买面包/);
    await until(() => expect(within(screen.getByRole('dialog', { name: '编辑备忘' })).getByLabelText('备忘内容')).toHaveValue('买面包 清单'));
    expect(screen.getByLabelText('显示归档')).toBeChecked();
    expect(screen.getAllByRole('dialog', { name: '编辑备忘' })).toHaveLength(1);
  });

  it('a note hit opens the note; a journal hit opens 日记 on that day', async () => {
    await s.repo.create('notes', { kind: 'note', title: '读书 笔记', body: '正文' });
    await s.repo.create('journal', { date: '2026-11-30', body: '读书 一小时' });
    fakeTimers();
    render(<Shell services={s} />);

    await openHit('读书', /读书 笔记/);
    await until(() => expect(screen.getByLabelText('标题')).toHaveValue('读书 笔记'));
    expect(nav('笔记')).toHaveAttribute('aria-current', 'page');

    await openHit('读书', /2026-11-30/);
    await until(() => expect(nav('日记')).toHaveAttribute('aria-current', 'page'));
    expect(screen.getByLabelText('日期')).toHaveValue('2026-11-30');
  });

  it('opening a hit while a note has unsaved text saves that text first', async () => {
    const n = await s.repo.create('notes', { kind: 'note', title: '草稿', body: '旧' });
    await s.repo.create('todos', { title: '写周报' });
    fakeTimers();
    render(<Shell services={s} />);
    fireEvent.click(nav('笔记'));
    await until(() => screen.getByRole('button', { name: /草稿/ }));
    fireEvent.click(screen.getByRole('button', { name: /草稿/ }));
    // A note with text opens in preview: 编辑 shows the body field.
    await until(() => screen.getByRole('button', { name: '编辑' }));
    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    await until(() => expect(screen.getByLabelText('正文')).toHaveValue('旧'));
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '没等自动保存' } });

    // The 0.8 s autosave never runs: the clock only moves the 150 ms of the search.
    fireEvent.change(box(), { target: { value: '周报' } });
    await elapse();
    await until(() => within(panel()).getByRole('button', { name: /写周报/ }));
    expect((await s.repo.get('notes', n.id))?.body).toBe('旧');
    fireEvent.click(within(panel()).getByRole('button', { name: /写周报/ }));
    await until(async () => expect((await s.repo.get('notes', n.id))?.body).toBe('没等自动保存'));
    await until(() => expect(screen.getByRole('form', { name: '编辑待办' })).toBeInTheDocument());
  });

  it('after opening a hit the query stays; focusing the box shows the results again', async () => {
    await s.repo.create('notes', { kind: 'note', title: '读书 笔记' });
    fakeTimers();
    render(<Shell services={s} />);
    await openHit('读书', /读书 笔记/);
    await until(() => expect(nav('笔记')).toHaveAttribute('aria-current', 'page'));
    expect(box()).toHaveValue('读书');
    fireEvent.focus(box());
    expect(within(panel()).getByRole('button', { name: /读书 笔记/ })).toBeInTheDocument();
  });

  it('a hit does not stay: leaving 待办 and coming back from the navigation does not open it again', async () => {
    await s.repo.create('todos', { title: '写周报' });
    fakeTimers();
    render(<Shell services={s} />);
    await openHit('周报', /写周报/);
    await until(() => screen.getByRole('form', { name: '编辑待办' }));
    fireEvent.click(nav('日历'));
    fireEvent.click(nav('待办'));
    await until(() => screen.getByRole('button', { name: '写周报' }));
    await elapse(0);
    expect(screen.queryByRole('form', { name: '编辑待办' })).toBeNull();
  });
});

describe('record hits', () => {
  afterEach(() => setWide(false));

  it('a record hit opens 待办 → 记录表 → that table, with the row form (narrow) or the row marked (wide)', async () => {
    const t = await makeTable(s);
    const row = await s.repo.create('record_rows', { table_id: t.id, cells: { [C_CODE]: '1', [C_AMOUNT]: 30, [C_NOTE]: '城堡' } });
    await s.repo.create('record_rows', { table_id: t.id, cells: { [C_CODE]: '2', [C_AMOUNT]: 5 } });
    setWide(false);
    fakeTimers();
    render(<Shell services={s} />);
    fireEvent.click(nav('日历'));

    // The panel lists it under 记录表, titled by the table, with the row summary.
    fireEvent.change(box(), { target: { value: '购物 乐高' } });
    await elapse();
    await until(() => within(panel()).getByRole('heading', { name: '记录表' }));
    expect(within(panel()).getByRole('button', { name: /购物.*1 乐高 · \$30 · 城堡/ })).toBeInTheDocument();

    await openHit('购物 乐高', /1 乐高/);
    await until(() => expect(screen.getByRole('dialog', { name: '编辑这一行' })).toBeInTheDocument());
    expect(nav('待办')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('tab', { name: '记录表' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: '购物' })).toBeInTheDocument();
    expect(within(screen.getByRole('dialog', { name: '编辑这一行' })).getByDisplayValue('城堡')).toBeInTheDocument();

    // Wide: the grid, with that row marked and scrolled to.
    fireEvent.click(within(screen.getByRole('dialog', { name: '编辑这一行' })).getByRole('button', { name: '取消' }));
    act(() => setWide(true));
    fireEvent.click(nav('日历'));
    await openHit('购物 乐高', /1 乐高/);
    await until(() => expect(document.querySelector('tr.focused')).not.toBeNull());
    expect(document.querySelectorAll('tr.focused')).toHaveLength(1);
    expect(within(document.querySelector('tr.focused') as HTMLElement).getByText('城堡')).toBeInTheDocument();
    expect(scrolled.mock.contexts.at(-1)).toBe(document.querySelector('tr.focused'));
    expect(screen.queryByRole('dialog', { name: '编辑这一行' })).toBeNull();
    expect(document.querySelector('tr.focused')).toBe(screen.getAllByRole('row').find((tr) => within(tr).queryByText('城堡'))!);
    expect((await s.repo.get('record_rows', row.id))?.cells).toEqual({ [C_CODE]: '1', [C_AMOUNT]: 30, [C_NOTE]: '城堡' });
  });

  it('a table hit (a query only in the table name) opens that table without a row', async () => {
    const t = await makeTable(s);
    await s.repo.create('record_rows', { table_id: t.id, cells: { [C_CODE]: '1' } });
    await makeTable(s, { name: '读书' });
    setWide(false);
    fakeTimers();
    render(<Shell services={s} />);
    await openHit('购物', /购物/);
    await until(() => expect(screen.getByRole('heading', { name: '购物' })).toBeInTheDocument());
    expect(screen.getByRole('tab', { name: '记录表' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('dialog')).toBeNull();
    // Leaving 待办 and coming back from the navigation does not open the table again: 待办 mounts afresh on 近期.
    fireEvent.click(nav('日历'));
    fireEvent.click(nav('待办'));
    await until(() => screen.getByRole('tab', { name: '近期' }));
    await elapse(0);
    expect(screen.getByRole('tab', { name: '近期' })).toHaveAttribute('aria-selected', 'true');
  });
});

describe('record hits that are gone by the time they are clicked', () => {
  afterEach(() => setWide(false));

  it('a hit whose table is trashed after the search opens 待办 as it was, not the table', async () => {
    const t = await makeTable(s);
    await s.repo.create('record_rows', { table_id: t.id, cells: { [C_CODE]: '1', [C_NOTE]: '城堡' } });
    setWide(false);
    fakeTimers();
    render(<Shell services={s} />);
    fireEvent.click(nav('日历'));
    fireEvent.change(box(), { target: { value: '城堡' } });
    await elapse();
    await until(() => within(panel()).getByRole('button', { name: /城堡/ }));
    await s.repo.remove('record_tables', t.id);
    // Clicked before the panel searches again.
    fireEvent.click(within(panel()).getByRole('button', { name: /城堡/ }));
    await until(() => expect(nav('待办')).toHaveAttribute('aria-current', 'page'));
    await elapse(0);
    await until(() => expect(screen.getByRole('tab', { name: '近期' })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.queryByRole('heading', { name: '购物' })).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a hit whose row is trashed after the search opens its table; restoring the row later opens no form', async () => {
    const t = await makeTable(s);
    const row = await s.repo.create('record_rows', { table_id: t.id, cells: { [C_CODE]: '1', [C_NOTE]: '城堡' } });
    await s.repo.create('record_rows', { table_id: t.id, cells: { [C_NOTE]: '别的' } });
    setWide(false);
    fakeTimers();
    render(<Shell services={s} />);
    fireEvent.change(box(), { target: { value: '城堡' } });
    await elapse();
    await until(() => within(panel()).getByRole('button', { name: /城堡/ }));
    await s.repo.remove('record_rows', row.id);
    fireEvent.click(within(panel()).getByRole('button', { name: /城堡/ }));
    await until(() => expect(screen.getByRole('heading', { name: '购物' })).toBeInTheDocument());
    await until(() => screen.getByText('别的'));
    await elapse(0);
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => {
      await s.repo.restore('record_rows', row.id);
    });
    await until(() => screen.getByText('城堡'));
    await elapse(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('leaving the search panel by other ways', () => {
  it('a nav tap, 去导出 and the conflict 查看 close the panel and show their page', async () => {
    await s.repo.create('todos', { title: '写周报' });
    const base = s.engine.status();
    vi.spyOn(s.engine, 'status').mockReturnValue({ ...base, notices: { copies: 1, lost: 0 } });
    fakeTimers();
    render(<Shell services={s} />);
    const showPanel = async () => {
      fireEvent.change(box(), { target: { value: box().getAttribute('value') === '周报' ? '周报 ' : '周报' } });
      await elapse();
      await until(() => within(panel()).getByRole('button', { name: /写周报/ }));
    };

    await showPanel();
    fireEvent.click(nav('日历'));
    expect(screen.queryByRole('region', { name: '搜索结果' })).toBeNull();
    expect(nav('日历')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: '今天' })).toBeVisible();
    expect(box()).toHaveValue('周报');

    await showPanel();
    await until(() => screen.getByRole('button', { name: '去导出' }));
    fireEvent.click(screen.getByRole('button', { name: '去导出' }));
    expect(screen.queryByRole('region', { name: '搜索结果' })).toBeNull();
    expect(nav('设置')).toHaveAttribute('aria-current', 'page');

    await showPanel();
    fireEvent.click(screen.getByRole('button', { name: '查看' }));
    expect(screen.queryByRole('region', { name: '搜索结果' })).toBeNull();
    expect(nav('笔记')).toHaveAttribute('aria-current', 'page');
  });

  it('a nav tap wins over a slow event hit opened just before', async () => {
    await s.repo.create('events', { title: '体检', starts_at: '2026-11-20', all_day: true });
    fakeTimers();
    render(<Shell services={s} />);
    fireEvent.change(box(), { target: { value: '体检' } });
    await elapse();
    await until(() => within(panel()).getByRole('button', { name: /体检/ }));
    fireEvent.click(within(panel()).getByRole('button', { name: /体检/ }));
    // The event read is still in flight.
    fireEvent.click(nav('日记'));
    await elapse(0);
    await elapse(0);
    expect(nav('日记')).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('dialog', { name: '编辑事项' })).toBeNull();
  });

  it('Esc in the search box does not cancel a memo being edited behind the panel', async () => {
    await s.repo.create('notes', { kind: 'memo', body: '买牛奶' });
    fakeTimers();
    render(<Shell services={s} />);
    await openHit('牛奶', /买牛奶/);
    await until(() => screen.getByLabelText('备忘内容'));
    fireEvent.change(screen.getByLabelText('备忘内容'), { target: { value: '买牛奶 还没保存' } });
    fireEvent.focus(box());
    expect(panel()).toBeInTheDocument();
    fireEvent.keyDown(box(), { key: 'Escape' });
    expect(screen.queryByRole('region', { name: '搜索结果' })).toBeNull();
    expect(screen.getByLabelText('备忘内容')).toHaveValue('买牛奶 还没保存');
  });

  it('a non-event hit closes an event editor left open', async () => {
    await s.repo.create('events', { title: '体检 预约', starts_at: '2026-11-20', all_day: true });
    await s.repo.create('notes', { kind: 'note', title: '预约 笔记' });
    fakeTimers();
    render(<Shell services={s} />);
    await openHit('预约', /体检/);
    await until(() => screen.getByRole('dialog', { name: '编辑事项' }));
    await openHit('预约', /预约 笔记/);
    await until(() => expect(screen.getByLabelText('标题')).toHaveValue('预约 笔记'));
    expect(screen.queryByRole('dialog', { name: '编辑事项' })).toBeNull();
  });
});

describe('hits outside the default views', () => {
  it('a todo due beyond the 近期 window opens in its editor and is scrolled to', async () => {
    await s.repo.create('todos', { title: '远期 周报', due_date: addDays(deviceToday(), 30) });
    fakeTimers();
    render(<Shell services={s} />);
    await openHit('周报', /远期 周报/);
    await until(() => expect(within(screen.getByRole('form', { name: '编辑待办' })).getByLabelText('标题')).toHaveValue('远期 周报'));
    expect(scrolled.mock.contexts.at(-1)).toBe(screen.getByRole('form', { name: '编辑待办' }).closest('li'));
  });

  it('a todo deleted after the search leaves nothing pending: restoring it later does not pop its editor open', async () => {
    const t = await s.repo.create('todos', { title: '写周报' });
    fakeTimers();
    render(<Shell services={s} />);
    fireEvent.click(nav('日历'));
    fireEvent.change(box(), { target: { value: '周报' } });
    await elapse();
    await until(() => within(panel()).getByRole('button', { name: /写周报/ }));
    fireEvent.click(within(panel()).getByRole('button', { name: /写周报/ }));
    await act(async () => {
      await s.repo.remove('todos', t.id);
    });
    await until(() => expect(screen.getByText('近期没有待办')).toBeInTheDocument());
    await act(async () => {
      await s.repo.restore('todos', t.id);
    });
    await until(() => screen.getByRole('button', { name: '写周报' }));
    expect(screen.queryByRole('form', { name: '编辑待办' })).toBeNull();
  });

  it('a timed event opens the calendar on its day in the device zone, and its hit shows that day', async () => {
    // 23:30 in New York is 12:30 the next day in Shanghai (the test device zone).
    await s.repo.create('events', { title: '越洋 电话', all_day: false, starts_at: '2026-11-20T23:30', tz: 'America/New_York' });
    fakeTimers();
    render(<Shell services={s} />);
    fireEvent.change(box(), { target: { value: '越洋' } });
    await elapse();
    await until(() => within(panel()).getByRole('button', { name: /越洋 电话/ }));
    expect(within(panel()).getByRole('button', { name: /越洋 电话/ })).toHaveTextContent('2026-11-21');
    fireEvent.click(within(panel()).getByRole('button', { name: /越洋 电话/ }));
    await until(() => screen.getByRole('dialog', { name: '编辑事项' }));
    expect(screen.getByRole('heading', { name: '11月21日' })).toBeInTheDocument();
  });
});
