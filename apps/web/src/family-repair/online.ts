import { isLocked, tripClock, type PlaceCandidate, type RouteFact, type TripDocument } from '@morrow/web-core';
import type { RouteMode } from '@morrow/amap';
import type { OnlineMapAdapter } from '../providers/online-map';
import { emptyJourney, type Alternative, type Journey, type Occasion } from './assess.ts';

type StopPoint = { place: PlaceCandidate; departClock: string; label: string };

export function hasUsableCoordinate(place: PlaceCandidate | null | undefined): place is PlaceCandidate & { coordinate: { longitude: number; latitude: number; crs: 'GCJ-02' } } {
  return Boolean(place?.coordinate && Number.isFinite(place.coordinate.longitude) && Number.isFinite(place.coordinate.latitude));
}

export function candidateFromCore(doc: TripDocument, placeId: string): PlaceCandidate | null {
  if (doc.placeDetails[placeId]) return doc.placeDetails[placeId]!;
  const core = doc.core.places.find(p => p.id === placeId);
  if (!core) return null;
  return {
    id: core.id, name: core.name,
    coordinate: core.coordinate ? { latitude: core.coordinate.latitude, longitude: core.coordinate.longitude, crs: 'GCJ-02' } : null,
    address: null, adcode: null, provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: core.coordinate === null,
  };
}

function visitPoint(doc: TripDocument, visitId: string): (StopPoint & { place: PlaceCandidate }) | null {
  const visit = doc.core.visits.find(v => v.id === visitId);
  if (!visit) return null;
  const place = candidateFromCore(doc, visit.placeId);
  if (!place) return null;
  const tz = doc.core.trip.timeZone;
  return { place, departClock: tripClock(visit.timing?.depart, tz) || doc.request.dailyStart, label: visit.title };
}

/** Locate previous/next neighbour points (and departure clocks) around a target visit or insertion point. */
export function repairNeighborContext(doc: TripDocument, targetId: string, action: Alternative['action']): {
  date: string; prev: StopPoint | null; next: StopPoint | null; target: TripDocument['core']['visits'][number];
} | null {
  const target = doc.core.visits.find(v => v.id === targetId);
  if (!target) return null;
  const day = doc.core.days.find(d => d.id === target.dayId);
  if (!day) return null;
  const details = doc.dayDetails[day.id];
  const idx = day.visitIds.indexOf(targetId);
  // Neighbours around target in schedule: previous stop (or anchor) and next stop (or endAnchor).
  const prevVisit = idx > 0 ? visitPoint(doc, day.visitIds[idx - 1]!) : null;
  const prevAnchor = details?.anchor && details.anchor.id
    ? { place: details.anchor, departClock: doc.request.dailyStart, label: details.anchor.name } : null;
  const prev = prevVisit ?? prevAnchor;

  // After applying replace/insert, the stop following the candidate:
  // - replace: next visit after target (index idx+1)
  // - insert (after target): next visit after target (index idx+1), and inbound comes FROM target itself
  // - remove: leg measured separately when needed (inbound goes prev -> next directly)
  const afterIdx = idx + 1;
  const nextVisit = afterIdx < day.visitIds.length ? visitPoint(doc, day.visitIds[afterIdx]!) : null;
  const endAnchor = details?.endAnchor ? { place: details.endAnchor, departClock: '', label: details.endAnchor.name } : null;
  const next = nextVisit ?? endAnchor;

  const selfPoint = visitPoint(doc, targetId);
  const effectivePrev = action === 'insert' ? (selfPoint ?? prev) : prev;
  return { date: day.date, prev: effectivePrev, next, target };
}

export function nearbyKeywordFor(occasion: Occasion): string {
  if (occasion === 'fatigue') return '茶室';
  if (occasion === 'add') return '展馆';
  return '室内';
}

/** Map real AMap nearby POI to an Alternative: honest indoor classification, real place/coordinates, internalWalk ALWAYS null. */
export function nearbyPoiToAlternative(poi: PlaceCandidate, target: TripDocument['core']['visits'][number], doc: TripDocument, action: Alternative['action']): Alternative {
  const tz = doc.core.trip.timeZone;
  const isInsert = action === 'insert';
  return {
    id: `nearby-${poi.id}`,
    name: poi.name,
    action: action === 'remove' ? 'replace' : action,
    place: poi, // preserves real AMap POI id, GCJ-02 coordinates, category and retrievedAt/expiry
    // Insert goes AFTER target: never copy target's arrival; leave clock for measurement/user (target.depart is the leg origin clock).
    arrival: isInsert ? '' : tripClock(target.timing?.arrival, tz), // HH:MM local clock in trip timeZone
    depart: isInsert ? '' : tripClock(target.timing?.depart, tz),
    indoor: poi.indoorOutdoor === 'indoor' ? true : poi.indoorOutdoor === 'outdoor' ? false : null,
    internalWalk: null, // never fabricate or estimate venue-internal walk
    inbound: emptyJourney(),
    outbound: emptyJourney(),
    simulated: false,
  };
}

