import { applyChanges, createId, isLocked, localInstant, tripClock, type PlaceCandidate, type PlanChange, type PlanProposal, type RouteFact, type TripDocument, type ValidationFinding } from '@morrow/web-core';

export type Occasion = 'rain' | 'fatigue' | 'add';
export type Journey = { minutes: number | null; walking: number | null };
export type Alternative = {
  id: string; name: string; action: 'replace' | 'insert' | 'remove';
  place: PlaceCandidate | null; arrival: string; depart: string; indoor: boolean | null;
  internalWalk: number | null; inbound: Journey; outbound: Journey; simulated: boolean; alternateExhibit?: boolean;
};
export type RepairRequest = { targetId: string; occasion: Occasion; remainingWalk: number | null };
export type Review = {
  option: Alternative; proposal: PlanProposal; notes: string[]; protectedNames: string[]; walking: number | null;
  changedCount: number; shiftedMinutes: number; extraMinutes: number; eligible: boolean;
};
type Stop = { id: string; placeId: string; title: string; arrival: string; depart: string; walk: number | null; buffer: number };
const numberOrNull = (value: number | null) => value !== null && Number.isFinite(value) && Number.isInteger(value) && value >= 0;
export { tripClock as localClock };
const validClock = (t: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const minute = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const displayTime = (minutes: number) => `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}${minutes >= 1440 ? '（次日）' : ''}`;
export const at = (date: string, time: string, timeZone?: string) => localInstant(date, time, timeZone) ?? '';
export function place(name: string, id = createId('family-place'), synthetic = false): PlaceCandidate {
  return { id, name, address: null, adcode: null, coordinate: null, provenance: synthetic ? 'SYNTHETIC' : 'USER',
    retrievedAt: null, applicableDate: null, expiresAt: null, estimated: true };
}
export function route(from: string, to: string, date: string, depart: string, values: Journey, synthetic: boolean, now: string): RouteFact {
  return { fromPlaceId: from, toPlaceId: to, mode: 'transit', durationMinutes: values.minutes, walkingMeters: values.walking,
    transfers: null, fareMinor: null, distanceMeters: null, applicableDate: date, provenance: synthetic ? 'SYNTHETIC' : 'USER',
    estimated: true, retrievedAt: now, expiresAt: null, ...(validClock(depart) ? { departureTime: depart } : {}) };
}

function existingStops(doc: TripDocument, dayId: string): Stop[] {
  const day = doc.core.days.find(item => item.id === dayId)!;
  return day.visitIds.map(id => {
    const v = doc.core.visits.find(item => item.id === id)!;
    return { id, title: v.title, placeId: v.placeId, arrival: tripClock(v.timing?.arrival, doc.core.trip.timeZone), depart: tripClock(v.timing?.depart, doc.core.trip.timeZone),
      walk: doc.visitDetails[id]?.internalWalkMeters ?? null, buffer: doc.visitDetails[id]?.bufferBeforeMinutes ?? 0 };
  });
}
export const emptyJourney = (): Journey => ({ minutes: null, walking: null });

/**
 * True when a visit can be preselected as a non-destructive Repair target for the given occasion:
 * never locked, and for replace/remove never protected by hard must-visit constraints.
 */
function isHardMustVisit(doc: TripDocument, visit: TripDocument['core']['visits'][number]): boolean {
  const placeName = (doc.core.places.find(p => p.id === visit.placeId)?.name ?? '').trim().toLocaleLowerCase();
  const hardNames = new Set(doc.request.mustVisit.map(n => n.trim().toLocaleLowerCase()));
  return Boolean(doc.visitDetails[visit.id]?.mustVisit) || hardNames.has(placeName);
}

export function canRepairTargetForOccasion(doc: TripDocument, visitId: string | undefined, occasion: Occasion): boolean {
  if (!visitId) return false;
  const visit = doc.core.visits.find(v => v.id === visitId);
  if (!visit || isLocked(doc.visitDetails[visit.id]?.protection)) return false;
  return occasion === "add" || !isHardMustVisit(doc, visit);
}

export type InitialRepairSelection = { targetId: string; occasion: Occasion };
const OCCASIONS: readonly Occasion[] = ["rain", "fatigue", "add"];

/**
 * Resolves Repair initial target & occasion with legacy fallback.
 * Preselected visits must be unlocked and not protected by hard must-visit constraints
 * for replace/remove occasions. Pure and offline: never mutates protection or triggers requests.
 */
export function resolveInitialRepairSelection(
  doc: TripDocument,
  init: { initialDayId?: string; initialVisitId?: string; initialOccasion?: Occasion } = {},
): InitialRepairSelection {
  const visits = doc.core.days.flatMap(day => day.visitIds.map(id => doc.core.visits.find(v => v.id === id)!)).filter(Boolean);
  const occasion: Occasion = init.initialOccasion && OCCASIONS.includes(init.initialOccasion) ? init.initialOccasion : "rain";
  const nonMustUnlocked = visits.filter(v => !isLocked(doc.visitDetails[v.id]?.protection) && !isHardMustVisit(doc, v));
  const fallbackTarget = nonMustUnlocked.find(v => v.dayId === init.initialDayId) ?? nonMustUnlocked[0] ??
    visits.find(v => canRepairTargetForOccasion(doc, v.id, occasion)) ?? visits[0];
  if (canRepairTargetForOccasion(doc, init.initialVisitId, occasion)) return { targetId: init.initialVisitId!, occasion };
  return { targetId: fallbackTarget?.id ?? "", occasion };
}

export function suggestLocalAlternatives(doc: TripDocument, targetId: string, occasion: Occasion): Alternative[] {
  const target = doc.core.visits.find(v => v.id === targetId);
  if (!target) return [];
  const meta = doc.visitDetails[targetId];
  if (occasion !== 'add' && (isLocked(meta?.protection) || meta?.mustVisit)) return [];
  if (occasion === 'fatigue') return [{ id: 'local-direct', name: '略过这项活动，直接前往下一站',
    action: 'remove', place: null, arrival: '', depart: '', indoor: null, internalWalk: null,
    inbound: emptyJourney(), outbound: emptyJourney(), simulated: false }];
  if (occasion !== 'rain') return [];
  const day = doc.core.days.find(d => d.id === target.dayId)!;
  const seen = new Set(doc.core.visits.filter(v => v.dayId === day.id).map(v => v.placeId));
  const places = [...Object.values(doc.placeDetails), ...(doc.dayDetails[day.id]?.anchor ? [doc.dayDetails[day.id]!.anchor!] : [])];
  const options: Alternative[] = [];
  for (const p of places) {
    if (seen.has(p.id) || !/馆|书店|博物院|展览|剧院|商场|室内|茶室/.test(p.name)) continue;
    seen.add(p.id);
    options.push({ id: `saved-${p.id}`, name: p.name, action: 'replace', place: p,
      arrival: tripClock(target.timing?.arrival, doc.core.trip.timeZone), depart: tripClock(target.timing?.depart, doc.core.trip.timeZone),
      indoor: null, internalWalk: null, inbound: emptyJourney(), outbound: emptyJourney(), simulated: false });
    if (options.length >= 3) break;
  }
  return options;
}

function availableLeg(legs: RouteFact[], from: Stop, to: Stop, date: string, now: string): RouteFact | undefined {
  const time = Date.parse(now);
  return legs.find(f => f.fromPlaceId === from.placeId && f.toPlaceId === to.placeId && f.applicableDate === date
    && (!f.expiresAt || Date.parse(f.expiresAt) > time)
    && (f.provenance !== 'AMAP' || Boolean(f.retrievedAt && f.expiresAt && Date.parse(f.retrievedAt) <= time))
    && (f.mode === 'walk' || f.departureTime === from.depart));
}

export function assessRepair(doc: TripDocument, request: RepairRequest, option: Alternative, now = new Date().toISOString()): Review {
  const target = doc.core.visits.find(item => item.id === request.targetId);
  if (!target) throw new Error('原活动已变化，请重新选择。');
  const day = doc.core.days.find(item => item.id === target.dayId)!;
  const original = existingStops(doc, day.id);
  const idx = original.findIndex(item => item.id === target.id);
  const old = original[idx]!;
  const details = doc.dayDetails[day.id]!;
  const findings: ValidationFinding[] = [];
  const note = (code: string, severity: 'FAIL' | 'UNKNOWN', message: string) => findings.push({ code, severity, message, entityId: target.id });
  const notes: string[] = [];
  const oldMeta = doc.visitDetails[target.id];
  if (option.action !== 'insert' && (isLocked(oldMeta?.protection) || oldMeta?.mustVisit || doc.request.mustVisit.includes(doc.core.places.find(item => item.id === target.placeId)?.name ?? '')))
    note('PROTECTED_VISIT', 'FAIL', '这项活动已完成、已锁定或列为必去，不能替换或移除。');
  if (request.occasion === 'add' && option.action !== 'insert' && !option.alternateExhibit) note('ADD_NOT_MET', 'FAIL', '未安排新增地点或可接受的替代展览。');
  if (request.occasion === 'rain' && option.action !== 'replace') note('INDOOR_ACTIVITY_MISSING', 'FAIL', option.action === 'remove'
    ? '直接离开没有保留室内活动。' : '只追加活动仍保留了原来的户外安排。');
  if (option.action === 'replace' && option.place?.id === target.placeId) note('SAME_ACTIVITY', 'FAIL', '备选与原活动在同一地点。请指定实际替代的新活动地点。');
  if (request.occasion === 'rain' && option.action !== 'remove' && option.indoor !== true)
    note('INDOOR_EVIDENCE', option.indoor === false ? 'FAIL' : 'UNKNOWN', option.indoor === false ? '这项活动仍在户外。' : '尚未确认备选地点是否在室内。');
  if (option.action !== 'remove' && (!option.place || !option.name.trim() || !validClock(option.arrival) || !validClock(option.depart) || option.arrival >= option.depart))
    note('VISIT_INPUT', 'FAIL', '请填写地点以及先到后离的同一天起止时间。');
  for (const v of [option.internalWalk, option.inbound.minutes, option.inbound.walking, option.outbound.minutes, option.outbound.walking])
    if (v !== null && !numberOrNull(v)) note('LEG_INPUT', 'FAIL', '分钟和米数应为非负整数。');
  const pos = option.action === 'insert' ? idx + 1 : idx;
  const affected = { id: option.action === 'replace' ? target.id : '@insert', placeId: option.place?.id ?? '', title: option.name, arrival: option.arrival, depart: option.depart, walk: option.internalWalk, buffer: 0 };
  const visits = original.slice();
  if (option.action === 'remove') visits.splice(pos, 1);
  else visits.splice(pos, option.action === 'replace' ? 1 : 0, affected);
  const boundary = (p: PlaceCandidate, time: string): Stop => ({ id: '', title: p.name, placeId: p.id, arrival: time, depart: time, walk: 0, buffer: 0 });
  const head = details.anchor ? [boundary(details.anchor, doc.request.dailyStart)] : [];
  const tail = details.endAnchor ? [boundary(details.endAnchor, doc.request.dailyEnd)] : [];
  const chain = [...head, ...visits, ...tail];
  const placeIndex = head.length + pos;
  const legs: RouteFact[] = [];
  let localTravel = 0;
  for (let i = 1; i < chain.length; i++) {
    const from = chain[i - 1]!, to = chain[i]!;
    const isInbound = i === placeIndex, isOutbound = option.action !== 'remove' && i === placeIndex + 1;
    // A removed visit leaves one direct leg between its former neighbours.
    const metrics = isInbound ? option.inbound : isOutbound ? option.outbound : null;
    const prior = availableLeg([...details.legs, ...doc.facts], from, to, day.date, now);
    const hasUserMetrics = metrics && (metrics.minutes !== null || metrics.walking !== null);
    const leg = hasUserMetrics ? route(from.placeId, to.placeId, day.date, from.depart, metrics, option.simulated, now)
      : prior ?? route(from.placeId, to.placeId, day.date, from.depart, emptyJourney(), false, now);
    legs.push(leg);
    if (metrics) localTravel += leg.durationMinutes ?? Number.POSITIVE_INFINITY;
    if (!metrics && !isLocked(doc.visitDetails[to.id]?.protection)) continue;
    if (leg.durationMinutes === null || !validClock(from.depart) || !validClock(to.arrival)) {
      note('CONNECTION_UNKNOWN', 'UNKNOWN', `${from.title} → ${to.title}的交通或衔接时刻待核实。`);
      continue;
    }
    const ready = minute(from.depart) + leg.durationMinutes + to.buffer;
    if (to.buffer || (metrics && ready > minute(to.arrival))) {
      const message = `${from.depart} 离开${from.title}，${displayTime(minute(from.depart) + leg.durationMinutes)} 到达${to.title}${to.buffer ? `（最迟到达 ${displayTime(minute(to.arrival) - to.buffer)}），再预留 ${to.buffer} 分钟，最早 ${displayTime(ready)} 就绪` : ''}，计划时刻 ${to.arrival}。`;
      if (ready > minute(to.arrival)) note('CONNECTION_LATE', 'FAIL', message);
      else notes.push(message);
    }
  }
  const remainingLegs = legs.slice(Math.max(0, placeIndex - 1));
  const meters = [...visits.slice(pos).map(item => item.walk), ...remainingLegs.map(l => l.walkingMeters)];
  const walking = head.length && tail.length && meters.length && meters.every(numberOrNull) ? meters.reduce<number>((sum, v) => sum + v!, 0) : null;
  if (request.occasion === 'fatigue') {
    if (walking === null || request.remainingWalk === null) note('REMAINING_WALK_UNKNOWN', 'UNKNOWN', '剩余步行或用户上限尚未填齐，包含馆内及接驳。');
    else if (walking > request.remainingWalk) note('REMAINING_WALK_OVER', 'FAIL', `从这次调整到行程结束共 ${walking} 米，超过剩余上限 ${request.remainingWalk} 米。`);
    else notes.push(`从这次调整到当日结束共 ${walking} 米，剩余上限 ${request.remainingWalk} 米。`);
  }
  const changes: PlanChange[] = [];
  if (option.action === 'remove') changes.push({ kind: 'removeVisit', visitId: target.id });
  else if (option.place && option.name.trim() && validClock(option.arrival) && validClock(option.depart)) {
    const fields = { place: option.place, title: option.name.trim(), timing: { arrival: at(day.date, option.arrival, doc.core.trip.timeZone), depart: at(day.date, option.depart, doc.core.trip.timeZone) },
      minimumStayMinutes: null, costMinor: null, internalWalkMeters: option.internalWalk, openingWindow: null };
    if (option.action === 'insert') changes.push({ kind: 'addVisit', dayId: day.id, atIndex: pos, ...fields });
    else changes.push({ kind: 'replaceVisit', visitId: target.id, ...fields });
  }
  changes.push({ kind: 'replaceDayRoutes', dayId: day.id, legs });
  const applied = findings.some(f => f.severity === 'FAIL') ? null : applyChanges(doc, changes, now, doc.revision);
  if (applied) findings.push(...(applied.ok ? applied.validation.findings : applied.findings));
  if (!findings.some(f => f.severity === 'FAIL') && !applied?.ok) note('PREVIEW_FAILED', 'FAIL', '无法在当前版本生成这项修改。');
  const status = findings.some(f => f.severity === 'FAIL') ? 'CONFLICT' : findings.length ? 'DRAFT' : 'FEASIBLE';
  const shift = option.action === 'replace' && validClock(old.arrival) && validClock(old.depart) && validClock(option.arrival) && validClock(option.depart)
    ? Math.abs(minute(old.arrival) - minute(option.arrival)) + Math.abs(minute(old.depart) - minute(option.depart)) : 0;
  const protectedNames = doc.core.visits.filter(s => isLocked(doc.visitDetails[s.id]?.protection)).map(s => s.title);
  const summary = option.action === 'remove' ? `移除${old.title}并直接前往下一站` : option.action === 'insert'
    ? `在${old.title}之后增加${option.name}` : `把${old.title}换为${option.name}`;
  return { option, notes, protectedNames, walking, shiftedMinutes: shift, extraMinutes: localTravel, changedCount: 1, eligible: status !== 'CONFLICT',
    proposal: { id: createId('repair'), baseRevision: doc.revision, createdAt: now, expiresAt: new Date(Date.parse(now) + 900000).toISOString(),
      summary, changes, sources: [], validation: { status, findings } } };
}
export function rankReviews(reviews: Review[]): Review[] {
  const priority = { FEASIBLE: 0, DRAFT: 1, CONFLICT: 2 };
  return [...reviews].sort((a,b) => priority[a.proposal.validation.status] - priority[b.proposal.validation.status]
    || Number(a.option.action === 'remove') - Number(b.option.action === 'remove')
    || a.changedCount - b.changedCount || a.shiftedMinutes - b.shiftedMinutes || a.extraMinutes - b.extraMinutes);
}

