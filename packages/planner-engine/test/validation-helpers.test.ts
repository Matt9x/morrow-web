import { describe, expect, it } from 'vitest';
import { applyChanges, createTripDocument, localInstant, type PlaceCandidate, type PlanChange, type RouteFact, type TripDocument } from '@morrow/web-core';
import { computeRemainingWalk, repairContext, runPlanner } from '../src/index.ts';

const nowMs = Date.now();
const nowIso = new Date(nowMs).toISOString();
const tz = 'Asia/Shanghai';

const poi = (id: string, name: string): PlaceCandidate => ({
  id, name, coordinate: { latitude: 30.25, longitude: 120.15, crs: 'GCJ-02' }, address: null, adcode: '330106',
  provenance: 'AMAP', retrievedAt: nowIso, expiresAt: new Date(nowMs + 3_600_000).toISOString(), applicableDate: null, estimated: false,
});

const leg = (from: string, to: string, date: string, options: { mode?: 'walk' | 'transit' | 'drive'; walk?: number | null; fare?: number | null; minutes?: number } = {}): RouteFact => {
  const mode = options.mode ?? 'walk';
  const walkingMeters = options.walk === undefined ? (mode === 'drive' ? null : 50) : options.walk;
  return {
    fromPlaceId: from, toPlaceId: to, mode, applicableDate: date,
    ...(mode === 'transit' ? { departureTime: '09:00' } : {}),
    distanceMeters: 800, durationMinutes: options.minutes ?? 10,
    walkingMeters: mode === 'drive' ? (options.walk === undefined ? null : options.walk) : walkingMeters,
    transfers: mode === 'walk' || mode === 'drive' ? 0 : 1,
    fareMinor: mode === 'walk' ? 0 : (options.fare === undefined ? 200 : options.fare),
    provenance: 'AMAP', estimated: false, retrievedAt: nowIso, expiresAt: new Date(nowMs + 3_600_000).toISOString(),
  };
};

function ok(doc: TripDocument, changes: PlanChange[]): TripDocument {
  const result = applyChanges(doc, changes, nowIso, doc.revision);
  if (!result.ok) throw new Error(`applyChanges failed: ${result.code} ${JSON.stringify(result.findings)}`);
  return result.document;
}

function twoDayTrip() {
  const doc = createTripDocument({
    city: '杭州', startDate: '2027-05-01', dayCount: 2, people: 2, hotel: '酒店', hotelCostMinor: 20_000,
    totalBudgetMinor: 1_000_000, dailyStart: '08:00', dailyEnd: '20:00', maxWalkMeters: 20_000, maxTransfers: 5,
    mustVisit: [], preferences: [], naturalLanguage: '', timeZone: tz,
  }, nowIso);
  const day0 = doc.core.days[0]!;
  const day1 = doc.core.days[1]!;
  const a0 = poi('a0', '第一天起点'), z0 = poi('z0', '第一天终点'), a1 = poi('a1', '第二天起点'), z1 = poi('z1', '第二天终点');
  const p0 = poi('p0', '首日展馆'), p1 = poi('p1', '次日展馆');
  const t0 = (clock: string) => localInstant(day0.date, clock, tz)!;
  const t1 = (clock: string) => localInstant(day1.date, clock, tz)!;
  const built = ok(doc, [
    { kind: 'setAnchor', dayId: day0.id, anchor: a0, endAnchor: z0 },
    { kind: 'setAnchor', dayId: day1.id, anchor: a1, endAnchor: z1 },
    { kind: 'addVisit', dayId: day0.id, atIndex: 0, place: p0, title: p0.name, timing: { arrival: t0('10:00'), depart: t0('12:00') }, minimumStayMinutes: 30, costMinor: 10_000, internalWalkMeters: 100 },
    { kind: 'addVisit', dayId: day1.id, atIndex: 0, place: p1, title: p1.name, timing: { arrival: t1('10:00'), depart: t1('12:00') }, minimumStayMinutes: 30, costMinor: 20_000, internalWalkMeters: 100 },
    { kind: 'replaceDayRoutes', dayId: day0.id, legs: [leg(a0.id, p0.id, day0.date, { walk: 100, fare: 1_000, mode: 'transit' }), leg(p0.id, z0.id, day0.date, { walk: 100, fare: 2_000, mode: 'transit' })] },
    { kind: 'replaceDayRoutes', dayId: day1.id, legs: [leg(a1.id, p1.id, day1.date, { walk: 100, fare: 3_000, mode: 'transit' }), leg(p1.id, z1.id, day1.date, { walk: 100, fare: 4_000, mode: 'transit' })] },
  ]);
  return { doc: built, day0, day1, a0, z0, a1, z1, p0, p1 };
}

