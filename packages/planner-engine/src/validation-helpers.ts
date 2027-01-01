import { applyChanges, DEFAULT_CURRENCY, isLocked, localInstant, protectedAnchorFindings, readProtection, routeLegAt, tripClock } from '@morrow/web-core';
import type { PlanChange, RouteFact, TripDocument, ValidationFinding, ValidationResult } from '@morrow/web-core';

export class CandidateInputError extends Error {
  readonly code: string; readonly details: Record<string, unknown>;
  constructor(code: string, details: Record<string, unknown> = {}) {
    super(code); this.name = 'CandidateInputError'; this.code = code; this.details = details;
  }
}

export function normalizeInstant(value: string, dayDate: string, timeZone: string): string {
  const trimmed = value.trim();
  let iso: string | null = null;
  if (/^([01]\d|2[0-3]):[0-5]\d$/.test(trimmed)) iso = localInstant(dayDate, trimmed, timeZone);
  else if (/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(trimmed))
    iso = localInstant(trimmed.slice(0, 10), trimmed.slice(11, 16), timeZone);
  else if (Number.isFinite(Date.parse(trimmed))) iso = new Date(Date.parse(trimmed)).toISOString();
  if (!iso || !Number.isFinite(Date.parse(iso))) throw new CandidateInputError('INVALID_TIME_FORMAT', { value });
  return new Date(Date.parse(iso)).toISOString();
}

export function isRouteFresh(route: RouteFact, nowMs: number, date?: string): boolean {
  if (route.expiresAt && Date.parse(route.expiresAt) <= nowMs) return false;
  if (route.retrievedAt && Date.parse(route.retrievedAt) > nowMs + 60_000) return false;
  if (date && route.applicableDate && route.applicableDate !== date) return false;
  return true;
}

export function hasMissingRouteCoverage(document: TripDocument, now: string): { missing: boolean; slots: Array<{ dayId: string; slot: number; fromPlaceId: string; toPlaceId: string }> } {
  const expiresAt = Date.parse(now);
  const slots: Array<{ dayId: string; slot: number; fromPlaceId: string; toPlaceId: string }> = [];
  for (const day of document.core.days) {
    const details = document.dayDetails[day.id];
    if (!details?.anchor || !details.endAnchor) continue;
    const visitPlaceIds = day.visitIds.map((visitId) => document.core.visits.find((visit) => visit.id === visitId)?.placeId).filter((id): id is string => Boolean(id));
    const sequence = [details.anchor.id, ...visitPlaceIds, details.endAnchor.id];
    for (let index = 1; index < sequence.length; index++) {
      const fromPlaceId = sequence[index - 1]!; const toPlaceId = sequence[index]!;
      const leg = routeLegAt(details, index - 1);
      const covered = leg && leg.fromPlaceId === fromPlaceId && leg.toPlaceId === toPlaceId &&
        (leg.mode === 'walk' || leg.mode === 'transit' || leg.mode === 'drive') && leg.provenance === 'AMAP' && !leg.estimated &&
        leg.applicableDate === day.date && (!leg.expiresAt || Date.parse(leg.expiresAt) > expiresAt) &&
        (leg.mode !== 'transit' || Boolean(leg.departureTime));
      if (!covered) slots.push({ dayId: day.id, slot: index - 1, fromPlaceId, toPlaceId });
    }
  }
  return { missing: slots.length > 0, slots };
}

export function policyFindings(doc: TripDocument, changes: readonly PlanChange[]): ValidationFinding[] {
  const findings = protectedAnchorFindings(doc, changes);
  const add = (code: string, message: string, entityId: string | null = null) => findings.push({ code, severity: 'FAIL', message, entityId });
  for (const change of changes) {
    if (change.kind === 'updateVisit') {
      if (change.protection !== undefined || change.bufferBeforeMinutes !== undefined || change.mustVisit === false || change.booking !== undefined)
        add('PROTECTION_CHANGE', '请手动更改保护设置。', change.visitId);
      const previous = doc.core.visits.find(v => v.id === change.visitId);
      if (previous?.minimumStayMinutes != null && change.minimumStayMinutes != null && change.minimumStayMinutes < previous.minimumStayMinutes)
        add('MINIMUM_STAY_RELAXATION', '同一项活动的最低停留时长只能由用户放宽。', previous.id);
    }
    if ((change.kind === 'removeVisit' || change.kind === 'replaceVisit')) {
      const visit = doc.core.visits.find(v => v.id === change.visitId);
      const placeName = doc.core.places.find(p => p.id === visit?.placeId)?.name ?? '';
      const mustNames = new Set(doc.request.mustVisit.map(n => n.trim().toLocaleLowerCase()));
      if (visit && (doc.visitDetails[visit.id]?.mustVisit || mustNames.has(placeName.trim().toLocaleLowerCase())))
        add('MUST_VISIT_REMOVAL', '方案不能移除已锁定必去地点。', visit.id);
      if (change.kind === 'replaceVisit' && visit?.minimumStayMinutes != null && visit.placeId === change.place.id &&
          (change.minimumStayMinutes === null || change.minimumStayMinutes < visit.minimumStayMinutes))
        add('MINIMUM_STAY_RELAXATION', '同一项活动的最低停留时长只能由用户放宽。', visit.id);
    }
  }
  return findings;
}

