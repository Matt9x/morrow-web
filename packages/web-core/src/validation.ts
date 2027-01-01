import { DEFAULT_CURRENCY, parseAbsoluteInstant } from '@morrow/domain';
import { localInstant, tripClock } from './trip-locale.ts';
import { routeLegAt } from './routes.ts';
import { isLocked, requiresDepartureSlot } from './protection.ts';
import { TripDocumentSchema } from './schemas.ts';
import type { PlanChange, RouteFact, TripDocument, ValidationFinding, ValidationResult } from './types.ts';

const instant = (v: string | undefined): number | undefined => parseAbsoluteInstant(v);
const localDateFormatters = new Map<string, Intl.DateTimeFormat>();
function localCalendarDate(ms: number, timeZone: string): string | undefined {
  let formatter = localDateFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    localDateFormatters.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(ms);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  const year = get('year'), month = get('month'), day = get('day');
  return year && month && day ? `${year}-${month}-${day}` : undefined;
}
function shiftCalendarDate(date: string, deltaDays: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + deltaDays * 86_400_000).toISOString().slice(0, 10);
}
function addFinding(findings: ValidationFinding[], code: string, severity: 'FAIL' | 'UNKNOWN', message: string, entityId: string | null = null): void {
  findings.push({ code, severity, message, entityId });
}
function validateFact(fact: RouteFact, when: string, findings: ValidationFinding[], entityId: string): void {
  if (fact.provenance === 'SYNTHETIC' || fact.estimated || fact.mode === 'unknown') addFinding(findings, 'UNVERIFIED_FACT', 'UNKNOWN', '路线或地点事实尚未核实。', entityId);
  if (!fact.retrievedAt || !fact.expiresAt || !instant(fact.retrievedAt) || !instant(fact.expiresAt)) {
    addFinding(findings, 'FACT_FRESHNESS_UNKNOWN', 'UNKNOWN', '事实缺少有效的采集或到期时间。', entityId); return;
  }
  if (instant(fact.expiresAt)! <= instant(when)!) addFinding(findings, 'FACT_EXPIRED', 'UNKNOWN', '路线事实已过期，需要重新查询。', entityId);
  if (!fact.applicableDate) addFinding(findings, 'FACT_DATE_UNKNOWN', 'UNKNOWN', '事实未标明适用日期。', entityId);
}

