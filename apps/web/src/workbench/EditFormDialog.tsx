import { useState, type FormEvent, type ReactNode } from 'react';
import { Check, X } from 'lucide-react';
import type { PlanChange } from '@morrow/web-core';
import { NativeDialog } from '@/components/native-dialog';
import { Button } from '@/components/ui/button';

export type EditActions = {
  onClose: () => void;
  onSave: (changes: PlanChange[]) => Promise<boolean>;
};

/** An edit is one atomic batch, or a validation message while the draft is incomplete. */
export function EditFormDialog({ id, title, subtitle, submitLabel, locked, draft, onSave, onClose, children }: EditActions & {
  id: string; title: string; subtitle?: string; submitLabel: string; locked?: boolean;
  draft: PlanChange[] | string; children: ReactNode;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const problem = typeof draft === 'string' ? draft : error;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (locked || saving || typeof draft === 'string') return;
    setSaving(true);
    setError('');
    try {
      if (await onSave(draft)) { onClose(); return; }
    } catch { /* Preserve the input on a rejected save as well as a negative acknowledgement. */ }
    setSaving(false);
    setError('保存失败，输入内容已保留。请检查行程版本和本机存储后重试。');
  };
  return <NativeDialog labelledBy={id} className="compact-dialog" onClose={onClose} busy={saving}>
    <header>
      <div><h2 id={id}>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
      <Button variant="ghost" size="icon" onClick={onClose} disabled={saving} aria-label="关闭"><X /></Button>
    </header>
    <form noValidate onSubmit={submit} onChange={() => setError('')}>
      <fieldset className="form-group" disabled={locked || saving}>{children}</fieldset>
      {problem && <p role="alert" className="form-error">{problem}</p>}
      <footer>
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>取消</Button>
        <Button type="submit" disabled={locked || saving || typeof draft === 'string'}>
          <Check data-icon="inline-start" />{saving ? '正在保存…' : submitLabel}
        </Button>
      </footer>
    </form>
  </NativeDialog>;
}
