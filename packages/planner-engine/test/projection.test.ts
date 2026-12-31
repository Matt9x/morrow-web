import { describe, expect, it } from 'vitest';
import { applyChanges, createSampleTrip, createTripDocument, localInstant, TripDocumentSchema, type PlaceCandidate, type PlanChange, type RouteFact, type TripDocument } from '@morrow/web-core';
import { plannerProjection, runPlanner } from '../src/index.ts';
import { computeRemainingWalk, repairContext } from '../src/validation-helpers.ts';

const now = '2026-12-20T08:00:00.000Z';
const candidate = (id: string, name: string, extra: Partial<PlaceCandidate> = {}): PlaceCandidate => ({
  id, name, coordinate: { latitude: 31.3, longitude: 120.6, crs: 'GCJ-02' }, address: null, adcode: '320500',
  provenance: 'AMAP', retrievedAt: now, expiresAt: '2026-12-21T08:00:00.000Z', applicableDate: null, estimated: false,
  ...extra,
});

function ok(doc: TripDocument, changes: PlanChange[]): TripDocument {
  const result = applyChanges(doc, changes, now, doc.revision);
  if (!result.ok) throw new Error(`expected applyChanges ok, got ${result.code}: ${JSON.stringify(result.findings)}`);
  TripDocumentSchema.parse(result.document);
  return result.document;
}

describe('plannerProjection pool and privacy projection', () => {
  it('keeps pool candidates visible with POI metadata before scheduling and sees the scheduled visit after', () => {
    const base = createSampleTrip('杭州', 3, now);
    const poolPlace = candidate('pool-tea', '湖畔茶室', { averageCostMinor: 6800, indoorOutdoor: 'indoor' });
    const withPool = ok(base, [{ kind: 'addUnscheduledPlace', place: poolPlace, note: '下雨备选' }]);
    const sameAgain = ok(withPool, [{ kind: 'addUnscheduledPlace', place: poolPlace }]);

    const projection = plannerProjection(sameAgain);
    expect(projection.unscheduledPlaces.some(p => p.placeId === 'pool-tea' && p.name === '湖畔茶室' && p.note === '下雨备选')).toBe(true);
    expect(projection.places.some(p => p.id === 'pool-tea')).toBe(true);

    const poolId = sameAgain.core.unscheduledPlaces[0]!.id;
    const targetDay = sameAgain.core.days[2]!;
    const scheduled = ok(sameAgain, [{ kind: 'schedulePlace', unscheduledId: poolId, dayId: targetDay.id }]);
    expect(scheduled.visitDetails[scheduled.core.days[2]!.visitIds.at(-1)!]).toMatchObject({ internalWalkMeters: null, costMinor: 6800 });

    const projAfter = plannerProjection(scheduled);
    expect(projAfter.unscheduledPlaces).toHaveLength(0);
    expect(projAfter.visits.some(v => v.title === '湖畔茶室')).toBe(true);
  });

  it('plannerProjection never leaks private notes/checklists/preferences or booking and never reflects AI attempts', () => {
    let doc = createSampleTrip('杭州', 1, now);
    const visitId = doc.core.visits[0]!.id;
    doc = ok(doc, [
      { kind: 'addUnscheduledPlace', place: candidate('shared-pool-place', '公开待排展馆') },
      { kind: 'upsertChecklistItem', scope: 'shared', itemId: 'pub-chk', category: '公共', label: ' PUBLIC_CANARY ' },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'priv-chk', category: '私密', label: 'PRIVATE_CHECKLIST_SECRET_X' },
      { kind: 'upsertPrivateNote', noteId: 'priv-note', visitId, body: 'PRIVATE_NOTE_SECRET_X' },
    ]);
    doc.visitDetails[visitId]!.booking = { category: 'activity', confirmedAt: null, trainCode: null, remark: 'BOOKING_SECRET_X' };

    const projText = JSON.stringify(plannerProjection(doc));
    for (const bad of ['PRIVATE_CHECKLIST_SECRET_X', 'PRIVATE_NOTE_SECRET_X', 'BOOKING_SECRET_X']) expect(projText).not.toContain(bad);
    expect(projText).toContain('shared-pool-place');
    expect(plannerProjection(doc).unscheduledPlaces.some(p => p.placeId === 'shared-pool-place')).toBe(true);
  });
});

