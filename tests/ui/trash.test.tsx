// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Services } from '../../src/app/services';
import { buildAgenda } from '../../src/agenda/agenda';
import { occurrences } from '../../src/calendar/expand';
import { eventsByDay } from '../../src/calendar/month';
import { setOccurrence } from '../../src/calendar/occurrence-writes';
import { PurgedRecordError } from '../../src/data/repo';
import { Settings } from '../../src/ui/Settings';
import { TrashSection, daysUntilPurge } from '../../src/ui/TrashSection';
import { C_AMOUNT, C_CODE, makeTable } from '../helpers/records-ui';
import { createTestServices } from '../helpers/ui-services';

let services: Services;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-11-23T04:00:00Z');
  services = await createTestServices();
  vi.spyOn(services.engine, 'sync').mockResolvedValue({ outcome: 'ok', pushed: 0, dropped: 0, failed: 0, pulled: 0, conflicts: 0, copies: 0, lost: 0 });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** Creates a record and puts it in the trash with a chosen deleted_at. */
async function trash(t: 'todos' | 'events' | 'notes', fields: Record<string, unknown>, deletedAt: string, extra: Record<string, unknown> = {}) {
  const rec = await services.repo.create(t, fields as never);
  const stored = await services.db.raw.get(t, rec.id);
  await services.db.raw.put(t, { ...stored!, deleted_at: deletedAt, ...extra });
  return rec;
}

describe('daysUntilPurge', () => {
  it('never goes below 0', () => expect(daysUntilPurge('2026-10-01T00:00:00Z', new Date('2026-11-23T04:00:00Z'))).toBe(0));
  it('is 30 on the day of deletion', () => expect(daysUntilPurge('2026-11-23T01:00:00Z', new Date('2026-11-23T04:00:00Z'))).toBe(30));
  it('clamps a future deleted_at to 30', () => expect(daysUntilPurge('2026-12-25T00:00:00Z', new Date('2026-11-23T04:00:00Z'))).toBe(30));
  it('returns 30 for an invalid date', () => expect(daysUntilPurge('not a date', new Date('2026-11-23T04:00:00Z'))).toBe(30));
  it('counts whole days', () => expect(daysUntilPurge('2026-11-13T04:00:01Z', new Date('2026-11-23T04:00:00Z'))).toBe(21));
});

