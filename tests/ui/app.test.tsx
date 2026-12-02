// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../src/ui/App';
import { Shell } from '../../src/ui/Shell';
import { CloudError, type CloudClient } from '../../src/sync/cloud';
import { createFakeAuth, type FakeAuth } from '../helpers/fake-auth';
import { createTestServices, offlineCloud } from '../helpers/ui-services';
import type { Services } from '../../src/app/services';

let services: Services & { auth: FakeAuth };
let auth: FakeAuth;
let repo: Services['repo'];

beforeEach(async () => {
  services = await createTestServices();
  auth = services.auth;
  repo = services.repo;
});
afterEach(() => {
  vi.restoreAllMocks();
});

function renderShell(p: { confirmFn?: (msg: string) => boolean } = {}) {
  return render(<Shell services={services} confirmFn={p.confirmFn} />);
}

async function submitLogin() {
  const email = screen.getByLabelText('邮箱');
  const password = screen.getByLabelText('密码');
  await userEvent.clear(email);
  await userEvent.type(email, 'me@example.com');
  await userEvent.clear(password);
  await userEvent.type(password, 'secret');
  await userEvent.click(screen.getByRole('button', { name: '登录' }));
}

describe('App: login and session (brief)', () => {
  it('shows the login page when there is no session', async () => {
    render(<App services={{ ...services, auth: createFakeAuth(null) }} />);
    expect(await screen.findByLabelText('邮箱')).toBeInTheDocument();
    expect(screen.getByLabelText('密码')).toBeInTheDocument();
  });

  it('shows distinct messages for wrong credentials, network failure and unknown errors', async () => {
    auth = createFakeAuth(null);
    render(<App services={{ ...services, auth }} />);
    await screen.findByLabelText('邮箱');
    for (const [reason, text] of [
      ['invalid_credentials', '邮箱或密码不对'],
      ['network', '网络连接失败，请检查网络后重试'],
      ['unknown', '登录失败，请稍后再试'],
    ] as const) {
      auth.setSignInResult({ ok: false, reason });
      await submitLogin();
      expect(await screen.findByText(text)).toBeInTheDocument();
    }
  });

  it('an unknown sign-in failure shows the server detail after the generic text', async () => {
    auth = createFakeAuth(null);
    render(<App services={{ ...services, auth }} />);
    await screen.findByLabelText('邮箱');
    auth.setSignInResult({ ok: false, reason: 'unknown', detail: 'Email logins are disabled' });
    await submitLogin();
    expect(await screen.findByText('登录失败，请稍后再试（Email logins are disabled）')).toBeInTheDocument();
  });

  it('session expiry returns to login with a notice and keeps the unsynced queue', async () => {
    render(<App services={services} />);
    await repo.create('todos', { title: 'x' });
    auth.expire();
    expect(await screen.findByText(/登录已过期.*未同步的改动已保留/)).toBeInTheDocument();
    expect(await repo.pendingCount()).toBe(1);
  });

  it('a sign-in refused because another account has unsynced changes here says so (F3)', async () => {
    auth = createFakeAuth(null);
    render(<App services={{ ...services, auth }} />);
    await screen.findByLabelText('邮箱');
    auth.setSignInResult({ ok: false, reason: 'other_account', pending: 3 });
    await submitLogin();
    expect(await screen.findByText('此设备上还有另一个账号的 3 项未同步改动，请先用原账号登录完成同步')).toBeInTheDocument();
    expect(screen.queryByText('退出登录')).not.toBeInTheDocument();
  });

  it('a session refused at start shows the expiry notice on the login page (F1)', async () => {
    const refused = Object.assign(createFakeAuth(null), { expiredAtStart: () => true });
    render(<App services={{ ...services, auth: refused }} />);
    expect(await screen.findByText(/登录已过期.*未同步的改动已保留/)).toBeInTheDocument();
  });

  it('sign-out with pending changes asks first and cancelling keeps the session', async () => {
    await repo.create('todos', { title: 'x' });
    const confirmFn = vi.fn(() => false);
    renderShell({ confirmFn });
    await userEvent.click(screen.getByText('退出登录'));
    expect(confirmFn).toHaveBeenCalledWith(expect.stringContaining('1'));
    expect(auth.getUserId()).not.toBeNull();
  });

  it('sign-out asks about a change written after the banner loaded, even while the banner lags', async () => {
    const confirmFn = vi.fn(() => false);
    renderShell({ confirmFn });
    expect(await screen.findByText('已同步')).toBeInTheDocument(); // loaded with 0 pending
    // Hold every later banner refresh, so the banner provably still shows 0 when the click lands.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const realFailed = repo.failedOps.bind(repo);
    vi.spyOn(repo, 'failedOps').mockImplementation(async () => {
      await gate;
      return realFailed();
    });
    try {
      await repo.create('todos', { title: 'fresh' });
      expect(screen.getByText('已同步')).toBeInTheDocument();
      await userEvent.click(screen.getByText('退出登录'));
      expect(confirmFn).toHaveBeenCalledTimes(1);
      expect(confirmFn).toHaveBeenCalledWith(expect.stringContaining('还有 1 项'));
      expect(auth.getUserId()).not.toBeNull();
    } finally {
      release();
    }
  });

  it('sign-out still asks (without a count) when the pending count cannot be read', async () => {
    const confirmFn = vi.fn(() => false);
    renderShell({ confirmFn });
    expect(await screen.findByText('已同步')).toBeInTheDocument();
    vi.spyOn(repo, 'pendingCount').mockRejectedValue(new Error('idb down'));
    await userEvent.click(screen.getByText('退出登录'));
    expect(confirmFn).toHaveBeenCalledTimes(1);
    expect(confirmFn).toHaveBeenCalledWith(expect.stringContaining('可能还有'));
    expect(auth.getUserId()).not.toBeNull();
  });

  it('a double tap on sign-out while the count is being read asks only once', async () => {
    await repo.create('todos', { title: 'x' });
    const confirmFn = vi.fn(() => false);
    renderShell({ confirmFn });
    await screen.findByText(/未同步 1 项/);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const real = repo.pendingCount.bind(repo);
    const spy = vi.spyOn(repo, 'pendingCount').mockImplementation(async () => {
      await gate;
      return real();
    });
    try {
      const btn = screen.getByRole('button', { name: '退出登录' });
      await userEvent.click(btn);
      await userEvent.click(btn);
      expect(btn).toBeDisabled();
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      release();
    }
    await waitFor(() => expect(confirmFn).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('button', { name: '退出登录' })).toBeEnabled());
  });

  it('after cancelling the sign-out confirm the button works again', async () => {
    await repo.create('todos', { title: 'x' });
    const confirmFn = vi.fn(() => false);
    renderShell({ confirmFn });
    await screen.findByText(/未同步 1 项/);
    await userEvent.click(screen.getByRole('button', { name: '退出登录' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '退出登录' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: '退出登录' }));
    expect(confirmFn).toHaveBeenCalledTimes(2);
    expect(auth.getUserId()).not.toBeNull();
  });

  it('sign-out with nothing pending does not ask', async () => {
    const confirmFn = vi.fn();
    renderShell({ confirmFn });
    await userEvent.click(screen.getByText('退出登录'));
    expect(confirmFn).not.toHaveBeenCalled();
    expect(auth.getUserId()).toBeNull();
  });
});

