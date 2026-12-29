import { DEFAULT_CURRENCY, DEFAULT_TIME_ZONE, PRIVATE_SCOPED_KINDS, evaluateCommand, parseAbsoluteInstant, validateTripSnapshot, type TripLocale } from '@morrow/domain';
import { currencyDefinition, localInstant, tripClock } from './trip-locale.ts';
import { samplePlaces } from './sample-places.ts';
import { invalidateRouteFacts, routeLegAt } from './routes.ts';
import type { EntityKind, EvaluationContext, ManualCommand, TripSnapshot } from '@morrow/domain';
import { BackupSchema, PlaceCandidateSchema, ProposalSchema, RouteFactSchema, TripDocumentSchema, TripRequestSchema } from './schemas.ts';
import { isLocked, normalizeDocumentProtection, PROTECTION_REASONS, requiresDepartureSlot, writeProtection } from './protection.ts';
import type { ApplyErrorCode, ApplyResult, Backup, BackupDocument, MarkdownExportOptions, PlanChange, PlanProposal, PlaceCandidate, ProtectionReason, RouteFact, SetStopProtectionCommand, TripDocument, TripRequest, ValidationFinding, ValidationResult } from './types.ts';

const instant = (v: string | undefined): number | undefined => parseAbsoluteInstant(v);
export function createId(prefix = 'web'): string {
  const webCrypto = globalThis.crypto;
  if (typeof webCrypto?.randomUUID === 'function') return `${prefix}_${webCrypto.randomUUID()}`;
  if (typeof webCrypto?.getRandomValues !== 'function') throw new Error('Secure random ID generation is unavailable');
  const bytes = webCrypto.getRandomValues(new Uint8Array(16));
  return `${prefix}_${Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')}`;
}
const id = (prefix: string) => createId(prefix);
const ctx = (actorId: string, currency: string, operationLedger: EvaluationContext['operationLedger'] = []): EvaluationContext =>
  ({ actorId, operationLedger, currencyDefinitions: [currencyDefinition(currency)] });

const PRIVATE_OR_CREATE_COMMANDS = new Set<string>([
  'createTrip', 'upsertPrivateNote', 'deletePrivateNote', 'upsertActorPreference', 'deleteActorPreference',
  'upsertPrivateChecklistItem', 'deletePrivateChecklistItem',
]);

function command(snapshot: TripSnapshot | null, actorId: string, payload: Record<string, unknown>, ledger: EvaluationContext['operationLedger'] = []): { snapshot: TripSnapshot; ledger: EvaluationContext['operationLedger'] } {
  const base = { tripId: snapshot?.trip.id ?? String(payload.tripId), opId: id('op'), expectedMembershipVersion: snapshot?.trip.membershipVersion ?? 0 };
  const isPrivate = PRIVATE_OR_CREATE_COMMANDS.has(String(payload.kind));
  const full = snapshot
    ? { ...base, ...(isPrivate ? {} : { expectedPlanningVersion: snapshot.trip.planningVersion }), ...payload }
    : { ...base, ...payload };
  const result = evaluateCommand(snapshot, full as ManualCommand, ctx(actorId, snapshot?.trip.currency ?? String(payload.currency), ledger));
  if (result.status !== 'TRANSITION') throw new Error(result.status === 'REJECTED' ? `Domain rejected command: ${result.code}` : 'Unexpected command replay');
  return { snapshot: result.next, ledger: [...ledger, result.pendingOperation] };
}

/** Resolve the acting member for local commands: explicit active member wins, otherwise trip.creatorId. */
export function resolveActorId(snapshot: Pick<TripSnapshot, 'trip'>, requestedActorId?: string | null): string {
  const fallback = snapshot.trip.creatorId;
  if (!requestedActorId) return fallback;
  if (requestedActorId === fallback) return fallback;
  return snapshot.trip.members.some(member => member.actorId === requestedActorId && member.active) ? requestedActorId : fallback;
}

/** Version matching domain `currentVersion` (live entity version, else tombstone version, else 0). */
function snapshotEntityVersion(snapshot: TripSnapshot, kind: EntityKind, entityId: string, creatorId: string | null = null): number {
  const isPrivate = PRIVATE_SCOPED_KINDS.has(kind);
  const list = (kind === 'unscheduled-place' ? snapshot.unscheduledPlaces
    : kind === 'shared-checklist-item' ? snapshot.sharedChecklistItems
      : kind === 'private-checklist-item' ? snapshot.privateChecklistItems
        : kind === 'private-note' ? snapshot.privateNotes
          : kind === 'place' ? snapshot.places : []) as Array<{ id: string; version: number; creatorId?: string }>;
  const live = list.find(entry => entry.id === entityId && (!isPrivate || entry.creatorId === creatorId));
  if (live) return live.version;
  const tombstone = snapshot.tombstones.find(entry => entry.kind === kind && entry.id === entityId && (!isPrivate || entry.creatorId === creatorId));
  return tombstone?.version ?? 0;
}

function candidateForPlace(doc: TripDocument, placeId: string): PlaceCandidate {
  const existing = doc.placeDetails[placeId];
  if (existing) return existing;
  const core = doc.core.places.find(place => place.id === placeId);
  return {
    id: placeId, name: core?.name ?? placeId,
    coordinate: core?.coordinate?.crs === 'GCJ-02' ? { latitude: core.coordinate.latitude, longitude: core.coordinate.longitude, crs: 'GCJ-02' } : null,
    address: null, adcode: null, provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true,
  };
}

const blankDetails = () => ({ mustVisit: false, costMinor: null, internalWalkMeters: null, openingWindow: null });

/**
 * Shared wire-safe projection for any planning/route-estimate request leaving the browser:
 * strips booking records, private notes, actor preferences, private checklist items,
 * private revisions and private-scoped tombstones. Never mutates the caller's document.
 */
export function publicTripDocument(docInput: TripDocument): TripDocument {
  const doc = structuredClone(docInput);
  for (const details of Object.values(doc.visitDetails)) delete details.booking;
  doc.core.privateNotes = [];
  doc.core.privateChecklistItems = [];
  doc.core.privateRevisions = [];
  doc.core.actorPreferences = [];
  const privateKinds = new Set(['private-note', 'actor-preference', 'private-checklist-item']);
  doc.core.tombstones = doc.core.tombstones.filter(entry => !privateKinds.has(entry.kind));
  return doc;
}

export function createTripDocument(input: TripRequest & Partial<TripLocale>, now = new Date().toISOString()): TripDocument {
  return initializeTrip(input, now);
}