describe('computeRemainingWalk append & drive regressions', () => {
  it('handles addVisit with omitted atIndex (append to end) and includes appended leg, return leg and internal walk', () => {
    const doc = createTripDocument({
      city: '杭州', startDate: '2027-05-01', dayCount: 1, people: 1, hotel: null, hotelCostMinor: 0,
      totalBudgetMinor: 100_000, dailyStart: '08:00', dailyEnd: '20:00', maxWalkMeters: 5_000, maxTransfers: 5,
      mustVisit: [], preferences: [], naturalLanguage: '', timeZone: tz,
    }, nowIso);
    const day = doc.core.days[0]!;
    const a = poi('wa', '起点A'), z = poi('wz', '终点Z'), p0 = poi('wp0', '首站P0'), p1 = poi('wp1', '追加点P1');
    const t = (clock: string) => localInstant(day.date, clock, tz)!;
    const base = ok(doc, [
      { kind: 'setAnchor', dayId: day.id, anchor: a, endAnchor: z },
      { kind: 'addVisit', dayId: day.id, atIndex: 0, place: p0, title: p0.name, timing: { arrival: t('10:00'), depart: t('11:00') }, minimumStayMinutes: null, costMinor: 1000, internalWalkMeters: 500 },
      { kind: 'replaceDayRoutes', dayId: day.id, legs: [leg(a.id, p0.id, day.date, { walk: 1000 }), leg(p0.id, z.id, day.date, { walk: 1000 })] },
    ]);
    const appendChange: PlanChange = { kind: 'addVisit', dayId: day.id, place: p1, title: p1.name,
      timing: { arrival: t('12:00'), depart: t('13:00') }, minimumStayMinutes: null, costMinor: 1000, internalWalkMeters: 40 };
    expect('atIndex' in appendChange && appendChange.atIndex !== undefined).toBe(false);
    const candidate = ok(base, [
      appendChange,
      { kind: 'replaceDayRoutes', dayId: day.id, legs: [leg(a.id, p0.id, day.date, { walk: 999 }), leg(p0.id, p1.id, day.date, { walk: 120 }), leg(p1.id, z.id, day.date, { walk: 80 })] },
    ]);
    expect(candidate.core.days[0]!.visitIds).toHaveLength(2);
    expect(computeRemainingWalk(candidate, base, [appendChange])).toEqual({ [day.id]: 240 });

    // Two omitted-atIndex appends: start index is the first append position (base length).
    const append2: PlanChange = { kind: 'addVisit', dayId: day.id, place: poi('wp2', '追加P2'), title: '追加P2', timing: null, minimumStayMinutes: null, costMinor: 0, internalWalkMeters: 25 };
    const p2 = append2.kind === 'addVisit' ? append2.place : poi('wp2', '追加P2');
    const candidate2 = ok(candidate, [
      append2,
      { kind: 'replaceDayRoutes', dayId: day.id, legs: [
        leg(a.id, p0.id, day.date, { walk: 999 }), leg(p0.id, p1.id, day.date, { walk: 100 }),
        leg(p1.id, p2.id, day.date, { walk: 70 }), leg(p2.id, z.id, day.date, { walk: 30 }),
      ] },
    ]);
    const newVisit2 = candidate2.core.visits.find(v => v.placeId === p2.id)!;
    candidate2.visitDetails[newVisit2.id]!.internalWalkMeters = 25;
    // Legs from slot 1: 100 + 70 + 30 = 200; internal walks of P1 (40) + P2 (25) = 65 -> 265.
    expect(computeRemainingWalk(candidate2, base, [appendChange, append2])).toEqual({ [day.id]: 265 });
  });

  it('treats drive legs with omitted walkingMeters as 0 walk meters while keeping non-drive unknown walk as null', () => {
    const { doc, day0 } = twoDayTrip();
    const pNew = poi('drive-new', '驾车可达展馆');
    const t = (clock: string) => localInstant(day0.date, clock, tz)!;
    const addChange: PlanChange = { kind: 'addVisit', dayId: day0.id, place: pNew, title: pNew.name,
      timing: { arrival: t('13:00'), depart: t('14:00') }, minimumStayMinutes: null, costMinor: 1000, internalWalkMeters: 60 };
    const withDrive = ok(doc, [
      addChange,
      { kind: 'replaceDayRoutes', dayId: day0.id, legs: [
        leg('a0', doc.core.visits.find(v => v.dayId === day0.id)!.placeId, day0.date, { mode: 'drive', walk: null }),
        leg(doc.core.visits.find(v => v.dayId === day0.id)!.placeId, pNew.id, day0.date, { mode: 'drive', walk: null }),
        leg(pNew.id, 'z0', day0.date, { mode: 'walk', walk: 50 }),
      ] },
    ]);
    expect(computeRemainingWalk(withDrive, doc, [addChange])[day0.id]).toBe(110);

    const missingWalkLeg = structuredClone(withDrive);
    const details = missingWalkLeg.dayDetails[day0.id]!;
    details.legs[2] = leg(pNew.id, 'z0', day0.date, { mode: 'walk', walk: null });
    expect(computeRemainingWalk(missingWalkLeg, doc, [addChange])[day0.id]).toBeNull();
  });
});

