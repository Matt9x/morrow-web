import { useEffect, useState, type FormEvent } from 'react';
import { Lock, NotebookPen, Trash2 } from 'lucide-react';
import type { TripDocument } from '@morrow/web-core';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import './collections.css';

type ChecklistScope = 'shared' | 'private';
type ChecklistItem = TripDocument['core']['sharedChecklistItems'][number];

export function placeNameFor(doc: TripDocument, placeId: string): string {
  return doc.core.places.find(place => place.id === placeId)?.name ?? doc.placeDetails[placeId]?.name ?? placeId;
}

export function visitLabelFor(doc: TripDocument, visitId: string | null): string {
  if (!visitId) return '整个行程';
  const visit = doc.core.visits.find(item => item.id === visitId);
  if (!visit) return '原关联站点（已调整或移除）';
  const day = doc.core.days.find(d => d.id === visit.dayId);
  const index = day ? doc.core.days.indexOf(day) + 1 : 0;
  return index ? `第 ${index} 天 · ${visit.title}` : visit.title;
}

function PoolItemRow({ doc, item, defaultDayId, busy, onSchedule, onRemove }: {
  doc: TripDocument;
  item: TripDocument['core']['unscheduledPlaces'][number];
  defaultDayId: string;
  busy: boolean;
  onSchedule: (unscheduledId: string, dayId: string) => void;
  onRemove: (unscheduledId: string) => void;
}) {
  const [chosenDay, setChosenDay] = useState('');
  const targetDayId = doc.core.days.some(d => d.id === chosenDay) ? chosenDay : defaultDayId;
  const dayIndex = Math.max(0, doc.core.days.findIndex(d => d.id === targetDayId));
  const name = placeNameFor(doc, item.placeId);
  return <li className="pool-item">
    <div className="pool-item-info">
      <strong>{name}</strong>
      {item.note && <small>{item.note}</small>}
    </div>
    <div className="pool-item-actions">
      <select className="select-field pool-day-select" aria-label={`${name}排入哪一天`}
        value={targetDayId} onChange={event => setChosenDay(event.target.value)} disabled={busy || !doc.core.days.length}>
        {doc.core.days.map((day, index) => <option key={day.id} value={day.id}>第 {index + 1} 天（{day.date}）</option>)}
      </select>
      <Button type="button" size="sm" variant="outline" disabled={busy || !doc.core.days.length}
        aria-label={`将${name}排入第${dayIndex + 1}天`}
        onClick={() => onSchedule(item.id, targetDayId)}>排入第 {dayIndex + 1} 天</Button>
      <Button type="button" size="sm" variant="ghost" disabled={busy}
        aria-label={`将${name}移出待排池`} onClick={() => onRemove(item.id)}><Trash2 /></Button>
    </div>
  </li>;
}

export function UnscheduledPoolSection({ doc, currentDayId, busy, onSchedule, onRemove }: {
  doc: TripDocument; currentDayId?: string; busy: boolean;
  onSchedule: (unscheduledId: string, dayId: string) => void;
  onRemove: (unscheduledId: string) => void;
}) {
  const defaultDayId = currentDayId && doc.core.days.some(d => d.id === currentDayId) ? currentDayId : doc.core.days[0]?.id ?? '';
  return <details className="collection-fold" aria-label="备选 / 待排地点池">
    <summary><span>备选 / 待排地点池（<b className="num">{doc.core.unscheduledPlaces.length}</b>）</span><small>规划时 Agent 可感知</small></summary>
    <div className="collection-body">
      {doc.core.unscheduledPlaces.length === 0
        ? <p className="collection-empty">待排池为空。可把搜索或手动填写的地点先「放入待排池」，或把未锁定站点「暂移待排」。</p>
        : <ul className="pool-list">
          {doc.core.unscheduledPlaces.map(item => <PoolItemRow key={item.id} doc={doc} item={item}
            defaultDayId={defaultDayId} busy={busy} onSchedule={onSchedule} onRemove={onRemove} />)}
        </ul>}
    </div>
  </details>;
}

