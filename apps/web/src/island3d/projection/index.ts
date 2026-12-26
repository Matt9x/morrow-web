import { applyProposal, isLocked, type PlanChange, type PlanProposal, type TripDocument } from '@morrow/web-core';

export type Kind = 'home' | 'tea' | 'museum' | 'station' | 'pagoda' | 'bridge' | 'garden';
export type Site = {
  id: string;
  title: string;
  kind: Kind;
  locked: boolean;
  hour: number | null;
  order: number;
  diff?: 'added' | 'replaced' | 'changed' | 'removed' | 'moved';
};

const DIFF_PRIORITY: Record<NonNullable<Site['diff']>, number> = {
  added: 1, changed: 2, moved: 3, replaced: 4, removed: 5,
};
const SHANGHAI_TIME = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function mark(target: Map<string, NonNullable<Site['diff']>>, id: string, diff: NonNullable<Site['diff']>) {
  const previous = target.get(id);
  if ((DIFF_PRIORITY[diff] ?? 0) > (previous ? DIFF_PRIORITY[previous] : 0)) target.set(id, diff);
}

function inferKind(title: string, placeName: string): Kind {
  const name = `${title} ${placeName}`.toLocaleLowerCase();
  if (title.includes('湖滨步行街')) return 'home';
  if (/住宿|酒店|民宿|宾馆|旅馆|住处|\bhome\b|\bhotel\b/.test(name)) return 'home';
  if (/茶|咖啡|茶歇|餐厅|餐馆|饭店|小吃|饮品|晚餐|餐饮|\btea\b|\bcafe\b|\bcoffee\b|\brestaurant\b/.test(name)) return 'tea';
  if (/博物馆|美术馆|展览|科技馆|纪念馆|\bmuseum\b|\bgallery\b/.test(name)) return 'museum';
  if (/车站|火车站|地铁站|机场|客运站|驿站|\bstation\b|\bairport\b|\bterminal\b/.test(name)) return 'station';
  if (/寺|塔|庙|佛|\bpagoda\b|\btemple\b/.test(name)) return 'pagoda';
  if (/桥|\bbridge\b/.test(name)) return 'bridge';
  return name.includes('湖滨步行街') ? 'home' : 'garden';
}

function arrivalHour(arrival: string | null | undefined): number | null {
  if (!arrival) return null;
  const localTime = /^(\d{1,2}):(\d{2})$/.exec(arrival);
  if (localTime) {
    const hour = Number(localTime[1]);
    const minute = Number(localTime[2]);
    return Number.isInteger(hour) && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 ? hour + minute / 60 : null;
  }
  const instant = Date.parse(arrival);
  if (Number.isFinite(instant)) {
    const parts = SHANGHAI_TIME.formatToParts(new Date(instant));
    const hour = Number(parts.find(part => part.type === 'hour')?.value);
    const minute = Number(parts.find(part => part.type === 'minute')?.value);
    return Number.isInteger(hour) && hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 ? hour + minute / 60 : null;
  }
  return null;
}

function sitesFor(
  doc: TripDocument,
  dayIndex: number,
  diffs: Map<string, NonNullable<Site['diff']>>,
  originalIds?: ReadonlySet<string>,
  proposalId?: string,
): Site[] {
  const day = doc.core.days[dayIndex];
  if (!day) return [];
  const visits = new Map(doc.core.visits.map(visit => [visit.id, visit]));
  const places = new Map(doc.core.places.map(place => [place.id, place]));
  return day.visitIds.flatMap((id, order) => {
    const visit = visits.get(id);
    if (!visit) return [];
    const place = places.get(visit.placeId);
    const title = visit.title || place?.name || '';
    const siteId = originalIds && !originalIds.has(visit.id)
      ? `preview:${proposalId ?? 'proposal'}:${day.id}:${order}`
      : visit.id;
    const diff = diffs.get(visit.id);
    return [{
      id: siteId,
      title,
      kind: inferKind(title, place?.name ?? ''),
      locked: isLocked(doc.visitDetails[visit.id]?.protection),
      hour: arrivalHour(visit.timing?.arrival),
      order,
      ...(diff ? { diff } : {}),
    }];
  });
}