export function validatePlan(docInput: TripDocument, now = new Date().toISOString()): ValidationResult {
  const parsed = TripDocumentSchema.safeParse(docInput);
  if (!parsed.success || !instant(now)) return { status: 'CONFLICT', findings: [{ code: 'MALFORMED', severity: 'FAIL', message: '行程数据结构无效。', entityId: null }] };
  const doc = parsed.data as TripDocument; const findings: ValidationFinding[] = [];
  const { currency, timeZone } = doc.core.trip;
  const localClock = (value: string) => tripClock(value, timeZone);
  const withinOpeningWindow = (arrivalMs: number, departMs: number, window: { start: string; end: string }): boolean => {
    const arrivalDate = localCalendarDate(arrivalMs, timeZone);
    if (!arrivalDate) return true; // INVALID_VISIT_TIME already reports unparseable instants.
    const crossMidnight = window.end <= window.start;
    const anchorDates = crossMidnight ? [shiftCalendarDate(arrivalDate, -1), arrivalDate] : [arrivalDate];
    return anchorDates.some(anchorDate => {
      const start = localInstant(anchorDate, window.start, timeZone);
      const endDate = window.end > window.start ? anchorDate : shiftCalendarDate(anchorDate, 1);
      const end = localInstant(endDate, window.end, timeZone);
      if (!start || !end) return false;
      return arrivalMs >= Date.parse(start) && departMs <= Date.parse(end);
    });
  };
  const mustNames = new Set(doc.request.mustVisit.map((v) => v.trim().toLocaleLowerCase()));
  const actualNames = new Set(doc.core.visits.map((v) => (doc.core.places.find((p) => p.id === v.placeId)?.name ?? '').trim().toLocaleLowerCase()));
  for (const name of mustNames) if (!actualNames.has(name)) addFinding(findings, 'MUST_VISIT_MISSING', 'FAIL', `必去地点“${name}”尚未加入行程。`);
  let total = doc.request.hotelCostMinor ?? 0;
  let budgetKnown = doc.request.hotelCostMinor !== null;
  if (!budgetKnown) addFinding(findings, 'HOTEL_COST_UNKNOWN', 'UNKNOWN', '住宿费用未知，预算暂不能确认。');
  for (const visit of doc.core.visits) {
    const details = doc.visitDetails[visit.id]; const place = doc.core.places.find((p) => p.id === visit.placeId);
    if (!details) { addFinding(findings, 'VISIT_DETAILS_MISSING', 'UNKNOWN', '地点费用、开放时间等资料不完整。', visit.id); continue; }
    if (details.mustVisit && !place) addFinding(findings, 'MUST_VISIT_MISSING', 'FAIL', '必去地点已从行程中移除。', visit.id);
    if (details.costMinor === null) { budgetKnown = false; addFinding(findings, 'VISIT_COST_UNKNOWN', 'UNKNOWN', '地点费用未知。', visit.id); }
    else total += details.costMinor * doc.request.people;
    if (details.internalWalkMeters === null) addFinding(findings, 'VENUE_WALK_UNKNOWN', 'UNKNOWN', '场馆内部步行距离未知。', visit.id);
    if (!details.openingWindow) addFinding(findings, 'OPENING_WINDOW_UNKNOWN', 'UNKNOWN', '开放时间尚未核实。', visit.id);
    const { arrival, depart } = visit.timing ?? { arrival: '', depart: '' };
    if (!arrival || !depart) addFinding(findings, 'VISIT_TIME_UNKNOWN', 'UNKNOWN', '停留时间尚未安排。', visit.id);
    else if (instant(arrival) === undefined || instant(depart) === undefined || instant(depart)! <= instant(arrival)!) addFinding(findings, 'INVALID_VISIT_TIME', 'FAIL', '停留时间区间无效。', visit.id);
  }
  for (const day of doc.core.days) {
    const details = doc.dayDetails[day.id]; if (!details) { addFinding(findings, 'DAY_DETAILS_MISSING', 'UNKNOWN', '每日起终点或路线信息缺失。', day.id); continue; }
    const visits = day.visitIds.map((visitId) => doc.core.visits.find((v) => v.id === visitId)!).filter(Boolean);
    const timed = visits.filter((v) => v.timing && instant(v.timing.arrival) !== undefined && instant(v.timing.depart) !== undefined)
      .sort((a, b) => instant(a.timing!.arrival)! - instant(b.timing!.arrival)!);
    for (let i = 1; i < timed.length; i++) if (instant(timed[i]!.timing!.arrival)! < instant(timed[i - 1]!.timing!.depart)!)
      addFinding(findings, 'TIME_OVERLAP', 'FAIL', '同一天的停留时间发生重叠。', timed[i]!.id);
    if (!details.anchor) addFinding(findings, 'START_ANCHOR_UNKNOWN', 'UNKNOWN', '每日出发位置尚未确定。', day.id);
    if (!details.endAnchor) addFinding(findings, 'END_ANCHOR_UNKNOWN', 'UNKNOWN', '每日返程位置尚未确定。', day.id);
    const routeNodes = details.anchor && details.endAnchor
      ? [details.anchor.id, ...visits.map((visit) => visit.placeId), details.endAnchor.id] : null;
    const neededLegs = routeNodes ? Math.max(0, routeNodes.length - 1) : visits.length + 1;
    const routeMissing = !routeNodes || details.legs.length !== neededLegs || details.legSlots?.some((slot, i) => slot !== i);
    if (routeMissing) addFinding(findings, 'ROUTE_MISSING', 'UNKNOWN', '出发、地点间或返回路线尚未完整。', day.id);
    if (routeNodes && !routeMissing && details.legs.some((leg, index) => leg.fromPlaceId !== routeNodes[index] || leg.toPlaceId !== routeNodes[index + 1]))
      addFinding(findings, 'ROUTE_SEQUENCE_INVALID', 'UNKNOWN', '路线事实的起终点与当天访问顺序不一致。', day.id);
    let walking = 0; let transfers = 0; let fare = 0; let transitUnknown = false; let fareUnknown = false; let routeMinutes = 0;
    for (const [i, leg] of details.legs.entries()) {
      validateFact(leg, now, findings, `${day.id}:leg:${details.legSlots?.[i] ?? i}`);
      if (leg.applicableDate && leg.applicableDate !== day.date) addFinding(findings, 'FACT_DATE_MISMATCH', 'UNKNOWN', '路线事实适用日期与行程日期不一致。', day.id);
      // Driving legs legitimately omit walkingMeters and transit fares; do not let them poison walk/transfer/time checks.
      const legWalk = leg.mode === 'drive' ? leg.walkingMeters ?? 0 : leg.walkingMeters;
      const legTransfers = leg.mode === 'drive' ? leg.transfers ?? 0 : leg.transfers;
      const legFareMissing = leg.fareMinor === null && leg.mode !== 'drive';
      if (legWalk === null || legTransfers === null || legFareMissing) transitUnknown = true;
      else {
        walking += legWalk; transfers += legTransfers;
        // Tolls per vehicle are not a full driving/taxi fare: never multiply drive fareMinor by passengers.
        if (leg.mode !== 'drive' && leg.fareMinor !== null) {
          // AMap quotes CNY. Never silently add its fares to a foreign budget.
          if (leg.provenance === 'AMAP' && currency !== DEFAULT_CURRENCY && leg.fareMinor > 0) budgetKnown = false;
          else fare += leg.fareMinor * doc.request.people;
        }
      }
      // Any drive leg means total driving/taxi cost is unverified (tolls alone do not cover taxi/fuel).
      if (leg.mode === 'drive' || leg.fareMinor === null) fareUnknown = true;
      if (leg.durationMinutes === null) transitUnknown = true; else routeMinutes += leg.durationMinutes;
    }
    for (const visit of visits) {
      const d = doc.visitDetails[visit.id]; if (d?.internalWalkMeters === null || d?.internalWalkMeters === undefined) transitUnknown = true;
      else walking += d.internalWalkMeters;
    }
    if (visits.length && transitUnknown) addFinding(findings, 'TRAVEL_TIME_UNKNOWN', 'UNKNOWN', '行程中的交通时间尚未核实。', day.id);
    const dayStart = localInstant(day.date, doc.request.dailyStart, timeZone);
    const dayEnd = localInstant(day.date, doc.request.dailyEnd, timeZone);
    if (!dayStart || !dayEnd) addFinding(findings, 'INVALID_DAY_WINDOW', 'FAIL', '所选时段在行程时区内不存在。', day.id);
    if (visits.length && !transitUnknown && dayStart && dayEnd) {
      const stayMinutes = visits.reduce((sum, visit) => sum + (visit.timing && instant(visit.timing.arrival) !== undefined && instant(visit.timing.depart) !== undefined
        ? Math.max(0, (instant(visit.timing.depart)! - instant(visit.timing.arrival)!) / 60_000) : visit.minimumStayMinutes ?? 0), 0);
      const windowMinutes = (Date.parse(dayEnd) - Date.parse(dayStart)) / 60_000;
      if (routeMinutes + stayMinutes > windowMinutes) addFinding(findings, 'DAY_CAPACITY_EXCEEDED', 'FAIL', '交通与停留时间超过每日可用时段。', day.id);
    }
    if (transitUnknown && (doc.request.maxWalkMeters !== null || doc.request.maxTransfers !== null || doc.request.totalBudgetMinor !== null))
      addFinding(findings, 'TRANSIT_CONSTRAINTS_UNKNOWN', 'UNKNOWN', '步行、换乘或车费资料不完整，无法确认路线约束。', day.id);
    if ((transitUnknown || routeMissing || fareUnknown) && doc.request.totalBudgetMinor !== null) budgetKnown = false;
    if (doc.request.maxWalkMeters !== null && !transitUnknown && walking > doc.request.maxWalkMeters) addFinding(findings, 'WALK_LIMIT_EXCEEDED', 'FAIL', '步行距离超过每日上限。', day.id);
    if (doc.request.maxTransfers !== null && !transitUnknown && transfers > doc.request.maxTransfers) addFinding(findings, 'TRANSFER_LIMIT_EXCEEDED', 'FAIL', '换乘次数超过每日上限。', day.id);
    if (doc.request.totalBudgetMinor !== null && !transitUnknown) total += fare;
    if (doc.request.dailyStart > doc.request.dailyEnd) addFinding(findings, 'INVALID_DAY_WINDOW', 'FAIL', '每日结束时间早于开始时间。', day.id);
    for (const visit of visits) {
      if (!visit.timing || !dayStart || !dayEnd || doc.request.dailyStart > doc.request.dailyEnd) continue;
      const arrivalMs = instant(visit.timing.arrival); const departMs = instant(visit.timing.depart);
      if (arrivalMs === undefined || departMs === undefined) continue;
      if (arrivalMs < Date.parse(dayStart) || departMs > Date.parse(dayEnd))
        addFinding(findings, 'OUTSIDE_DAY_WINDOW', 'FAIL', '停留时间超出每日安排时段。', visit.id);
    }
    for (const [index, visit] of visits.entries()) {
      const detailsV = doc.visitDetails[visit.id];
      if (visit.minimumStayMinutes != null && visit.timing &&
          Date.parse(visit.timing.depart) - Date.parse(visit.timing.arrival) < visit.minimumStayMinutes * 60000)
        addFinding(findings, 'MINIMUM_STAY', 'FAIL', '安排的时间不足以完成最低停留。', visit.id);
      const previous = visits[index - 1];
      if (visit.timing && dayStart && (index === 0 ? details.anchor : previous?.timing)) {
        const leg = routeLegAt(details, index);
        const buffer = detailsV?.bufferBeforeMinutes ?? 0;
        const departure = previous?.timing?.depart ?? dayStart;
        const previousDepart = Date.parse(departure);
        const expectedOrigin = index === 0 ? details.anchor?.id : previous?.placeId;
        const matched = leg && leg.fromPlaceId === expectedOrigin && leg.toPlaceId === visit.placeId && leg.applicableDate === day.date;
        const timeMismatch = matched && leg.mode === 'transit' && Number.isFinite(previousDepart) &&
          (leg.departureTime ? leg.departureTime !== localClock(departure) : requiresDepartureSlot(detailsV?.protection));
        if (timeMismatch) addFinding(findings, 'ROUTE_SLOT_UNKNOWN', 'UNKNOWN', '需要核对这个出发时刻的交通。', visit.id);
        else if (matched && leg.durationMinutes !== null && previousDepart + (leg.durationMinutes + buffer) * 60000 > Date.parse(visit.timing.arrival))
          addFinding(findings, 'CONNECTION_TOO_LATE', 'FAIL', '前一项结束后，加上交通和预留时间，赶不上这一项。', visit.id);
      }
      if (detailsV?.openingWindow && visit.timing) {
        const arrivalMs = instant(visit.timing.arrival); const departMs = instant(visit.timing.depart);
        if (arrivalMs !== undefined && departMs !== undefined && !withinOpeningWindow(arrivalMs, departMs, detailsV.openingWindow))
          addFinding(findings, 'OUTSIDE_OPENING_WINDOW', 'FAIL', '停留时间超出开放时间。', visit.id);
      }
    }
    const finalVisit = visits.at(-1);
    const returnLeg = routeLegAt(details, visits.length);
    if (finalVisit?.timing && returnLeg && returnLeg.fromPlaceId === finalVisit.placeId &&
        returnLeg.toPlaceId === details.endAnchor?.id && returnLeg.applicableDate === day.date) {
      if (returnLeg.mode === 'transit' && returnLeg.departureTime !== localClock(finalVisit.timing.depart)) {
        addFinding(findings, 'RETURN_SLOT_UNKNOWN', 'UNKNOWN', '返回终点的公共交通尚未按实际离开时刻核对。', day.id);
      } else if (dayEnd && returnLeg.durationMinutes !== null && Date.parse(finalVisit.timing.depart) + returnLeg.durationMinutes * 60000 >
          Date.parse(dayEnd)) {
        addFinding(findings, 'RETURN_AFTER_DAY_END', 'FAIL', '离开最后一个活动后，无法在当天结束时刻前到达终点。', day.id);
      }
    }
  }
  for (const fact of doc.facts) validateFact(fact, now, findings, fact.fromPlaceId);
  const sortedEvents = [...doc.events].sort((a, b) => (instant(a.start) ?? 0) - (instant(b.start) ?? 0));
  let maxEventEnd = Number.NEGATIVE_INFINITY;
  for (const event of sortedEvents) {
    const start = instant(event.start); const end = instant(event.end);
    if (start === undefined || end === undefined || end <= start) addFinding(findings, 'INVALID_EVENT_TIME', 'FAIL', '事件时间区间无效。', event.visitId);
    if (start !== undefined && start < maxEventEnd)
      addFinding(findings, 'EVENT_OVERLAP', 'FAIL', '计划事件时间发生重叠。', event.visitId);
    if (end !== undefined && end > maxEventEnd) maxEventEnd = end;
  }
  // Every accumulated cost term is a known non-negative lower bound (drive tolls and foreign AMap fares are excluded),
  // so an over-budget lower bound is definitive even when some cost components remain unknown.
  if (doc.request.totalBudgetMinor !== null && total > doc.request.totalBudgetMinor) addFinding(findings, 'BUDGET_EXCEEDED', 'FAIL', '路线与住宿的总费用超过预算。');
  if (doc.request.totalBudgetMinor !== null && !budgetKnown) addFinding(findings, 'BUDGET_UNKNOWN', 'UNKNOWN', '费用资料不完整，无法确认预算。');
  const status = findings.some((f) => f.severity === 'FAIL') ? 'CONFLICT' : findings.some((f) => f.severity === 'UNKNOWN') ? 'DRAFT' : 'FEASIBLE';
  return { status, findings };
}