function ChecklistAddForm({ title, scope, busy, onAdd }: {
  title: string; scope: ChecklistScope; busy: boolean;
  onAdd: (scope: ChecklistScope, category: string, label: string) => void;
}) {
  const [category, setCategory] = useState('随身物品');
  const [label, setLabel] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const cleanLabel = label.trim();
    const cleanCategory = category.trim() || '随身物品';
    if (!cleanLabel || busy) return;
    onAdd(scope, cleanCategory, cleanLabel);
    setLabel('');
  };
  return <form className="checklist-add" onSubmit={submit}>
    <Input className="checklist-category-input" aria-label={`${title}分类`} placeholder="分类（如 证件）"
      value={category} maxLength={40} onChange={event => setCategory(event.target.value)} disabled={busy} />
    <Input className="checklist-label-input" aria-label={`${title}名称`} placeholder="物品名称"
      value={label} maxLength={100} onChange={event => setLabel(event.target.value)} disabled={busy} />
    <Button type="submit" size="sm" variant="outline" aria-label={`添加${title}项`} disabled={busy || !label.trim()}>添加</Button>
  </form>;
}

function ChecklistList({ title, scope, items, busy, onToggle, onAdd, onDelete }: {
  title: string; scope: ChecklistScope; items: readonly ChecklistItem[]; busy: boolean;
  onToggle: (scope: ChecklistScope, item: ChecklistItem, checked: boolean) => Promise<boolean>;
  onAdd: (scope: ChecklistScope, category: string, label: string) => void;
  onDelete: (scope: ChecklistScope, itemId: string) => void;
}) {
  // Optimistic toggle state so checkboxes respond immediately while IndexedDB commits in order.
  const [pending, setPending] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setPending(prev => {
      let changed = false;
      const next = { ...prev };
      for (const [id, value] of Object.entries(prev)) {
        const committed = items.find(entry => entry.id === id);
        if (!committed || committed.checked === value) { delete next[id]; changed = true; }
      }
      return changed ? next : prev;
    });
  }, [items]);
  const toggle = (item: ChecklistItem, nextChecked: boolean) => {
    setPending(prev => ({ ...prev, [item.id]: nextChecked }));
    void onToggle(scope, item, nextChecked).then(okResult => {
      if (!okResult) setPending(prev => { const copy = { ...prev }; delete copy[item.id]; return copy; });
    }).catch(() => {
      setPending(prev => { const copy = { ...prev }; delete copy[item.id]; return copy; });
    });
  };
  return <section className="checklist-column" aria-label={title}>
    <h4>{title}</h4>
    {scope === 'private' && <p className="collection-privacy-note">仅自己可见，不会发送给 AI 模型，也不会共享给其他成员。</p>}
    {scope === 'shared' && <p className="collection-privacy-note">同行成员可见，可随云端同步共享。</p>}
    <ChecklistAddForm title={title} scope={scope} busy={busy} onAdd={onAdd} />
    {items.length === 0
      ? <p className="collection-empty">暂无{title}项。</p>
      : <ul className="checklist-items">
        {items.map(item => {
          const isChecked = item.id in pending ? pending[item.id]! : item.checked;
          return <li key={item.id} className={isChecked ? 'checklist-item is-checked' : 'checklist-item'}>
          <label className="checklist-check-label">
            <input type="checkbox" checked={isChecked} disabled={busy}
              aria-label={`勾选${title}：${item.label}`}
              onChange={event => toggle(item, event.target.checked)} />
            <Badge variant="secondary">{item.category}</Badge>
            <span className="checklist-item-text">{item.label}</span>
          </label>
          <Button type="button" size="icon-sm" variant="ghost" disabled={busy}
            aria-label={`删除${title}：${item.label}`} onClick={() => onDelete(scope, item.id)}><Trash2 /></Button>
        </li>;
        })}
      </ul>}
  </section>;
}

export function ChecklistsPanel({ doc, busy, actorId, onToggle, onAdd, onDelete }: {
  doc: TripDocument; busy: boolean; actorId?: string;
  onToggle: (scope: ChecklistScope, item: ChecklistItem, checked: boolean) => Promise<boolean>;
  onAdd: (scope: ChecklistScope, category: string, label: string) => void;
  onDelete: (scope: ChecklistScope, itemId: string) => void;
}) {
  // `privateChecklistItems` holds private items; when actorId is given, strictly scope UI to that member's own items.
  const shared = doc.core.sharedChecklistItems;
  const ownPrivate = actorId ? doc.core.privateChecklistItems.filter(item => item.creatorId === actorId) : doc.core.privateChecklistItems;
  const sharedDone = shared.filter(i => i.checked).length;
  const privateDone = ownPrivate.filter(i => i.checked).length;
  return <details className="collection-fold" aria-label="出行清单">
    <summary><span>出行清单（共享 {sharedDone}/{shared.length} · 私人 {privateDone}/{ownPrivate.length}）</span><small>勾选完成</small></summary>
    <div className="collection-body checklist-grid">
      <ChecklistList title="共享清单" scope="shared" items={shared} busy={busy} onToggle={onToggle} onAdd={onAdd} onDelete={onDelete} />
      <ChecklistList title="私人清单" scope="private" items={ownPrivate} busy={busy} onToggle={onToggle} onAdd={onAdd} onDelete={onDelete} />
    </div>
  </details>;
}

