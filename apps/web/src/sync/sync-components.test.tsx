import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createSampleTrip } from '@morrow/web-core';
import { TripActionsDialog } from './TripActionsDialog';
import { SessionDialog, isValidActorIdInput } from './SessionDialog';
import { SyncConflictDialog, summarizeTripForConflict } from './SyncConflictDialog';
import { ConnectionSessionPanel, TripMenuSyncGroup, sessionStatusLabel, type SyncStatusSummary } from './SyncStatusControls';
import type { SyncConflictItem } from '../providers/sync';

const noop = () => undefined;

describe('P0 session and conflict UI components (accessible markup)', () => {
  it('SessionDialog renders labelled instance code and optional actorId inputs with privacy notes and error alert', () => {
    const html = renderToStaticMarkup(<SessionDialog busy={false} error="实例口令不正确，请核对服务端 .env 中配置的 INSTANCE_CODE。" onClose={noop} onSubmit={noop} />);
    expect(html).toContain('aria-labelledby="session-login-title"');
    expect(html).toContain('for="instance-code"');
    expect(html).toContain('id="instance-code"');
    expect(html).toContain('type="password"');
    expect(html).toContain('aria-label="实例口令（INSTANCE_CODE）"');
    expect(html).toContain('for="session-actor-id"');
    expect(html).toContain('aria-label="成员标识（actorId，可选）"');
    expect(html).toContain('role="alert"');
    expect(html).toContain('HttpOnly 会话 Cookie');
    expect(html).toContain('本机回环访问会自动免口令登录');
    expect(html).toContain('暂不登录');
    expect(html).toContain('登录会话');
    expect(html).toContain('aria-label="关闭会话登录"');
  });

  it('isValidActorIdInput matches backend ACTOR_ID_PATTERN rules', () => {
    expect(isValidActorIdInput('')).toBe(true);
    expect(isValidActorIdInput('  alice_01-x  ')).toBe(true);
    expect(isValidActorIdInput('a'.repeat(80))).toBe(true);
    expect(isValidActorIdInput('a'.repeat(81))).toBe(false);
    expect(isValidActorIdInput('张三')).toBe(false);
    expect(isValidActorIdInput('bad space')).toBe(false);
  });

  it('SyncConflictDialog offers all non-destructive options with accessible labels and summaries', () => {
    const local = createSampleTrip('杭州', 1);
    const remote = structuredClone(local);
    remote.core.visits[0]!.title = '远端新增地点';
    remote.core.visits.push({ ...structuredClone(remote.core.visits[0]!), id: 'extra_v', dayId: local.core.days[0]!.id });
    remote.core.days[0]!.visitIds.push('extra_v');
    const item: SyncConflictItem = {
      tripId: local.id, kind: 'push', local, remote, remoteRevision: 9,
      message: '云端行程已被其他设备更新，与你的本地修改存在分歧。',
    };
    const html = renderToStaticMarkup(<SyncConflictDialog item={item} index={0} total={1} busy={false}
      onAdoptRemote={noop} onSaveCopy={noop} onOverwriteCloud={noop} onExportLocal={noop} onClose={noop} />);
    for (const label of ['采用云端版本', '保留本地版本（另存副本）', '保留本地版本（确认覆盖云端）', '导出本地 JSON 备份', '暂不处理（保留双方原样）']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('aria-label="关闭同步冲突提示"');
    expect(html).toContain('aria-label="冲突处理选项"');
    expect(html).toContain('aria-label="本地版本摘要"');
    expect(html).toContain('aria-label="云端版本摘要"');
    expect(html).toContain('（r9）');
    expect(html).toContain('双方都保持原样');
    expect(summarizeTripForConflict(null)).toBeNull();
    expect(summarizeTripForConflict(local)?.visitCount).toBe(local.core.visits.length);
  });

  it('Sync status controls stay hidden in pure offline (server unavailable) and render menuitems when available', () => {
    const offline: SyncStatusSummary = {
      serverAvailable: false, sessionReady: false, sessionActorId: '', syncBusy: false, statusText: '', pendingConflicts: 0,
    };
    expect(sessionStatusLabel(offline)).toContain('纯本地模式');
    expect(renderToStaticMarkup(<TripMenuSyncGroup status={offline} onPull={noop} onPushCurrent={noop} onOpenSession={noop} onReviewConflicts={noop} />)).toBe('');

    const online: SyncStatusSummary = { ...offline, serverAvailable: true, sessionReady: true, sessionActorId: 'alice' };
    expect(sessionStatusLabel(online)).toContain('alice');
    const menuHtml = renderToStaticMarkup(<TripMenuSyncGroup status={online} onPull={noop} onPushCurrent={noop} onOpenSession={noop} onReviewConflicts={noop} />);
    expect(menuHtml).toContain('role="menuitem"');
    expect(menuHtml).toContain('拉取并合并云端行程');
    expect(menuHtml).toContain('推送当前行程到云端');
    expect(menuHtml).toContain('会话设置 / 切换成员');

    const panelHtml = renderToStaticMarkup(<ConnectionSessionPanel status={{ ...online, sessionReady: false, sessionActorId: '' }} onOpenSession={noop} />);
    expect(panelHtml).toContain('aria-labelledby="session-status-heading"');
    expect(panelHtml).toContain('登录局域网会话');
  });
});


it('requires explicit deletion, explains scope, and restricts the member list to owners', () => {
  const doc = createSampleTrip('杭州', 1);
  doc.core.trip.members.push({ actorId: 'alice', active: true, role: 'editor' });
  const render = (mode: 'members' | 'delete', isOwner: boolean) => renderToStaticMarkup(
    <TripActionsDialog mode={mode} doc={doc} isOwner={isOwner} changeMember={async () => {}} deleteTrip={async () => {}} onClose={noop} />);
  expect(render('delete', false)).toContain('仅删除此设备');
  expect(render('delete', true)).toContain('确认删除行程');
  expect(render('members', false)).not.toContain('alice');
  expect(render('members', true)).toContain('移除 alice');
});

it('does not offer to pull or overwrite a deleted cloud trip, and warns about backup exclusions', () => {
  const local = createSampleTrip('杭州', 1);
  const item: SyncConflictItem = { tripId: local.id, kind: 'push', local, remote: null, remoteRevision: null, message: '云端行程已删除' };
  const html = renderToStaticMarkup(<SyncConflictDialog item={item} index={0} total={1} busy={false}
    onAdoptRemote={noop} onSaveCopy={noop} onOverwriteCloud={noop} onExportLocal={noop} onClose={noop} />);
  expect(html).not.toMatch(/采用云端版本|确认覆盖云端/);
  expect(html).toContain('另存副本'); expect(html).toContain('导出文件不含个人私有备注与清单');
});
