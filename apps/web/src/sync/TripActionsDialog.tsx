import { useState } from 'react';
import type { TripDocument } from '@morrow/web-core';
import { NativeDialog } from '@/components/native-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { isValidActorIdInput } from './SessionDialog';
import './sync.css';

export type TripActions = {
  isOwner: boolean;
  deleteTrip: () => Promise<void>;
  changeMember: (id: string, role: 'editor' | 'viewer' | null) => Promise<void>;
};

type Props = TripActions & { doc: TripDocument; mode: 'members' | 'delete'; onClose: () => void };

export function TripActionsDialog({ doc, mode, isOwner, changeMember, deleteTrip, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [id, setId] = useState('');
  const [remove, setRemove] = useState('');
  const members = doc.core.trip.members.filter(m => m.active);
  const valid = !!id.trim() && isValidActorIdInput(id) && !members.some(m => m.actorId === id.trim());
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await action(); setRemove(''); setId(''); }
    catch (e) { setError(e instanceof Error ? e.message : '操作未完成，请重新拉取行程后重试。'); }
    finally { setBusy(false); }
  };
  const deleting = mode === 'delete';
  return <NativeDialog labelledBy="trip-actions-title" className="compact-dialog session-dialog" busy={busy} onClose={onClose}>
    <header><div>
      <h2 id="trip-actions-title">{deleting ? '确认删除行程？' : '行程成员'}</h2>
      <p>{doc.core.trip.title} · {doc.request.startDate}</p>
    </div></header>
    <div className="session-form">
      {deleting ? <p className="conflict-explain">{isOwner
        ? '将删除此设备和云端的行程及对话，所有成员都将无法再从云端访问。此操作无法撤销。'
        : '仅删除此设备上的行程及对话，不影响云端或其他设备。此操作无法撤销。'}</p> : isOwner && <>
        <p className="session-help">编辑者可调整共享行程。查看者只能修改自己的私有备注和清单。</p>
        {members.map(m => <div className="member-row" key={m.actorId}>
          <strong>{m.actorId}</strong>
          {m.role === 'owner' ? <span>所有者</span> : remove === m.actorId ? <>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setRemove('')}>取消</Button>
            <Button size="sm" disabled={busy} onClick={() => void run(() => changeMember(m.actorId, null))}>确认移除</Button>
          </> : <>
            <select aria-label={`${m.actorId} 的角色`} value={m.role} disabled={busy}
              onChange={event => { const role = event.target.value === 'viewer' ? 'viewer' : 'editor'; void run(() => changeMember(m.actorId, role)); }}>
              <option value="viewer">查看者</option><option value="editor">编辑者</option>
            </select>
            <Button size="sm" variant="ghost" disabled={busy} aria-label={`移除 ${m.actorId}`} onClick={() => setRemove(m.actorId)}>移除</Button>
          </>}
        </div>)}
        <form className="member-row" onSubmit={event => { event.preventDefault(); if (valid) void run(() => changeMember(id.trim(), 'viewer')); }}>
          <Input aria-label="新成员标识" placeholder="新成员标识" maxLength={80} value={id} disabled={busy} onChange={e => setId(e.target.value)} />
          <Button size="sm" type="submit" disabled={!valid || busy}>添加查看者</Button>
        </form>
        {id && !valid && <p className="form-error">请填写未加入的成员标识，仅限字母、数字、短横线或下划线。</p>}
      </>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <footer className="session-footer">
        <Button variant="outline" data-initial-focus disabled={busy} onClick={onClose}>{deleting ? '取消' : '关闭'}</Button>
        {deleting && <Button disabled={busy} onClick={() => void run(async () => { await deleteTrip(); onClose(); })}>
          {busy ? '正在删除…' : isOwner ? '确认删除行程' : '确认从此设备删除'}
        </Button>}
      </footer>
    </div>
  </NativeDialog>;
}
