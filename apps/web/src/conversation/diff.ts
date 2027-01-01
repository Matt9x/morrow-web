import { displayMoney, tripClock, type PlanChange, type TripDocument, type ValidationFinding } from '@morrow/web-core';

export type DiffLine = { dayId?: string; visitId?: string; label: string; before?: string; after: string; insertAt?: number; placeId?: string; route?: boolean };
export type ReviewTarget = 'proposal' | DiffLine | ValidationFinding;

export function describeChanges(doc: TripDocument, changes: PlanChange[]): DiffLine[] {
  const { currency, timeZone } = doc.core.trip;
  const walk = (value: number | null) => value == null ? '未设置' : `${value} m`;
  const money = (value: number | null) => value == null ? '未设置' : displayMoney(value, currency);
  const range = (timing?: { arrival: string; depart: string } | null) => timing && Number.isFinite(Date.parse(timing.arrival)) && Number.isFinite(Date.parse(timing.depart))
    ? tripClock(timing.arrival, timeZone) + '–' + tripClock(timing.depart, timeZone) : '时间待定';
  return changes.flatMap<DiffLine>(change => {
    const visit = 'visitId' in change && typeof change.visitId === 'string' ? doc.core.visits.find(v => v.id === change.visitId) : undefined;
    const dayId = 'dayId' in change ? change.dayId : visit?.dayId;
    const row = { dayId, visitId: visit?.id };
    const name = visit?.title ?? '原地点';
    switch (change.kind) {
      case 'replaceVisit': return { ...row, label: '替换', before: name, after: change.title + (JSON.stringify(change.timing) === JSON.stringify(visit?.timing) ? '' : ' · ' + range(change.timing)) };
      case 'removeVisit': return { ...row, label: '移除', after: name };
      case 'updateVisit': {
        const parts: string[] = [];
        if (change.timing !== undefined) parts.push(range(change.timing));
        if (change.minimumStayMinutes !== undefined) parts.push(change.minimumStayMinutes == null ? '停留待定' : '至少 ' + change.minimumStayMinutes + ' 分钟');
        return { ...row, label: '调整', before: change.title ? name : change.timing !== undefined ? range(visit?.timing) : undefined,
          after: [change.title || name, ...parts].join(' · ') };
      }
      case 'addVisit': return { ...row, label: '新增', after: change.title + ' · ' + range(change.timing), insertAt: change.atIndex ?? Infinity, placeId: change.place.id };
      case 'moveVisit': {
        const day = doc.core.days.findIndex(d => d.id === change.targetDayId);
        const position = change.atIndex == null ? '最后一站' : '第 ' + (change.atIndex + 1) + ' 站';
        return { ...row, label: '移动', before: name, after: '第 ' + (day + 1) + ' 天 · ' + position };
      }
      case 'setConstraints': {
        const patch = change.request;
        if (patch.totalBudgetMinor !== undefined) return { label: '总预算', before: money(doc.request.totalBudgetMinor), after: money(patch.totalBudgetMinor) };
        if (patch.maxWalkMeters !== undefined) return { label: '步行上限', before: walk(doc.request.maxWalkMeters), after: walk(patch.maxWalkMeters) };
        return { label: '约束', after: '调整行程条件' };
      }
      case 'setAnchor': return { ...row, label: '起终点', after: change.anchor?.name ?? '待定' };
      case 'replaceDayRoutes': return { ...row, label: '路线', route: true, after: '更新 ' + change.legs.length + ' 段交通' };
      case 'parkVisit': return { ...row, label: '移入待排池', before: name, after: '备选 / 待排地点' };
      case 'schedulePlace': {
        const pooled = doc.core.unscheduledPlaces.find(item => item.id === change.unscheduledId);
        const poolName = pooled && (doc.core.places.find(p => p.id === pooled.placeId)?.name ?? pooled.placeId);
        return { dayId: change.dayId, label: '从待排池排入', after: (change.title || poolName || '待排地点'), insertAt: change.atIndex ?? Infinity };
      }
      case 'addUnscheduledPlace': return { label: '加入待排池', after: change.place.name };
      case 'removeUnscheduledPlace': {
        const pooled = doc.core.unscheduledPlaces.find(item => item.id === change.unscheduledId);
        return { label: '移出待排池', after: (pooled && doc.core.places.find(p => p.id === pooled.placeId)?.name) || change.unscheduledId };
      }
      case 'upsertChecklistItem': return { label: change.scope === 'shared' ? '共享清单' : '私人清单', after: `${change.category} · ${change.label}` };
      case 'deleteChecklistItem': return { label: '删除清单项', after: change.scope === 'shared' ? '共享清单' : '私人清单' };
      case 'upsertPrivateNote': return { label: '私人笔记', after: change.visitId ? `关联站点笔记` : '行程笔记' };
      case 'deletePrivateNote': return { label: '删除私人笔记', after: '移除私人笔记' };
    }
  });
}
