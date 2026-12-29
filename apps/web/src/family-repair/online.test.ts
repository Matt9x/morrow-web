import { describe, expect, it, vi } from 'vitest';
import { applyChanges, createTripDocument, localInstant, type PlaceCandidate, type RouteFact, type TripDocument } from '@morrow/web-core';
import { assessRepair, type Alternative } from './assess';
import { buildRepairAgentPrompt, measureRepairLegs, repairNeighborContext, searchNearbyRepairCandidates } from './online';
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