const p0Now = '2030-06-01T00:00:00.000Z';
const p0Date1 = '2030-06-01';
const p0Date2 = '2030-06-02';
const p0Instant = (date: string, clock: string) => localInstant(date, clock, 'Asia/Shanghai')!;
const p0Request = (extra: Record<string, unknown> = {}) => ({
  city: '苏州', startDate: p0Date1, dayCount: 1, people: 2, hotel: null, hotelCostMinor: 0, totalBudgetMinor: null,
  dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: null, maxTransfers: null, mustVisit: [], preferences: [], naturalLanguage: '',
  ...extra,
});
const p0Place = (id: string): PlaceCandidate => ({
  id, name: id, coordinate: null, address: null, adcode: null, provenance: 'USER',
  retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true,
});
const p0WalkLeg = (fromPlaceId: string, toPlaceId: string, applicableDate: string, walkingMeters: number, fareMinor = 500): RouteFact => ({
  fromPlaceId, toPlaceId, mode: 'walk', distanceMeters: walkingMeters, durationMinutes: 10, walkingMeters, transfers: 0,
  fareMinor, provenance: 'AMAP', retrievedAt: null, expiresAt: null, applicableDate, estimated: false,
});
function p0ApplyOrThrow(doc: TripDocument, changes: PlanChange[], at = p0Now): TripDocument {
  const result = applyChanges(doc, changes, at);
  if (!result.ok) throw new Error(`fixture failed: ${result.code}`);
  return result.document;
}
function p0OneDayDoc(withVisit = true): TripDocument {
  const base = createTripDocument(p0Request() as never, p0Now);
  const dayId = base.core.days[0]!.id;
  const changes: PlanChange[] = [{ kind: 'setAnchor', dayId, anchor: p0Place('A'), endAnchor: p0Place('B') }];
  if (withVisit) changes.unshift({
    kind: 'addVisit', dayId, place: p0Place('v1'), title: 'v1',
    timing: { arrival: p0Instant(p0Date1, '10:00'), depart: p0Instant(p0Date1, '11:00') },
    minimumStayMinutes: null, costMinor: 0, internalWalkMeters: 100,
  });
  return p0ApplyOrThrow(base, changes);
}

describe('P0 computeRemainingWalk', () => {
  it('starts at the appended visit when addVisit omits atIndex', () => {
    const base = p0OneDayDoc(true);
    const dayId = base.core.days[0]!.id;
    const added = p0ApplyOrThrow(base, [
      { kind: 'addVisit', dayId, place: p0Place('v2'), title: 'v2', timing: null, minimumStayMinutes: null, costMinor: 0, internalWalkMeters: 50 },
    ]);
    const candidate = p0ApplyOrThrow(added, [
      { kind: 'replaceDayRoutes', dayId, legs: [p0WalkLeg('A', 'v1', p0Date1, 300), p0WalkLeg('v1', 'v2', p0Date1, 200), p0WalkLeg('v2', 'B', p0Date1, 400)] },
    ]);
    const change: PlanChange = { kind: 'addVisit', dayId, place: p0Place('v2'), title: 'v2', timing: null, minimumStayMinutes: null, costMinor: 0, internalWalkMeters: 50 };
    // Legs from v2 to end: v1->v2 200 + v2->B 400, plus v2 internal walk 50.
    expect(computeRemainingWalk(candidate, base, [change])[dayId]).toBe(650);
  });

  it('treats drive legs as zero walk instead of returning null', () => {
    const base = p0OneDayDoc(true);
    const dayId = base.core.days[0]!.id;
    const driveLeg: RouteFact = { ...p0WalkLeg('A', 'v1', p0Date1, 0), mode: 'drive', walkingMeters: null, transfers: null, fareMinor: null };
    const candidate = p0ApplyOrThrow(base, [
      { kind: 'updateVisit', visitId: base.core.visits[0]!.id, title: '改名' },
      { kind: 'replaceDayRoutes', dayId, legs: [driveLeg, p0WalkLeg('v1', 'B', p0Date1, 400)] },
    ]);
    const change: PlanChange = { kind: 'updateVisit', visitId: base.core.visits[0]!.id, title: '改名' };
    // Drive leg contributes 0, then v1->B 400, plus v1 internal walk 100.
    expect(computeRemainingWalk(candidate, base, [change])[dayId]).toBe(500);
  });
});

