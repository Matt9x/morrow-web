import { useState, type FormEvent } from 'react';
import { KeyRound, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeDialog } from '@/components/native-dialog';
import './sync.css';

export type SessionDialogProps = {
  initialActorId?: string;
  busy: boolean;
  error: string;
  /** false on loopback access where INSTANCE_CODE is optional (e.g. switching actorId with empty code). */
  requiresCode?: boolean;
  onClose: () => void;
  onSubmit: (code: string, actorId: string) => void;
};

export function isValidActorIdInput(actorId: string): boolean {
  const value = actorId.trim();
  return value === '' || /^[A-Za-z0-9_-]{1,80}$/.test(value);
}

export function SessionDialog({ initialActorId = '', busy, error, requiresCode = true, onClose, onSubmit }: SessionDialogProps) {
  const [code, setCode] = useState('');
  const [actorId, setActorId] = useState(initialActorId);
  const actorValid = isValidActorIdInput(actorId);
  const canSubmit = (requiresCode === false || code.trim().length > 0) && actorValid && !busy;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    onSubmit(code, actorId.trim());
  };

  return <NativeDialog labelledBy="session-login-title" className="compact-dialog session-dialog" onClose={onClose} busy={busy}>
    <header>
      <div>
        <span className="sync-kicker">LAN SESSION</span>
        <h2 id="session-login-title">连接局域网会话</h2>
        <p>输入实例口令，同步行程与对话</p>
      </div>
      <Button type="button" variant="ghost" size="icon" onClick={onClose} aria-label="关闭会话登录" disabled={busy}><X /></Button>
    </header>
    <form className="session-form" onSubmit={submit} aria-busy={busy}>
      <label htmlFor="instance-code">实例口令（INSTANCE_CODE）</label>
      <Input id="instance-code" type="password" value={code} onChange={event => setCode(event.target.value)}
        autoComplete="off" spellCheck={false} placeholder="输入服务端配置的 INSTANCE_CODE"
        aria-label="实例口令（INSTANCE_CODE）" aria-describedby="instance-code-help" data-initial-focus disabled={busy} />
      <p id="instance-code-help" className="session-help">
        {requiresCode === false
          ? '当前为本机回环访问，免口令登录：口令可留空，直接填写成员标识即可切换或绑定成员身份；口令不会写入浏览器存储。'
          : '口令仅发送给当前同源网关换取 HttpOnly 会话 Cookie，不写入浏览器存储。本机回环访问会自动免口令登录；未登录也可继续使用本机离线行程。'}
      </p>
      <label htmlFor="session-actor-id">成员标识（actorId，可选）</label>
      <Input id="session-actor-id" type="text" value={actorId} onChange={event => setActorId(event.target.value)}
        autoComplete="off" spellCheck={false} placeholder="留空使用默认本机身份"
        aria-label="成员标识（actorId，可选）" aria-invalid={!actorValid} maxLength={80} disabled={busy} />
      {!actorValid
        ? <p role="alert" className="form-error">成员标识须为 1–80 位字母、数字、短横线（-）或下划线（_），也可留空。</p>
        : <p className="session-help">指定成员标识后，云端只返回该成员可见的行程与本人私人字段。</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <footer className="session-footer">
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>暂不登录</Button>
        <Button type="submit" disabled={!canSubmit}><KeyRound data-icon="inline-start" />{busy ? '正在登录…' : requiresCode === false ? '进入或切换身份' : '登录会话'}</Button>
      </footer>
    </form>
  </NativeDialog>;
}