function initializeTrip(input: TripRequest & Partial<TripLocale>, now: string, original?: BackupDocument['core']['trip']): TripDocument {
  const { timeZone = DEFAULT_TIME_ZONE, currency = DEFAULT_CURRENCY, ...requestInput } = input;
  const request = TripRequestSchema.parse(requestInput) as TripRequest;
  if (!instant(now)) throw new TypeError('now must be an absolute instant');
  const tripId = id('trip'); const ownerId = id('owner'); let ledger: EvaluationContext['operationLedger'] = [];
  let made = command(null, ownerId, { kind: 'createTrip', tripId, title: original?.title ?? `${request.city} ${request.dayCount}日游`,
    budget: original?.budget ?? null, currency, timeZone, expectedMembershipVersion: 0 }, ledger); let core = made.snapshot; ledger = made.ledger;
  const dayDetails: TripDocument['dayDetails'] = {};
  for (let index = 0; index < request.dayCount; index++) {
    const [year, month, dayOfMonth] = request.startDate.split('-').map(Number);
    const date = new Date(0); date.setUTCHours(0, 0, 0, 0); date.setUTCFullYear(year!, month! - 1, dayOfMonth! + index);
    const dayDate = date.toISOString().slice(0, 10); const dayId = id('day');
    made = command(core, ownerId, { kind: 'addDay', dayId, date: dayDate, timeZone }, ledger);
    core = made.snapshot; ledger = made.ledger;
    dayDetails[dayId] = { anchor: null, endAnchor: null, legs: [] };
  }
  return { schemaVersion: 1, id: id('doc'), revision: 0, updatedAt: new Date(instant(now)!).toISOString(), confirmedDecisions: [],
    core, request, dayDetails, visitDetails: {}, placeDetails: {}, facts: [], events: [] };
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
  if (doc.request.totalBudgetMinor !== null && budgetKnown && total > doc.request.totalBudgetMinor) addFinding(findings, 'BUDGET_EXCEEDED', 'FAIL', '住宿与团队门票费用已超过预算。');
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
    for (const visit of visits) if (visit.timing && (localClock(visit.timing.arrival) < doc.request.dailyStart || localClock(visit.timing.depart) > doc.request.dailyEnd))
      addFinding(findings, 'OUTSIDE_DAY_WINDOW', 'FAIL', '停留时间超出每日安排时段。', visit.id);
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
      if (detailsV?.openingWindow && visit.timing && (localClock(visit.timing.arrival) < detailsV.openingWindow.start || localClock(visit.timing.depart) > detailsV.openingWindow.end))
        addFinding(findings, 'OUTSIDE_OPENING_WINDOW', 'FAIL', '停留时间超出开放时间。', visit.id);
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
  if (doc.request.totalBudgetMinor !== null && budgetKnown && total > doc.request.totalBudgetMinor) addFinding(findings, 'BUDGET_EXCEEDED', 'FAIL', '路线与住宿的总费用超过预算。');
  if (doc.request.totalBudgetMinor !== null && !budgetKnown) addFinding(findings, 'BUDGET_UNKNOWN', 'UNKNOWN', '费用资料不完整，无法确认预算。');
  const status = findings.some((f) => f.severity === 'FAIL') ? 'CONFLICT' : findings.some((f) => f.severity === 'UNKNOWN') ? 'DRAFT' : 'FEASIBLE';
  return { status, findings };
}