const PROTECTED_ANCHOR_CODE = 'PROTECTED_ANCHOR_TOUCHED';
const REANCHOR_KEYS = ['kind', 'visitId', 'protection', 'bufferBeforeMinutes', 'timing', 'costMinor', 'booking'];
/**
 * Rule layer for hard anchors: a locked activity keeps its time window and its place.
 * Rewriting, moving, replacing or deleting it is a hard conflict, and so is reusing its
 * place ID to change the stored name or coordinates. Only an explicit user re-anchor that
 * restates the protection inside the same change is allowed through.
 */
export function protectedAnchorFindings(doc: TripDocument, changes: readonly PlanChange[]): ValidationFinding[] {
  const findings: ValidationFinding[] = [];
  const locked = doc.core.visits.filter((visit) => isLocked(doc.visitDetails[visit.id]?.protection));
  if (!locked.length) return findings;
  const lockedById = new Map(locked.map((visit) => [visit.id, visit]));
  const finding = (visitId: string, message: string): void => { findings.push({ code: PROTECTED_ANCHOR_CODE, severity: 'FAIL', message, entityId: visitId }); };
  for (const change of changes) {
    if (change.kind === 'parkVisit') {
      const anchor = lockedById.get(change.visitId);
      if (anchor) finding(anchor.id, `“${anchor.title}”已保护，不能暂移至待排池。`);
      continue;
    }
    if (change.kind === 'addUnscheduledPlace') {
      for (const anchor of locked.filter(visit => visit.placeId === change.place.id)) {
        const before = doc.core.places.find(place => place.id === anchor.placeId);
        if (!before) continue;
        const nextCoordinate = change.place.coordinate
          ? { latitude: change.place.coordinate.latitude, longitude: change.place.coordinate.longitude, crs: 'GCJ-02' } : null;
        if (before.name !== change.place.name || JSON.stringify(before.coordinate) !== JSON.stringify(nextCoordinate))
          finding(anchor.id, `“${anchor.title}”已保护，方案不能改写它的地点资料。`);
      }
      continue;
    }
    if (change.kind === 'schedulePlace' || change.kind === 'removeUnscheduledPlace' ||
        change.kind === 'upsertChecklistItem' || change.kind === 'deleteChecklistItem' ||
        change.kind === 'upsertPrivateNote' || change.kind === 'deletePrivateNote') continue;
    if (change.kind === 'addVisit' || change.kind === 'replaceVisit') {
      for (const anchor of locked.filter((visit) => visit.placeId === change.place.id)) {
        const before = doc.core.places.find((place) => place.id === anchor.placeId);
        if (!before) continue;
        const nextCoordinate = change.place.coordinate
          ? { latitude: change.place.coordinate.latitude, longitude: change.place.coordinate.longitude, crs: 'GCJ-02' } : null;
        if (before.name !== change.place.name || JSON.stringify(before.coordinate) !== JSON.stringify(nextCoordinate))
          finding(anchor.id, `“${anchor.title}”已保护，方案不能改写它的地点资料。`);
      }
      if (change.kind === 'addVisit') continue;
    }
    if (!('visitId' in change) || typeof change.visitId !== 'string') continue;
    const anchor = lockedById.get(change.visitId);
    if (!anchor) continue;
    if (change.kind === 'updateVisit') {
      // Erasing private metadata alone never changes the protected activity or its lock.
      if (change.booking === null && Object.keys(change).every(key => ['kind', 'visitId', 'booking'].includes(key))) continue;
      const bookingEdit = change.booking !== undefined || change.costMinor !== undefined;
      const explicitReanchor = change.protection !== undefined && (!bookingEdit || isLocked(change.protection)) &&
        Object.keys(change).every((key) => REANCHOR_KEYS.includes(key));
      if (!explicitReanchor) finding(anchor.id, `“${anchor.title}”已保护，方案不能改动它的时间、地点或内容。`);
      continue;
    }
    const verb = change.kind === 'removeVisit' ? '删除' : change.kind === 'moveVisit' ? '移动' : '替换';
    finding(anchor.id, `“${anchor.title}”已保护，不能被${verb}。`);
  }
  return findings;
}