/** Search real nearby indoor / low-walk candidates around target (or previous stop) coordinate via existing AMap adapter/proxy. */
export async function searchNearbyRepairCandidates(
  doc: TripDocument, targetId: string, occasion: Occasion, action: Alternative['action'],
  adapter: OnlineMapAdapter, signal: AbortSignal, radiusMeters = 1500,
): Promise<{ centerName: string; alternatives: Alternative[] }> {
  const context = repairNeighborContext(doc, targetId, action);
  if (!context) throw new Error('原活动已变化，请重新选择。');
  const prevCoord = context.prev && hasUsableCoordinate(context.prev.place) ? context.prev.place : null;
  const targetCoord = hasUsableCoordinate(candidateFromCore(doc, context.target.placeId)) ? candidateFromCore(doc, context.target.placeId)! : null;
  const center = prevCoord ?? targetCoord;
  if (!center) throw new Error('目标站与前一站都缺少坐标，无法搜索周边候选。');
  signal.throwIfAborted();
  const keyword = nearbyKeywordFor(occasion);
  const results = await adapter.searchNearby(center, radiusMeters, keyword, doc.request.city, signal);
  signal.throwIfAborted();
  const existingIds = new Set([context.target.placeId, ...(context.prev ? [context.prev.place.id] : [])]);
  const seen = new Set<string>();
  const mapped = results
    .filter(poi => poi && hasUsableCoordinate(poi) && !existingIds.has(poi.id) && !seen.has(poi.id) && Boolean(seen.add(poi.id)))
    .map(poi => nearbyPoiToAlternative(poi, context.target, doc, action))
    .sort((a, b) => {
      const aIndoor = a.indoor === true ? 0 : a.indoor === null ? 1 : 2;
      const bIndoor = b.indoor === true ? 0 : b.indoor === null ? 1 : 2;
      if (aIndoor !== bIndoor) return aIndoor - bIndoor;
      if (occasion === 'fatigue') return (a.place?.distanceMeters ?? 999999) - (b.place?.distanceMeters ?? 999999);
      return 0;
    })
    .slice(0, 8);
  return { centerName: center.name, alternatives: mapped };
}

function addMinutesToClock(clock: string, minutes: number): string | null {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(clock) || !Number.isInteger(minutes) || minutes < 0) return null;
  const total = Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5)) + minutes;
  if (total >= 24 * 60) return null; // cross midnight stays for user confirmation
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

export type RepairLegMeasurement = {
  inbound: Journey;
  outbound: Journey;
  arrival: string;
  depart: string;
  notes: string[];
  measuredInbound: boolean;
  measuredOutbound: boolean;
};

function legMetrics(leg: RouteFact | null, label: string, warnings: string[]): Journey | null {
  if (!leg || leg.provenance !== 'AMAP' || leg.estimated) {
    warnings.push(`${label}未返回已核实的高德路线，相关项保持待核。`);
    return null;
  }
  if (leg.durationMinutes === null && leg.walkingMeters === null) {
    warnings.push(`${label}缺少耗时与步行米数，保持待核。`);
  }
  return { minutes: leg.durationMinutes, walking: leg.walkingMeters };
}

/**
 * Measure inbound and outbound legs at real departure clocks for a candidate alternative.
 * - `internalWalk` is NEVER populated by this function.
 * - Failure/timeout on one leg degrades that leg to null while preserving the other leg's result (unless user cancelled).
 */