function applyOne(doc: TripDocument, change: PlanChange, ledger: EvaluationContext['operationLedger'], requestedActorId?: string): EvaluationContext['operationLedger'] {
  let current = doc.core; let nextLedger = ledger; const actorId = resolveActorId(current, requestedActorId);
  const before = { ...doc, dayDetails: { ...doc.dayDetails } };
  const affected = new Set<string>();
  const apply = (payload: Record<string, unknown>) => { const made = command(current, actorId, payload, nextLedger); current = made.snapshot; nextLedger = made.ledger; };
  switch (change.kind) {
    case 'addVisit':
    case 'replaceVisit': {
      const replaced = change.kind === 'replaceVisit' ? current.visits.find(v => v.id === change.visitId) : undefined;
      const day = current.days.find(d => d.id === (change.kind === 'addVisit' ? change.dayId : replaced?.dayId));
      if (!day || (change.kind === 'replaceVisit' && !replaced)) throw new Error('missing visit or day');
      const placeId = change.place.id; const existed = current.places.find((p) => p.id === placeId);
      apply({ kind: 'upsertPlace', placeId, expectedEntityVersion: existed?.version ?? 0, name: change.place.name,
        coordinate: change.place.coordinate ? { latitude: change.place.coordinate.latitude, longitude: change.place.coordinate.longitude, crs: 'GCJ-02' } : null,
        timeZone: current.trip.timeZone });
      const freshDay = current.days.find(d => d.id === day.id)!;
      const visitId = replaced?.id ?? id('visit');
      const atIndex = change.kind === 'addVisit' ? change.atIndex ?? freshDay.visitIds.length : freshDay.visitIds.indexOf(visitId);
      apply({ kind: 'upsertVisit', visitId, expectedEntityVersion: replaced?.version ?? 0, expectedDayVersion: freshDay.version,
        dayId: day.id, placeId, atIndex, title: change.title, timing: change.timing, minimumStayMinutes: change.minimumStayMinutes });
      doc.placeDetails[change.place.id] = structuredClone(change.place);
      doc.visitDetails[visitId] = { mustVisit: (change.kind === 'addVisit' ? change.mustVisit : undefined) ?? doc.request.mustVisit.includes(change.place.name), costMinor: change.costMinor,
        internalWalkMeters: change.internalWalkMeters ?? null, openingWindow: change.openingWindow ?? null };
      affected.add(day.id);
      if (existed) for (const other of current.visits) if (other.placeId === placeId) affected.add(other.dayId);
      break;
    }
    case 'updateVisit': {
      const visit = current.visits.find((v) => v.id === change.visitId); if (!visit) throw new Error('missing visit');
      const day = current.days.find((d) => d.id === visit.dayId)!; const index = day.visitIds.indexOf(visit.id);
      apply({ kind: 'upsertVisit', visitId: visit.id, expectedEntityVersion: visit.version, expectedDayVersion: day.version, dayId: visit.dayId,
        placeId: visit.placeId, atIndex: index, title: change.title ?? visit.title, timing: change.timing === undefined ? visit.timing : change.timing,
        minimumStayMinutes: change.minimumStayMinutes === undefined ? visit.minimumStayMinutes : change.minimumStayMinutes });
      const details = doc.visitDetails[visit.id] ?? blankDetails();
      doc.visitDetails[visit.id] = { ...details, ...(change.costMinor !== undefined ? { costMinor: change.costMinor } : {}),
        ...(change.mustVisit !== undefined ? { mustVisit: change.mustVisit } : {}), ...(change.internalWalkMeters !== undefined ? { internalWalkMeters: change.internalWalkMeters } : {}),
        ...(change.openingWindow !== undefined ? { openingWindow: change.openingWindow } : {}),
        ...(change.booking !== undefined ? { booking: structuredClone(change.booking) } : {}) };
      if (change.protection !== undefined) writeProtection(doc.visitDetails[visit.id]!, change.protection);
      if (change.bufferBeforeMinutes !== undefined) doc.visitDetails[visit.id]!.bufferBeforeMinutes = change.bufferBeforeMinutes;
      if (change.timing !== undefined) affected.add(visit.dayId);
      break;
    }
    case 'removeVisit': {
      const visit = current.visits.find((v) => v.id === change.visitId); if (!visit) throw new Error('missing visit');
      const day = current.days.find((d) => d.id === visit.dayId)!;
      apply({ kind: 'deleteVisit', visitId: visit.id, expectedEntityVersion: visit.version, expectedDayVersion: day.version });
      delete doc.visitDetails[visit.id]; affected.add(day.id); break;
    }
    case 'moveVisit': {
      const visit = current.visits.find((v) => v.id === change.visitId); const target = current.days.find((d) => d.id === change.targetDayId);
      if (!visit || !target) throw new Error('missing visit or day'); const source = current.days.find((d) => d.id === visit.dayId)!;
      apply({ kind: 'moveVisit', visitId: visit.id, expectedEntityVersion: visit.version, expectedSourceDayVersion: source.version,
        expectedTargetDayVersion: target.version, targetDayId: target.id, atIndex: change.atIndex ?? target.visitIds.length, timing: visit.timing });
      affected.add(source.id); affected.add(target.id); break;
    }
    case 'setConstraints': {
      if (change.request.city !== undefined && change.request.city !== doc.request.city ||
          change.request.startDate !== undefined && change.request.startDate !== doc.request.startDate ||
          change.request.dayCount !== undefined && change.request.dayCount !== doc.request.dayCount)
        throw new TypeError('STRUCTURAL_CHANGE_UNSUPPORTED');
      const affectsRoutes = change.request.dailyStart !== undefined && change.request.dailyStart !== doc.request.dailyStart ||
        change.request.dailyEnd !== undefined && change.request.dailyEnd !== doc.request.dailyEnd;
      doc.request = TripRequestSchema.parse({ ...doc.request, ...change.request }) as TripRequest;
      if (affectsRoutes) for (const day of current.days) affected.add(day.id);
      break;
    }
    case 'setAnchor': {
      if (!doc.dayDetails[change.dayId]) throw new Error('missing day');
      const previous = doc.dayDetails[change.dayId]!; const nextEnd = change.endAnchor === undefined ? change.anchor : change.endAnchor;
      const changed = JSON.stringify(previous.anchor) !== JSON.stringify(change.anchor) || JSON.stringify(previous.endAnchor ?? null) !== JSON.stringify(nextEnd);
      doc.dayDetails[change.dayId] = { ...previous, anchor: change.anchor, endAnchor: nextEnd };
      if (changed) affected.add(change.dayId);
      break;
    }
    case 'replaceDayRoutes': {
      if (!doc.dayDetails[change.dayId]) throw new Error('missing day');
      change.legs.forEach((f) => RouteFactSchema.parse(f));
      const { legSlots, ...details } = doc.dayDetails[change.dayId]!;
      doc.dayDetails[change.dayId] = { ...details, legs: structuredClone(change.legs) }; break;
    }
    case 'parkVisit': {
      const visit = current.visits.find(v => v.id === change.visitId); if (!visit) throw new Error('missing visit');
      const day = current.days.find(d => d.id === visit.dayId)!;
      if (isLocked(doc.visitDetails[visit.id]?.protection)) throw new Error('locked visit cannot be parked');
      apply({ kind: 'parkVisit', visitId: visit.id, expectedEntityVersion: visit.version, expectedDayVersion: day.version,
        unscheduledId: change.unscheduledId ?? id('pool'), note: change.note ?? null });
      delete doc.visitDetails[visit.id];
      affected.add(day.id);
      break;
    }
    case 'schedulePlace': {
      const pooled = current.unscheduledPlaces.find(u => u.id === change.unscheduledId); if (!pooled) throw new Error('missing pooled place');
      const day = current.days.find(d => d.id === change.dayId); if (!day) throw new Error('missing day');
      const place = current.places.find(p => p.id === pooled.placeId); if (!place) throw new Error('missing pooled core place');
      const visitId = id('visit');
      const atIndex = Math.min(change.atIndex ?? day.visitIds.length, day.visitIds.length);
      apply({ kind: 'schedulePlace', unscheduledId: pooled.id, expectedUnscheduledVersion: pooled.version, expectedDayVersion: day.version,
        visitId, dayId: day.id, atIndex, title: (change.title ?? '').trim() || place.name,
        timing: change.timing ?? null, minimumStayMinutes: change.minimumStayMinutes ?? null });
      doc.placeDetails[place.id] = structuredClone(candidateForPlace(doc, place.id));
      const averageCost = doc.placeDetails[place.id]?.averageCostMinor ?? null;
      doc.visitDetails[visitId] = { mustVisit: doc.request.mustVisit.includes(place.name), costMinor: change.costMinor !== undefined ? change.costMinor : averageCost,
        internalWalkMeters: null, openingWindow: null };
      affected.add(day.id);
      break;
    }
    case 'addUnscheduledPlace': {
      const existed = current.places.find(p => p.id === change.place.id);
      apply({ kind: 'upsertPlace', placeId: change.place.id, expectedEntityVersion: existed?.version ?? snapshotEntityVersion(current, 'place', change.place.id),
        name: change.place.name, coordinate: change.place.coordinate ? { latitude: change.place.coordinate.latitude, longitude: change.place.coordinate.longitude, crs: 'GCJ-02' } : null,
        timeZone: current.trip.timeZone });
      doc.placeDetails[change.place.id] = structuredClone(change.place);
      if (!current.unscheduledPlaces.some(u => u.placeId === change.place.id)) {
        const requestedId = change.unscheduledId ?? id('pool');
        apply({ kind: 'upsertUnscheduledPlace', unscheduledId: requestedId, expectedEntityVersion: snapshotEntityVersion(current, 'unscheduled-place', requestedId),
          placeId: change.place.id, note: change.note ?? null });
      }
      break;
    }
    case 'removeUnscheduledPlace': {
      const pooled = current.unscheduledPlaces.find(u => u.id === change.unscheduledId); if (!pooled) throw new Error('missing pooled place');
      apply({ kind: 'deleteUnscheduledPlace', unscheduledId: pooled.id, expectedEntityVersion: pooled.version });
      break;
    }
    case 'upsertChecklistItem': {
      const category = change.category.trim(); const label = change.label.trim();
      if (!category || !label) throw new Error('checklist category and label must be non-empty');
      const itemId = change.itemId ?? id('check');
      const kind: EntityKind = change.scope === 'shared' ? 'shared-checklist-item' : 'private-checklist-item';
      const existing = change.scope === 'shared'
        ? current.sharedChecklistItems.find(item => item.id === itemId)
        : current.privateChecklistItems.find(item => item.id === itemId && item.creatorId === actorId);
      const checked = change.checked ?? existing?.checked ?? false;
      apply(change.scope === 'shared'
        ? { kind: 'upsertSharedChecklistItem', itemId, expectedEntityVersion: existing?.version ?? snapshotEntityVersion(current, kind, itemId), category, label, checked }
        : { kind: 'upsertPrivateChecklistItem', itemId, expectedEntityVersion: existing?.version ?? snapshotEntityVersion(current, kind, itemId, actorId), category, label, checked });
      break;
    }
    case 'deleteChecklistItem': {
      if (change.scope === 'shared') {
        const item = current.sharedChecklistItems.find(entry => entry.id === change.itemId); if (!item) throw new Error('missing shared checklist item');
        apply({ kind: 'deleteSharedChecklistItem', itemId: item.id, expectedEntityVersion: item.version });
      } else {
        const item = current.privateChecklistItems.find(entry => entry.id === change.itemId && entry.creatorId === actorId); if (!item) throw new Error('missing private checklist item');
        apply({ kind: 'deletePrivateChecklistItem', itemId: item.id, expectedEntityVersion: item.version });
      }
      break;
    }
    case 'upsertPrivateNote': {
      const body = change.body.trim(); if (!body) throw new Error('private note body must not be empty');
      const noteId = change.noteId ?? id('note');
      const existing = current.privateNotes.find(note => note.id === noteId && note.creatorId === actorId);
      const visitId = change.visitId === undefined ? (existing?.visitId ?? null) : change.visitId;
      apply({ kind: 'upsertPrivateNote', noteId, expectedEntityVersion: existing?.version ?? snapshotEntityVersion(current, 'private-note', noteId, actorId), visitId, body });
      break;
    }
    case 'deletePrivateNote': {
      const note = current.privateNotes.find(entry => entry.id === change.noteId && entry.creatorId === actorId); if (!note) throw new Error('missing private note');
      apply({ kind: 'deletePrivateNote', noteId: note.id, expectedEntityVersion: note.version });
      break;
    }
  }
  doc.core = current;
  if (affected.size) invalidateRouteFacts(before, doc, affected);
  return nextLedger;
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

export function applyChanges(docInput: TripDocument, changesInput: PlanChange[], now = new Date().toISOString(), expectedRevision?: number, actorId?: string): ApplyResult {
  const fail = (code: ApplyErrorCode, finding: ValidationFinding | ValidationFinding[], validation = validatePlan(docInput, now)): ApplyResult =>
    ({ ok: false, document: docInput, code, findings: Array.isArray(finding) ? finding : [finding], validation });
  const parsed = TripDocumentSchema.safeParse(docInput);
  if (!parsed.success || !Array.isArray(changesInput) || changesInput.length === 0 || !instant(now)) return fail('MALFORMED', { code: 'MALFORMED', severity: 'FAIL', message: '行程或变更数据结构无效。', entityId: null });
  if (expectedRevision !== undefined && expectedRevision !== docInput.revision) return fail('STALE_REVISION', { code: 'STALE_REVISION', severity: 'FAIL', message: '行程已更新，请基于最新版本重新应用。', entityId: docInput.id });
  if (!changesInput.every(isValidChange)) return fail('MALFORMED', { code: 'MALFORMED', severity: 'FAIL', message: '变更类型或字段无效。', entityId: null });
  const unsupported = changesInput.find((change) => change.kind === 'setConstraints' &&
    (change.request.city !== undefined && change.request.city !== docInput.request.city ||
      change.request.startDate !== undefined && change.request.startDate !== docInput.request.startDate ||
      change.request.dayCount !== undefined && change.request.dayCount !== docInput.request.dayCount));
  if (unsupported) return fail('STRUCTURAL_CHANGE_UNSUPPORTED', { code: 'STRUCTURAL_CHANGE_UNSUPPORTED', severity: 'FAIL',
    message: '暂不支持直接修改城市、出发日期或天数，请新建行程。', entityId: docInput.id });
  const anchorFindings = protectedAnchorFindings(docInput, changesInput);
  if (anchorFindings.length) return fail('PROPOSAL_REJECTED', anchorFindings);
  const working = normalizeDocumentProtection(parsed.data); let ledger: EvaluationContext['operationLedger'] = [];
  try {
    for (const raw of changesInput) {
      const change = raw as PlanChange;
      ledger = applyOne(working, change, ledger, actorId);
    }
    working.revision += 1; working.updatedAt = new Date(instant(now)!).toISOString();
    const validation = validatePlan(working, now);
    return { ok: true, document: working, validation };
  } catch {
    return fail('BATCH_FAILED', { code: 'BATCH_FAILED', severity: 'FAIL', message: '整组变更未应用：至少一项与当前行程冲突。', entityId: null });
  }
}
/**
 * SET_STOP_PROTECTION: the user's own decision about one activity anchor.
 * It rewrites only the protection record and advances the document revision, so every
 * preview still bound to the previous revision becomes stale instead of overwriting the lock.
 */
export function setStopProtection(docInput: TripDocument, command: SetStopProtectionCommand, now = new Date().toISOString(), expectedRevision?: number): ApplyResult {
  const invalid = (code: ApplyErrorCode, message: string, entityId: string | null): ApplyResult =>
    ({ ok: false, document: docInput, code, findings: [{ code, severity: 'FAIL', message, entityId }], validation: validatePlan(docInput, now) });
  const parsed = TripDocumentSchema.safeParse(docInput);
  if (!parsed.success || !instant(now)) return invalid('MALFORMED', '行程数据结构无效。', null);
  if (!command || command.kind !== 'SET_STOP_PROTECTION' || typeof command.visitId !== 'string' || !command.visitId ||
      typeof command.locked !== 'boolean' || (command.reason !== undefined && !PROTECTION_REASONS.includes(command.reason)))
    return invalid('MALFORMED', '保护设置命令无效。', null);
  if (expectedRevision !== undefined && expectedRevision !== docInput.revision) return invalid('STALE_REVISION', '行程已更新，请基于最新版本重新设置保护。', docInput.id);
  if (!docInput.core.visits.some((visit) => visit.id === command.visitId)) return invalid('MALFORMED', '要保护的安排已不存在。', command.visitId);
  const working = normalizeDocumentProtection(parsed.data);
  const details = working.visitDetails[command.visitId] ?? blankDetails();
  working.visitDetails[command.visitId] = details;
  writeProtection(details, command.locked ? { locked: true, reason: command.reason ?? 'manual' } : null);
  working.revision += 1; working.updatedAt = new Date(instant(now)!).toISOString();
  return { ok: true, document: working, validation: validatePlan(working, now) };
}
/** Restore a prior planning state through domain commands so entity versions and tombstones remain monotonic. */
export function restoreDocument(currentInput: TripDocument, beforeInput: TripDocument, now = new Date().toISOString(), requestedActorId?: string): TripDocument {
  const current = TripDocumentSchema.parse(currentInput) as TripDocument;
  const before = TripDocumentSchema.parse(beforeInput) as TripDocument;
  if (!instant(now) || current.core.trip.id !== before.core.trip.id ||
      current.core.days.map((d) => d.id).join('\0') !== before.core.days.map((d) => d.id).join('\0'))
    throw new TypeError('Cannot restore across a different trip or day structure');
  let snapshot = current.core; let ledger: EvaluationContext['operationLedger'] = []; const actorId = resolveActorId(snapshot, requestedActorId);
  const apply = (payload: Record<string, unknown>) => { const made = command(snapshot, actorId, payload, ledger); snapshot = made.snapshot; ledger = made.ledger; };
  for (const visit of [...snapshot.visits]) {
    const day = snapshot.days.find((d) => d.id === visit.dayId)!;
    apply({ kind: 'deleteVisit', visitId: visit.id, expectedEntityVersion: visit.version, expectedDayVersion: day.version });
  }
  for (const place of before.core.places) {
    const existing = snapshot.places.find((p) => p.id === place.id);
    const expectedEntityVersion = existing?.version ?? snapshot.tombstones.find((t) => t.kind === 'place' && t.id === place.id)?.version ?? 0;
    apply({ kind: 'upsertPlace', placeId: place.id, expectedEntityVersion, name: place.name,
      coordinate: place.coordinate, timeZone: place.timeZone });
  }
  for (const dayBefore of before.core.days) for (const [atIndex, visitId] of dayBefore.visitIds.entries()) {
    const visit = before.core.visits.find((v) => v.id === visitId)!; const day = snapshot.days.find((d) => d.id === dayBefore.id)!;
    const existingVersion = snapshot.visits.find((v) => v.id === visit.id)?.version ??
      snapshot.tombstones.find((t) => t.kind === 'visit' && t.id === visit.id)?.version ?? 0;
    apply({ kind: 'upsertVisit', visitId: visit.id, expectedEntityVersion: existingVersion, expectedDayVersion: day.version,
      dayId: day.id, placeId: visit.placeId, atIndex, title: visit.title, timing: visit.timing, minimumStayMinutes: visit.minimumStayMinutes });
  }
  // Reconcile unscheduled pool (public, keyed by id).
  const beforePoolIds = new Set(before.core.unscheduledPlaces.map(entry => entry.id));
  for (const entry of [...snapshot.unscheduledPlaces]) if (!beforePoolIds.has(entry.id)) {
    apply({ kind: 'deleteUnscheduledPlace', unscheduledId: entry.id, expectedEntityVersion: entry.version });
  }
  for (const entry of before.core.unscheduledPlaces) {
    apply({ kind: 'upsertUnscheduledPlace', unscheduledId: entry.id,
      expectedEntityVersion: snapshotEntityVersion(snapshot, 'unscheduled-place', entry.id), placeId: entry.placeId, note: entry.note });
  }
  // Reconcile shared checklist (public).
  const beforeSharedIds = new Set(before.core.sharedChecklistItems.map(entry => entry.id));
  for (const item of [...snapshot.sharedChecklistItems]) if (!beforeSharedIds.has(item.id)) {
    apply({ kind: 'deleteSharedChecklistItem', itemId: item.id, expectedEntityVersion: item.version });
  }
  for (const item of before.core.sharedChecklistItems) {
    apply({ kind: 'upsertSharedChecklistItem', itemId: item.id,
      expectedEntityVersion: snapshotEntityVersion(snapshot, 'shared-checklist-item', item.id), category: item.category, label: item.label, checked: item.checked });
  }
  // Reconcile only this actor's private checklists & notes (never touch peer-private data).
  const beforePrivateCheckIds = new Set(before.core.privateChecklistItems.filter(i => i.creatorId === actorId).map(i => i.id));
  for (const item of [...snapshot.privateChecklistItems]) if (item.creatorId === actorId && !beforePrivateCheckIds.has(item.id)) {
    apply({ kind: 'deletePrivateChecklistItem', itemId: item.id, expectedEntityVersion: item.version });
  }
  for (const item of before.core.privateChecklistItems.filter(i => i.creatorId === actorId)) {
    apply({ kind: 'upsertPrivateChecklistItem', itemId: item.id,
      expectedEntityVersion: snapshotEntityVersion(snapshot, 'private-checklist-item', item.id, actorId), category: item.category, label: item.label, checked: item.checked });
  }
  const beforeNoteIds = new Set(before.core.privateNotes.filter(n => n.creatorId === actorId).map(n => n.id));
  for (const note of [...snapshot.privateNotes]) if (note.creatorId === actorId && !beforeNoteIds.has(note.id)) {
    apply({ kind: 'deletePrivateNote', noteId: note.id, expectedEntityVersion: note.version });
  }
  for (const note of before.core.privateNotes.filter(n => n.creatorId === actorId)) {
    apply({ kind: 'upsertPrivateNote', noteId: note.id,
      expectedEntityVersion: snapshotEntityVersion(snapshot, 'private-note', note.id, actorId), visitId: note.visitId, body: note.body });
  }
  const preservedPlaceIds = new Set(before.core.places.map((p) => p.id));
  const pooledPlaceIds = new Set(snapshot.unscheduledPlaces.map((p) => p.placeId));
  const removedPlaces = snapshot.places.filter((p) => !preservedPlaceIds.has(p.id) && !pooledPlaceIds.has(p.id));
  if (removedPlaces.length) {
    snapshot.places = snapshot.places.filter((p) => !removedPlaces.some((removed) => removed.id === p.id));
    for (const place of removedPlaces) snapshot.tombstones.push({ kind: 'place', id: place.id, version: place.version + 1, creatorId: null });
    snapshot.trip.planningVersion += 1; snapshot.localRevision += 1;
    snapshot = validateTripSnapshot(snapshot, ctx(actorId, snapshot.trip.currency));
  }
  const restored: TripDocument = { ...structuredClone(before), core: snapshot,
    revision: Math.max(current.revision, before.revision) + 1, updatedAt: new Date(instant(now)!).toISOString() };
  TripDocumentSchema.parse(restored);
  return restored;
}
function isValidChange(value: unknown): value is PlanChange {
  return ProposalSchema.safeParse({ id: 'validation', baseRevision: 0, createdAt: '2027-01-01T00:00:00Z', expiresAt: '2027-01-02T00:00:00Z',
    summary: '', changes: [value], sources: [], validation: { status: 'DRAFT', findings: [] } }).success;
}

export function applyProposal(doc: TripDocument, proposalInput: PlanProposal, now = new Date().toISOString()): ApplyResult {
  const parsed = ProposalSchema.safeParse(proposalInput);
  if (!parsed.success || !instant(now) || instant(parsed.data.expiresAt) === undefined || instant(parsed.data.createdAt) === undefined)
    return { ok: false, document: doc, code: 'MALFORMED', findings: [{ code: 'MALFORMED', severity: 'FAIL', message: '方案数据无效。', entityId: null }], validation: validatePlan(doc, now) };
  if (parsed.data.baseRevision !== doc.revision || instant(doc.updatedAt) === undefined)
    return { ok: false, document: doc, code: 'STALE_REVISION', findings: [{ code: 'STALE_REVISION', severity: 'FAIL', message: '方案基于旧版本，请重新生成。', entityId: proposalInput.id }], validation: validatePlan(doc, now) };
  if (instant(parsed.data.expiresAt)! <= instant(now)!) return { ok: false, document: doc, code: 'STALE_REVISION', findings: [{ code: 'PROPOSAL_EXPIRED', severity: 'FAIL', message: '方案已过期。', entityId: proposalInput.id }], validation: validatePlan(doc, now) };
  const anchorFindings = protectedAnchorFindings(doc, proposalInput.changes);
  if (anchorFindings.length) return { ok: false, document: doc, code: 'PROPOSAL_REJECTED', findings: anchorFindings, validation: validatePlan(doc, now) };
  if (parsed.data.validation.status === 'CONFLICT' || parsed.data.validation.findings.some((f) => f.severity === 'FAIL'))
    return { ok: false, document: doc, code: 'PROPOSAL_REJECTED', findings: parsed.data.validation.findings.filter((f) => f.severity === 'FAIL'), validation: validatePlan(doc, now) };
  if (proposalInput.changes.some((c) => c.kind === 'setConstraints' && widensConstraints(doc.request, c.request)))
    return { ok: false, document: doc, code: 'PROPOSAL_REJECTED', findings: [{ code: 'CONSTRAINT_RELAXATION', severity: 'FAIL', message: '方案不能移除必去地点或放宽约束。', entityId: null }], validation: validatePlan(doc, now) };
  if (proposalInput.changes.some(c => c.kind === 'updateVisit' && (c.protection !== undefined || c.bufferBeforeMinutes !== undefined || c.mustVisit === false || c.booking !== undefined)))
    return { ok: false, document: doc, code: 'PROPOSAL_REJECTED', findings: [{ code: 'PROTECTION_CHANGE', severity: 'FAIL', message: '请手动更改保护设置。', entityId: null }], validation: validatePlan(doc, now) };
  if (proposalInput.changes.some(c => c.kind === 'upsertPrivateNote' || c.kind === 'deletePrivateNote' ||
      c.kind === 'upsertChecklistItem' || c.kind === 'deleteChecklistItem' ||
      c.kind === 'addUnscheduledPlace' || c.kind === 'removeUnscheduledPlace'))
    return { ok: false, document: doc, code: 'PROPOSAL_REJECTED', findings: [{ code: 'PRIVATE_CHANGE', severity: 'FAIL', message: '私人笔记、清单与候选池整理只能由用户手动操作。', entityId: null }], validation: validatePlan(doc, now) };
  if (proposalInput.changes.some((c) => (c.kind === 'removeVisit' || c.kind === 'replaceVisit' || c.kind === 'parkVisit') && (doc.visitDetails[c.visitId]?.mustVisit ||
      doc.request.mustVisit.some((name) => name.toLocaleLowerCase() === (doc.core.places.find((p) => p.id === doc.core.visits.find((v) => v.id === c.visitId)?.placeId)?.name ?? '').toLocaleLowerCase()))))
    return { ok: false, document: doc, code: 'PROPOSAL_REJECTED', findings: [{ code: 'MUST_VISIT_REMOVAL', severity: 'FAIL', message: '方案不能移除已锁定必去地点。', entityId: null }], validation: validatePlan(doc, now) };
  const result = applyChanges(doc, proposalInput.changes, now, proposalInput.baseRevision);
  if (!result.ok) return result;
  const originalIds = new Set(doc.core.visits.map(v => v.id));
  for (const previous of doc.core.visits) {
    const minimum = previous.minimumStayMinutes;
    if (minimum === null) continue;
    const retained = result.document.core.visits.find(v => v.id === previous.id);
    const samePlace = retained ? [retained].filter(v => v.placeId === previous.placeId) :
      result.document.core.visits.filter(v => !originalIds.has(v.id) && v.dayId === previous.dayId && v.placeId === previous.placeId);
    if (samePlace.some(v => v.minimumStayMinutes === null || v.minimumStayMinutes < minimum))
      return { ok: false, document: doc, code: 'PROPOSAL_REJECTED',
        findings: [{ code: 'MINIMUM_STAY_RELAXATION', severity: 'FAIL', message: '同一项活动的最低停留时长只能由用户放宽。', entityId: previous.id }],
        validation: validatePlan(doc, now) };
  }
  for (const visit of doc.core.visits.filter(v => isLocked(doc.visitDetails[v.id]?.protection))) {
    // Adding a place with a reused ID may indirectly rewrite a locked node's coordinates.
    const before = doc.core.places.find(p => p.id === visit.placeId);
    const after = result.document.core.places.find(p => p.id === visit.placeId);
    if (before?.name !== after?.name || JSON.stringify(before?.coordinate) !== JSON.stringify(after?.coordinate))
      return { ok: false, document: doc, code: 'PROPOSAL_REJECTED', findings: [{ code: 'VISIT_PROTECTED', severity: 'FAIL', message: '方案会改动已保护地点。', entityId: visit.id }], validation: validatePlan(doc, now) };
  }
  const merged = structuredClone(result.document); merged.facts.push(...proposalInput.sources.map((f) => RouteFactSchema.parse(f) as RouteFact));
  const validation = validatePlan(merged, now);
  if (validation.status === 'CONFLICT') return { ok: false, document: doc, code: 'PROPOSAL_REJECTED',
    findings: validation.findings.filter((f) => f.severity === 'FAIL'), validation: validatePlan(doc, now) };
  if (planningValues(doc) === planningValues(merged)) return { ok: false, document: doc, code: 'PROPOSAL_REJECTED',
    findings: [{ code: 'PROPOSAL_NO_EFFECT', severity: 'FAIL', message: '这份提案没有改变行程或补充新的路线依据。', entityId: null }],
    validation: validatePlan(doc, now) };
  return { ...result, document: merged, validation };
}

/** One explicit user exception lives only in memory. Never persist an unlocked intermediate snapshot. */
export function reviewWithExceptions(doc: TripDocument, proposal: PlanProposal, approved: readonly string[]): ApplyResult {
  if (!approved.length) return applyProposal(doc, proposal);
  const working = structuredClone(doc);
  for (const id of approved) {
    const detail = working.visitDetails[id];
    if (!detail || !isLocked(detail.protection)) continue;
    if (proposal.changes.some(c => (c.kind === 'removeVisit' || c.kind === 'replaceVisit') && c.visitId === id)) continue;
    delete detail.protection;
  }
  const checked = applyProposal(working, proposal);
  if (!checked.ok) return { ...checked, document: doc };
  for (const id of approved) {
    if (doc.visitDetails[id]?.protection && checked.document.visitDetails[id])
      writeProtection(checked.document.visitDetails[id]!, doc.visitDetails[id]!.protection!);
  }
  const validation = validatePlan(checked.document);
  if (validation.status === 'CONFLICT') return { ok: false, document: doc, code: 'PROPOSAL_REJECTED',
    findings: validation.findings.filter(f => f.severity === 'FAIL'), validation };
  return { ...checked, validation };
}
function widensConstraints(base: TripRequest, patch: Partial<TripRequest>): boolean {
  if (patch.mustVisit && base.mustVisit.some((name) => !patch.mustVisit!.includes(name))) return true;
  if (patch.maxWalkMeters !== undefined && base.maxWalkMeters !== null && (patch.maxWalkMeters === null || patch.maxWalkMeters > base.maxWalkMeters)) return true;
  if (patch.maxTransfers !== undefined && base.maxTransfers !== null && (patch.maxTransfers === null || patch.maxTransfers > base.maxTransfers)) return true;
  if (patch.totalBudgetMinor !== undefined && base.totalBudgetMinor !== null && (patch.totalBudgetMinor === null || patch.totalBudgetMinor > base.totalBudgetMinor)) return true;
  return false;
}

function publicDocument(doc: TripDocument): BackupDocument {
  const { id, title, budget, currency, timeZone } = doc.core.trip;
  const core = { trip: { id, title, budget, currency, timeZone },
    days: doc.core.days.map(({ id: dayId, date, visitIds }) => ({ id: dayId, date, visitIds })),
    places: doc.core.places.map(({ id: placeId, name, coordinate, timeZone }) => ({ id: placeId, name, coordinate, timeZone })),
    visits: doc.core.visits.map(({ id: visitId, dayId, placeId, title, timing, minimumStayMinutes }) => ({ id: visitId, dayId, placeId, title, timing, minimumStayMinutes })),
    unscheduledPlaces: doc.core.unscheduledPlaces.map(u => ({ placeId: u.placeId, note: u.note ?? null })),
    sharedChecklistItems: doc.core.sharedChecklistItems.map(i => ({ category: i.category, label: i.label, checked: i.checked })) };
  return { ...doc, core };
}

/**
 * Local deep clone for non-destructive conflict resolution ("save as independent local copy"):
 * mints fresh doc/trip/day/place/visit/pool/checklist/note IDs while preserving the operator's local
 * bookings, privateNotes (visitId remapped), privateChecklistItems, actorPreferences, unscheduled pool and shared checklist.
 * Unlike exportBackup, this never leaves this device unless the user explicitly pushes the new copy.
 */
export function cloneTripDocument(docInput: TripDocument, now = new Date().toISOString()): TripDocument {
  const source = TripDocumentSchema.parse(docInput) as TripDocument;
  const timestamp = new Date(instant(now)!).toISOString();
  const out = structuredClone(source);
  const newTripId = id('trip');
  const dayMap = new Map(source.core.days.map(day => [day.id, id('day')] as const));
  const visitMap = new Map(source.core.visits.map(visit => [visit.id, id('visit')] as const));
  const placeMap = new Map<string, string>();
  const mappedPlaceId = (oldId: string): string => {
    let value = placeMap.get(oldId);
    if (!value) { value = id('place'); placeMap.set(oldId, value); }
    return value;
  };
  const remapCandidate = (candidate: TripDocument['dayDetails'][string]['anchor']) =>
    candidate ? { ...structuredClone(candidate), id: mappedPlaceId(candidate.id) } : null;
  const remapFact = (fact: RouteFact): RouteFact =>
    ({ ...structuredClone(fact), fromPlaceId: mappedPlaceId(fact.fromPlaceId), toPlaceId: mappedPlaceId(fact.toPlaceId) });

  out.id = id('doc');
  out.revision = 0;
  out.updatedAt = timestamp;
  out.core.trip = { ...out.core.trip, id: newTripId };
  out.core.localRevision = 1;
  out.core.tombstones = [];
  out.core.days = source.core.days.map(day => ({
    ...day, id: dayMap.get(day.id)!, tripId: newTripId, visitIds: day.visitIds.map(vid => visitMap.get(vid)!).filter(Boolean),
  }));
  out.core.places = source.core.places.map(place => ({ ...place, id: mappedPlaceId(place.id), tripId: newTripId }));
  out.core.visits = source.core.visits.map(visit => ({
    ...visit, id: visitMap.get(visit.id)!, tripId: newTripId, dayId: dayMap.get(visit.dayId)!, placeId: mappedPlaceId(visit.placeId),
  }));
  out.core.unscheduledPlaces = source.core.unscheduledPlaces
    .filter(entry => placeMap.has(entry.placeId) && source.core.places.some(place => place.id === entry.placeId))
    .map(entry => ({ ...entry, id: id('pool'), tripId: newTripId, placeId: mappedPlaceId(entry.placeId) }));
  out.core.sharedChecklistItems = source.core.sharedChecklistItems.map(item => ({ ...item, id: id('check'), tripId: newTripId }));
  out.core.privateChecklistItems = source.core.privateChecklistItems.map(item => ({ ...item, id: id('pcheck'), tripId: newTripId }));
  out.core.privateNotes = source.core.privateNotes.map(note => ({
    ...note, id: id('note'), tripId: newTripId,
    visitId: note.visitId ? (visitMap.get(note.visitId) ?? null) : null,
  }));
  out.core.tripPreferences = source.core.tripPreferences.map(item => ({ ...item, id: id('pref'), tripId: newTripId }));
  out.core.actorPreferences = source.core.actorPreferences.map(item => ({ ...item, id: id('apref'), tripId: newTripId }));
  // Keep privateRevisions consistent with surviving actor IDs (already member-validated by schema).

  const placeIds = new Set(out.core.places.map(place => place.id));
  const remappedPlaceDetails: TripDocument['placeDetails'] = {};
  for (const [oldKey, candidate] of Object.entries(source.placeDetails)) {
    const newKey = placeMap.get(oldKey) ?? mappedPlaceId(oldKey);
    if (placeIds.has(newKey)) remappedPlaceDetails[newKey] = { ...structuredClone(candidate), id: newKey };
  }
  for (const place of out.core.places) {
    if (!remappedPlaceDetails[place.id]) {
      remappedPlaceDetails[place.id] = {
        id: place.id, name: place.name,
        coordinate: place.coordinate ? { latitude: place.coordinate.latitude, longitude: place.coordinate.longitude, crs: 'GCJ-02' } : null,
        address: null, adcode: null, provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: place.coordinate === null,
      };
    }
  }
  out.placeDetails = remappedPlaceDetails;

  const remappedDayDetails: TripDocument['dayDetails'] = {};
  for (const day of out.core.days) {
    // Recover matching source day via new ID lookup.
    const sourceDay = source.core.days.find(item => dayMap.get(item.id) === day.id)!;
    const detail = source.dayDetails[sourceDay.id] ?? { anchor: null, endAnchor: null, legs: [] };
    remappedDayDetails[day.id] = {
      anchor: remapCandidate(detail.anchor),
      endAnchor: remapCandidate(detail.endAnchor ?? null),
      legs: detail.legs.map(remapFact),
      ...(detail.legSlots ? { legSlots: [...detail.legSlots] } : {}),
    };
  }
  out.dayDetails = remappedDayDetails;
  out.visitDetails = {};
  for (const [oldVisitId, details] of Object.entries(source.visitDetails)) {
    const newVisitId = visitMap.get(oldVisitId);
    if (newVisitId) out.visitDetails[newVisitId] = structuredClone(details); // includes booking on this local copy only
  }
  out.facts = source.facts.map(remapFact);
  out.events = source.events.map(event => ({ ...event, visitId: event.visitId ? (visitMap.get(event.visitId) ?? null) : null }));
  return TripDocumentSchema.parse(out) as TripDocument;
}

function planningValues(doc: TripDocument): string {
  // The public projection excludes command and entity counters, which advance even on equal-value edits.
  const { revision, updatedAt, facts, ...values } = publicDocument(TripDocumentSchema.parse(doc) as TripDocument);
  const key = (date: string | null, from: string, to: string) => JSON.stringify([date, from, to]);
  const edges = new Set<string>();
  const placeByVisit = new Map(values.core.visits.map(v => [v.id, v.placeId]));
  for (const day of values.core.days) {
    const details = values.dayDetails[day.id];
    const nodes = [details?.anchor?.id, ...day.visitIds.map(id => placeByVisit.get(id)), details?.endAnchor?.id];
    for (let i = 1; i < nodes.length; i++) if (nodes[i-1] && nodes[i]) edges.add(key(day.date, nodes[i-1]!, nodes[i]!));
  }
  const evidence = [...facts.filter(f => edges.has(key(f.applicableDate, f.fromPlaceId, f.toPlaceId))),
    ...Object.values(values.dayDetails).flatMap(day => day.legs)];
  const distinct = [...new Set(evidence.map(f => JSON.stringify(f)))].sort();
  return JSON.stringify([values, distinct]);
}

export function exportBackup(docInput: TripDocument): string {
  const doc = TripDocumentSchema.parse(docInput) as TripDocument;
  return JSON.stringify(BackupSchema.parse({ format: 'morrow-trip-backup', version: 1, document: publicDocument(doc) }));
}
export function importBackup(input: string | unknown, now = new Date().toISOString()): TripDocument {
  const parsedInput = typeof input === 'string' ? JSON.parse(input) : input;
  const backup = BackupSchema.parse(parsedInput) as Backup;
  const old = backup.document as BackupDocument; const req = TripRequestSchema.parse(old.request) as TripRequest;
  const core = old.core;
  if (core.days.length < 1 || core.days.length > 7) throw new TypeError('Backup itinerary has an invalid number of days');
  const doc = initializeTrip({ ...req, dayCount: core.days.length, startDate: core.days[0]?.date ?? req.startDate,
    currency: core.trip.currency, timeZone: core.trip.timeZone }, now, core.trip);
  const oldDoc = old; doc.confirmedDecisions = [...oldDoc.confirmedDecisions];
  let ledger: EvaluationContext['operationLedger'] = []; let snap = doc.core; const owner = snap.trip.creatorId;
  const dayMap = new Map<string, string>(); const placeMap = new Map<string, string>(); const visitMap = new Map<string, string>();
  const mappedPlaceId = (oldId: string): string => { let value = placeMap.get(oldId); if (!value) { value = id('place'); placeMap.set(oldId, value); } return value; };
  const remapCandidate = (candidate: TripDocument['dayDetails'][string]['anchor']) => candidate ? { ...structuredClone(candidate), id: mappedPlaceId(candidate.id) } : null;
  const remapFact = (fact: RouteFact): RouteFact => ({ ...structuredClone(fact), fromPlaceId: mappedPlaceId(fact.fromPlaceId), toPlaceId: mappedPlaceId(fact.toPlaceId) });
  for (let i = 0; i < core.days.length; i++) dayMap.set(old.core.days[i]!.id, snap.days[i]!.id);
  for (const p of core.places) {
    const placeId = mappedPlaceId(p.id);
    const made = command(snap, owner, { kind: 'upsertPlace', placeId, expectedEntityVersion: 0, name: p.name, coordinate: p.coordinate, timeZone: p.timeZone }, ledger);
    snap = made.snapshot; ledger = made.ledger;
  }
  for (const [oldPlaceId, candidate] of Object.entries(oldDoc.placeDetails)) {
    const newPlaceId = mappedPlaceId(oldPlaceId);
    if (snap.places.some((place) => place.id === newPlaceId)) doc.placeDetails[newPlaceId] = { ...structuredClone(candidate), id: newPlaceId };
  }
  const visitsById = new Map(core.visits.map(visit => [visit.id, visit]));
  for (const sourceDay of core.days) for (const oldVisitId of sourceDay.visitIds) {
    const v = visitsById.get(oldVisitId)!;
    const dayId = dayMap.get(sourceDay.id)!; const day = snap.days.find((d) => d.id === dayId)!;
    const visitId = id('visit'); visitMap.set(v.id, visitId);
    const made = command(snap, owner, { kind: 'upsertVisit', visitId, expectedEntityVersion: 0, expectedDayVersion: day.version,
      dayId, placeId: placeMap.get(old.core.places.find((p) => p.id === v.placeId)!.id)!, atIndex: day.visitIds.length,
      title: v.title, timing: v.timing, minimumStayMinutes: v.minimumStayMinutes }, ledger);
    snap = made.snapshot; ledger = made.ledger;
  }
  for (const item of core.sharedChecklistItems ?? []) {
    const made = command(snap, owner, { kind: 'upsertSharedChecklistItem', itemId: id('check'), expectedEntityVersion: 0,
      category: item.category, label: item.label, checked: item.checked }, ledger);
    snap = made.snapshot; ledger = made.ledger;
  }
  for (const item of core.unscheduledPlaces ?? []) {
    const mappedPlaceId = placeMap.get(item.placeId);
    if (!mappedPlaceId || !snap.places.some(place => place.id === mappedPlaceId)) continue;
    const made = command(snap, owner, { kind: 'upsertUnscheduledPlace', unscheduledId: id('pool'), expectedEntityVersion: 0,
      placeId: mappedPlaceId, note: item.note ?? null }, ledger);
    snap = made.snapshot; ledger = made.ledger;
  }
  doc.core = snap;
  for (const oldId of Object.keys(oldDoc.dayDetails)) {
    const newId = dayMap.get(oldId); if (newId) {
      const detail = oldDoc.dayDetails[oldId]!;
      doc.dayDetails[newId] = { anchor: remapCandidate(detail.anchor), endAnchor: remapCandidate(detail.endAnchor ?? null),
        legs: detail.legs.map(remapFact), ...(detail.legSlots && { legSlots: [...detail.legSlots] }) };
    }
  }
  for (const [oldId, value] of Object.entries(oldDoc.visitDetails)) { const newId = visitMap.get(oldId); if (newId) doc.visitDetails[newId] = structuredClone(value); }
  doc.facts = oldDoc.facts.map(remapFact);
  doc.events = oldDoc.events.map((event) => ({ ...event, visitId: event.visitId ? visitMap.get(event.visitId) ?? null : null }));
  doc.revision = 0; doc.updatedAt = new Date(instant(now)!).toISOString();
  TripDocumentSchema.parse(doc); return doc;
}

const escapeHtml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export function exportMarkdown(docInput: TripDocument, options: MarkdownExportOptions = {}): string {
  const doc = TripDocumentSchema.parse(docInput) as TripDocument; const validation = validatePlan(doc);
  const lines = [`# ${escapeHtml(doc.request.city)} 行程`, '', `状态：${validation.status}`, `日期：${doc.request.startDate} 起 ${doc.request.dayCount} 天`, ''];
  for (const day of doc.core.days) {
    lines.push(`## ${day.date}`, '');
    for (const visitId of day.visitIds) {
      const visit = doc.core.visits.find((v) => v.id === visitId)!; const place = doc.core.places.find((p) => p.id === visit.placeId)!;
      const clock = (value: string) => tripClock(value, doc.core.trip.timeZone);
      lines.push(`- ${visit.timing ? `${clock(visit.timing.arrival)}–${clock(visit.timing.depart)} ` : ''}${escapeHtml(place.name)}${doc.visitDetails[visit.id]?.mustVisit ? '（必去）' : ''}`);
    }
    if (!day.visitIds.length) lines.push('- 尚未安排地点'); lines.push('');
  }
  if (options.includeUnscheduledPlaces) {
    lines.push('## 备选 / 待排地点', '');
    if (!doc.core.unscheduledPlaces.length) lines.push('- 暂无待排地点');
    for (const pooled of doc.core.unscheduledPlaces) {
      const name = doc.core.places.find(p => p.id === pooled.placeId)?.name ?? pooled.placeId;
      lines.push(`- ${escapeHtml(name)}${pooled.note ? `（${escapeHtml(pooled.note)}）` : ''}`);
    }
    lines.push('');
  }
  if (options.includeSharedChecklist) {
    lines.push('## 共享清单', '');
    if (!doc.core.sharedChecklistItems.length) lines.push('- 暂无共享清单项');
    for (const item of doc.core.sharedChecklistItems) {
      lines.push(`- [${item.checked ? 'x' : ' '}] [${escapeHtml(item.category)}] ${escapeHtml(item.label)}`);
    }
    lines.push('');
  }
  if (validation.findings.length) { lines.push('## 待确认事项', ''); for (const f of validation.findings) lines.push(`- [${f.severity}] ${escapeHtml(f.message)}`); }
  if (doc.confirmedDecisions.length) { lines.push('', '## 已确认决定', ''); for (const decision of doc.confirmedDecisions) lines.push(`- ${escapeHtml(decision)}`); }
  return lines.join('\n');
}

export function createSampleTrip(city = '杭州', days = 3, now = new Date().toISOString()): TripDocument {
  if (!Object.hasOwn(samplePlaces, city) || ![1, 3, 7].includes(days)) throw new RangeError('Unsupported sample city or trip length');
  const sample = samplePlaces[city]!;
  const startDate = new Intl.DateTimeFormat('sv-SE', { timeZone: DEFAULT_TIME_ZONE }).format(Date.parse(now) + 7 * 86_400_000);
  const expiresAt = new Date(Date.parse(startDate) + days * 86_400_000).toISOString();
  const doc = createTripDocument({ city, startDate, dayCount: days, people: 2, hotel: `${city} 合成示例住宿`, hotelCostMinor: 60_000,
    totalBudgetMinor: 60_000 + days * 70_000, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: 12_000, maxTransfers: 4,
    mustVisit: [], preferences: ['SYNTHETIC PUBLIC SAMPLE'], naturalLanguage: 'Synthetic sample data; not a real itinerary.' }, now);
  const changes: PlanChange[] = [];
  for (const [dayIndex, day] of doc.core.days.entries()) {
    const date = day.date; const homeId = `sample-${city}-${dayIndex + 1}-home`;
    const source = { provenance: 'SYNTHETIC' as const, retrievedAt: now, expiresAt, applicableDate: date, estimated: true };
    const landmark = (id: string, [name, longitude, latitude]: typeof sample.anchor) => ({
      id, name, coordinate: { longitude, latitude, crs: 'GCJ-02' as const },
      address: `${city}合成示例 · 地标附近`, adcode: null, ...source,
    });
    const home = landmark(homeId, sample.anchor);
    const at = (time: string) => localInstant(date, time, doc.core.trip.timeZone)!;
    const candidates = sample.days[dayIndex]!.map((point, position) => landmark(`sample-${city}-${dayIndex + 1}-${position + 1}`, point));
    for (const [position, candidate] of candidates.entries()) {
      changes.push({ kind: 'addVisit', dayId: day.id, place: candidate, title: candidate.name,
        timing: { arrival: at(position === 0 ? '10:00' : '14:00'), depart: at(position === 0 ? '12:00' : '16:00') },
        minimumStayMinutes: 120, costMinor: 12_000 + position * 3_000, mustVisit: false, internalWalkMeters: 600 + position * 150,
        openingWindow: { start: '09:00', end: '18:00' } });
    }
    const fact = (fromPlaceId: string, toPlaceId: string, distanceMeters: number, durationMinutes: number, fareMinor: number): RouteFact => ({
      fromPlaceId, toPlaceId, mode: 'transit', distanceMeters, durationMinutes, walkingMeters: 350, transfers: 1, fareMinor,
      ...source,
      segments: [{ mode: 'walk', name: '合成步行接驳', distanceMeters: 350, durationMinutes: 6 },
        { mode: 'subway', name: `合成轨道线路 ${dayIndex + 1}`, distanceMeters: distanceMeters - 700, durationMinutes: durationMinutes - 12 },
        { mode: 'walk', name: '合成出站步行', distanceMeters: 350, durationMinutes: 6 }],
    });
    const routes = [fact(homeId, candidates[0]!.id, 4_200, 24, 400), fact(candidates[0]!.id, candidates[1]!.id, 5_100, 31, 500),
      fact(candidates[1]!.id, homeId, 3_800, 22, 400)];
    changes.push({ kind: 'setAnchor', dayId: day.id, anchor: home, endAnchor: home }, { kind: 'replaceDayRoutes', dayId: day.id, legs: routes });
    doc.events.push(
      { kind: 'travel', start: at('09:25'), end: at('09:49'), visitId: null },
      { kind: 'stay', start: at('10:00'), end: at('12:00'), visitId: null },
      { kind: 'travel', start: at('13:00'), end: at('13:31'), visitId: null },
      { kind: 'stay', start: at('14:00'), end: at('16:00'), visitId: null },
      { kind: 'travel', start: at('17:00'), end: at('17:22'), visitId: null },
    );
  }
  const applied = applyChanges(doc, changes, now, doc.revision);
  if (!applied.ok) throw new Error(`Synthetic sample construction failed: ${applied.code}`);
  applied.document.events = doc.events;
  TripDocumentSchema.parse(applied.document);
  return applied.document;
}
