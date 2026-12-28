import { describe, expect, it } from 'vitest';
import { applyChanges, createTripDocument, exportBackup, importBackup, reusableTransit, routeLegAt, TripDocumentSchema, validatePlan } from '../src/index.ts';

const now = '2031-04-30T00:00:00Z';
function fixture() {
  const empty = createTripDocument({ city: '杭州', startDate: '2031-05-01', dayCount: 1, people: 1,
    dailyStart: '08:00', dailyEnd: '20:00', hotel: null, hotelCostMinor: 0, totalBudgetMinor: 10000,
    maxWalkMeters: null, maxTransfers: null, mustVisit: [], preferences: [], naturalLanguage: '' }, now);
  const { date, id: dayId } = empty.core.days[0]!;
  const source = { provenance: 'AMAP' as const, retrievedAt: now, expiresAt: '2031-05-02T00:00:00Z', applicableDate: date, estimated: false };
  const places = Array.from({ length: 7 }, (_, i) => ({ ...source, id: 'p' + i, name: '地点' + i, address: null, adcode: null,
    coordinate: { longitude: 120.11 + i / 100, latitude: 30.25, crs: 'GCJ-02' as const } }));
  const clock = (hour: number) => String(hour).padStart(2, '0');
  const stops = places.slice(1, 6).map((place, i) => ({ kind: 'addVisit' as const, dayId, title: place.name, place,
    timing: { arrival: date + 'T' + clock(i + 9) + ':00:00+08:00', depart: date + 'T' + clock(i + 9) + ':30:00+08:00' },
    minimumStayMinutes: 15, costMinor: 0, internalWalkMeters: 0, openingWindow: { start: '08:00', end: '19:00' } }));
  const legs = places.slice(1).map((to, i) => ({ ...source, fromPlaceId: places[i]!.id, toPlaceId: to.id,
    departureTime: i === 0 ? '08:00' : clock(i + 8) + ':30', mode: 'transit' as const,
    walkingMeters: 50, fareMinor: 100, transfers: 0, distanceMeters: 600, durationMinutes: 10 }));
  const seeded = applyChanges(empty, [...stops, { kind: 'setAnchor', dayId, anchor: places[0]!, endAnchor: places[6]! },
    { kind: 'replaceDayRoutes', dayId, legs }], now);
  if (!seeded.ok) throw new Error(seeded.code);
  const doc = seeded.document;
  doc.facts = structuredClone(legs);
  const ids = doc.core.days[0]!.visitIds;
  const edit = { kind: 'updateVisit' as const, visitId: ids[2]!, timing: {
    arrival: date + 'T11:05:00+08:00', depart: date + 'T11:40:00+08:00' } };
  return { doc, dayId, ids, edit, legs, stops, places };
}