describe('App: edges', () => {
  it('a successful sign-in shows the shell', async () => {
    auth = createFakeAuth(null);
    render(<App services={{ ...services, auth }} />);
    await screen.findByLabelText('邮箱');
    await submitLogin();
    expect(await screen.findByText('退出登录')).toBeInTheDocument();
  });

  it('does not start syncing while signed out, and starts once signed in', async () => {
    auth = createFakeAuth(null);
    const sync = vi.spyOn(services.engine, 'sync');
    render(<App services={{ ...services, auth }} />);
    await screen.findByLabelText('邮箱');
    await new Promise((r) => setTimeout(r, 20));
    expect(sync).not.toHaveBeenCalled();
    await submitLogin();
    await waitFor(() => expect(sync).toHaveBeenCalled());
  });

  it('stops the sync triggers on sign-out, and sign-out keeps the queue', async () => {
    const stop = vi.fn();
    const startSync = vi.fn(() => stop);
    render(<App services={{ ...services, startSync }} />);
    await screen.findByText('退出登录');
    expect(startSync).toHaveBeenCalledTimes(1);
    await repo.create('todos', { title: 'x' });
    // The default confirmFn is window.confirm.
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await userEvent.click(screen.getByText('退出登录'));
    expect(await screen.findByLabelText('邮箱')).toBeInTheDocument();
    expect(window.confirm).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(await repo.pendingCount()).toBe(1);
  });

  it('an auth_expired sync run returns to login with the expiry notice', async () => {
    const base = await createTestServices();
    const cloud = { ...base.cloud, push: vi.fn(async () => { throw new CloudError('auth'); }) };
    const s = await createTestServices({ cloud });
    render(<App services={{ ...s, startSync: () => () => {} }} />);
    await screen.findByText('退出登录');
    await s.repo.create('todos', { title: 'x' });
    await s.engine.sync();
    expect(await screen.findByText(/登录已过期.*未同步的改动已保留/)).toBeInTheDocument();
    expect(await s.repo.pendingCount()).toBe(1);
  });

  it('the shell shows the pending count right after a local write', async () => {
    renderShell();
    await repo.create('todos', { title: 'x' });
    expect(await screen.findByText(/未同步 1 项/)).toBeInTheDocument();
  });

  it('has 待办 and 设置 navigation items', async () => {
    renderShell();
    expect(screen.getByRole('button', { name: '待办' })).toBeInTheDocument();
    // 待办 opens on the to-do page's 近期 tab.
    expect(screen.getByRole('tab', { name: '近期' })).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(screen.getByRole('button', { name: '设置' }));
    expect(await screen.findByRole('button', { name: '导出完整备份' })).toBeInTheDocument();
  });
});