function PrivateNoteForm({ doc, busy, initialBody = '', initialVisitId = '', submitLabel, ariaLabel, onSubmit, onCancel }: {
  doc: TripDocument; busy: boolean; initialBody?: string; initialVisitId?: string;
  submitLabel: string; ariaLabel: string;
  onSubmit: (body: string, visitId: string | null) => void;
  onCancel?: () => void;
}) {
  const [body, setBody] = useState(initialBody);
  const [visitId, setVisitId] = useState(initialVisitId);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!body.trim() || busy) return;
    onSubmit(body.trim(), visitId || null);
    if (!initialBody) { setBody(''); setVisitId(''); }
  };
  return <form className="note-form" onSubmit={submit}>
    <label className="note-visit-field">关联范围
      <select className="select-field" aria-label="私人笔记关联范围" value={visitId} onChange={event => setVisitId(event.target.value)} disabled={busy}>
        <option value="">整个行程</option>
        {doc.core.days.map((day, dayIdx) => <optgroup key={day.id} label={`第 ${dayIdx + 1} 天（${day.date}）`}>
          {day.visitIds.map(id => {
            const visit = doc.core.visits.find(v => v.id === id);
            return visit ? <option key={visit.id} value={visit.id}>{visit.title}</option> : null;
          })}
        </optgroup>)}
      </select>
    </label>
    <Textarea aria-label="私人笔记内容" rows={2} maxLength={2000} value={body}
      placeholder="例如：备用房卡在侧袋、某人口味忌口……（不会发给 AI）"
      onChange={event => setBody(event.target.value)} disabled={busy} />
    <div className="note-form-actions">
      {onCancel && <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={busy}>取消编辑</Button>}
      <Button type="submit" size="sm" variant="outline" aria-label={ariaLabel} disabled={busy || !body.trim()}>
        <NotebookPen data-icon="inline-start" />{submitLabel}
      </Button>
    </div>
  </form>;
}

export function PrivateNotesSection({ doc, busy, actorId, onSave, onDelete }: {
  doc: TripDocument; busy: boolean; actorId?: string;
  onSave: (input: { noteId?: string; visitId: string | null; body: string }) => void;
  onDelete: (noteId: string) => void;
}) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const ownNotes = actorId ? doc.core.privateNotes.filter(note => note.creatorId === actorId) : doc.core.privateNotes; // current viewer's own notes only
  const editing = editingId ? ownNotes.find(note => note.id === editingId) : undefined;
  return <details className="collection-fold" aria-label="私人笔记">
    <summary><span>私人笔记（<b className="num">{ownNotes.length}</b>）</span><small><Lock />仅本人可见</small></summary>
    <div className="collection-body">
      <p className="collection-privacy-note" role="note">仅本人可见，不会发送给 AI 模型，也不会出现在跨成员共享投影中。</p>
      <PrivateNoteForm key={JSON.stringify([doc.id, actorId, editing?.id])} doc={doc} busy={busy}
        initialBody={editing?.body ?? ''} initialVisitId={editing?.visitId ?? ''}
        submitLabel={editing ? '保存修改' : '添加笔记'} ariaLabel={editing ? '保存私人笔记修改' : '添加私人笔记'}
        onSubmit={(body, visitId) => { onSave({ ...(editing ? { noteId: editing.id } : {}), visitId, body }); if (editing) setEditingId(null); }}
        onCancel={editing ? () => setEditingId(null) : undefined} />
      {ownNotes.length > 0 && <ul className="note-list">
        {ownNotes.map(note => {
          const preview = note.body.length > 10 ? note.body.slice(0, 10) + '…' : note.body;
          return <li key={note.id} className="note-item">
            <div className="note-meta"><span className="note-scope">{visitLabelFor(doc, note.visitId)}</span></div>
            <p className="note-body">{note.body}</p>
            <div className="note-actions">
              <Button type="button" size="sm" variant="ghost" disabled={busy}
                aria-label={`编辑私人笔记：${preview}`} onClick={() => setEditingId(note.id)}>编辑</Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy}
                aria-label={`删除私人笔记：${preview}`} onClick={() => { if (editingId === note.id) setEditingId(null); onDelete(note.id); }}>删除</Button>
            </div>
          </li>;
        })}
      </ul>}
    </div>
  </details>;
}