describe('repairContext trip-wide budget aggregation', () => {
  it('uses the same all-days transport + hotel + ticket total for every affected day instead of mixing one-day fare with multi-day spend', () => {
    const { doc } = twoDayTrip();
    const [day0, day1] = doc.core.days;
    const vA = doc.core.visits.find(v => v.dayId === day0!.id)!;
    const vB = doc.core.visits.find(v => v.dayId === day1!.id)!;
    const changes: PlanChange[] = [{ kind: 'updateVisit', visitId: vA.id, title: '首日调整' }, { kind: 'updateVisit', visitId: vB.id, title: '次日调整' }];
    // hotel 20,000 + visits (10,000 + 20,000) * 2 people + all-days transit (1k + 2k + 3k + 4k) * 2 people = 100,000 minor.
    const context = repairContext(doc, changes, []);
    expect(context.map(c => c.dayId).sort()).toEqual([day0!.id, day1!.id].sort());
    for (const entry of context) {
      expect(entry.quantitative.estimatedTotalCostMinor).toBe(100_000);
      expect(entry.quantitative.budgetMinor).toBe(1_000_000);
      expect(entry.quantitative.budgetOverByMinor).toBe(0);
    }

    // Missing non-drive fare is unknown (null), never silently treated as 0 and reported as known total.
    const missingFareDoc = structuredClone(doc);
    missingFareDoc.dayDetails[day1!.id]!.legs[0]!.fareMinor = null;
    const missingContext = repairContext(missingFareDoc, changes, []);
    for (const entry of missingContext) expect(entry.quantitative.estimatedTotalCostMinor).toBeNull();

    // Drive legs imply unknown full driving/taxi fare -> keep estimatedTotalCostMinor null (fact honesty).
    const driveDoc = structuredClone(doc);
    driveDoc.dayDetails[day1!.id]!.legs[0] = leg('a1', vB.placeId, day1!.date, { mode: 'drive', walk: null, fare: 3_000 });
    for (const entry of repairContext(driveDoc, changes, [])) expect(entry.quantitative.estimatedTotalCostMinor).toBeNull();
  });

  it('marks trip-wide cost unknown when any day is missing anchors, complete legs or contiguous legSlots', () => {
    const { doc, day1 } = twoDayTrip();
    const vA = doc.core.visits.find(v => v.dayId === doc.core.days[0]!.id)!;
    const changes: PlanChange[] = [{ kind: 'updateVisit', visitId: vA.id, title: '首日调整' }];
    const failures = [{ code: 'ROUTE_MISSING', severity: 'UNKNOWN' as const, message: '路线缺失', entityId: day1.id }];
    // Baseline sanity: complete 2-day routes give a known total for both affected days.
    expect(repairContext(doc, changes, failures)).toHaveLength(2);
    for (const entry of repairContext(doc, changes, failures)) expect(entry.quantitative.estimatedTotalCostMinor).toBe(100_000);

    const missingLegs = structuredClone(doc);
    missingLegs.dayDetails[day1.id]!.legs = missingLegs.dayDetails[day1.id]!.legs.slice(0, 1); // needs visits.length + 1 = 2 legs
    const missingLegResults = repairContext(missingLegs, changes, failures);
    expect(missingLegResults).toHaveLength(2);
    for (const entry of missingLegResults) {
      expect(entry.quantitative.estimatedTotalCostMinor).toBeNull();
      expect(entry.quantitative.budgetOverByMinor).toBeNull();
    }

    const missingAnchor = structuredClone(doc);
    missingAnchor.dayDetails[day1.id]!.endAnchor = null;
    for (const entry of repairContext(missingAnchor, changes, failures)) {
      expect(entry.quantitative.estimatedTotalCostMinor).toBeNull();
      expect(entry.quantitative.budgetOverByMinor).toBeNull();
    }

    const badSlots = structuredClone(doc);
    badSlots.dayDetails[day1.id]!.legSlots = [0, 2];
    for (const entry of repairContext(badSlots, changes, failures)) {
      expect(entry.quantitative.estimatedTotalCostMinor).toBeNull();
      expect(entry.quantitative.budgetOverByMinor).toBeNull();
    }
  });
});

