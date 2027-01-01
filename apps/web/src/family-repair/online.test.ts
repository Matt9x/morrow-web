import { describe, expect, it, vi } from 'vitest';
import { applyChanges, createTripDocument, localInstant, type PlaceCandidate, type RouteFact, type TripDocument } from '@morrow/web-core';
import { assessRepair, type Alternative } from './assess';
import { buildRepairAgentPrompt, measureRepairLegs, nearbyPoiToAlternative, repairAgentWalkLimit, repairNeighborContext, searchNearbyRepairCandidates } from './online';
import { createFamilySample } from './sample';

const date = '2026-11-22';
const iso = (clock: string) => localInstant(date, clock, 'Asia/Shanghai')!;
const poi = (id: string, name: string, lng: number, lat: number, indoorOutdoor?: PlaceCandidate['indoorOutdoor'], type?: string): PlaceCandidate => ({
  id, name, coordinate: { longitude: lng, latitude: lat, crs: 'GCJ-02' }, address: '测试路', adcode: '320500',
  category: type ?? '科教文化服务;博物馆', ...(indoorOutdoor ? { indoorOutdoor } : {}),
  provenance: 'AMAP', retrievedAt: '2026-12-29T00:00:00.000Z', expiresAt: '2026-12-29T23:00:00.000Z', applicableDate: null, estimated: false,
});

function tripWithCoordinates(): TripDocument {
  const doc = createTripDocument({
    city: '苏州', startDate: date, dayCount: 1, people: 2, hotel: '观前街酒店', hotelCostMinor: 20000,
    totalBudgetMinor: null, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: 5000, maxTransfers: null,
    mustVisit: [], preferences: [], naturalLanguage: '',
  });
  const day = doc.core.days[0]!;
  const hotel = poi('hotel', '观前酒店', 120.62, 31.31, 'indoor');
  const prev = poi('lunch', '平江路午餐', 120.63, 31.30, 'indoor');
  const park = poi('park', '东园公园', 120.64, 31.30, 'outdoor');
  const station = poi('station', '苏州站', 120.61, 31.33, 'indoor');
  const at = (t: string) => localInstant(date, t, 'Asia/Shanghai')!;
  const result = applyChanges(doc, [
    { kind: 'addVisit', dayId: day.id, place: prev, title: '平江路午餐', timing: { arrival: at('12:00'), depart: at('13:00') }, minimumStayMinutes: 60, costMinor: 5000 },
    { kind: 'addVisit', dayId: day.id, place: park, title: '东园公园', timing: { arrival: at('13:30'), depart: at('15:00') }, minimumStayMinutes: 60, costMinor: null },
    { kind: 'addVisit', dayId: day.id, place: station, title: '苏州站', timing: { arrival: at('16:00'), depart: at('16:10') }, minimumStayMinutes: null, costMinor: null },
    { kind: 'setAnchor', dayId: day.id, anchor: hotel, endAnchor: station },
  ], '2026-12-29T00:00:00.000Z');
  if (!result.ok) throw new Error('fixture failed');
  return result.document;
}