/** Reconstruct the rejected candidate against the same revision and quantify every dimension. */
export function repairContext(document: TripDocument, changes: PlanChange[], failures: ValidationResult['findings']) {
  const result = applyChanges(document, changes);
  if (!result.ok) return [];
  const candidate = result.document;
  const affected = new Set(failures.map(f => f.entityId));
  const involvedDays = new Set(changes.flatMap(c => 'dayId' in c ? [c.dayId] : 'visitId' in c && typeof c.visitId === 'string' ?
    [document.core.visits.find(v => v.id === c.visitId)?.dayId ?? candidate.core.visits.find(v => v.id === c.visitId)?.dayId] : []));
  const timeZone = document.core.trip.timeZone;
  const clock = (value: string | number) => tripClock(typeof value === 'number' ? new Date(value).toISOString() : value, timeZone);
  const minuteDiff = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 60_000;
  // Budget is a trip-wide constraint: combine hotel + all visits + transport fares across ALL days once,
  // never one day's transport fare mixed into multi-day hotel and ticket totals.
  let tripFareMinor = 0; let tripFareKnown = true;
  for (const d of candidate.core.days) {
    const details = candidate.dayDetails[d.id];
    // Missing anchors, incomplete legs or non-contiguous legSlots mean some segment fares are simply absent from the sum.
    const routesComplete = Boolean(details?.anchor && details.endAnchor) &&
      details!.legs.length === d.visitIds.length + 1 && !details!.legSlots?.some((slot, i) => slot !== i);
    if (!details || !routesComplete) { tripFareKnown = false; continue; }
    for (const leg of details.legs) {
      // Tolls per vehicle are never multiplied by passenger count or treated as full driving fare.
      if (leg.mode === 'drive') { tripFareKnown = false; continue; }
      if (leg.fareMinor === null || (leg.provenance === 'AMAP' && candidate.core.trip.currency !== DEFAULT_CURRENCY && leg.fareMinor > 0)) tripFareKnown = false;
      else tripFareMinor += leg.fareMinor;
    }
  }
  let totalCostMinor = candidate.request.hotelCostMinor ?? 0;
  let costKnown = candidate.request.hotelCostMinor !== null && tripFareKnown;
  for (const v of candidate.core.visits) {
    const c = candidate.visitDetails[v.id]?.costMinor;
    if (c == null) costKnown = false; else totalCostMinor += c * candidate.request.people;
  }
  totalCostMinor += tripFareMinor * candidate.request.people;
  const dayResults = candidate.core.days.filter(day => involvedDays.has(day.id) || affected.has(day.id) || day.visitIds.some(v => affected.has(v))).map(day => {
    const details = candidate.dayDetails[day.id];
    const visits = day.visitIds.map(id => candidate.core.visits.find(v => v.id === id)!).filter(Boolean);
    const connections = visits.flatMap((v, i) => {
      const previous = visits[i - 1];
      const leg = routeLegAt(details, i);
      const minutes = leg?.durationMinutes;
      const previousId = previous?.placeId ?? details?.anchor?.id;
      if (!v.timing || !leg || minutes == null || leg.fromPlaceId !== previousId || leg.toPlaceId !== v.placeId) return [];
      const departure = previous?.timing?.depart ?? localInstant(day.date, document.request.dailyStart, timeZone);
      if (!departure) return [];
      const arrival = Date.parse(departure) + minutes * 60000;
      const buffer = candidate.visitDetails[v.id]?.bufferBeforeMinutes ?? 0;
      const ready = arrival + buffer * 60000;
      return { from: previous?.title ?? details?.anchor?.name ?? '', to: v.title, fromPlaceId: previousId ?? '', toPlaceId: v.placeId,
        mode: leg.mode, departure: clock(departure), durationMinutes: minutes, arrival: clock(arrival),
        bufferMinutes: buffer, ready: clock(ready), scheduled: clock(Date.parse(v.timing.arrival)),
        lateByMinutes: Math.max(0, Math.round((ready - Date.parse(v.timing.arrival)) / 60_000)) };
    });
    let walkMeters = 0; let transfers = 0; let metricsComplete = true;
    for (const leg of details?.legs ?? []) {
      if (leg.walkingMeters === null && leg.mode !== 'drive') metricsComplete = false; else walkMeters += leg.walkingMeters ?? 0;
      if (leg.transfers === null && leg.mode !== 'drive') metricsComplete = false; else transfers += leg.transfers ?? 0;
      if (leg.fareMinor === null && leg.mode !== 'drive') metricsComplete = false;
    }
    const internalWalkKnown = visits.every(v => candidate.visitDetails[v.id]?.internalWalkMeters != null);
    for (const v of visits) walkMeters += candidate.visitDetails[v.id]?.internalWalkMeters ?? 0;

    const finalVisit = visits.at(-1);
    const returnLeg = routeLegAt(details, visits.length);
    const dayStart = localInstant(day.date, candidate.request.dailyStart, timeZone);
    const dayEnd = localInstant(day.date, candidate.request.dailyEnd, timeZone);
    let returnTiming: Record<string, unknown> | null = null;
    if (finalVisit?.timing?.depart && returnLeg?.durationMinutes != null && (!returnLeg.fromPlaceId || returnLeg.fromPlaceId === finalVisit.placeId)) {
      const arriveMs = Date.parse(finalVisit.timing.depart) + returnLeg.durationMinutes * 60_000;
      const limitMs = dayEnd ? Date.parse(dayEnd) : undefined;
      returnTiming = { depart: clock(finalVisit.timing.depart), durationMinutes: returnLeg.durationMinutes, arrive: clock(arriveMs),
        dayEnd: dayEnd ? clock(dayEnd) : null, overDayEndByMinutes: limitMs ? Math.max(0, Math.round((arriveMs - limitMs) / 60_000)) : 0 };
    }

    const stayShortfalls = visits.flatMap(v => {
      if (!v.timing || v.minimumStayMinutes == null) return [];
      const planned = Math.round(minuteDiff(v.timing.arrival, v.timing.depart));
      return planned < v.minimumStayMinutes ? [{ visitId: v.id, plannedMinutes: planned, minimumStayMinutes: v.minimumStayMinutes, shortByMinutes: v.minimumStayMinutes - planned }] : [];
    });
    const openingViolations = visits.flatMap(v => {
      const window = candidate.visitDetails[v.id]?.openingWindow;
      if (!window || !v.timing) return [];
      const arrivalClock = clock(v.timing.arrival); const departClock = clock(v.timing.depart);
      if (arrivalClock >= window.start && departClock <= window.end) return [];
      return [{ visitId: v.id, arrival: arrivalClock, depart: departClock, window }];
    });
    const maxWalk = candidate.request.maxWalkMeters; const maxTransfers = candidate.request.maxTransfers;
    const budget = candidate.request.totalBudgetMinor;
    return {
      dayId: day.id, date: day.date,
      lateConnections: connections.filter(connection => connection.lateByMinutes > 0),
      connections,
      quantitative: {
        walkMeters: metricsComplete && internalWalkKnown ? walkMeters : null, maxWalkMeters: maxWalk,
        walkOverByMeters: metricsComplete && internalWalkKnown && maxWalk !== null ? Math.max(0, walkMeters - maxWalk) : null,
        transfers: metricsComplete ? transfers : null, maxTransfers,
        transfersOverBy: metricsComplete && maxTransfers !== null ? Math.max(0, transfers - maxTransfers) : null,
        estimatedTotalCostMinor: costKnown ? totalCostMinor : null, budgetMinor: budget,
        budgetOverByMinor: costKnown && budget !== null ? Math.max(0, totalCostMinor - budget) : null,
        dayWindowMinutes: dayStart && dayEnd ? Math.round(minuteDiff(dayStart, dayEnd)) : null,
      },
      returnTiming, stayShortfalls, openingViolations,
      locked: visits.filter(v => isLocked(candidate.visitDetails[v.id]?.protection)).map(v => ({
        visitId: v.id, title: v.title, protection: readProtection(candidate.visitDetails[v.id].protection) ?? null, timing: v.timing,
        bufferMinutes: candidate.visitDetails[v.id].bufferBeforeMinutes ?? 0 })),
    };
  });
  return dayResults;
}

