// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import { Shell } from '../../src/ui/Shell';
import { createTestServices } from '../helpers/ui-services';

let s: Services;

beforeEach(async () => {
  s = await createTestServices();
  // jsdom has no scrollIntoView; opening a todo hit scrolls to it.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Only the debounce timer is faked; IndexedDB and React run on real scheduling. */
function fakeDebounce() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
}
async function elapse(ms = 150) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
/**
 * Waits for `check` to stop throwing, by turning the fake clock by 0 ms (fake-indexeddb schedules its work with
 * setTimeout) and yielding to the real event loop. No real time is waited for.
 */
async function until(check: () => void) {
  let last: unknown;
  for (let i = 0; i < 500; i++) {
    try {
      check();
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
function type(q: string) {
  fireEvent.change(screen.getByLabelText('搜索'), { target: { value: q } });
}
const panel = () => screen.getByRole('region', { name: '搜索结果' });

describe('search box and results', () => {
  it('typing shows grouped results after 150 ms; clearing or Esc goes back to the page', async () => {
    await s.repo.create('todos', { title: '写周报' });
    fakeDebounce();
    render(<Shell services={s} />);
    expect(screen.getByRole('tab', { name: '近期' })).toBeInTheDocument();
    type('周报');
    await elapse(149);
    expect(panel()).toBeInTheDocument();
    expect(within(panel()).queryByRole('heading', { name: '待办' })).toBeNull();
    await elapse(1);
    await until(() => expect(within(panel()).getByRole('heading', { name: '待办' })).toBeInTheDocument());
    expect(screen.queryByRole('tab', { name: '近期' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '清空搜索' }));
    expect(screen.getByLabelText('搜索')).toHaveValue('');
    expect(screen.queryByRole('region', { name: '搜索结果' })).toBeNull();
    expect(screen.getByRole('tab', { name: '近期' })).toBeInTheDocument();

    type('周报');
    await elapse();
    await until(() => within(panel()).getByRole('heading', { name: '待办' }));
    fireEvent.keyDown(screen.getByLabelText('搜索'), { key: 'Escape' });
    expect(screen.getByLabelText('搜索')).toHaveValue('');
    expect(screen.queryByRole('region', { name: '搜索结果' })).toBeNull();
  });

  it('a search that fails says so in the panel; the next one that works shows its results', async () => {
    await s.repo.create('todos', { title: '写周报' });
    const real = s.repo.search.bind(s.repo);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const search = vi.spyOn(s.repo, 'search').mockRejectedValueOnce(new Error('boom'));
    fakeDebounce();
    render(<Shell services={s} />);
    type('周报');
    await elapse();
    await until(() => expect(within(panel()).getByText('搜索出错了，请重试')).toBeInTheDocument());
    expect(errors).toHaveBeenCalled();
    search.mockImplementation(real);
    type('写周报');
    await elapse();
    await until(() => within(panel()).getByRole('heading', { name: '待办' }));
    expect(within(panel()).queryByText('搜索出错了，请重试')).toBeNull();
  });

  it('a query of only spaces shows no panel', async () => {
    render(<Shell services={s} />);
    type('   ');
    expect(screen.queryByRole('region', { name: '搜索结果' })).toBeNull();
  });

  it('groups appear in the order 待办 目标 日历 备忘 笔记 日记, each with at most 20 and 还有 N 条 that expands', async () => {
    await s.repo.create('notes', { kind: 'note', title: 'x笔记' });
    await s.repo.create('notes', { kind: 'memo', body: 'x备忘' });
    await s.repo.create('events', { title: 'x事项', starts_at: '2026-11-20', all_day: true });
    await s.repo.create('todos', { kind: 'goal', title: 'x目标' });
    await s.repo.create('journal', { date: '2026-11-30', body: 'x日记' });
    for (let i = 0; i < 22; i++) await s.repo.create('todos', { title: `x待办${i}` });
    fakeDebounce();
    render(<Shell services={s} />);
    type('x');
    await elapse();
    await until(() => within(panel()).getByRole('heading', { name: '日记' }));
    const heads = within(panel()).getAllByRole('heading').map((h) => h.textContent);
    expect(heads).toEqual(['待办', '目标', '日历', '备忘', '笔记', '日记']);
    const todos = within(panel()).getByRole('region', { name: '待办' });
    expect(within(todos).getAllByRole('listitem')).toHaveLength(20);
    fireEvent.click(within(todos).getByRole('button', { name: '还有 2 条' }));
    await elapse(0);
    await until(() => expect(within(within(panel()).getByRole('region', { name: '待办' })).getAllByRole('listitem')).toHaveLength(22));
    expect(within(panel()).queryByRole('button', { name: /还有/ })).toBeNull();
  });

  it('hits are highlighted with mark in the title and the snippet', async () => {
    await s.repo.create('todos', { title: 'ＰＷＡ 部署', note: '先把 ＰＷＡ 的缓存清掉' });
    fakeDebounce();
    render(<Shell services={s} />);
    type('pwa');
    await elapse();
    await until(() => within(panel()).getByRole('heading', { name: '待办' }));
    const marks = panel().querySelectorAll('mark');
    expect(marks.length).toBeGreaterThanOrEqual(2);
    for (const m of marks) expect(m.textContent).toBe('ＰＷＡ');
    expect(panel().querySelector('.search-title mark')).not.toBeNull();
    expect(panel().querySelector('.search-snippet mark')).not.toBeNull();
  });

  it('never parses a hit as HTML', async () => {
    await s.repo.create('todos', { title: '<b>粗</b>体 <img src=x>' });
    fakeDebounce();
    render(<Shell services={s} />);
    type('粗');
    await elapse();
    await until(() => within(panel()).getByRole('heading', { name: '待办' }));
    expect(panel().querySelector('b, img')).toBeNull();
    expect(panel()).toHaveTextContent('<b>粗</b>体 <img src=x>');
  });

  it('shows 没有找到 when nothing matches', async () => {
    await s.repo.create('todos', { title: '写周报' });
    fakeDebounce();
    render(<Shell services={s} />);
    type('不存在的词');
    await elapse();
    await until(() => expect(within(panel()).getByText('没有找到')).toBeInTheDocument());
  });

  it('the results follow the data: a hit deleted while the panel is open disappears', async () => {
    const a = await s.repo.create('todos', { title: '甲 待办' });
    await s.repo.create('todos', { title: '乙 待办' });
    fakeDebounce();
    render(<Shell services={s} />);
    type('待办');
    await elapse();
    await until(() => within(panel()).getByText(/乙/));
    expect(within(panel()).getByText(/甲/)).toBeInTheDocument();
    await act(async () => {
      await s.repo.remove('todos', a.id);
    });
    await elapse();
    await until(() => expect(within(panel()).queryByText(/甲/)).toBeNull());
    expect(within(panel()).getByText(/乙/)).toBeInTheDocument();
  });

  it('done and archived hits are labelled 已完成 and 已归档', async () => {
    await s.repo.create('todos', { title: '收尾 待办', done: true });
    await s.repo.create('notes', { kind: 'note', title: '收尾 笔记', archived: true });
    await s.repo.create('notes', { kind: 'note', title: '收尾 另一篇' });
    fakeDebounce();
    render(<Shell services={s} />);
    type('收尾');
    await elapse();
    await until(() => within(panel()).getByRole('heading', { name: '笔记' }));
    expect(within(within(panel()).getByRole('region', { name: '待办' })).getByText('已完成')).toBeInTheDocument();
    const notes = within(panel()).getByRole('region', { name: '笔记' });
    expect(within(notes).getAllByText('已归档')).toHaveLength(1);
  });

  it('clicking a hit closes the panel and keeps the text; focusing the box shows it again', async () => {
    await s.repo.create('todos', { title: '写周报' });
    fakeDebounce();
    render(<Shell services={s} />);
    type('周报');
    await elapse();
    await until(() => within(panel()).getByRole('button', { name: /写周报/ }));
    fireEvent.click(within(panel()).getByRole('button', { name: /写周报/ }));
    expect(screen.queryByRole('region', { name: '搜索结果' })).toBeNull();
    expect(screen.getByLabelText('搜索')).toHaveValue('周报');
    fireEvent.focus(screen.getByLabelText('搜索'));
    // The last result is there at once, before any new search.
    expect(within(panel()).getByRole('heading', { name: '待办' })).toBeInTheDocument();
  });

  it('keeps the page mounted under the panel: tab and typed text survive a search and Esc', async () => {
    await s.repo.create('todos', { title: '写周报' });
    fakeDebounce();
    render(<Shell services={s} />);
    fireEvent.click(screen.getByRole('tab', { name: '目标' }));
    fireEvent.change(screen.getByLabelText('新目标'), { target: { value: '半截目标' } });
    type('周报');
    await elapse();
    await until(() => within(panel()).getByRole('heading', { name: '待办' }));
    fireEvent.keyDown(screen.getByLabelText('搜索'), { key: 'Escape' });
    expect(screen.queryByRole('region', { name: '搜索结果' })).toBeNull();
    expect(screen.getByRole('tab', { name: '目标' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByLabelText('新目标')).toHaveValue('半截目标');
    expect(screen.getByLabelText('新目标')).toBeVisible();
  });

  it('a slow search for an older query does not replace the newer result', async () => {
    await s.repo.create('todos', { title: '甲事' });
    await s.repo.create('todos', { title: '乙事' });
    const real = s.repo.search.bind(s.repo);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.spyOn(s.repo, 'search').mockImplementation(async (q, o) => {
      const r = await real(q, o);
      if (q === '甲') await gate;
      return r;
    });
    fakeDebounce();
    render(<Shell services={s} />);
    type('甲');
    await elapse();
    type('乙');
    await elapse();
    await until(() => within(panel()).getByRole('button', { name: /乙事/ }));
    release();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await new Promise((r) => setImmediate(r));
    expect(within(panel()).getByRole('button', { name: /乙事/ })).toBeInTheDocument();
    expect(within(panel()).queryByRole('button', { name: /甲事/ })).toBeNull();
  });

  it('a query change after expanding a group waits the 150 ms again', async () => {
    for (let i = 0; i < 22; i++) await s.repo.create('todos', { title: `x待办${i}` });
    fakeDebounce();
    render(<Shell services={s} />);
    type('x');
    await elapse();
    await until(() => within(panel()).getByRole('button', { name: '还有 2 条' }));
    fireEvent.click(within(panel()).getByRole('button', { name: '还有 2 条' }));
    await until(() => expect(within(panel()).getAllByRole('listitem')).toHaveLength(22));
    const spy = vi.spyOn(s.repo, 'search');
    type('x待办1');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(spy).not.toHaveBeenCalled();
    await elapse(50);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