describe('Repair live nearby search, AMap leg measurement and anti-hallucination', () => {
  it('searches nearby candidates with honest indoor classification and null internalWalk, sorting indoor first', async () => {
    const doc = tripWithCoordinates();
    const targetId = doc.core.visits.find(v => v.title === '东园公园')!.id;
    const pois = [
      poi('out1', '户外广场', 120.635, 31.30, 'outdoor', '公园广场'),
      poi('in1', '苏州博物馆', 120.632, 31.30, 'indoor'),
      poi('un1', '未知小馆', 120.631, 31.30, undefined, '生活服务'),
    ];
    const adapter = {
      searchPlaces: vi.fn(async () => []),
      searchNearby: vi.fn(async () => pois),
      estimateRoute: vi.fn(async () => { throw new Error('unused'); }),
    };
    const result = await searchNearbyRepairCandidates(doc, targetId, 'rain', 'replace', adapter, new AbortController().signal);
    expect(result.alternatives).toHaveLength(3);
    expect(result.alternatives[0]!.name).toBe('苏州博物馆'); // indoor sorted first
    expect(result.alternatives[0]!.indoor).toBe(true);
    const unknown = result.alternatives.find(a => a.name === '未知小馆')!;
    expect(unknown.indoor).toBeNull(); // never guessed true
    expect(result.alternatives[2]!.indoor).toBe(false);
    for (const alt of result.alternatives) {
      expect(alt.arrival).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
      expect(alt.depart).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
      expect(alt.arrival < alt.depart).toBe(true);
      expect(alt.internalWalk).toBeNull();
      expect(alt.place?.coordinate).not.toBeNull();
      expect(alt.inbound).toEqual({ minutes: null, walking: null });
      expect(alt.simulated).toBe(false);
    }
    // Center uses previous stop coordinate (平江路午餐 lng 120.63) or target — verify it was called with a coordinate.
    expect(adapter.searchNearby).toHaveBeenCalledTimes(1);
  });

  it('keeps frozen offline family sample (coordinate-less synthetic points) guarded when AMap is available', async () => {
    const sample = createFamilySample();
    const targetId = sample.core.visits.find(v => v.title === '户外公园')!.id;
    const adapter = {
      searchPlaces: vi.fn(async () => []), searchNearby: vi.fn(async () => []), estimateRoute: vi.fn(async () => { throw new Error('unused'); }),
    };
    await expect(searchNearbyRepairCandidates(sample, targetId, 'rain', 'replace', adapter, new AbortController().signal))
      .rejects.toThrow('坐标');
    expect(adapter.searchNearby).not.toHaveBeenCalled(); // zero network calls on coordinate-less sample
  });

  it('measures inbound/outbound at real departure clocks and leaves internalWalk null so assessRepair stays DRAFT', async () => {
    const doc = tripWithCoordinates();
    const targetId = doc.core.visits.find(v => v.title === '东园公园')!.id;
    const museum = poi('museum-amap', '真实城市博物馆', 120.632, 31.302, 'indoor');
    const option: Alternative = {
      id: 'cand-m', name: museum.name, action: 'replace', place: museum,
      arrival: '13:30', depart: '15:00', indoor: true, internalWalk: null,
      inbound: { minutes: null, walking: null }, outbound: { minutes: null, walking: null }, simulated: false,
    };
    const leg = (minutes: number, walking: number): RouteFact => ({
      fromPlaceId: 'x', toPlaceId: 'y', mode: 'transit', durationMinutes: minutes, walkingMeters: walking, distanceMeters: 2000,
      transfers: 0, fareMinor: 200, provenance: 'AMAP', retrievedAt: '2026-12-29T00:00:00.000Z', expiresAt: '2026-12-29T01:00:00.000Z', applicableDate: date, estimated: false,
    });
    const adapter = {
      searchPlaces: vi.fn(async () => []), searchNearby: vi.fn(async () => []),
      estimateRoute: vi.fn()
        .mockResolvedValueOnce(leg(22, 160)) // inbound lunch 13:00 depart -> museum
        .mockResolvedValueOnce(leg(28, 210)), // outbound museum -> station
    };
    const measured = await measureRepairLegs(doc, targetId, option, adapter, new AbortController().signal);
    expect(measured.inbound).toEqual({ minutes: 22, walking: 160 });
    expect(measured.outbound).toEqual({ minutes: 28, walking: 210 });
    expect(measured.arrival).toBe('13:22'); // 13:00 depart + 22 min real inbound
    expect(adapter.estimateRoute.mock.calls[0]![4]).toBe('13:00'); // previous stop's actual departure clock
    expect(adapter.estimateRoute.mock.calls[1]![4]).toBe('15:00'); // candidate's depart clock for outbound

    const filledOption: Alternative = {
      ...option, arrival: measured.arrival, inbound: measured.inbound, outbound: measured.outbound,
    };
    const review = assessRepair(doc, { targetId, occasion: 'rain', remainingWalk: 3000 }, filledOption, '2026-12-29T00:00:00.000Z');
    // internalWalk remains null -> venue walk unknown -> DRAFT, never fake FEASIBLE.
    expect(filledOption.internalWalk).toBeNull();
    expect(review.proposal.validation.status).toBe('DRAFT');
    expect(review.proposal.changes.some(c => c.kind === 'replaceVisit' && c.place.id === 'museum-amap')).toBe(true);
  });

  it('degrades a failed/timeout leg to null without losing the other leg, and propagates user cancellation', async () => {
    const doc = tripWithCoordinates();
    const targetId = doc.core.visits.find(v => v.title === '东园公园')!.id;
    const museum = poi('museum-amap', '真实城市博物馆', 120.632, 31.302, 'indoor');
    const option: Alternative = {
      id: 'cand-m', name: museum.name, action: 'replace', place: museum, arrival: '13:30', depart: '15:00', indoor: true, internalWalk: null,
      inbound: { minutes: null, walking: null }, outbound: { minutes: null, walking: null }, simulated: false,
    };
    const leg: RouteFact = {
      fromPlaceId: 'x', toPlaceId: 'y', mode: 'transit', durationMinutes: 28, walkingMeters: 210, distanceMeters: 2000,
      transfers: 0, fareMinor: 200, provenance: 'AMAP', retrievedAt: '2026-12-29T00:00:00.000Z', expiresAt: '2026-12-29T01:00:00.000Z', applicableDate: date, estimated: false,
    };
    const adapter = {
      searchPlaces: vi.fn(async () => []), searchNearby: vi.fn(async () => []),
      estimateRoute: vi.fn()
        .mockRejectedValueOnce(new Error('高德地图查询超时，请稍后重试。'))
        .mockResolvedValueOnce(leg),
    };
    const result = await measureRepairLegs(doc, targetId, option, adapter, new AbortController().signal);
    expect(result.measuredInbound).toBe(false);
    expect(result.inbound).toEqual({ minutes: null, walking: null });
    expect(result.measuredOutbound).toBe(true);
    expect(result.outbound).toEqual({ minutes: 28, walking: 210 });
    expect(result.notes.length).toBeGreaterThan(0);

    const cancelController = new AbortController();
    const abortAdapter = {
      searchPlaces: vi.fn(async () => []), searchNearby: vi.fn(async () => []),
      estimateRoute: vi.fn(async () => { cancelController.abort(new Error('cancelled-by-user')); throw new Error('cancelled-by-user'); }),
    };
    await expect(measureRepairLegs(doc, targetId, option, abortAdapter, cancelController.signal)).rejects.toThrow('cancelled-by-user');
  });

  it('uses neighbor context correctly for replace vs insert and builds structured online Agent prompt', () => {
    const doc = tripWithCoordinates();
    const park = doc.core.visits.find(v => v.title === '东园公园')!;
    const replaceCtx = repairNeighborContext(doc, park.id, 'replace');
    expect(replaceCtx?.prev?.label).toBe('平江路午餐');
    expect(replaceCtx?.prev?.departClock).toBe('13:00');
    expect(replaceCtx?.next?.label).toBe('苏州站');
    const insertCtx = repairNeighborContext(doc, park.id, 'insert');
    expect(insertCtx?.prev?.label).toBe('东园公园'); // insert after target measures inbound FROM target

    const lunchId = doc.core.visits.find(v => v.title === '平江路午餐')!.id;
    const lockedBuilt = applyChanges(doc, [{ kind: 'updateVisit', visitId: lunchId, protection: { locked: true, reason: 'manual' } }], '2026-12-29T00:00:00.000Z');
    if (!lockedBuilt.ok) throw new Error('lock failed');
    const prompt = buildRepairAgentPrompt(lockedBuilt.document, park.id, 'fatigue', 600, '苏州博物馆');
    expect(prompt).toContain('东园公园');
    expect(prompt).toContain('600 米');
    expect(prompt).toContain('苏州博物馆');
    expect(prompt).toContain('DRAFT');
    expect(prompt).toContain('平江路午餐'); // listed in must-preserve locked names
  });
});