/** Remaining walk from the previous stop (before the earliest changed visit) to the end of the day, including venue-internal walk. */
export function computeRemainingWalk(candidateDoc: TripDocument, baseDoc: TripDocument, changes: readonly PlanChange[]): Record<string, number | null> {
  const result: Record<string, number | null> = {};
  const indicesByDay = new Map<string, number>();
  const simulatedLengths = new Map<string, number>();
  const baseLength = (dayId: string) => baseDoc.core.days.find(d => d.id === dayId)?.visitIds.length ?? 0;
  const baseIndexOf = (visitId: string) => {
    for (const day of baseDoc.core.days) { const idx = day.visitIds.indexOf(visitId); if (idx >= 0) return { dayId: day.id, idx }; }
    return undefined;
  };
  for (const change of changes) {
    if (change.kind === 'addVisit') {
      const currentLength = simulatedLengths.get(change.dayId) ?? baseLength(change.dayId);
      // Omitted atIndex appends to the end of the current day list: its insertion index is currentLength, not MAX_SAFE_INTEGER.
      const insertionIndex = change.atIndex !== undefined ? Math.min(change.atIndex, currentLength) : currentLength;
      simulatedLengths.set(change.dayId, currentLength + 1);
      indicesByDay.set(change.dayId, Math.min(indicesByDay.get(change.dayId) ?? Number.MAX_SAFE_INTEGER, insertionIndex));
    } else if ('visitId' in change && typeof change.visitId === 'string') {
      const found = baseIndexOf(change.visitId);
      if (found) indicesByDay.set(found.dayId, Math.min(indicesByDay.get(found.dayId) ?? Number.MAX_SAFE_INTEGER, found.idx));
    } else if (change.kind === 'setAnchor') indicesByDay.set(change.dayId, 0);
    // replaceDayRoutes is deterministic route completion, not a visit-level start point change.
  }
  for (const [dayId, startIndex] of indicesByDay) {
    const day = candidateDoc.core.days.find(d => d.id === dayId);
    const details = candidateDoc.dayDetails[dayId];
    if (!day || !details) { result[dayId] = null; continue; }
    let total = 0; let known = true;
    const start = Math.min(startIndex, day.visitIds.length);
    for (let s = start; s <= day.visitIds.length; s++) {
      const leg = routeLegAt(details, s);
      if (!leg) { known = false; break; }
      // Driving legs may omit walkingMeters: only explicit non-drive walking is required to be known.
      const legWalk = leg.mode === 'drive' ? leg.walkingMeters ?? 0 : leg.walkingMeters;
      if (legWalk == null) { known = false; break; }
      total += legWalk;
    }
    if (known) for (const visitId of day.visitIds.slice(start)) {
      const internal = candidateDoc.visitDetails[visitId]?.internalWalkMeters;
      if (internal == null) { known = false; break; }
      total += internal;
    }
    result[dayId] = known ? total : null;
  }
  return result;
}

