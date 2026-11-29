import type { SyncStatus } from '../sync/engine';

const STATE_TEXT: Partial<Record<SyncStatus['state'], string>> = {
  syncing: '正在同步…',
  offline: '离线',
  unavailable: '云端暂时无法连接，本机数据不受影响',
  auth_expired: '登录已过期',
};

/** One line of sync state. A non-empty queue is always shown (spec 8.3): it may be the only copy of those changes. */
export function SyncBanner({
  status,
  onShowConflicts,
  onDismiss,
}: {
  status: SyncStatus;
  /** 查看: open the notes page, conflict copies only. */
  onShowConflicts: () => void;
  /** 知道了: reset that notice's count (it stays until then, spec 8.2). */
  onDismiss: (kind: 'copies' | 'lost') => void;
}) {
  const parts: string[] = [];
  const stateText = STATE_TEXT[status.state];
  if (stateText) parts.push(stateText);
  if (status.pending > 0) parts.push(`未同步 ${status.pending} 项`);
  if (status.failed > 0) parts.push(`同步失败 ${status.failed} 项`);
  if (parts.length === 0) parts.push('已同步');

  const warn = status.pending > 0 || status.failed > 0 || status.state === 'offline' || status.state === 'unavailable' || status.state === 'auth_expired';
  const { copies, lost } = status.notices;
  return (
    <div className="sync-stack">
      <div className={warn ? 'sync-banner warn' : 'sync-banner'} role="status">
        {parts.join(' · ')}
      </div>
      {copies > 0 && (
        <div className="sync-notice" role="status">
          <span>{`同步时发现 ${copies} 处冲突，已保存冲突副本`}</span>
          <button type="button" className="link" onClick={onShowConflicts}>
            查看
          </button>
          <button type="button" className="link" onClick={() => onDismiss('copies')}>
            知道了
          </button>
        </div>
      )}
      {lost > 0 && (
        <div className="sync-notice" role="status">
          <span>{`${lost} 项改动没能上传：对应的记录已被永久清除`}</span>
          <button type="button" className="link" onClick={() => onDismiss('lost')}>
            知道了
          </button>
        </div>
      )}
    </div>
  );
}
