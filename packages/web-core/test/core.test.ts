import { describe, expect, it, vi } from 'vitest';
import { applyChanges, createTripDocument, createSampleTrip, createId, exportBackup, importBackup, localInstant, restoreDocument,
  reviewWithExceptions, TripDocumentSchema, validatePlan, type PlaceCandidate, type PlanProposal, type RouteFact } from '../src/index.ts';
import { RouteFactSchema } from '../src/schemas.ts';

const request = () => ({ city: '杭州', startDate: '2027-05-01', dayCount: 1, people: 2, hotel: null, hotelCostMinor: null,
  totalBudgetMinor: null, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: null, maxTransfers: null, mustVisit: [], preferences: [], naturalLanguage: '' });
const place = { id: 'place_public', name: '西湖', coordinate: null, address: null, adcode: null, provenance: 'USER' as const,
  retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true };

describe('web core behavior', () => {
  it('creates an editable draft using a valid core snapshot', () => {
    const doc = createTripDocument(request(), '2027-01-01T00:00:00Z');
    expect(doc.core.days).toHaveLength(1);
    expect(validatePlan(doc).status).toBe('DRAFT');
  });

  it('applies valid changes atomically and preserves the input on rejection', () => {
    const doc = createTripDocument(request());
    const before = structuredClone(doc);
    const result = applyChanges(doc, [{ kind: 'addVisit', dayId: 'missing-day', place: { id: 'p', name: 'P', coordinate: null,
      address: null, adcode: null, provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true },
      title: 'P', timing: null, minimumStayMinutes: null, costMinor: null }]);
    expect(result.ok).toBe(false);
    expect(doc).toEqual(before);
  });

  it('round-trips an allowlisted copy with fresh IDs', () => {
    const doc = createTripDocument({ city: '杭州', startDate: '2027-05-01', dayCount: 1, people: 1,
      hotel: null, hotelCostMinor: null, totalBudgetMinor: null, dailyStart: '09:00', dailyEnd: '20:00',
      maxWalkMeters: null, maxTransfers: null, mustVisit: [], preferences: [], naturalLanguage: '' });
    const imported = importBackup(exportBackup(doc));
    expect(imported.id).not.toBe(doc.id);
    expect(imported.core.trip.id).not.toBe(doc.core.trip.id);
    expect(imported.core.days[0]?.id).not.toBe(doc.core.days[0]?.id);
    const exported = JSON.parse(exportBackup(doc));
    expect(exported.document.core.members).toBeUndefined();
    expect(exported.document.core.privateNotes).toBeUndefined();
    expect(exported.document.confirmedDecisions).toEqual([]);
  });

  it('rejects stale revisions with a stable code and supports monotonic undo', () => {
    const doc = createTripDocument(request(), '2027-01-01T00:00:00Z');
    const stale = applyChanges(doc, [{ kind: 'setConstraints', request: { people: 3 } }], '2027-01-02T00:00:00Z', 2);
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.code).toBe('STALE_REVISION');
    const result = applyChanges(doc, [{ kind: 'addVisit', dayId: doc.core.days[0]!.id, place, title: '西湖', timing: null,
      minimumStayMinutes: null, costMinor: null }], '2027-01-02T00:00:00Z', doc.revision);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const undone = restoreDocument(result.document, doc, '2027-01-03T00:00:00Z');
    expect(undone.core.visits).toHaveLength(0);
    expect(undone.core.places).toHaveLength(0);
    expect(undone.core.tombstones.some((t) => t.kind === 'place' && t.id === place.id)).toBe(true);
    expect(undone.core.trip.planningVersion).toBeGreaterThan(result.document.core.trip.planningVersion);
    expect(undone.revision).toBeGreaterThan(result.document.revision);
  });

  it('keeps uncertain route and lodging facts in draft status', () => {
    const doc = createTripDocument(request(), '2027-01-01T00:00:00Z');
    expect(validatePlan(doc, '2027-01-01T00:00:00Z')).toMatchObject({ status: 'DRAFT' });
  });

  it('rechecks route applicability and never upgrades synthetic facts to verified', () => {
    const doc = createTripDocument(request(), '2027-01-01T00:00:00Z'); const dayId = doc.core.days[0]!.id;
    const fact = { fromPlaceId: 'a', toPlaceId: 'b', mode: 'walk' as const, distanceMeters: 300, durationMinutes: 8,
      walkingMeters: 300, transfers: 0, fareMinor: 0, provenance: 'SYNTHETIC' as const, retrievedAt: '2027-01-01T00:00:00Z',
      expiresAt: '2027-02-01T00:00:00Z', applicableDate: '2027-05-02', estimated: true };
    const applied = applyChanges(doc, [{ kind: 'setAnchor', dayId, anchor: place }, { kind: 'replaceDayRoutes', dayId, legs: [fact, fact] }], '2027-01-02T00:00:00Z');
    expect(applied.ok).toBe(true);
    if (applied.ok) {
      expect(applied.validation.findings.map((f) => f.code)).toContain('FACT_DATE_MISMATCH');
      expect(applied.validation.findings.map((f) => f.code)).toContain('UNVERIFIED_FACT');
      expect(applied.validation.status).toBe('DRAFT');
    }
  });

  it('does not allow a proposal to remove a required destination', async () => {
    const { applyProposal } = await import('../src/index.ts');
    const doc = createTripDocument({ ...request(), mustVisit: ['西湖'] }, '2027-01-01T00:00:00Z');
    const result = applyProposal(doc, { id: 'proposal', baseRevision: 0, createdAt: '2027-01-01T00:00:00Z', expiresAt: '2027-01-05T00:00:00Z',
      summary: 'relax constraints', changes: [{ kind: 'setConstraints', request: { mustVisit: [] } }], sources: [],
      validation: { status: 'DRAFT', findings: [] } }, '2027-01-02T00:00:00Z');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe('PROPOSAL_REJECTED');
  });

  it('keeps ISO calendar dates stable across timezone and leap-day boundaries', () => {
    const first = createTripDocument({ ...request(), startDate: '2027-05-01', dayCount: 1 }, '2027-01-01T00:00:00Z');
    const leap = createTripDocument({ ...request(), startDate: '2028-02-28', dayCount: 3 }, '2027-01-01T00:00:00Z');
    expect(first.core.days.map((d) => d.date)).toEqual(['2027-05-01']);
    expect(leap.core.days.map((d) => d.date)).toEqual(['2028-02-28', '2028-02-29', '2028-03-01']);
  });

  it('requires ordered route facts to match anchor, every visit, and end anchor', () => {
    const doc = createTripDocument(request(), '2027-01-01T00:00:00Z'); const dayId = doc.core.days[0]!.id;
    const p1 = { ...place, id: 'p1', name: 'A' }; const p2 = { ...place, id: 'p2', name: 'B' };
    const changes = [{ kind: 'addVisit' as const, dayId, place: p1, title: 'A', timing: null, minimumStayMinutes: null, costMinor: 100 },
      { kind: 'addVisit' as const, dayId, place: p2, title: 'B', timing: null, minimumStayMinutes: null, costMinor: 100 },
      { kind: 'setAnchor' as const, dayId, anchor: { ...place, id: 'home', name: 'Hotel' }, endAnchor: { ...place, id: 'home', name: 'Hotel' } }];
    const applied = applyChanges(doc, changes, '2027-01-02T00:00:00Z'); expect(applied.ok).toBe(true); if (!applied.ok) return;
    const fact = (fromPlaceId: string, toPlaceId: string) => ({ ...{ fromPlaceId, toPlaceId, mode: 'walk' as const, distanceMeters: 100,
      durationMinutes: 10, walkingMeters: 100, transfers: 0, fareMinor: 0 }, provenance: 'AMAP' as const,
      retrievedAt: '2027-01-01T00:00:00Z', expiresAt: '2027-02-01T00:00:00Z', applicableDate: '2027-05-01', estimated: false });
    const visitIds = applied.document.core.days[0]!.visitIds;
    const correct = structuredClone(applied.document);
    correct.dayDetails[dayId]!.legs = [fact('home', 'p1'), fact('p1', 'p2'), fact('p2', 'home')];
    expect(validatePlan(correct, '2027-01-03T00:00:00Z').findings.map((f) => f.code)).not.toContain('ROUTE_SEQUENCE_INVALID');
    expect(visitIds).toHaveLength(2);
    const wrong = structuredClone(correct); wrong.dayDetails[dayId]!.legs = [fact('home', 'p2'), fact('p1', 'p2'), fact('p2', 'home')];
    const result = validatePlan(wrong, '2027-01-03T00:00:00Z');
    expect(result.findings.map((f) => f.code)).toContain('ROUTE_SEQUENCE_INVALID');
    expect(result.status).not.toBe('FEASIBLE');
  });

  it('detects an event overlapping a nested pair of earlier intervals', () => {
    const doc = createTripDocument(request(), '2027-01-01T00:00:00Z');
    doc.events = [
      { kind: 'buffer', start: '2027-05-01T09:00:00+08:00', end: '2027-05-01T12:00:00+08:00', visitId: null },
      { kind: 'buffer', start: '2027-05-01T09:15:00+08:00', end: '2027-05-01T09:30:00+08:00', visitId: null },
      { kind: 'travel', start: '2027-05-01T10:00:00+08:00', end: '2027-05-01T10:30:00+08:00', visitId: null },
    ];
    expect(validatePlan(doc, '2027-01-02T00:00:00Z').findings.map((f) => f.code)).toContain('EVENT_OVERLAP');
  });

  it('starts samples one Shanghai week ahead across year and leap-day boundaries', () => {
    for (const [now, start] of [['2031-12-25T16:01:00Z', '2032-01-02'], ['2032-02-22T15:59:00Z', '2032-02-29']] as const) {
      const doc = createSampleTrip('杭州', 7, now);
      expect(doc.request.startDate).toBe(start);
      expect(doc.core.days[0]!.date).toBe(start);
      expect(doc.events[0]!.start.startsWith(start)).toBe(true);
      for (const day of doc.core.days) {
        const details = doc.dayDetails[day.id]!;
        expect(details.anchor?.coordinate?.crs).toBe('GCJ-02');
        for (const entry of [details.anchor!, ...details.legs]) {
          expect(entry.applicableDate).toBe(day.date);
          expect(Date.parse(entry.retrievedAt!)).toBe(Date.parse(now));
          expect(Date.parse(entry.expiresAt!)).toBeGreaterThan(Date.parse(doc.events.at(-1)!.end));
        }
      }
      expect(validatePlan(doc, now).findings.map(f => f.code)).not.toContain('FACT_EXPIRED');
    }
  });

  it('offers populated synthetic sample itineraries for every supported city and length', () => {
    for (const city of ['杭州', '上海', '重庆', '广州', '成都', '苏州']) for (const days of [1, 3, 7]) {
      const sample = createSampleTrip(city, days);
      expect(sample.core.days).toHaveLength(days);
      expect(sample.core.days.every((d) => d.visitIds.length >= 2)).toBe(true);
      expect(sample.core.visits.length).toBeGreaterThanOrEqual(days * 2);
      expect(sample.core.visits.every((v) => sample.visitDetails[v.id]?.costMinor !== null)).toBe(true);
      expect(Object.values(sample.dayDetails).every((detail) => detail.legs.length >= 3 && detail.legs.every((f) => f.provenance === 'SYNTHETIC' && f.segments?.length)))
        .toBe(true);
      expect(validatePlan(sample).status).toBe('DRAFT');
    }
  });

  it('validates route subsegment modes and rejects broken core references in document schemas', () => {
    const fact = { fromPlaceId: 'a', toPlaceId: 'b', mode: 'transit', distanceMeters: 500, durationMinutes: 20,
      walkingMeters: 100, transfers: 1, fareMinor: 200, provenance: 'AMAP', retrievedAt: '2027-01-01T00:00:00Z',
      expiresAt: '2027-01-02T00:00:00Z', applicableDate: '2027-05-01', estimated: false };
    expect(RouteFactSchema.safeParse({ ...fact, segments: [{ mode: 'subway', name: '1号线', distanceMeters: 400, durationMinutes: 15 }] }).success).toBe(true);
    expect(RouteFactSchema.safeParse({ ...fact, segments: [{ mode: 'ferry', name: '船', distanceMeters: null, durationMinutes: null }] }).success).toBe(false);
    const doc = createTripDocument(request()); doc.core.days[0]!.visitIds = ['missing-visit'];
    expect(TripDocumentSchema.safeParse(doc).success).toBe(false);
    const malformedNumber = createTripDocument(request()); malformedNumber.core.localRevision = Number.NaN;
    expect(TripDocumentSchema.safeParse(malformedNumber).success).toBe(false);
    const malformedDate = createTripDocument(request()); malformedDate.core.days[0]!.date = '2027-02-30';
    expect(TripDocumentSchema.safeParse(malformedDate).success).toBe(false);
  });

  it('rejects an imported backup with visit references to missing places cleanly', () => {
    const backup = JSON.parse(exportBackup(createTripDocument(request())));
    backup.document.core.visits = [{ id: 'v', tripId: backup.document.core.trip.id, version: 1, creatorId: 'x', dayId: 'missing-day',
      placeId: 'missing-place', title: 'bad', timing: null, minimumStayMinutes: null }];
    expect(() => importBackup(backup, '2027-01-01T00:00:00Z')).toThrow();
    const invalidMetadata = JSON.parse(exportBackup(createTripDocument(request())));
    invalidMetadata.document.placeDetails = { missing: { ...place, id: 'missing' } };
    expect(() => importBackup(invalidMetadata, '2027-01-01T00:00:00Z')).toThrow();
  });

  it('rechecks imported route expiry through the normal validator', () => {
    const doc = createTripDocument(request(), '2027-01-01T00:00:00Z'); const dayId = doc.core.days[0]!.id;
    doc.dayDetails[dayId]!.legs = [{ fromPlaceId: 'a', toPlaceId: 'b', mode: 'walk', distanceMeters: 100, durationMinutes: 5,
      walkingMeters: 100, transfers: 0, fareMinor: 0, provenance: 'AMAP', retrievedAt: '2027-01-01T00:00:00Z',
      expiresAt: '2027-01-02T00:00:00Z', applicableDate: '2027-05-01', estimated: false }];
    const imported = importBackup(exportBackup(doc), '2027-01-03T00:00:00Z');
    const result = validatePlan(imported, '2027-01-03T00:00:00Z');
    expect(result.findings.map((finding) => finding.code)).toContain('FACT_EXPIRED');
    expect(result.status).toBe('DRAFT');
  });

  it('invalidates old routes when itinerary edits change route geometry or visit time', () => {
    const doc = createTripDocument({ ...request(), dayCount: 2 }, '2027-01-01T00:00:00Z');
    const dayA = doc.core.days[0]!.id; const dayB = doc.core.days[1]!.id;
    const route = { fromPlaceId: 'old-a', toPlaceId: 'old-b', mode: 'walk' as const, distanceMeters: 200, durationMinutes: 8,
      walkingMeters: 200, transfers: 0, fareMinor: 0, provenance: 'AMAP' as const, retrievedAt: '2027-01-01T00:00:00Z',
      expiresAt: '2027-02-01T00:00:00Z', applicableDate: '2027-05-01', estimated: false };
    const seeded = applyChanges(doc, [{ kind: 'addVisit', dayId: dayA, place, title: '西湖', timing: null, minimumStayMinutes: null, costMinor: 10 }]);
    expect(seeded.ok).toBe(true); if (!seeded.ok) return;
    const visitId = seeded.document.core.visits[0]!.id;
    seeded.document.dayDetails[dayA]!.legs = [route]; seeded.document.dayDetails[dayB]!.legs = [route]; seeded.document.facts = [route];
    const editTime = applyChanges(seeded.document, [{ kind: 'updateVisit', visitId, timing: { arrival: '2027-05-01T10:00:00+08:00', depart: '2027-05-01T11:00:00+08:00' } }]);
    expect(editTime.ok).toBe(true);
    if (editTime.ok) {
      expect(editTime.document.dayDetails[dayA]!.legs).toEqual([]);
      expect(editTime.document.dayDetails[dayB]!.legs).toEqual([route]);
      expect(editTime.document.facts).toEqual([]);
    }
    const editAnchor = applyChanges(seeded.document, [{ kind: 'setAnchor', dayId: dayA,
      anchor: { ...place, id: 'new-home', name: 'New home' } }]);
    expect(editAnchor.ok).toBe(true);
    if (editAnchor.ok) expect(editAnchor.document.dayDetails[dayA]!.legs).toEqual([]);
  });

  it('uses only route facts explicitly replaced at the end of an affected batch', () => {
    const doc = createTripDocument(request()); const dayId = doc.core.days[0]!.id;
    const oldFact = { fromPlaceId: 'old-a', toPlaceId: 'old-b', mode: 'walk' as const, distanceMeters: 200, durationMinutes: 8,
      walkingMeters: 200, transfers: 0, fareMinor: 0, provenance: 'AMAP' as const, retrievedAt: '2027-01-01T00:00:00Z',
      expiresAt: '2027-02-01T00:00:00Z', applicableDate: '2027-05-01', estimated: false };
    const newFact = { ...oldFact, fromPlaceId: 'new-a', toPlaceId: 'new-b' };
    doc.dayDetails[dayId]!.legs = [oldFact]; doc.facts = [oldFact];
    const result = applyChanges(doc, [
      { kind: 'addVisit', dayId, place, title: '西湖', timing: null, minimumStayMinutes: null, costMinor: 10 },
      { kind: 'replaceDayRoutes', dayId, legs: [newFact] },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.document.dayDetails[dayId]!.legs).toEqual([newFact]);
      expect(result.document.facts).toEqual([]);
    }
  });

  it('rejects unsupported structural constraint edits with a stable error', () => {
    const doc = createTripDocument(request());
    for (const patch of [{ city: '上海' }, { startDate: '2027-05-02' }, { dayCount: 2 }]) {
      const result = applyChanges(doc, [{ kind: 'setConstraints', request: patch }]);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe('STRUCTURAL_CHANGE_UNSUPPORTED');
        expect(result.findings[0]?.code).toBe('STRUCTURAL_CHANGE_UNSUPPORTED');
      }
    }
  });

  it('clears source and target routes on move, and every day on schedule-window edits', () => {
    const doc = createTripDocument({ ...request(), dayCount: 2 }, '2027-01-01T00:00:00Z');
    const dayA = doc.core.days[0]!.id; const dayB = doc.core.days[1]!.id;
    const added = applyChanges(doc, [{ kind: 'addVisit', dayId: dayA, place, title: '西湖', timing: null, minimumStayMinutes: null, costMinor: 1 }]);
    expect(added.ok).toBe(true); if (!added.ok) return;
    const visitId = added.document.core.visits[0]!.id;
    const route = { fromPlaceId: 'a', toPlaceId: 'b', mode: 'walk' as const, distanceMeters: 100, durationMinutes: 5,
      walkingMeters: 100, transfers: 0, fareMinor: 0, provenance: 'USER' as const, retrievedAt: null, expiresAt: null,
      applicableDate: null, estimated: true };
    added.document.dayDetails[dayA]!.legs = [route]; added.document.dayDetails[dayB]!.legs = [route]; added.document.facts = [route];
    const moved = applyChanges(added.document, [{ kind: 'moveVisit', visitId, targetDayId: dayB }]);
    expect(moved.ok).toBe(true);
    if (moved.ok) {
      expect(moved.document.dayDetails[dayA]!.legs).toEqual([]);
      expect(moved.document.dayDetails[dayB]!.legs).toEqual([]);
      expect(moved.document.facts).toEqual([]);
    }
    const changedWindow = applyChanges(added.document, [{ kind: 'setConstraints', request: { dailyStart: '08:30' } }]);
    expect(changedWindow.ok).toBe(true);
    if (changedWindow.ok) expect(Object.values(changedWindow.document.dayDetails).every((details) => details.legs.length === 0)).toBe(true);
  });

  it('persists place candidate provenance through apply, undo, and backup reimport', () => {
    const doc = createTripDocument(request(), '2027-01-01T00:00:00Z');
    const candidate = { ...place, id: 'amap-place-001', name: '西湖', address: '杭州市西湖区', adcode: '330106',
      provenance: 'AMAP' as const, retrievedAt: '2027-01-01T00:00:00Z', expiresAt: '2027-02-01T00:00:00Z',
      applicableDate: '2027-05-01', estimated: false };
    const applied = applyChanges(doc, [{ kind: 'addVisit', dayId: doc.core.days[0]!.id, place: candidate, title: candidate.name,
      timing: null, minimumStayMinutes: null, costMinor: 0 }], '2027-01-02T00:00:00Z');
    expect(applied.ok).toBe(true); if (!applied.ok) return;
    expect(applied.document.placeDetails[candidate.id]).toEqual(candidate);
    const reloadedFixture = TripDocumentSchema.parse(JSON.parse(JSON.stringify(applied.document)));
    expect(reloadedFixture.placeDetails[candidate.id]).toEqual(candidate);
    const restored = restoreDocument(applied.document, doc, '2027-01-03T00:00:00Z');
    expect(restored.placeDetails).toEqual({});
    const imported = importBackup(exportBackup(applied.document), '2027-01-04T00:00:00Z');
    const newPlaceId = imported.core.places.find((p) => p.name === candidate.name)?.id;
    expect(newPlaceId).toBeDefined();
    expect(imported.placeDetails[newPlaceId!]).toMatchObject({ id: newPlaceId, name: candidate.name, address: candidate.address,
      adcode: candidate.adcode, provenance: 'AMAP', retrievedAt: candidate.retrievedAt, expiresAt: candidate.expiresAt,
      applicableDate: candidate.applicableDate, estimated: false });
    const early = structuredClone(doc); delete (early as Partial<typeof early>).placeDetails;
    expect(TripDocumentSchema.parse(early).placeDetails).toEqual({});
  });

  it('creates and imports trips when randomUUID is unavailable but getRandomValues exists', () => {
    const nativeCrypto = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: (array: Uint8Array<ArrayBuffer>) => nativeCrypto.getRandomValues(array) });
    try {
      const doc = createTripDocument(request(), '2027-01-01T00:00:00Z');
      const imported = importBackup(exportBackup(doc), '2027-01-02T00:00:00Z');
      const generated = [createId('op'), createId('op'), createId('op')];
      expect(doc.id).not.toBe(doc.core.trip.id);
      expect(imported.id).not.toBe(doc.id);
      expect(imported.core.trip.id).not.toBe(doc.core.trip.id);
      expect(new Set(generated).size).toBe(3);
      expect(generated.every((value) => value.startsWith('op_') && /^[0-9a-f]{32}$/.test(value.slice(3)))).toBe(true);
    } finally { vi.unstubAllGlobals(); }
  });
});