describe('route cache by adjacent stops', () => {
  it('also retains 2 of 4 inter-visit legs in a five-stop legacy day without anchors', () => {
    const { doc, dayId, edit, legs } = fixture();
    doc.dayDetails[dayId] = { anchor: null, endAnchor: null, legs: legs.slice(1, 5) };
    doc.facts = legs.slice(1, 5);
    const result = applyChanges(doc, [edit], now).document;
    expect(result.dayDetails[dayId]!.legs).toEqual([legs[1], legs[4]]);
    expect(result.facts).toEqual([legs[1], legs[4]]);
    expect(routeLegAt(result.dayDetails[dayId], 4)).toEqual(legs[4]);
  });

  it('does not reuse stale, estimated, future, different-date or different-slot transit evidence', () => {
    const { legs } = fixture();
    const leg = legs[0]!;
    const lookup = (value: typeof leg) => reusableTransit(value, 'p0', 'p1', '2031-05-01', '08:00', Date.parse(now));
    expect(lookup(leg)).toEqual(leg);
    for (const patch of [{ expiresAt: now }, { estimated: true }, { retrievedAt: '2031-05-01T10:00:00Z' },
      { applicableDate: '2031-05-02' }, { departureTime: '09:00' }, { toPlaceId: 'p3' }]) {
      expect(lookup({ ...leg, ...patch })).toBeUndefined();
    }
  });

  it('does not overwrite a locked stop through a shared place ID', () => {
    const { doc, ids, places } = fixture();
    doc.visitDetails[ids[1]!]!.protection = { locked: true };
    const result = applyChanges(doc, [{ kind: 'replaceVisit', visitId: ids[2]!, title: '同名异址',
      place: { ...places[2]!, coordinate: null }, timing: null, minimumStayMinutes: null, costMinor: 0 }], now);
    expect(result).toMatchObject({ ok: false, code: 'PROPOSAL_REJECTED', document: doc });
  });

  it('preserves repeated edges at other departure slots, and invalidates both uses of a relocated place', () => {
    const { doc, ids, legs, dayId, places, stops } = fixture();
    doc.core.visits[3]!.placeId = 'p1';
    doc.core.visits[4]!.placeId = 'p2';
    const route = [legs[0]!, legs[1]!, legs[2]!, { ...legs[3]!, toPlaceId: 'p1' },
      { ...legs[4]!, fromPlaceId: 'p1', toPlaceId: 'p2' }, { ...legs[5]!, fromPlaceId: 'p2' }];
    doc.dayDetails[dayId]!.legs = route;
    doc.facts = structuredClone(route);
    const edited = applyChanges(doc, [{ kind: 'updateVisit', visitId: ids[0]!, timing: null }], now).document;
    expect(edited.facts).toEqual(route.slice(2));
    expect(routeLegAt(edited.dayDetails[dayId], 1)).toBeUndefined();
    expect(routeLegAt(edited.dayDetails[dayId], 4)).toEqual(route[4]);
    const changed = applyChanges(doc, [{ kind: 'replaceVisit', visitId: ids[0]!, title: '搬迁',
      place: { ...places[1]!, coordinate: places[5]!.coordinate }, timing: stops[0]!.timing, minimumStayMinutes: 15, costMinor: 0 }], now);
    expect(changed.document.dayDetails[dayId]!.legs).toEqual([route[2], route[5]]);
    expect(changed.document.facts).toEqual([route[2], route[5]]);
  });

  it('keeps 100% of non-adjacent verified legs and facts and saves at least half the requests', () => {
    const { doc, dayId, edit, legs } = fixture();
    expect(validatePlan(doc, now).status).toBe('FEASIBLE');
    const after = applyChanges(doc, [edit], now);
    expect(after.ok).toBe(true);
    const kept = after.document.dayDetails[dayId]!;
    const unaffected = legs.filter((_, i) => i !== 2 && i !== 3);
    expect(kept.legs).toEqual(unaffected);
    expect(after.document.facts).toEqual(unaffected);
    expect(kept.legs.length / unaffected.length).toBe(1);
    const toRecompute = legs.length - kept.legs.length;
    expect(toRecompute).toBe(2);
    expect(1 - toRecompute / legs.length).toBeGreaterThanOrEqual(.5);
    expect(after.validation.status).toBe('DRAFT');
    expect(after.validation.findings.map(f => f.code)).toContain('ROUTE_MISSING');
    expect(doc.dayDetails[dayId]!.legs).toEqual(legs);
    expect(doc.facts).toEqual(legs);
  });

  it('checks retained downstream arrivals and return times in their original slots, even after import', () => {
    const { doc, dayId, edit, ids } = fixture();
    const result = applyChanges(doc, [edit], now).document;
    const detail = result.dayDetails[dayId]!;
    expect(routeLegAt(detail, 2)).toBeUndefined();
    expect(routeLegAt(detail, 4)?.fromPlaceId).toBe('p4');
    routeLegAt(detail, 4)!.durationMinutes = 80;
    routeLegAt(detail, 5)!.durationMinutes = 400;
    const codes = validatePlan(result, now).findings;
    expect(codes).toContainEqual(expect.objectContaining({ code: 'CONNECTION_TOO_LATE', entityId: ids[4] }));
    expect(codes).toContainEqual(expect.objectContaining({ code: 'RETURN_AFTER_DAY_END' }));
    const copy = importBackup(exportBackup(result), now);
    expect(routeLegAt(copy.dayDetails[copy.core.days[0]!.id]!, 4)?.durationMinutes).toBe(80);
    expect(validatePlan(copy, now).findings.map(f => f.code)).toContain('CONNECTION_TOO_LATE');
    detail.legSlots = [0, 1, 1, 5];
    expect(TripDocumentSchema.safeParse(result).success).toBe(false);
  });

  it('remaps insertion, removal, replacement and reordering without losing the unaffected tail', () => {
    const { doc, dayId, stops, ids, legs, places } = fixture();
    const inserted = applyChanges(doc, [{ ...stops[2]!, atIndex: 2, place: { ...places[3]!, id: 'new' } }], now).document;
    expect(inserted.dayDetails[dayId]!.legs).toEqual(legs.filter((_, i) => i !== 2));
    expect(routeLegAt(inserted.dayDetails[dayId]!, 4)).toEqual(legs[3]);
    const removed = applyChanges(doc, [{ kind: 'removeVisit', visitId: ids[2]! }], now).document;
    expect(removed.dayDetails[dayId]!.legs).toEqual([legs[0], legs[1], legs[4], legs[5]]);
    const replaced = applyChanges(doc, [{ kind: 'replaceVisit', visitId: ids[2]!, title: '替换',
      place: { ...places[3]!, id: 'new' }, timing: stops[2]!.timing, minimumStayMinutes: 15, costMinor: 0 }], now).document;
    expect(replaced.facts).toEqual(removed.facts);
    const moved = applyChanges(doc, [{ kind: 'moveVisit', visitId: ids[1]!, targetDayId: dayId, atIndex: 3 }], now).document;
    expect(moved.dayDetails[dayId]!.legs).toEqual([legs[0], legs[3], legs[5]]);
    expect(moved.facts).toEqual([legs[0], legs[3], legs[5]]);
    const editedAgain = applyChanges(removed, [{ kind: 'updateVisit', visitId: ids[3]!, timing: null }], now).document;
    expect(editedAgain.dayDetails[dayId]!.legs).toEqual([legs[0], legs[1], legs[5]]);
  });

  it('keeps unrelated cache keys, invalidates only the changed anchor and retires slot metadata on full replacement', () => {
    const { doc, dayId, edit, legs, places } = fixture();
    const others = [{ ...legs[2]!, applicableDate: '2031-05-02' }, { ...legs[2]!, fromPlaceId: 'other' }];
    doc.facts.push(...others);
    const changed = applyChanges(doc, [edit], now).document;
    expect(changed.facts).toEqual([legs[0], legs[1], legs[4], legs[5], ...others]);
    const fixed = applyChanges(changed, [{ kind: 'replaceDayRoutes', dayId, legs }], now).document;
    expect(fixed.dayDetails[dayId]).not.toHaveProperty('legSlots');
    const start = applyChanges(doc, [{ kind: 'setAnchor', dayId, anchor: { ...places[0]!, id: 'base' }, endAnchor: places[6]! }], now);
    expect(start.document.dayDetails[dayId]!.legs).toEqual(legs.slice(1));
    const locked = structuredClone(doc);
    locked.visitDetails[edit.visitId]!.protection = { locked: true };
    expect(applyChanges(locked, [edit], now)).toMatchObject({ ok: false, document: locked });
  });
});