describe('P0 repairContext budget aggregation', () => {
  it('sums multi-day hotel, visit and transport costs into one trip-wide total', () => {
    const base = createTripDocument(p0Request({ dayCount: 2, hotelCostMinor: 10000, totalBudgetMinor: 50000 }) as never, p0Now);
    const [day1, day2] = base.core.days;
    const doc = p0ApplyOrThrow(base, [
      { kind: 'addVisit', dayId: day1!.id, place: p0Place('m1'), title: 'm1', timing: null, minimumStayMinutes: null, costMinor: 1000, internalWalkMeters: 0 },
      { kind: 'addVisit', dayId: day2!.id, place: p0Place('m2'), title: 'm2', timing: null, minimumStayMinutes: null, costMinor: 1000, internalWalkMeters: 0 },
      { kind: 'setAnchor', dayId: day1!.id, anchor: p0Place('hotel'), endAnchor: p0Place('station') },
      { kind: 'setAnchor', dayId: day2!.id, anchor: p0Place('hotel'), endAnchor: p0Place('station') },
      { kind: 'replaceDayRoutes', dayId: day1!.id, legs: [p0WalkLeg('hotel', 'm1', p0Date1, 100), p0WalkLeg('m1', 'station', p0Date1, 100)] },
      { kind: 'replaceDayRoutes', dayId: day2!.id, legs: [p0WalkLeg('hotel', 'm2', p0Date2, 100), p0WalkLeg('m2', 'station', p0Date2, 100)] },
    ]);
    const visitId = doc.core.visits[0]!.id;
    const context = repairContext(doc, [{ kind: 'updateVisit', visitId, title: '改名' }], [{ code: 'WALK_LIMIT_EXCEEDED', severity: 'FAIL', message: 'x', entityId: visitId }]);
    expect(context).toHaveLength(1);
    // Hotel 10000 + visits (2 * 1000 * 2 people = 4000) + all four legs (4 * 500 * 2 people = 4000) = 18000.
    expect(context[0]!.quantitative.estimatedTotalCostMinor).toBe(18000);
  });
});

describe('P0 engine moveVisit + updateVisit timing resolution', () => {
  it('resolves updateVisit HH:MM against the moved target day date', async () => {
    const base = createTripDocument(p0Request({ dayCount: 2 }) as never, p0Now);
    const [day1, day2] = base.core.days;
    const doc = p0ApplyOrThrow(base, [{
      kind: 'addVisit', dayId: day1!.id, place: p0Place('v1'), title: 'v1', timing: null,
      minimumStayMinutes: null, costMinor: 0, internalWalkMeters: 0,
    }]);
    const visitId = doc.core.visits[0]!.id;
    let calls = 0;
    const fetchFixture = async () => {
      calls++;
      const message = calls === 1
        ? { role: 'assistant', content: null, tool_calls: [{ id: 'call-plan', type: 'function', function: { name: 'submit_plan', arguments: JSON.stringify({
          summary: '移动到第二天并更新上午时间', routeSourceKeys: [],
          changes: [
            { kind: 'moveVisit', visitId, targetDayId: day2!.id, atIndex: 0 },
            { kind: 'updateVisit', visitId, timing: { arrival: '10:00', depart: '11:00' } },
          ],
        }) } }] }
        : { role: 'assistant', content: '已完成。' };
      return Response.json({ id: `fixture-${calls}`, object: 'chat.completion', created: 1, model: 'agnes-3.0-flash', choices: [{ index: 0, message, finish_reason: calls === 1 ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    };
    const result = await runPlanner({
      document: doc, prompt: '移动到第二天并改为 10 点', mode: 'adjust', places: new Map(), routes: new Map(),
      signal: new AbortController().signal, searchPlaces: async () => [], estimateRoutes: async () => [],
      hasMapProvider: false,
    }, { apiKey: 'fixture-token', baseURL: 'https://model.fixture/v1', fetch: fetchFixture as typeof fetch, maxSteps: { adjust: 2 } });
    const update = result.proposal.changes.find(change => change.kind === 'updateVisit');
    const iso = (value: string) => new Date(Date.parse(value)).toISOString();
    expect(update && update.kind === 'updateVisit' ? update.timing : null).toEqual({
      arrival: iso(p0Instant(p0Date2, '10:00')), depart: iso(p0Instant(p0Date2, '11:00')),
    });
    expect(update && update.kind === 'updateVisit' ? update.timing?.arrival : null).not.toBe(iso(p0Instant(p0Date1, '10:00')));
  });
});