const p0Now = '2030-06-01T00:00:00.000Z';
const p0Date = '2030-06-01';
const p0NextDate = '2030-06-02';
const p0Instant = (day: string, clock: string) => localInstant(day, clock, 'Asia/Shanghai')!;
const p0Request = (extra: Partial<Record<string, unknown>> = {}) => ({
  city: '苏州', startDate: p0Date, dayCount: 1, people: 2, hotel: null, hotelCostMinor: 0, totalBudgetMinor: null,
  dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: null, maxTransfers: null, mustVisit: [], preferences: [], naturalLanguage: '',
  ...extra,
});
const p0Place = (id: string, name = id): PlaceCandidate => ({
  id, name, coordinate: null, address: null, adcode: null, provenance: 'USER',
  retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true,
});
const p0Route = (fromPlaceId: string, toPlaceId: string): RouteFact => ({
  fromPlaceId, toPlaceId, mode: 'walk', distanceMeters: 100, durationMinutes: 10, walkingMeters: 100, transfers: 0,
  fareMinor: 100, provenance: 'AMAP', retrievedAt: p0Now, expiresAt: '2030-06-02T00:00:00.000Z', applicableDate: p0Date, estimated: false,
});
function p0OneDayVisit(timing: { arrival: string; depart: string }, openingWindow: { start: string; end: string } | null) {
  const base = createTripDocument(p0Request() as never, p0Now);
  const day = base.core.days[0]!;
  const result = applyChanges(base, [{
    kind: 'addVisit', dayId: day.id, place: p0Place('p1', '展馆'), title: '展馆', timing,
    minimumStayMinutes: null, costMinor: 0, internalWalkMeters: 0, openingWindow,
  }], p0Now);
  if (!result.ok) throw new Error(`fixture failed: ${result.code}`);
  return { doc: result.document, visitId: result.document.core.visits[0]!.id };
}