describe('runPlanner same-batch moveVisit + updateVisit timing date', () => {
  function modelFetch(changes: unknown[]) {
    let call = 0;
    const fetchImpl = (async (_url: unknown, init?: { body?: string }) => {
      call++;
      const toolCalls = call === 1
        ? [{ id: 'call-1', type: 'function', function: { name: 'submit_plan', arguments: JSON.stringify({ summary: '移动并改时间', changes, routeSourceKeys: [] }) } }]
        : [];
      const message = toolCalls.length
        ? { role: 'assistant', content: null, tool_calls: toolCalls }
        : { role: 'assistant', content: '已给出调整方案。' };
      return Response.json({
        id: `fixture-${call}`, object: 'chat.completion', created: 1, model: 'fixture-model',
        choices: [{ index: 0, message, finish_reason: toolCalls.length ? 'tool_calls' : 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    }) as unknown as typeof fetch;
    return fetchImpl;
  }

  const factKey = (r: RouteFact) => `${r.fromPlaceId}->${r.toPlaceId}:${r.mode}:${r.applicableDate}:${r.departureTime ?? ''}`;

  for (const order of ['move-first', 'update-first'] as const) {
    it(`resolves updateVisit HH:MM on the moved target date (${order})`, async () => {
      const { doc, day0, day1 } = twoDayTrip();
      const movableVisit = doc.core.visits.find(v => v.dayId === day0.id)!;
      const moveChange = { kind: 'moveVisit', visitId: movableVisit.id, targetDayId: day1.id, atIndex: 0 };
      const updateChange = { kind: 'updateVisit', visitId: movableVisit.id, timing: { arrival: '14:00', depart: '15:30' } };
      const rawChanges = order === 'move-first' ? [moveChange, updateChange] : [updateChange, moveChange];
      const result = await runPlanner({
        document: doc, prompt: '把第一天的展馆移到第二天并改到下午14:00', mode: 'adjust',
        places: new Map(doc.core.places.map(p => [p.id, doc.placeDetails[p.id] ?? poi(p.id, p.name)])), routes: new Map(), signal: new AbortController().signal,
        searchPlaces: async () => [],
        estimateRoutes: async (from, to, mode, date, _signal, departureTime) => [
          { ...leg(from.id, to.id, date, { mode: mode === 'drive' ? 'drive' : 'transit', walk: 20, fare: 200, minutes: 15 }), ...(mode === 'transit' ? { departureTime: departureTime ?? '09:00' } : {}) },
        ],
      }, {
        apiKey: 'k', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model', fetch: modelFetch(rawChanges), maxRetries: 0, now: () => nowMs,
      }, factKey);

      const update = result.proposal.changes.find(c => c.kind === 'updateVisit' && c.visitId === movableVisit.id);
      const move = result.proposal.changes.find(c => c.kind === 'moveVisit' && c.visitId === movableVisit.id);
      expect(move).toMatchObject({ targetDayId: day1.id });
      expect(update).toBeTruthy();
      expect(Date.parse(update!.timing!.arrival)).toBe(Date.parse(localInstant(day1.date, '14:00', tz)!));
      expect(Date.parse(update!.timing!.depart)).toBe(Date.parse(localInstant(day1.date, '15:30', tz)!));
      expect(day1.date).not.toBe(day0.date);
    });
  }

  for (const order of ['move-first', 'replace-first'] as const) {
    it(`resolves replaceVisit HH:MM on the moved target date (${order})`, async () => {
      const { doc, day0, day1 } = twoDayTrip();
      const movableVisit = doc.core.visits.find(v => v.dayId === day0.id)!;
      const moveChange = { kind: 'moveVisit', visitId: movableVisit.id, targetDayId: day1.id, atIndex: 0 };
      const replaceChange = { kind: 'replaceVisit', visitId: movableVisit.id, placeId: movableVisit.placeId, title: '替换后的展馆',
        timing: { arrival: '10:15', depart: '11:45' }, minimumStayMinutes: null };
      const rawChanges = order === 'move-first' ? [moveChange, replaceChange] : [replaceChange, moveChange];
      const result = await runPlanner({
        document: doc, prompt: '把第一天的展馆移到第二天并替换时间', mode: 'adjust',
        places: new Map(doc.core.places.map(p => [p.id, doc.placeDetails[p.id] ?? poi(p.id, p.name)])), routes: new Map(), signal: new AbortController().signal,
        searchPlaces: async () => [],
        estimateRoutes: async (from, to, mode, date, _signal, departureTime) => [
          { ...leg(from.id, to.id, date, { mode: mode === 'drive' ? 'drive' : 'transit', walk: 20, fare: 200, minutes: 15 }), ...(mode === 'transit' ? { departureTime: departureTime ?? '09:00' } : {}) },
        ],
      }, {
        apiKey: 'k', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model', fetch: modelFetch(rawChanges), maxRetries: 0, now: () => nowMs,
      }, factKey);

      const replace = result.proposal.changes.find(c => c.kind === 'replaceVisit' && c.visitId === movableVisit.id);
      const move = result.proposal.changes.find(c => c.kind === 'moveVisit' && c.visitId === movableVisit.id);
      expect(move).toMatchObject({ targetDayId: day1.id });
      expect(replace?.kind).toBe('replaceVisit');
      if (replace?.kind !== 'replaceVisit') return;
      expect(Date.parse(replace.timing!.arrival)).toBe(Date.parse(localInstant(day1.date, '10:15', tz)!));
      expect(Date.parse(replace.timing!.depart)).toBe(Date.parse(localInstant(day1.date, '11:45', tz)!));
    });
  }
});