describe('TrashSection journal', () => {
  const writeText = vi.fn<(t: string) => Promise<void>>();
  const NEW_ID = '33333333-3333-4333-8333-333333333333';
  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });
  async function trashedDay(date: string, body: string) {
    const r = await services.repo.create('journal', { date, body });
    await services.repo.remove('journal', r.id);
    return r;
  }

  it('lists journal entries by date with their first line; 展开 shows the text and 复制 copies it', async () => {
    await trashedDay('2026-11-10', '好天气\n# 第二行');
    render(<TrashSection services={services} />);
    expect(await screen.findByText('日记')).toBeTruthy();
    expect(screen.getByTestId('trash-journal-title').textContent).toBe('2026-11-10 好天气');
    expect(screen.queryByTestId('trash-journal-body')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: '展开' }));
    expect(screen.getByTestId('trash-journal-body').textContent).toBe('好天气\n# 第二行');
    await userEvent.click(screen.getByRole('button', { name: '复制' }));
    expect(writeText).toHaveBeenCalledWith('好天气\n# 第二行');
    expect(await screen.findByText('已复制')).toBeTruthy();
  });

  it('已复制 clears after about 2 s, and when another trash action runs', async () => {
    await trashedDay('2026-11-10', 'x');
    render(<TrashSection services={services} />);
    await screen.findByRole('button', { name: '复制' });
    // Fake timers only after the first read, so the queries' own polling keeps real timers.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime('2026-11-23T04:00:00Z');
    const click = async (name: string) => {
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name }));
      });
    };
    await click('复制');
    expect(screen.getByText('已复制')).toBeTruthy();
    await act(async () => { vi.advanceTimersByTime(2100); });
    expect(screen.queryByText('已复制')).toBeNull();
    await click('复制');
    expect(screen.getByText('已复制')).toBeTruthy();
    await click('展开');
    expect(screen.queryByText('已复制')).toBeNull();
  });

  it('复制 says so when the clipboard refuses', async () => {
    await trashedDay('2026-11-10', 'x');
    writeText.mockRejectedValue(new Error('no'));
    render(<TrashSection services={services} />);
    await userEvent.click(await screen.findByRole('button', { name: '复制' }));
    expect(await screen.findByText('复制失败')).toBeTruthy();
  });

  it('恢复 is refused with the message when the day already has an entry, and works when it does not', async () => {
    const old = await trashedDay('2026-11-10', '旧的');
    await services.repo.create('journal', { date: '2026-11-10', body: '新的' }, { id: NEW_ID });
    render(<TrashSection services={services} />);
    await userEvent.click(await screen.findByRole('button', { name: '恢复' }));
    const msg = '这一天已经有日记了，不能恢复。可以展开查看旧内容并复制';
    // Shown on the refused entry itself: a message at the top of a long trash is easy to miss.
    const shown = await screen.findByText(msg);
    expect(shown.closest('li')?.textContent).toContain('旧的');
    expect((await services.repo.get('journal', old.id))!.deleted_at).not.toBeNull();
    // The day is free again: the old entry comes back.
    await services.repo.remove('journal', NEW_ID);
    const buttons = await screen.findAllByRole('button', { name: '恢复' });
    await userEvent.click(buttons.find((b) => b.closest('li')?.textContent?.includes('旧的'))!);
    await waitFor(async () => expect((await services.repo.get('journal', old.id))!.deleted_at).toBeNull());
    await waitFor(() => expect(screen.queryByText(msg)).toBeNull());
  });
});