export async function measureRepairLegs(
  doc: TripDocument, targetId: string, option: Alternative, adapter: OnlineMapAdapter, signal: AbortSignal,
): Promise<RepairLegMeasurement> {
  const context = repairNeighborContext(doc, targetId, option.action);
  if (!context) throw new Error('原活动已变化，请重新选择。');
  const prev = context.prev;
  const nextPoint = context.next;
  if (!prev || !hasUsableCoordinate(prev.place)) throw new Error('前一站缺少坐标，请设置出发位置或手动填写前段接驳。');
  if (option.action === 'remove' && (!nextPoint || !hasUsableCoordinate(nextPoint.place))) {
    throw new Error('「取消活动并直达下一站」需要下一站（或当日返回点）具有可用坐标；当前缺少下一站坐标，请手动填写直达接驳或先补充终点位置。');
  }
  if (option.action !== 'remove' && (!option.place || !hasUsableCoordinate(option.place))) {
    throw new Error('备选地点缺少高德坐标。请使用「搜附近室内/低步行备选」选择真实地点，或手动填写接驳数值。');
  }

  const warnings: string[] = [];
  const inboundClock = prev.departClock || doc.request.dailyStart;
  const hasClock = (value?: string): value is string => Boolean(value && /^([01]\d|2[0-3]):[0-5]\d$/.test(value));
  const departClock = hasClock(option.depart) ? option.depart : '';
  let inbound: Journey = { ...option.inbound };
  let arrival = option.arrival;
  let derivedArrival: string | null = null;
  let measuredInbound = false;
  let measuredOutbound = false;

  try {
    const inboundTarget = option.action === 'remove' ? nextPoint!.place : option.place!;
    const legIn = await adapter.estimateRoute(prev.place, inboundTarget, 'transit', context.date, inboundClock, doc.request.city, signal);
    const metrics = legMetrics(legIn, '前段接驳', warnings);
    if (metrics) {
      inbound = metrics;
      measuredInbound = true;
      if (metrics.minutes !== null) {
        derivedArrival = addMinutesToClock(inboundClock, metrics.minutes);
        if (derivedArrival && option.action !== 'remove') arrival = derivedArrival;
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    if (option.action !== 'remove') inbound = { ...emptyJourney() };
    warnings.push(`前段接驳实测未完成（${error instanceof Error ? error.message : '查询失败'}），对应字段留空待核。`);
  }

  signal.throwIfAborted();
  let outbound: Journey = { ...option.outbound };
  if (option.action !== 'remove') {
    if (!departClock) {
      warnings.push('请先填写该备选的离开时刻后再核算后段接驳（不会误用上一站离开时刻查询公交）。');
    } else if (derivedArrival && derivedArrival >= departClock) {
      outbound = { ...emptyJourney() };
      warnings.push(`前段实测推算 ${derivedArrival} 才能抵达，不早于当前离开时刻 ${departClock}；已跳过后段公交查询，请调整离开时刻后再核算。`);
    } else if (!nextPoint || !hasUsableCoordinate(nextPoint.place)) {
      warnings.push('下一站缺少坐标，后段接驳保持待核，请手动补充或核实终点位置。');
    } else {
      try {
        const legOut = await adapter.estimateRoute(option.place!, nextPoint.place, 'transit' as RouteMode, context.date, departClock, doc.request.city, signal);
        const metrics = legMetrics(legOut, '后段接驳', warnings);
        if (metrics) { outbound = metrics; measuredOutbound = true; }
      } catch (error) {
        signal.throwIfAborted();
        outbound = { ...emptyJourney() };
        warnings.push(`后段接驳实测未完成（${error instanceof Error ? error.message : '查询失败'}），对应字段留空待核。`);
      }
    }
  }

  return { inbound, outbound, arrival, depart: option.depart, notes: warnings, measuredInbound, measuredOutbound };
}

/** Walk cap is meaningful only for fatigue repair; rain/add must not inherit the default 600m field. */
export function repairAgentWalkLimit(occasion: Occasion, limit: number | null): number | null {
  return occasion === 'fatigue' ? limit : null;
}

/** Structured handoff to main online Agent for comprehensive repair with locked constraints and walk caps. */
export function buildRepairAgentPrompt(
  doc: TripDocument, targetId: string, occasion: Occasion, remainingWalk: number | null, selectedAlternativeName?: string,
): string {
  const target = doc.core.visits.find(v => v.id === targetId);
  const day = target ? doc.core.days.find(d => d.id === target.dayId) : undefined;
  const dayIndex = day ? doc.core.days.indexOf(day) + 1 : 1;
  const occasionText: Record<Occasion, string> = { rain: '下雨，希望换成室内活动', fatigue: '体力/步行压力大，希望减少剩余步行', add: '想临时多加一站' };
  const locked = doc.core.visits.filter(v => isLocked(doc.visitDetails[v.id]?.protection)).map(v => v.title);
  const lines = [
    `请帮我处理当前行程的临时变化：${occasionText[occasion]}。`,
    `目标位置：第 ${dayIndex} 天${day ? `（${day.date}）` : ''}，靠近活动「${target?.title ?? ''}」。`,
    occasion === 'fatigue'
      ? `剩余可步行上限（包含接驳与场馆内步行）：${remainingWalk !== null ? `${remainingWalk} 米` : '未指定，请按原行程步行约束执行'}。`
      : '',
    selectedAlternativeName ? `已看中的备选参考：「${selectedAlternativeName}」（请用工具核实它的路线与可行性，不要盲信自填数值）。` : '',
    locked.length ? `必须保留且不能改动的已保护安排：${locked.join('、')}。` : '',
    '请调用周边检索与路线工具查找真实可行替代，尽量少改其他未锁定活动；任何未知费用、开放时间或场馆内部步行保持待核（DRAFT），不要编造已核。',
  ];
  return lines.filter(Boolean).join('\n');
}
