import { CloudDownload, RefreshCw, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import './sync.css';

export type SyncStatusSummary = {
  serverAvailable: boolean;
  sessionReady: boolean;
  sessionActorId: string;
  syncBusy: boolean;
  statusText: string;
  pendingConflicts: number;
};

export function sessionStatusLabel(state: Pick<SyncStatusSummary, 'sessionReady' | 'sessionActorId' | 'serverAvailable'>): string {
  if (!state.serverAvailable) return '本机网关不可达，纯本地模式';
  if (!state.sessionReady) return '未连接云端会话（本地可正常使用）';
  return state.sessionActorId ? `云端会话已就绪 · 成员 ${state.sessionActorId}` : '云端会话已就绪';
}

export function ConnectionSessionPanel({
  status, onOpenSession, onPull, onLogout,
}: {
  status: SyncStatusSummary;
  onOpenSession: () => void;
  onPull?: () => void;
  onLogout?: () => void;
}) {
  return <section className="connection-card session-card" aria-labelledby="session-status-heading">
    <div className="connection-card-title">
      <span className="connection-icon"><Users /></span>
      <div><h3 id="session-status-heading">局域网 / 跨端会话</h3><p>多设备同步行程与对话</p></div>
      <span className={`connection-state ${status.sessionReady ? 'is-ready' : ''}`}>{status.sessionReady ? '已连接' : '未登录'}</span>
    </div>
    <p className="session-help" role="status">{sessionStatusLabel(status)}</p>
    {status.statusText && <p className="session-help">{status.statusText}</p>}
    {status.pendingConflicts > 0 && <p className="session-help">有 {status.pendingConflicts} 项行程分歧待处理（可从「我的行程」菜单查看）。</p>}
    <div className="session-inline-actions">
      {status.serverAvailable && <Button type="button" variant="outline" size="sm" disabled={status.syncBusy} onClick={onOpenSession}>
        {status.sessionReady ? '切换身份 / 重新登录' : '登录局域网会话'}
      </Button>}
      {status.sessionReady && onLogout && <Button type="button" variant="ghost" size="sm" disabled={status.syncBusy} onClick={onLogout}>退出登录</Button>}
      {status.sessionReady && onPull && <Button type="button" variant="outline" size="sm" disabled={status.syncBusy} onClick={onPull}>
        <RefreshCw data-icon="inline-start" />{status.syncBusy ? '同步中…' : '立即拉取云端行程'}
      </Button>}
    </div>
  </section>;
}

export function TripMenuSyncGroup({
  status, onPull, onPushCurrent, onOpenSession, onReviewConflicts,
}: {
  status: SyncStatusSummary;
  onPull: () => void;
  onPushCurrent: () => void;
  onOpenSession: () => void;
  onReviewConflicts: () => void;
}) {
  if (!status.serverAvailable) return null;
  return <div className="sync-menu-group" role="group" aria-label="跨端同步">
    <p className="sync-menu-status" role="status">{sessionStatusLabel(status)}</p>
    {status.statusText && <p className="sync-menu-detail">{status.statusText}</p>}
    {status.pendingConflicts > 0 && <Button type="button" variant="ghost" role="menuitem" className="sync-menu-conflict" onClick={onReviewConflicts}>
      处理 {status.pendingConflicts} 项同步分歧
    </Button>}
    <Button type="button" variant="ghost" role="menuitem" disabled={!status.sessionReady || status.syncBusy} onClick={onPull}>
      <CloudDownload data-icon="inline-start" />{status.syncBusy ? '正在同步…' : '拉取并合并云端行程'}
    </Button>
    <Button type="button" variant="ghost" role="menuitem" disabled={!status.sessionReady || status.syncBusy} onClick={onPushCurrent}>
      推送当前行程到云端
    </Button>
    <Button type="button" variant="ghost" role="menuitem" onClick={onOpenSession}>
      <Users data-icon="inline-start" />{status.sessionReady ? '会话设置 / 切换成员' : '登录局域网会话'}
    </Button>
  </div>;
}