describe('P0 validation windows and budget findings', () => {
  it('reports OUTSIDE_DAY_WINDOW for visits whose absolute interval crosses the day boundary', () => {
    const crossDay = p0OneDayVisit({ arrival: p0Instant(p0Date, '23:00'), depart: p0Instant(p0NextDate, '01:00') }, null);
    expect(validatePlan(crossDay.doc, p0Now).findings.some(f => f.code === 'OUTSIDE_DAY_WINDOW' && f.entityId === crossDay.visitId)).toBe(true);

    const inDay = p0OneDayVisit({ arrival: p0Instant(p0Date, '10:00'), depart: p0Instant(p0Date, '11:00') }, null);
    expect(validatePlan(inDay.doc, p0Now).findings.some(f => f.code === 'OUTSIDE_DAY_WINDOW')).toBe(false);
  });

  it('treats opening windows with end <= start as spanning midnight and still flags real opening violations', () => {
    const lateOpen = p0OneDayVisit({ arrival: p0Instant(p0Date, '22:00'), depart: p0Instant(p0Date, '23:30') }, { start: '18:00', end: '02:00' });
    expect(validatePlan(lateOpen.doc, p0Now).findings.some(f => f.code === 'OUTSIDE_OPENING_WINDOW')).toBe(false);

    const overnight = p0OneDayVisit({ arrival: p0Instant(p0Date, '21:00'), depart: p0Instant(p0NextDate, '01:00') }, { start: '18:00', end: '02:00' });
    expect(validatePlan(overnight.doc, p0Now).findings.some(f => f.code === 'OUTSIDE_OPENING_WINDOW')).toBe(false);

    const closed = p0OneDayVisit({ arrival: p0Instant(p0Date, '18:00'), depart: p0Instant(p0Date, '19:00') }, { start: '09:00', end: '17:00' });
    expect(validatePlan(closed.doc, p0Now).findings.some(f => f.code === 'OUTSIDE_OPENING_WINDOW')).toBe(true);
  });

  it('emits BUDGET_EXCEEDED only once when both base costs and total costs exceed the budget', () => {
    const base = createTripDocument(p0Request({ totalBudgetMinor: 1500 }) as never, p0Now);
    const day = base.core.days[0]!;
    const applied = applyChanges(base, [
      { kind: 'addVisit', dayId: day.id, place: p0Place('B', '展馆'), title: '展馆',
        timing: { arrival: p0Instant(p0Date, '10:00'), depart: p0Instant(p0Date, '11:00') }, minimumStayMinutes: 30,
        costMinor: 1000, internalWalkMeters: 0, openingWindow: { start: '09:00', end: '18:00' } },
      { kind: 'setAnchor', dayId: day.id, anchor: p0Place('A', '酒店'), endAnchor: p0Place('C', '车站') },
      { kind: 'replaceDayRoutes', dayId: day.id, legs: [p0Route('A', 'B'), p0Route('B', 'C')] },
    ], p0Now);
    if (!applied.ok) throw new Error(`fixture failed: ${applied.code}`);
    expect(applied.validation.findings.filter(f => f.code === 'BUDGET_EXCEEDED')).toHaveLength(1);
  });
});

