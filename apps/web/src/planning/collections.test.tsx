import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { applyChanges, createSampleTrip } from '@morrow/web-core';
import { ChecklistsPanel, PrivateNotesSection, UnscheduledPoolSection, placeNameFor, visitLabelFor } from './WorkbenchCollections';

const noop = () => undefined;

describe('P2 workbench collection components (SSR accessible markup)', () => {
  function fixture() {
    const base = createSampleTrip('杭州', 3, '2026-12-20T08:00:00.000Z');
    const place = { id: 'pl-pool-ui', name: '备选茶室', coordinate: null, address: null, adcode: null,
      provenance: 'USER' as const, retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true };
    const firstVisit = base.core.visits[0]!.id;
    const applied = applyChanges(base, [
      { kind: 'addUnscheduledPlace', place, unscheduledId: 'u-pool-1', note: '雨天候选' },
      { kind: 'upsertChecklistItem', scope: 'shared', itemId: 'sc-ui', category: '证件', label: '身份证', checked: true },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'pc-ui', category: '私', label: '私密物品标签', checked: false },
      { kind: 'upsertPrivateNote', noteId: 'pn-ui', visitId: firstVisit, body: '私人提醒内容' },
      { kind: 'upsertPrivateNote', noteId: 'pn-trip', visitId: null, body: '行程级备忘' },
    ], '2026-12-20T08:00:00.000Z');
    if (!applied.ok) throw new Error('fixture failed');
    return { doc: applied.document, firstVisit };
  }

  it('UnscheduledPoolSection lists pool items with day selector, schedule button and remove button', () => {
    const { doc } = fixture();
    const html = renderToStaticMarkup(<UnscheduledPoolSection doc={doc} currentDayId={doc.core.days[1]!.id} busy={false}
      onSchedule={noop} onRemove={noop} />);
    expect(html).toContain('备选 / 待排地点池（');
    expect(html).toContain('备选茶室');
    expect(html).toContain('雨天候选');
    expect(html).toContain('aria-label="备选茶室排入哪一天"');
    expect(html).toContain('排入第 2 天'); // default day selector follows currentDayId
    expect(html).toContain('aria-label="将备选茶室排入第2天"');
    expect(html).toContain('aria-label="将备选茶室移出待排池"');
    expect(placeNameFor(doc, 'pl-pool-ui')).toBe('备选茶室');
  });

  it('ChecklistsPanel separates shared and private lists with explicit privacy notice and accessible controls', () => {
    const { doc } = fixture();
    const html = renderToStaticMarkup(<ChecklistsPanel doc={doc} busy={false} onToggle={async () => true} onAdd={noop} onDelete={noop} />);
    expect(html).toContain('aria-label="出行清单"');
    expect(html).toContain('共享清单');
    expect(html).toContain('私人清单');
    expect(html).toContain('不会发送给 AI 模型');
    expect(html).toContain('aria-label="勾选共享清单：身份证"');
    expect(html).toContain('aria-label="勾选私人清单：私密物品标签"');
    expect(html).toContain('aria-label="添加共享清单项"');
    expect(html).toContain('aria-label="添加私人清单项"');
    expect(html).toContain('aria-label="删除共享清单：身份证"');
  });

  it('PrivateNotesSection states privacy boundary explicitly, supports trip/visit scope and edit/delete labels', () => {
    const { doc, firstVisit } = fixture();
    const html = renderToStaticMarkup(<PrivateNotesSection doc={doc} busy={false} onSave={noop} onDelete={noop} />);
    expect(html).toContain('仅本人可见，不会发送给 AI 模型，也不会出现在跨成员共享投影中。');
    expect(html).toContain('aria-label="私人笔记关联范围"');
    expect(html).toContain('aria-label="私人笔记内容"');
    expect(html).toContain('aria-label="添加私人笔记"');
    expect(html).toContain('私人提醒内容');
    expect(html).toContain('行程级备忘');
    expect(visitLabelFor(doc, firstVisit)).toContain('第 1 天');
    expect(visitLabelFor(doc, null)).toBe('整个行程');
    expect(visitLabelFor(doc, 'gone')).toContain('已调整');
  });
});
