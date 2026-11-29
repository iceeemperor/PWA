// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import type { SyncStatus } from '../../src/sync/engine';
import { Shell } from '../../src/ui/Shell';
import { SyncBanner } from '../../src/ui/SyncBanner';
import { createTestServices } from '../helpers/ui-services';

function renderBanner(s: Partial<SyncStatus>, h: { onShowConflicts?: () => void; onDismiss?: (k: 'copies' | 'lost') => void } = {}): HTMLElement {
  const status: SyncStatus = { state: 'idle', pending: 0, failed: 0, lastSyncedAt: null, conflicts: 0, notices: { copies: 0, lost: 0 }, ...s };
  return render(<SyncBanner status={status} onShowConflicts={h.onShowConflicts ?? (() => {})} onDismiss={h.onDismiss ?? (() => {})} />).container;
}

it('SyncBanner shows pending, offline, unavailable and failed states', () => {
  expect(renderBanner({ state: 'idle', pending: 3, failed: 0 })).toHaveTextContent('未同步 3 项');
  expect(renderBanner({ state: 'offline' })).toHaveTextContent('离线');
  expect(renderBanner({ state: 'unavailable' })).toHaveTextContent('云端暂时无法连接');
  expect(renderBanner({ failed: 2 })).toHaveTextContent('同步失败 2 项');
});

it('shows 已同步 when nothing is pending and the cloud is reachable', () => {
  const el = renderBanner({ state: 'idle', lastSyncedAt: new Date().toISOString() });
  expect(el).toHaveTextContent('已同步');
  expect(el).not.toHaveTextContent('未同步');
});

it('offline with a queue shows both, so the queue is never hidden', () => {
  const el = renderBanner({ state: 'offline', pending: 2 });
  expect(el).toHaveTextContent('离线');
  expect(el).toHaveTextContent('未同步 2 项');
});

it('shows 同步时发现 2 处冲突，已保存冲突副本 with 查看 and 知道了', async () => {
  const onShowConflicts = vi.fn();
  const onDismiss = vi.fn();
  renderBanner({ notices: { copies: 2, lost: 0 } }, { onShowConflicts, onDismiss });
  expect(screen.getByText('同步时发现 2 处冲突，已保存冲突副本')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: '查看' }));
  expect(onShowConflicts).toHaveBeenCalledTimes(1);
  await userEvent.click(screen.getByRole('button', { name: '知道了' }));
  expect(onDismiss).toHaveBeenCalledWith('copies');
});

it('shows 3 项改动没能上传：对应的记录已被永久清除 with 知道了', async () => {
  const onDismiss = vi.fn();
  renderBanner({ notices: { copies: 0, lost: 3 } }, { onDismiss });
  expect(screen.getByText('3 项改动没能上传：对应的记录已被永久清除')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: '查看' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: '知道了' }));
  expect(onDismiss).toHaveBeenCalledWith('lost');
});

it('the state line and each notice are status regions, so screen readers announce them', () => {
  renderBanner({ pending: 1, notices: { copies: 2, lost: 3 } });
  const regions = screen.getAllByRole('status');
  expect(regions).toHaveLength(3);
  expect(regions[0]).toHaveTextContent('未同步 1 项');
  expect(regions[1]).toHaveTextContent('同步时发现 2 处冲突，已保存冲突副本');
  expect(regions[2]).toHaveTextContent('3 项改动没能上传');
});

it('shows no notice when both counts are 0', () => {
  renderBanner({});
  expect(screen.queryByRole('button', { name: '知道了' })).toBeNull();
});

it('Shell: 查看 closes an open note and shows the 笔记 tab with conflict copies only; 知道了 dismisses', async () => {
  const services = await createTestServices();
  await services.repo.create('notes', { kind: 'note', title: '普通笔记' });
  await services.repo.create('notes', {
    kind: 'note',
    title: '冲突的',
    origin: { source_table: 'notes', source_id: '11111111-1111-4111-8111-111111111111', source_label: '计划', overwritten_at: '2026-11-28T10:00:00.000Z' },
  });
  const base = services.engine.status();
  vi.spyOn(services.engine, 'status').mockReturnValue({ ...base, notices: { copies: 1, lost: 0 } });
  const dismiss = vi.spyOn(services.engine, 'dismissNotices').mockImplementation(() => {});
  render(<Shell services={services} />);
  await userEvent.click(screen.getByRole('button', { name: '笔记' }));
  await userEvent.click(await screen.findByText('普通笔记'));
  await screen.findByLabelText('标题');
  await userEvent.click(screen.getByRole('button', { name: '查看' }));
  expect(screen.getByRole('button', { name: '笔记' })).toHaveAttribute('aria-current', 'page');
  expect(await screen.findByText('冲突的')).toBeInTheDocument();
  expect(screen.queryByText('普通笔记')).toBeNull();
  expect(screen.queryByLabelText('标题')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: '知道了' }));
  expect(dismiss).toHaveBeenCalledWith('copies');
});