describe('P0 mutation edge cases', () => {
  it('addVisit and replaceVisit honor place tombstone versions after Undo removed a place', () => {
    const base = createTripDocument(p0Request() as never, p0Now);
    const day = base.core.days[0]!;
    const existing = applyChanges(base, [{
      kind: 'addVisit', dayId: day.id, place: p0Place('existing', '旧展馆'), title: '旧展馆', timing: null,
      minimumStayMinutes: null, costMinor: null,
    }], p0Now);
    if (!existing.ok) throw new Error('existing fixture failed');
    const added = applyChanges(existing.document, [{
      kind: 'addVisit', dayId: day.id, place: p0Place('undo-place', '被撤销展馆'), title: '被撤销展馆', timing: null,
      minimumStayMinutes: null, costMinor: null,
    }], p0Now);
    if (!added.ok) throw new Error('added fixture failed');
    const undone = restoreDocument(added.document, existing.document, p0Now);
    expect(undone.core.tombstones.some(t => t.kind === 'place' && t.id === 'undo-place')).toBe(true);

    const readded = applyChanges(undone, [{
      kind: 'addVisit', dayId: day.id, place: p0Place('undo-place', '被撤销展馆'), title: '被撤销展馆', timing: null,
      minimumStayMinutes: null, costMinor: null,
    }], p0Now);
    expect(readded.ok, readded.ok ? '' : readded.code).toBe(true);

    const replaced = applyChanges(undone, [{
      kind: 'replaceVisit', visitId: existing.document.core.visits[0]!.id, place: p0Place('undo-place', '被撤销展馆'),
      title: '被撤销展馆', timing: null, minimumStayMinutes: null, costMinor: null,
    }], p0Now);
    expect(replaced.ok, replaced.ok ? '' : replaced.code).toBe(true);
  });

  it('same-day moveVisit without atIndex appends to the end after removing the visit', () => {
    const base = createTripDocument(p0Request() as never, p0Now);
    const day = base.core.days[0]!;
    const added = applyChanges(base, [
      { kind: 'addVisit', dayId: day.id, place: p0Place('v1', '一'), title: '一', timing: null, minimumStayMinutes: null, costMinor: null },
      { kind: 'addVisit', dayId: day.id, place: p0Place('v2', '二'), title: '二', timing: null, minimumStayMinutes: null, costMinor: null },
      { kind: 'addVisit', dayId: day.id, place: p0Place('v3', '三'), title: '三', timing: null, minimumStayMinutes: null, costMinor: null },
    ], p0Now);
    if (!added.ok) throw new Error('fixture failed');
    const firstId = added.document.core.days[0]!.visitIds[0]!;
    const moved = applyChanges(added.document, [{ kind: 'moveVisit', visitId: firstId, targetDayId: day.id }], p0Now);
    expect(moved.ok, moved.ok ? '' : moved.code).toBe(true);
    if (moved.ok) {
      const ids = moved.document.core.days[0]!.visitIds;
      expect(ids).toHaveLength(3);
      expect(ids.at(-1)).toBe(firstId);
    }
  });

  it('reviewWithExceptions does not unlock a protected visit for parkVisit', () => {
    const doc = createSampleTrip('杭州', 1, p0Now);
    const visitId = doc.core.visits[0]!.id;
    doc.visitDetails[visitId]!.protection = { locked: true, reason: 'manual' };
    const baseProposal: PlanProposal = {
      id: 'proposal', baseRevision: doc.revision, createdAt: p0Now, expiresAt: '2030-06-01T00:10:00.000Z',
      summary: '改程', changes: [], sources: [], validation: { status: 'DRAFT', findings: [] },
    };
    const parked = reviewWithExceptions(doc, { ...baseProposal, changes: [{ kind: 'parkVisit', visitId }] }, [visitId]);
    expect(parked.ok).toBe(false);
    if (!parked.ok) expect(parked.findings.some(f => f.code === 'PROTECTED_ANCHOR_TOUCHED')).toBe(true);

    const renamed = reviewWithExceptions(doc, { ...baseProposal, changes: [{ kind: 'updateVisit', visitId, title: '改名' }] }, [visitId]);
    expect(renamed.ok).toBe(true);
    if (renamed.ok) expect(renamed.document.visitDetails[visitId]!.protection).toEqual({ locked: true, reason: 'manual' });
  });
});
