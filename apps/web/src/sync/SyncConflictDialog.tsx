import { useState } from 'react';
import { Download, GitBranch, Upload, X } from 'lucide-react';
import type { TripDocument } from '@morrow/web-core';
import { Button } from '@/components/ui/button';
import { NativeDialog } from '@/components/native-dialog';
import type { SyncConflictItem } from '../providers/sync';
import './sync.css';

export type TripConflictSummary = {
  title: string;
  startDate: string;
  visitCount: number;
  updatedAt: string;
};

export function summarizeTripForConflict(doc: TripDocument | null): TripConflictSummary | null {
  if (!doc) return null;
  return {
    title: doc.request.city || doc.core.trip.title || '未命名行程',
    startDate: doc.request.startDate,
    visitCount: doc.core.visits.length,
    updatedAt: doc.updatedAt,
  };
}

export function formatConflictTime(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return '时间未知';
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(time));
}

export type SyncConflictDialogProps = {
  item: SyncConflictItem;
  index: number;
  total: number;
  busy: boolean;
  notice?: string;
  canOverwrite?: boolean;
  onAdoptRemote: () => void;
  onSaveCopy: () => void;
  onOverwriteCloud: () => void;
  onExportLocal: () => void;
  onClose: () => void;
};

export function SyncConflictDialog({
  item, index, total, busy, notice, canOverwrite = true, onAdoptRemote, onSaveCopy, onOverwriteCloud, onExportLocal, onClose,
}: SyncConflictDialogProps) {
  const [confirmingOverwrite, setConfirmingOverwrite] = useState(false);
  const localSummary = summarizeTripForConflict(item.local);
  const remoteSummary = summarizeTripForConflict(item.remote);

  const deleted = item.remoteRevision === null;
  return <NativeDialog busy={busy} labelledBy="sync-conflict-title" className="compact-dialog sync-conflict-dialog" onClose={onClose}>
    <header>
      <div>
        <span className="sync-kicker">SYNC CONFLICT {total > 1 ? `${index + 1} / ${total}` : ''}</span>
        <h2 id="sync-conflict-title">发现行程版本分歧</h2>
        <p>本地与云端修改未自动合并，双方都保持原样</p>
      </div>
      <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="关闭同步冲突提示" disabled={busy}><X /></Button>
    </header>
    <div className="conflict-body">
      <p className="conflict-explain" role="status">{item.message}</p>
      <div className="conflict-compare">
        <section aria-label="本地版本摘要">
          <h3>本地版本（此设备）</h3>
          {localSummary ? <>
            <p><strong>{localSummary.title}</strong> · {localSummary.startDate} · {localSummary.visitCount} 个站点</p>
            <small>本地更新于 {formatConflictTime(localSummary.updatedAt)}</small>
          </> : <p>本地没有对应行程</p>}
        </section>
        <section aria-label="云端版本摘要">
          <h3>云端版本{item.remoteRevision !== null ? `（r${item.remoteRevision}）` : ''}</h3>
          {remoteSummary ? <>
            <p><strong>{remoteSummary.title}</strong> · {remoteSummary.startDate} · {remoteSummary.visitCount} 个站点</p>
            <small>云端更新于 {formatConflictTime(remoteSummary.updatedAt)}</small>
          </> : deleted ? <p>云端行程已删除</p> : <p>将在执行所选操作时拉取最新云端版本</p>}
        </section>
      </div>
      <p className="session-help">推荐先点击「导出本地 JSON 备份」留存当前本地版本，再决定采用哪一份或另存副本。导出文件不含个人私有备注与清单，也不含预订信息。</p>

      {!deleted && canOverwrite && confirmingOverwrite && <div className="overwrite-confirm" role="group" aria-label="覆盖云端二次确认">
        <p><strong>确认用本地版本覆盖云端？</strong>云端当前版本将被本地内容替换（仍建议先导出备份）。</p>
        <div className="conflict-actions">
          <Button type="button" variant="outline" size="sm" onClick={() => setConfirmingOverwrite(false)} disabled={busy}>取消覆盖</Button>
          <Button type="button" size="sm" onClick={onOverwriteCloud} disabled={busy}>确认覆盖云端</Button>
        </div>
      </div>}

      <div className="conflict-option-list" role="group" aria-label="冲突处理选项">
        {!deleted && <Button type="button" variant="outline" onClick={onAdoptRemote} disabled={busy}>
          <Download data-icon="inline-start" />采用云端版本
        </Button>}
        <Button type="button" variant="outline" onClick={onSaveCopy} disabled={busy}>
          <GitBranch data-icon="inline-start" />保留本地版本（另存副本）
        </Button>
        {!deleted && canOverwrite && <Button type="button" variant="outline" onClick={() => setConfirmingOverwrite(true)} disabled={busy || confirmingOverwrite}>
          <Upload data-icon="inline-start" />保留本地版本（确认覆盖云端）
        </Button>}
        <Button type="button" variant="outline" onClick={onExportLocal} disabled={busy}>
          <Download data-icon="inline-start" />导出本地 JSON 备份
        </Button>
      </div>
      {notice && <p className="session-help" role="status">{notice}</p>}
      <footer className="session-footer">
        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>暂不处理（保留双方原样）</Button>
      </footer>
    </div>
  </NativeDialog>;
}