describe('Shell: calendar navigation (Task 8)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime('2026-11-23T04:00:00Z');
  });
  afterEach(() => vi.useRealTimers());

  it('the navigation has 待办, 日历, 日记, 备忘, 笔记 and 设置; the calendar mark on an upcoming item opens that day', async () => {
    await repo.create('events', { title: '体检', starts_at: '2026-11-24', important: true });
    renderShell();
    const nav = screen.getByRole('navigation', { name: '主导航' });
    expect(Array.from(nav.querySelectorAll('.nav-item')).map((b) => b.textContent)).toEqual(['待办', '日历', '日记', '备忘', '笔记', '设置']);
    await userEvent.click(await screen.findByRole('button', { name: /日历：打开/ }));
    expect(await screen.findByRole('heading', { name: '11月24日' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新建事项' })).toBeInTheDocument();
  });

  it('新建事项 and 取消 open and close the editor over the calendar', async () => {
    renderShell();
    await userEvent.click(screen.getByRole('button', { name: '日历' }));
    await userEvent.click(screen.getByRole('button', { name: '新建事项' }));
    expect(screen.getByRole('dialog', { name: '编辑事项' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opening an event from the day list edits it', async () => {
    await repo.create('events', { title: '体检', starts_at: '2026-11-23' });
    renderShell();
    await userEvent.click(screen.getByRole('button', { name: '日历' }));
    await userEvent.click(await screen.findByRole('button', { name: /体检/ }));
    expect(screen.getByLabelText('标题')).toHaveValue('体检');
  });

  it('opening one occurrence of a repeating event edits that occurrence and asks the scope on save', async () => {
    await repo.create('events', { title: '晨跑', starts_at: '2026-11-16', rrule: 'FREQ=DAILY;INTERVAL=1' });
    renderShell();
    await userEvent.click(screen.getByRole('button', { name: '日历' }));
    await userEvent.click(await screen.findByRole('button', { name: /晨跑/ }));
    expect(screen.getByLabelText('日期')).toHaveValue('2026-11-23');
    await userEvent.type(screen.getByLabelText('标题'), '！');
    await userEvent.click(screen.getByRole('button', { name: '保存' }));
    expect(screen.getByRole('dialog', { name: '修改范围' })).toBeInTheDocument();
  });
});

describe('Shell: memos and notes navigation (stage 4)', () => {
  it('opens the memos page, and upgrading a memo jumps to the 笔记 tab', async () => {
    const m = await repo.create('notes', { kind: 'memo', body: '买牛奶' });
    renderShell();
    await userEvent.click(screen.getByRole('button', { name: '备忘' }));
    expect(await screen.findByLabelText('记一句')).toBeInTheDocument();
    const card = (await screen.findByText('买牛奶')).closest('li') as HTMLElement;
    await userEvent.click(within(card).getByRole('button', { name: '更多操作' }));
    await userEvent.click(screen.getByRole('button', { name: '升级成笔记' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '笔记' })).toHaveAttribute('aria-current', 'page'));
    // The editor opens on the upgraded note, in preview (its body is not empty).
    expect(await screen.findByText('买牛奶', { selector: '.note-preview p' })).toBeInTheDocument();
    expect(screen.getByLabelText('标题')).toHaveValue('');
    expect((await repo.get('notes', m.id))?.kind).toBe('note');
  });

  it('switching the tab while a new note is being typed still saves it', async () => {
    renderShell();
    await userEvent.click(screen.getByRole('button', { name: '笔记' }));
    await userEvent.click(await screen.findByRole('button', { name: '新建笔记' }));
    await userEvent.type(screen.getByLabelText('标题'), '路上想到的');
    await userEvent.click(screen.getByRole('button', { name: '待办' }));
    await waitFor(async () => expect((await repo.list('notes')).map((n) => n.title)).toEqual(['路上想到的']));
    // Coming back opens the note that was created, not another blank one.
    await userEvent.click(screen.getByRole('button', { name: '笔记' }));
    expect(await screen.findByLabelText('标题')).toHaveValue('路上想到的');
  });

  it('查看 in the banner while a new note was just typed saves the note and shows the conflict list, not the editor', async () => {
    const copiesCloud = {
      ...offlineCloud(),
      push: async () => ({ status: 'applied', conflict: true, rev: 1, record: null, message: null, copies: 1 }),
      pull: async () => ({ rows: [], has_more: false }),
    } as unknown as CloudClient;
    services = await createTestServices({ cloud: copiesCloud });
    repo = services.repo;
    await repo.create('notes', { kind: 'memo', body: '先有一处冲突' });
    await services.engine.sync();
    expect(services.engine.status().notices.copies).toBe(1);
    renderShell();
    await userEvent.click(screen.getByRole('button', { name: '笔记' }));
    await userEvent.click(await screen.findByRole('button', { name: '新建笔记' }));
    await userEvent.type(screen.getByLabelText('标题'), '刚打的字');
    // Well inside the 0.8 s autosave delay: only the unmount flush saves it.
    await userEvent.click(screen.getByRole('button', { name: '查看' }));
    await waitFor(async () => expect((await repo.list('notes')).some((n) => n.title === '刚打的字')).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByLabelText('标题')).toBeNull();
    expect(screen.getByRole('button', { name: '冲突副本' })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('Shell: search box', () => {
  it('is the first thing in the top bar, with the placeholder 搜索; × appears only with text', async () => {
    renderShell();
    const box = screen.getByPlaceholderText('搜索');
    const bar = box.closest('header.topbar') as HTMLElement;
    expect(bar.firstElementChild).toContainElement(box);
    expect(screen.queryByRole('button', { name: '清空搜索' })).toBeNull();
    await userEvent.type(box, 'a');
    expect(screen.getByRole('button', { name: '清空搜索' })).toBeInTheDocument();
  });
});
