import { describe, expect, it } from 'vitest';
import { applyChanges, createTripDocument, publicTripDocument, validatePlan, type PlaceCandidate, type RouteFact, type TripDocument } from '../src/index.ts';

const date = '2030-06-01';
const at = (clock: string) => `${date}T${clock}:00+08:00`;
const now = Date.now();
const place = (id: string, name = id): PlaceCandidate => ({
  id, name, coordinate: { latitude: 31.3, longitude: 120.6, crs: 'GCJ-02' }, address: null, adcode: '320500', citycode: '0512',
  provenance: 'AMAP', retrievedAt: new Date(now).toISOString(), expiresAt: new Date(now + 3_600_000).toISOString(), applicableDate: date, estimated: false,
});

function driveDoc(overrides: Partial<RouteFact> = {}, budgetMinor: number | null = 50_000): TripDocument {
  const base = createTripDocument({ city: '苏州', startDate: date, dayCount: 1, people: 3, hotel: null, hotelCostMinor: 0,
    totalBudgetMinor: budgetMinor, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: 10_000, maxTransfers: 6,
    mustVisit: [], preferences: [], naturalLanguage: '' });
  const dayId = base.core.days[0]!.id;
  const a = place('A', '酒店'); const b = place('B', '展馆'); const c = place('C', '火车站');
  const leg = (from: string, to: string, extra: Partial<RouteFact>): RouteFact => ({
    fromPlaceId: from, toPlaceId: to, mode: 'drive', distanceMeters: 3000, durationMinutes: 15,
    walkingMeters: 0, transfers: 0, fareMinor: null, provenance: 'AMAP', estimated: false,
    retrievedAt: new Date(now).toISOString(), expiresAt: new Date(now + 3_600_000).toISOString(), applicableDate: date, ...extra,
  });
  const built = applyChanges(base, [
    { kind: 'addVisit', dayId, place: b, title: '展馆', timing: { arrival: at('10:00'), depart: at('11:00') }, minimumStayMinutes: 30, costMinor: 1000, internalWalkMeters: 50, openingWindow: { start: '09:00', end: '18:00' } },
    { kind: 'setAnchor', dayId, anchor: a, endAnchor: c },
    { kind: 'replaceDayRoutes', dayId, legs: [leg('A', 'B', overrides), leg('B', 'C', overrides)] },
  ], new Date(now).toISOString());
  if (!built.ok) throw new Error('fixture failed');
  return built.document;
}

describe('drive fare truthfulness (Blocker 2)', () => {
  it('never treats tolls (with or without tolls) as known total driving/taxi fare and never multiplies tolls by people', () => {
    // Case A: tolls > 0 (fareMinor must be null; even if a caller puts tolls in fareMinor it must not be multiplied or treated as total).
    const withTolls = validatePlan(driveDoc({ tollsMinor: 12_000, fareMinor: null }));
    expect(withTolls.status).not.toBe('FEASIBLE');
    expect(withTolls.findings.some(f => f.code === 'BUDGET_UNKNOWN')).toBe(true);
    expect(withTolls.findings.some(f => f.code === 'BUDGET_EXCEEDED')).toBe(false);

    // Even legacy/caller-supplied fareMinor on drive is NOT added * people (12_000 * 3 > 50_000 would falsely exceed budget).
    const legacyTollsInFare = validatePlan(driveDoc({ tollsMinor: 12_000, fareMinor: 12_000 }));
    expect(legacyTollsInFare.findings.some(f => f.code === 'BUDGET_EXCEEDED')).toBe(false);
    expect(legacyTollsInFare.findings.some(f => f.code === 'BUDGET_UNKNOWN')).toBe(true);
    expect(legacyTollsInFare.status).not.toBe('FEASIBLE');

    // Case B: zero tolls inner-city taxi behaves the SAME (previously tolls>0 claimed known budget while tolls=0 said unknown).
    const noTolls = validatePlan(driveDoc({ tollsMinor: 0, fareMinor: null }));
    expect(noTolls.findings.some(f => f.code === 'BUDGET_UNKNOWN')).toBe(true);
    expect(noTolls.status).not.toBe('FEASIBLE');
  });

  it('still enforces connection and day-capacity constraints on drive legs (drive does not disable time checks)', () => {
    const late = driveDoc({ tollsMinor: 500, durationMinutes: 80 });
    const result = validatePlan(late);
    expect(result.findings.some(f => f.code === 'CONNECTION_TOO_LATE')).toBe(true);
  });
});

describe('publicTripDocument wire projection (Medium 7)', () => {
  it('strips all private fields without mutating the source document', () => {
    const doc = driveDoc();
    const visitId = doc.core.visits[0]!.id;
    doc.visitDetails[visitId]!.booking = { category: 'transit', confirmedAt: null, trainCode: 'G1', remark: 'CANARY_BOOKING' };
    doc.core.privateNotes.push({ id: 'pn', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, visitId: null, body: 'CANARY_NOTE' });
    doc.core.privateChecklistItems.push({ id: 'pc', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, category: 'other', label: 'CANARY_CHECKLIST', checked: false });
    doc.core.actorPreferences.push({ id: 'ap', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, dimension: 'pace', values: ['relaxed'] });
    doc.core.privateRevisions.push({ actorId: doc.core.trip.creatorId, revision: 3 });

    const clean = publicTripDocument(doc);
    const serialized = JSON.stringify(clean);
    expect(serialized).not.toContain('CANARY_BOOKING');
    expect(serialized).not.toContain('CANARY_NOTE');
    expect(serialized).not.toContain('CANARY_CHECKLIST');
    expect(clean.core.privateChecklistItems).toEqual([]);
    expect(clean.core.actorPreferences).toEqual([]);
    expect(clean.core.privateRevisions).toEqual([]);
    // Source document untouched.
    expect(doc.visitDetails[visitId]!.booking?.remark).toBe('CANARY_BOOKING');
    expect(doc.core.privateChecklistItems).toHaveLength(1);
  });
});