describe('Repair online medium-priority regressions (Medium 4)', () => {
  const leg = (minutes: number, walking: number): RouteFact => ({
    fromPlaceId: 'x', toPlaceId: 'y', mode: 'transit', durationMinutes: minutes, walkingMeters: walking, distanceMeters: 2000,
    transfers: 0, fareMinor: 200, provenance: 'AMAP', retrievedAt: '2026-12-29T00:00:00.000Z', expiresAt: '2026-12-29T01:00:00.000Z', applicableDate: date, estimated: false,
  });
  const baseOption = (patch: Partial<Alternative> = {}): Alternative => ({
    id: 'opt-1', name: '备选馆', action: 'replace', place: poi('opt-poi', '备选馆', 120.65, 31.305, 'indoor'),
    arrival: '13:30', depart: '15:00', indoor: true, internalWalk: null,
    inbound: { minutes: null, walking: null }, outbound: { minutes: null, walking: null }, simulated: false, ...patch,
  });

  it('action=remove without a usable next stop throws a clear Chinese error and never passes null to estimateRoute', async () => {
    // Build a trip whose last visit has no endAnchor -> next is null.
    const raw = createTripDocument({
      city: '苏州', startDate: date, dayCount: 1, people: 2, hotel: '观前酒店', hotelCostMinor: 0,
      totalBudgetMinor: null, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: 5000, maxTransfers: null,
      mustVisit: [], preferences: [], naturalLanguage: '',
    });
    const dayId = raw.core.days[0]!.id;
    const built = applyChanges(raw, [
      { kind: 'addVisit', dayId, place: poi('first-p', '第一站', 120.63, 31.3), title: '第一站', timing: { arrival: iso('10:00'), depart: iso('11:00') }, minimumStayMinutes: 30, costMinor: null },
      { kind: 'addVisit', dayId, place: poi('last-p', '末站公园', 120.65, 31.31), title: '末站公园', timing: { arrival: iso('11:30'), depart: iso('12:30') }, minimumStayMinutes: 30, costMinor: null },
      { kind: 'setAnchor', dayId, anchor: poi('start-p', '出发酒店', 120.62, 31.3), endAnchor: null },
    ], '2026-12-29T00:00:00.000Z');
    if (!built.ok) throw new Error('fixture failed');
    const lastId = built.document.core.visits.at(-1)!.id;
    const adapter = { searchPlaces: vi.fn(), searchNearby: vi.fn(), estimateRoute: vi.fn(async (_from: PlaceCandidate, _to: PlaceCandidate, _mode: string, _date: string, _clock: string) => leg(15, 100)) };

    await expect(measureRepairLegs(built.document, lastId, baseOption({ action: 'remove', place: null }), adapter, new AbortController().signal))
      .rejects.toThrow(/下一站.*坐标/);
    expect(adapter.estimateRoute).not.toHaveBeenCalled();

    // Positive control: removing the FIRST stop (next = 末站公园 with coordinate) passes non-null next.place to estimateRoute.
    const firstId = built.document.core.visits[0]!.id;
    const okResult = await measureRepairLegs(built.document, firstId, baseOption({ action: 'remove', place: null }), adapter, new AbortController().signal);
    expect(adapter.estimateRoute).toHaveBeenCalledTimes(1);
    const [, toArg] = adapter.estimateRoute.mock.calls[0]!;
    expect(toArg).toBeTruthy();
    expect(toArg.name).toBe('末站公园');
    expect(okResult.measuredInbound).toBe(true);
  });

  it('skips outbound query when option.depart is empty or earlier than derivedArrival (never falls back to inboundClock)', async () => {
    const doc = tripWithCoordinates();
    const targetId = doc.core.visits.find(v => v.title === '东园公园')!.id;

    // Case 1: empty depart -> only inbound queried, note prompts for depart, never queries with 13:00 inboundClock as outbound.
    const emptyDepartAdapter = {
      searchPlaces: vi.fn(), searchNearby: vi.fn(),
      estimateRoute: vi.fn().mockResolvedValueOnce(leg(22, 160)),
    };
    const r1 = await measureRepairLegs(doc, targetId, baseOption({ depart: '' }), emptyDepartAdapter, new AbortController().signal);
    expect(emptyDepartAdapter.estimateRoute).toHaveBeenCalledTimes(1);
    expect(emptyDepartAdapter.estimateRoute.mock.calls[0]![4]).toBe('13:00'); // inbound clock used ONLY for inbound
    expect(r1.measuredInbound).toBe(true);
    expect(r1.measuredOutbound).toBe(false);
    expect(r1.arrival).toBe('13:22');
    expect(r1.notes.join(' ')).toContain('请先填写该备选的离开时刻后再核算后段接驳');

    // Case 2: depart earlier than derivedArrival ('13:30' < '14:00') -> outbound skipped with warning to adjust depart.
    const earlyDepartAdapter = {
      searchPlaces: vi.fn(), searchNearby: vi.fn(),
      estimateRoute: vi.fn().mockResolvedValueOnce(leg(60, 300)),
    };
    const r2 = await measureRepairLegs(doc, targetId, baseOption({ depart: '13:30' }), earlyDepartAdapter, new AbortController().signal);
    expect(earlyDepartAdapter.estimateRoute).toHaveBeenCalledTimes(1);
    expect(r2.arrival).toBe('14:00');
    expect(r2.depart).toBe('13:30'); // user input preserved for adjustment, not silently rewritten into invalid interval
    expect(r2.measuredOutbound).toBe(false);
    expect(r2.outbound).toEqual({ minutes: null, walking: null });
    expect(r2.notes.join(' ')).toMatch(/14:00.*13:30.*调整离开时刻/);

    // Case 3: depart equal to derivedArrival ('14:00' >= '14:00') -> also skipped (zero-length stay invalid).
    const equalAdapter = {
      searchPlaces: vi.fn(), searchNearby: vi.fn(),
      estimateRoute: vi.fn().mockResolvedValueOnce(leg(60, 300)),
    };
    const r3 = await measureRepairLegs(doc, targetId, baseOption({ depart: '14:00' }), equalAdapter, new AbortController().signal);
    expect(equalAdapter.estimateRoute).toHaveBeenCalledTimes(1);
    expect(r3.measuredOutbound).toBe(false);
  });

  it('nearbyPoiToAlternative for insert does not copy target arrival clock (replace keeps reference clock)', () => {
    const doc = tripWithCoordinates();
    const target = doc.core.visits.find(v => v.title === '东园公园')!; // arrival 13:30, depart 15:00
    const p = poi('nearby-cafe', '附近茶室', 120.641, 31.301, 'indoor');

    const insertAlt = nearbyPoiToAlternative(p, target, doc, 'insert');
    expect(insertAlt.action).toBe('insert');
    expect(insertAlt.arrival).toBe('');
    expect(insertAlt.depart).toBe('');
    expect(insertAlt.arrival).not.toBe('13:30');
    expect(insertAlt.internalWalk).toBeNull();
    expect(insertAlt.place?.coordinate?.longitude).toBeCloseTo(120.641, 3);

    const replaceAlt = nearbyPoiToAlternative(p, target, doc, 'replace');
    expect(replaceAlt.arrival).toBe('13:30');
    expect(replaceAlt.depart).toBe('15:00');
  });

  it('includes walk distance limit only for fatigue repair prompt, never for rain or add', () => {
    const doc = tripWithCoordinates();
    const targetId = doc.core.visits[0]!.id;
    expect(repairAgentWalkLimit('fatigue', 600)).toBe(600);
    expect(repairAgentWalkLimit('fatigue', null)).toBeNull();
    expect(repairAgentWalkLimit('rain', 600)).toBeNull();
    expect(repairAgentWalkLimit('add', 600)).toBeNull();

    const fatiguePrompt = buildRepairAgentPrompt(doc, targetId, 'fatigue', repairAgentWalkLimit('fatigue', 600));
    expect(fatiguePrompt).toContain('剩余可步行上限');
    expect(fatiguePrompt).toContain('600 米');
    expect(buildRepairAgentPrompt(doc, targetId, 'fatigue', repairAgentWalkLimit('fatigue', null))).toContain('未指定');

    for (const occasion of ['rain', 'add'] as const) {
      const prompt = buildRepairAgentPrompt(doc, targetId, occasion, repairAgentWalkLimit(occasion, 600));
      expect(prompt).not.toContain('剩余可步行上限');
      expect(prompt).not.toContain('600 米');
      // Even if a caller accidentally passes the default 600 value directly, online prompt builder omits it.
      expect(buildRepairAgentPrompt(doc, targetId, occasion, 600)).not.toContain('600 米');
    }
  });
});