function preservesLockedVisits(before: TripDocument, after: TripDocument): boolean {
  const afterVisits = new Map(after.core.visits.map(visit => [visit.id, visit]));
  for (const visit of before.core.visits) {
    if (!isLocked(before.visitDetails[visit.id]?.protection)) continue;
    const next = afterVisits.get(visit.id);
    if (!next || next.dayId !== visit.dayId || next.placeId !== visit.placeId || next.title !== visit.title ||
        JSON.stringify(next.timing) !== JSON.stringify(visit.timing) || !isLocked(after.visitDetails[visit.id]?.protection)) return false;
  }
  return true;
}

function proposalDiffs(doc: TripDocument, after: TripDocument, dayIndex: number, changes: PlanChange[]) {
  const day = doc.core.days[dayIndex];
  if (!day) return { current: new Map<string, NonNullable<Site['diff']>>(), preview: new Map<string, NonNullable<Site['diff']>>() };
  const current = new Map<string, NonNullable<Site['diff']>>();
  const preview = new Map<string, NonNullable<Site['diff']>>();
  const beforeVisits = new Map(doc.core.visits.map(visit => [visit.id, visit]));
  const afterVisits = new Map(after.core.visits.map(visit => [visit.id, visit]));
  const afterDays = new Map(after.core.days.map(item => [item.id, item]));

  for (const change of changes) {
    if (change.kind === 'addVisit') continue;
    if (!('visitId' in change)) continue;
    const before = beforeVisits.get(change.visitId);
    const next = afterVisits.get(change.visitId);
    if (change.kind === 'removeVisit') {
      if (before?.dayId === day.id) mark(current, change.visitId, 'removed');
    } else if (change.kind === 'replaceVisit') {
      if (before?.dayId === day.id) mark(current, change.visitId, 'replaced');
      if (next?.dayId === day.id) mark(preview, change.visitId, 'replaced');
    } else if (change.kind === 'moveVisit') {
      const beforeDay = before && doc.core.days.find(item => item.id === before.dayId);
      const nextDay = next && afterDays.get(next.dayId);
      const beforeOrder = beforeDay?.visitIds.indexOf(change.visitId) ?? -1;
      const nextOrder = nextDay?.visitIds.indexOf(change.visitId) ?? -1;
      const moved = Boolean(before && next && (before.dayId !== next.dayId || beforeOrder !== nextOrder));
      if (moved && before?.dayId === day.id) mark(current, change.visitId, 'moved');
      if (moved && next?.dayId === day.id) mark(preview, change.visitId, 'moved');
    } else if (change.kind === 'updateVisit') {
      if (before?.dayId === day.id) mark(current, change.visitId, 'changed');
      if (next?.dayId === day.id) mark(preview, change.visitId, 'changed');
    }
  }

  const originalIds = new Set(doc.core.visits.map(visit => visit.id));
  const nextDay = after.core.days[dayIndex];
  if (nextDay) {
    for (const id of nextDay.visitIds) {
      if (!originalIds.has(id)) mark(preview, id, 'added');
    }
  }
  return { current, preview };
}

/** Pure read-only projection for one day's 3D scene. Invalid proposals keep preview null. */
export function projectDay(doc: TripDocument, dayIndex: number, proposal: PlanProposal | null): { current: Site[]; preview: Site[] | null } {
  const currentDay = doc.core.days[dayIndex];
  const empty = { current: [] as Site[], preview: null };
  if (!currentDay) return empty;
  if (!proposal) return { current: sitesFor(doc, dayIndex, new Map()), preview: null };

  const lockedIds = new Set(doc.core.visits.filter(visit => isLocked(doc.visitDetails[visit.id]?.protection)).map(visit => visit.id));
  if (proposal.changes.some(change => 'visitId' in change && lockedIds.has(change.visitId)))
    return { current: sitesFor(doc, dayIndex, new Map()), preview: null };

  const applied = applyProposal(doc, proposal);
  if (!applied.ok || applied.validation.status === 'CONFLICT' || applied.validation.findings.some(finding => finding.severity === 'FAIL') ||
      !preservesLockedVisits(doc, applied.document))
    return { current: sitesFor(doc, dayIndex, new Map()), preview: null };

  const diffs = proposalDiffs(doc, applied.document, dayIndex, proposal.changes);
  return {
    current: sitesFor(doc, dayIndex, diffs.current),
    preview: sitesFor(applied.document, dayIndex, diffs.preview, new Set(doc.core.visits.map(visit => visit.id)), proposal.id),
  };
}