describe('TrashSection', () => {
  it('the trash lists 备忘 and 笔记 with their text, and restores them', async () => {
    await trash('notes', { kind: 'memo', body: '买牛奶\n第二行' }, '2026-11-20T04:00:00Z');
    await trash('notes', { kind: 'memo', body: '' }, '2026-11-19T04:00:00Z');
    await trash('notes', { kind: 'note', title: '计划', body: '## 正文' }, '2026-11-18T04:00:00Z');
    await trash('notes', { kind: 'note', body: '## 没标题的笔记\n更多' }, '2026-11-17T04:00:00Z');
    await trash('notes', { kind: 'note', title: '', body: '' }, '2026-11-16T04:00:00Z');
    render(<TrashSection services={services} />);
    await screen.findByText('买牛奶');
    expect(screen.getByText('备忘')).toBeTruthy();
    expect(screen.getByText('笔记')).toBeTruthy();
    expect(screen.getAllByTestId('trash-memo-title').map((n) => n.textContent)).toEqual(['买牛奶', '无标题']);
    expect(screen.getAllByTestId('trash-note-title').map((n) => n.textContent)).toEqual(['计划', '没标题的笔记', '无标题']);
    expect(screen.queryByText('回收站是空的')).toBeNull();
    const row = screen.getByText('买牛奶').closest('li')!;
    await userEvent.click(within(row).getByRole('button', { name: '恢复' }));
    await waitFor(async () => expect((await services.repo.list('notes')).map((n) => n.body)).toEqual(['买牛奶\n第二行']));
    await waitFor(() => expect(screen.queryByText('买牛奶')).toBeNull());
  });

  it('a purged note shows 已被永久清除 when restored', async () => {
    await trash('notes', { kind: 'note', title: '没了' }, '2026-11-20T04:00:00Z');
    render(<TrashSection services={services} />);
    await screen.findByText('没了');
    vi.spyOn(services.repo, 'restore').mockRejectedValue(new PurgedRecordError('gone'));
    await userEvent.click(screen.getByRole('button', { name: '恢复' }));
    expect(await screen.findByText('已被永久清除')).toBeTruthy();
  });

  it('lists trashed todos and events under 待办 and 日历, with days left, newest first', async () => {
    await trash('todos', { title: '旧待办' }, '2026-11-13T04:00:00Z');
    await trash('todos', { title: '新待办' }, '2026-11-20T04:00:00Z');
    await trash('todos', { title: '一个目标', kind: 'goal' }, '2026-11-18T04:00:00Z');
    await trash('events', { title: '会议', starts_at: '2026-12-01' }, '2026-11-23T01:00:00Z');
    render(<TrashSection services={services} />);
    await screen.findByText('旧待办');
    expect(screen.getByText('待办')).toBeTruthy();
    expect(screen.getByText('日历')).toBeTruthy();
    expect(screen.getByText('还剩 20 天')).toBeTruthy();
    expect(screen.getByText('还剩 30 天')).toBeTruthy();
    expect(screen.getByText('11月13日')).toBeTruthy();
    const todoTitles = screen.getAllByTestId('trash-todo-title').map((n) => n.textContent);
    expect(todoTitles).toEqual(['新待办', '一个目标', '旧待办']);
    expect(screen.getByText('目标')).toBeTruthy();
    expect(screen.getByText('删除的内容在这里保留 30 天，之后永久清除')).toBeTruthy();
  });

  it('shows 还剩 30 天 for a future deleted_at', async () => {
    await trash('todos', { title: '未来' }, '2026-12-25T00:00:00Z');
    render(<TrashSection services={services} />);
    await screen.findByText('未来');
    expect(screen.getByText('还剩 30 天')).toBeTruthy();
  });

  it('keeps an invalid deleted_at listed and restorable, with no NaN', async () => {
    const rec = await trash('todos', { title: '坏日期' }, 'garbage');
    const { container } = render(<TrashSection services={services} />);
    await screen.findByText('坏日期');
    expect(container.textContent).not.toContain('NaN');
    await userEvent.click(screen.getByRole('button', { name: '恢复' }));
    await waitFor(() => expect(screen.queryByText('坏日期')).toBeNull());
    expect((await services.repo.get('todos', rec.id))!.deleted_at).toBeNull();
  });

  it('shows 无标题 and 即将清除', async () => {
    await trash('todos', { title: 'x' }, '2026-10-24T03:00:00Z', { title: '' });
    render(<TrashSection services={services} />);
    expect(await screen.findByText('无标题')).toBeTruthy();
    expect(screen.getByText('即将清除')).toBeTruthy();
  });

  it('恢复 brings a record back and it leaves the list', async () => {
    const rec = await trash('todos', { title: '要恢复' }, '2026-11-13T04:00:00Z');
    render(<TrashSection services={services} />);
    await screen.findByText('要恢复');
    const btn = screen.getByRole('button', { name: '恢复' });
    expect(btn.className).toContain('restore');
    await userEvent.click(btn);
    await waitFor(() => expect(screen.queryByText('要恢复')).toBeNull());
    expect((await services.repo.get('todos', rec.id))!.deleted_at).toBeNull();
    expect(await screen.findByText('回收站是空的')).toBeTruthy();
  });

  it('tombstones are not listed; an empty trash says 回收站是空的', async () => {
    await trash('todos', { title: '已清除' }, '2026-11-13T04:00:00Z', { purged_at: '2026-11-20T00:00:00Z' });
    render(<TrashSection services={services} />);
    expect(await screen.findByText('回收站是空的')).toBeTruthy();
    expect(screen.queryByText('已清除')).toBeNull();
  });

  it('says 已被永久清除 when the record was purged meanwhile, and does not crash', async () => {
    await trash('todos', { title: '快没了' }, '2026-11-13T04:00:00Z');
    vi.spyOn(services.repo, 'restore').mockRejectedValue(new PurgedRecordError('gone'));
    render(<TrashSection services={services} />);
    await userEvent.click(await screen.findByRole('button', { name: '恢复' }));
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByText('已被永久清除')).toBeTruthy();
  });

  it('shows the generic text for other failures', async () => {
    await trash('todos', { title: 'x' }, '2026-11-13T04:00:00Z');
    vi.spyOn(services.repo, 'restore').mockRejectedValue(new Error('boom'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<TrashSection services={services} />);
    await userEvent.click(await screen.findByRole('button', { name: '恢复' }));
    expect(await screen.findByText('操作失败，请重试')).toBeTruthy();
  });

  describe('cancelled occurrences (仅删除这一次)', () => {
    const DAILY = { title: '晨会', all_day: true, starts_at: '2026-11-20', ends_at: null, tz: null, rrule: 'FREQ=DAILY;INTERVAL=1', important: true };
    const TZ = 'Asia/Shanghai';
    async function cancelled(date: string, patch: Record<string, unknown> = {}) {
      const e = await services.repo.create('events', DAILY as never);
      const o = occurrences(e, [], date, date)[0];
      await setOccurrence(services.repo, o, { cancelled: true, ...patch });
      return e;
    }
    async function visible(date: string) {
      const events = await services.repo.list('events');
      const ov = await services.repo.list('event_overrides');
      const inMonth = eventsByDay(events, ov, [date], TZ).get(date)!.some((x) => x.occurrence.occurrenceDate === date);
      const ag = buildAgenda([], events, ov, { now: new Date(), tz: TZ, mode: 'date', showDone: true });
      const inAgenda = [...ag.groups.flatMap((g) => g.items), ...ag.done].some((i) => i.occurrence?.occurrenceDate === date);
      return { inMonth, inAgenda };
    }

    it('lists one under 日历 as 「<title> · M月D日（仅这一次）」 with no days left; 恢复 brings it back in the month view and 近期', async () => {
      const e = await cancelled('2026-11-25', { title: '特别晨会' });
      expect(await visible('2026-11-25')).toEqual({ inMonth: false, inAgenda: false });
      render(<TrashSection services={services} />);
      const row = (await screen.findByText('特别晨会 · 11月25日（仅这一次）')).closest('li')!;
      expect(screen.getByRole('heading', { name: '日历' })).toBeTruthy();
      expect(within(row).queryByText(/还剩|即将清除/)).toBeNull();
      expect(screen.queryByText('回收站是空的')).toBeNull();
      await userEvent.click(within(row).getByRole('button', { name: '恢复' }));
      await waitFor(() => expect(screen.queryByText(/仅这一次/)).toBeNull());
      expect(await screen.findByText('回收站是空的')).toBeTruthy();
      const list = await services.repo.list('event_overrides');
      expect(list).toEqual([expect.objectContaining({ event_id: e.id, occurrence_date: '2026-11-25', cancelled: false, title: null })]);
      expect(await visible('2026-11-25')).toEqual({ inMonth: true, inAgenda: true });
    });

    it('re-reads live: an occurrence cancelled while the section is open appears', async () => {
      render(<TrashSection services={services} />);
      expect(await screen.findByText('回收站是空的')).toBeTruthy();
      await cancelled('2026-11-26');
      expect(await screen.findByText('晨会 · 11月26日（仅这一次）')).toBeTruthy();
    });

    it('is not listed when its event is trashed: the event is listed instead', async () => {
      const e = await cancelled('2026-11-25');
      await services.repo.remove('events', e.id);
      render(<TrashSection services={services} />);
      expect(await screen.findByTestId('trash-event-title')).toHaveProperty('textContent', '晨会');
      expect(screen.queryByText(/仅这一次/)).toBeNull();
    });

    it('is not listed when its event is purged or no longer repeats; then the trash is empty', async () => {
      const e = await cancelled('2026-11-25');
      const e2 = await cancelled('2026-11-26');
      await services.repo.update('events', e2.id, { rrule: null });
      const stored = await services.db.raw.get('events', e.id);
      await services.db.raw.put('events', { ...stored!, deleted_at: '2026-10-01T00:00:00Z', purged_at: '2026-11-01T00:00:00Z' });
      render(<TrashSection services={services} />);
      expect(await screen.findByText('回收站是空的')).toBeTruthy();
      expect(screen.queryByText(/仅这一次/)).toBeNull();
    });

    it('a failed 恢复 shows the write error', async () => {
      await cancelled('2026-11-25');
      vi.spyOn(services.repo, 'update').mockRejectedValue(new Error('boom'));
      vi.spyOn(console, 'error').mockImplementation(() => {});
      render(<TrashSection services={services} />);
      const row = (await screen.findByText('晨会 · 11月25日（仅这一次）')).closest('li')!;
      await userEvent.click(within(row).getByRole('button', { name: '恢复' }));
      expect(await screen.findByText('操作失败，请重试')).toBeTruthy();
    });
  });

  it('appears in Settings before 同步失败', async () => {
    render(<Settings services={services} />);
    const trashH = await screen.findByRole('heading', { name: '回收站' });
    const failedH = await screen.findByRole('heading', { name: '同步失败' });
    expect(trashH.compareDocumentPosition(failedH) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('TrashSection record tables', () => {
  const records = async () => {
    const t = await makeTable(services);
    const r1 = await services.repo.create('record_rows', { table_id: t.id, cells: { [C_CODE]: '1', [C_AMOUNT]: 30 } });
    const r2 = await services.repo.create('record_rows', { table_id: t.id, cells: { [C_CODE]: '2' } });
    const r3 = await services.repo.create('record_rows', { table_id: t.id, cells: { [C_AMOUNT]: 7 } });
    return { t, r1, r2, r3 };
  };

  it('the trash lists a trashed table as 含 N 行 without its rows; restoring brings rows back but not individually trashed ones', async () => {
    const { t, r1, r2, r3 } = await records();
    await services.repo.remove('record_rows', r3.id);
    await services.repo.remove('record_tables', t.id);
    render(<TrashSection services={services} />);
    await screen.findByRole('heading', { name: '记录表' });
    expect(screen.getAllByTestId('trash-record-title').map((n) => n.textContent)).toEqual(['购物（含 2 行）']);
    await userEvent.click(within(screen.getByText('购物（含 2 行）').closest('li')!).getByRole('button', { name: '恢复' }));
    await waitFor(async () => expect((await services.repo.list('record_tables')).map((x) => x.id)).toEqual([t.id]));
    expect((await services.repo.list('record_rows')).map((x) => x.id).sort()).toEqual([r1.id, r2.id].sort());
    // The row trashed on its own stays in the trash, now listed under its live table.
    await waitFor(() => expect(screen.getAllByTestId('trash-record-title').map((n) => n.textContent)).toEqual(['购物 · $7']));
  });

  it('the trash lists individually trashed rows of a live table as 表名 · 概括, restorable', async () => {
    const { r1, r2, r3 } = await records();
    await services.repo.remove('record_rows', r1.id);
    await services.repo.remove('record_rows', r2.id);
    render(<TrashSection services={services} />);
    await screen.findByRole('heading', { name: '记录表' });
    expect(screen.getAllByTestId('trash-record-title').map((n) => n.textContent).sort()).toEqual(['购物 · 1 乐高 · $30', '购物 · 2 食物'].sort());
    expect(screen.queryByText('回收站是空的')).toBeNull();
    await userEvent.click(within(screen.getByText('购物 · 2 食物').closest('li')!).getByRole('button', { name: '恢复' }));
    await waitFor(async () => expect((await services.repo.list('record_rows')).map((x) => x.id).sort()).toEqual([r2.id, r3.id].sort()));
    await waitFor(() => expect(screen.getAllByTestId('trash-record-title').map((n) => n.textContent)).toEqual(['购物 · 1 乐高 · $30']));
  });
});