export function repairGuidance(validation: ValidationResult): string {
  const codes = new Set(validation.findings.map(f => f.code));
  const hints: string[] = [];
  if (codes.has('PROTECTED_ANCHOR_TOUCHED') || codes.has('PROTECTION_CHANGE') || codes.has('VISIT_PROTECTED'))
    hints.push('撤销所有触及受保护/已完成活动的改动，只调整未锁定项。');
  if (codes.has('CONNECTION_TOO_LATE') || codes.has('RETURN_AFTER_DAY_END') || codes.has('OUTSIDE_DAY_WINDOW'))
    hints.push('对照 affected.connections 与 returnTiming 的晚到分钟差值，提前离开、缩短停留（不得低于 minimumStayMinutes）、换更近候选，或核对实际出发时刻的公交/驾车路线。');
  if (codes.has('WALK_LIMIT_EXCEEDED')) hints.push('对照 quantitative.walkOverByMeters 削减步行：换步行更少的室内候选、调整顺序或用 drive 减少接驳步行。');
  if (codes.has('TRANSFER_LIMIT_EXCEEDED')) hints.push('换乘次数超上限，改用直达少换乘路线或 drive。');
  if (codes.has('BUDGET_EXCEEDED')) hints.push('总费用超预算，换人均更低或免费候选、减少跨城车费，但不得移除必去项或放宽预算。');
  if (codes.has('MINIMUM_STAY') || codes.has('MINIMUM_STAY_RELAXATION')) hints.push('每个候选的实际停留必须不少于 minimumStayMinutes。');
  if (codes.has('PROPOSAL_NO_EFFECT')) hints.push('上一份方案没有改变行程或补充有效事实；请给出实际有效的变更，或若无需修改则向用户说明。');
  if (validation.status === 'DRAFT') hints.push('当前仍有路线事实缺口；程序已尝试自动补查，若仍缺失请检查起终点坐标或更换已知坐标地点。');
  return hints.join(' ') || '保留锁定项与硬约束，针对上述 findings 做一次局部修正后重新提交。';
}
