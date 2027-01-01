import { describe, expect, it, vi } from 'vitest';
import { applyChanges, createTripDocument, createSampleTrip, createId, exportBackup, importBackup, restoreDocument,
  reviewWithExceptions, setStopProtection, localInstant, TripDocumentSchema, validatePlan,
  type PlaceCandidate, type PlanProposal } from '../src/index.ts';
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

describe('P0 validation and mutation regressions', () => {
  const tz = 'Asia/Shanghai';
  const d0 = '2027-05-01';
  const d1 = '2027-05-02';
  const now = '2027-04-25T00:00:00.000Z';
  const t = (date: string, clock: string) => localInstant(date, clock, tz)!;
  const mkPlace = (id: string, name: string): PlaceCandidate => ({
    id, name, coordinate: null, address: null, adcode: null, provenance: 'USER',
    retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true,
  });
  const mkTrip = (overrides: Record<string, unknown> = {}) => createTripDocument({
    city: '杭州', startDate: d0, dayCount: 2, people: 1, hotel: null, hotelCostMinor: 0,
    totalBudgetMinor: null, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: null, maxTransfers: null,
    mustVisit: [], preferences: [], naturalLanguage: '', timeZone: tz, ...overrides,
  } as Parameters<typeof createTripDocument>[0], now);

  it('flags cross-day moveVisit and cross-midnight departures with OUTSIDE_DAY_WINDOW using absolute instants', () => {
    const doc = mkTrip();
    const day0 = doc.core.days[0]!;
    const day1 = doc.core.days[1]!;
    const added = applyChanges(doc, [{ kind: 'addVisit', dayId: day0.id, place: mkPlace('win-p', '时间窗展馆'), title: '时间窗展馆',
      timing: { arrival: t(d0, '10:00'), depart: t(d0, '11:00') }, minimumStayMinutes: null, costMinor: 0 }], now);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const visitId = added.document.core.visits[0]!.id;
    const codesFor = (d: typeof doc) => validatePlan(d, now).findings.filter(f => f.entityId === visitId).map(f => f.code);
    expect(codesFor(added.document)).not.toContain('OUTSIDE_DAY_WINDOW');

    const moved = applyChanges(added.document, [{ kind: 'moveVisit', visitId, targetDayId: day1.id, atIndex: 0 }], now);
    expect(moved.ok).toBe(true);
    if (moved.ok) expect(codesFor(moved.document)).toContain('OUTSIDE_DAY_WINDOW');

    const crossMidnight = applyChanges(added.document, [{ kind: 'updateVisit', visitId,
      timing: { arrival: t(d0, '18:00'), depart: t(d1, '01:00') } }], now);
    expect(crossMidnight.ok).toBe(true);
    if (crossMidnight.ok) expect(codesFor(crossMidnight.document)).toContain('OUTSIDE_DAY_WINDOW');

    // Same HH:MM window on the correct date still passes day window check.
    const nextDayMorning = applyChanges(added.document, [{ kind: 'moveVisit', visitId, targetDayId: day1.id, atIndex: 0 },
      { kind: 'updateVisit', visitId, timing: { arrival: t(d1, '10:00'), depart: t(d1, '11:00') } }], now);
    expect(nextDayMorning.ok).toBe(true);
    if (nextDayMorning.ok) expect(codesFor(nextDayMorning.document)).not.toContain('OUTSIDE_DAY_WINDOW');
  });

  it('handles cross-midnight and cross-date OUTSIDE_OPENING_WINDOW without HH:MM-only false positives or misses', () => {
    const doc = mkTrip({ dayCount: 1, dailyStart: '00:00', dailyEnd: '23:59' });
    const day0 = doc.core.days[0]!;
    const added = applyChanges(doc, [{ kind: 'addVisit', dayId: day0.id, place: mkPlace('open-p', '夜场展馆'), title: '夜场展馆',
      timing: { arrival: t(d0, '21:00'), depart: t(d0, '22:00') }, minimumStayMinutes: null, costMinor: 0,
      openingWindow: { start: '20:00', end: '02:00' } }], now);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const visitId = added.document.core.visits[0]!.id;
    const withWindow = (arrival: string, depart: string, window: { start: string; end: string }) => {
      const res = applyChanges(added.document, [{ kind: 'updateVisit', visitId, timing: { arrival, depart }, openingWindow: window }], now);
      if (!res.ok) throw new Error(`expected timing update ok: ${res.code}`);
      return validatePlan(res.document, now).findings.some(f => f.entityId === visitId && f.code === 'OUTSIDE_OPENING_WINDOW');
    };
    const night = { start: '20:00', end: '02:00' };
    expect(withWindow(t(d0, '21:00'), t(d0, '23:00'), night)).toBe(false); // same evening inside window
    expect(withWindow(t(d0, '01:00'), t(d0, '01:30'), night)).toBe(false); // post-midnight tail of previous day's 20:00-02:00 window
    expect(withWindow(t(d0, '03:00'), t(d0, '04:00'), night)).toBe(true); // after closing time
    expect(withWindow(t(d0, '12:00'), t(d0, '13:00'), night)).toBe(true); // midday outside night window

    // Regular daily window: cross-day spill (arrival clock and depart clock both inside 09:00-18:00) must be caught.
    expect(withWindow(t(d0, '10:00'), t(d1, '11:00'), { start: '09:00', end: '18:00' })).toBe(true);
  });

  it('emits BUDGET_EXCEEDED exactly once when hotel and ticket costs plus fares exceed budget', () => {
    const doc = mkTrip({ dayCount: 1, people: 2, hotelCostMinor: 60_000, totalBudgetMinor: 100_000 });
    const day0 = doc.core.days[0]!;
    const p = mkPlace('budget-p', '收费展馆');
    const meta = { provenance: 'AMAP' as const, estimated: false, retrievedAt: '2027-04-20T00:00:00.000Z', expiresAt: '2027-05-20T00:00:00.000Z', applicableDate: d0 };
    const mkLeg = (from: string, to: string) => ({ ...meta, fromPlaceId: from, toPlaceId: to, mode: 'transit' as const, departureTime: '09:00',
      distanceMeters: 1000, durationMinutes: 10, walkingMeters: 0, transfers: 0, fareMinor: 500 });
    const built = applyChanges(doc, [
      { kind: 'setAnchor', dayId: day0.id, anchor: mkPlace('ba', '起点'), endAnchor: mkPlace('bz', '终点') },
      { kind: 'addVisit', dayId: day0.id, place: p, title: p.name, timing: { arrival: t(d0, '10:00'), depart: t(d0, '11:00') },
        minimumStayMinutes: 30, costMinor: 30_000, internalWalkMeters: 0, openingWindow: { start: '09:00', end: '18:00' } },
      { kind: 'replaceDayRoutes', dayId: day0.id, legs: [mkLeg('ba', p.id), mkLeg(p.id, 'bz')] },
    ], now);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const validation = validatePlan(built.document, now);
    expect(validation.findings.filter(f => f.code === 'BUDGET_EXCEEDED')).toHaveLength(1);
    expect(validation.status).toBe('CONFLICT');
  });

  it('still reports BUDGET_EXCEEDED as CONFLICT when the known cost lower bound exceeds budget with unknown walk, drive legs or missing routes', () => {
    const mkLeg = (from: string, to: string, overrides: Record<string, unknown> = {}) => ({
      provenance: 'AMAP' as const, estimated: false, retrievedAt: '2027-04-20T00:00:00.000Z', expiresAt: '2027-05-20T00:00:00.000Z',
      applicableDate: d0, fromPlaceId: from, toPlaceId: to, mode: 'transit' as const, departureTime: '09:00',
      distanceMeters: 1000, durationMinutes: 10, walkingMeters: 0, transfers: 0, fareMinor: 500, ...overrides,
    });
    const run = (opts: { internalWalk: number | null; routes: 'transit' | 'drive' | 'missing'; budget?: number }) => {
      const doc = mkTrip({ dayCount: 1, people: 2, hotelCostMinor: 60_000, totalBudgetMinor: opts.budget ?? 100_000 });
      const day0 = doc.core.days[0]!;
      const p = mkPlace('budget-lb-p', '收费展馆');
      const changes: Parameters<typeof applyChanges>[1] = [
        { kind: 'setAnchor', dayId: day0.id, anchor: mkPlace('lb-a', '起点'), endAnchor: mkPlace('lb-z', '终点') },
        { kind: 'addVisit', dayId: day0.id, place: p, title: p.name, timing: { arrival: t(d0, '10:00'), depart: t(d0, '11:00') },
          minimumStayMinutes: 30, costMinor: 30_000, internalWalkMeters: opts.internalWalk, openingWindow: { start: '09:00', end: '18:00' } },
      ];
      if (opts.routes === 'transit') changes.push({ kind: 'replaceDayRoutes', dayId: day0.id, legs: [mkLeg('lb-a', p.id), mkLeg(p.id, 'lb-z')] });
      if (opts.routes === 'drive') changes.push({ kind: 'replaceDayRoutes', dayId: day0.id, legs: [
        mkLeg('lb-a', p.id, { mode: 'drive', departureTime: undefined, walkingMeters: null, transfers: null }),
        mkLeg(p.id, 'lb-z', { mode: 'drive', departureTime: undefined, walkingMeters: null, transfers: null }),
      ] });
      const built = applyChanges(doc, changes, now);
      if (!built.ok) throw new Error(`applyChanges failed: ${built.code} ${JSON.stringify(built.findings)}`);
      return validatePlan(built.document, now);
    };

    // Known lower bound: hotel 60,000 + ticket 30,000*2 = 120,000 > budget 100,000 in every unknown-cost scenario.
    for (const scenario of [
      { internalWalk: null, routes: 'transit' as const },
      { internalWalk: 0, routes: 'drive' as const },
      { internalWalk: null, routes: 'missing' as const },
    ]) {
      const validation = run(scenario);
      expect(validation.findings.filter(f => f.code === 'BUDGET_EXCEEDED'), JSON.stringify(scenario)).toHaveLength(1);
      expect(validation.status, JSON.stringify(scenario)).toBe('CONFLICT');
    }

    // Budget far above the known lower bound stays DRAFT (UNKNOWN only), never a false BUDGET_EXCEEDED.
    for (const scenario of [{ internalWalk: null, routes: 'transit' as const }, { internalWalk: null, routes: 'missing' as const }]) {
      const validation = run({ ...scenario, budget: 10_000_000 });
      expect(validation.findings.filter(f => f.code === 'BUDGET_EXCEEDED')).toHaveLength(0);
      expect(validation.findings.some(f => f.code === 'BUDGET_UNKNOWN')).toBe(true);
      expect(validation.status).toBe('DRAFT');
    }
  });

  it('revives tombstoned places in addVisit and replaceVisit after Undo and fixes same-day moveVisit index without atIndex', () => {
    const base = mkTrip({ dayCount: 1 });
    const dayId = base.core.days[0]!.id;
    const placeA = mkPlace('tomb-place-a', '撤销后地点A');
    const placeB = mkPlace('tomb-place-b', '撤销后地点B');
    const added = applyChanges(base, [
      { kind: 'addVisit', dayId, place: placeA, title: placeA.name, timing: null, minimumStayMinutes: null, costMinor: null },
      { kind: 'addVisit', dayId, place: placeB, title: placeB.name, timing: null, minimumStayMinutes: null, costMinor: null },
    ], now);
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const undone = restoreDocument(added.document, base, now);
    expect(undone.core.places).toHaveLength(0);
    expect(undone.core.tombstones.some(t => t.kind === 'place' && t.id === placeA.id)).toBe(true);
    expect(undone.core.tombstones.some(t => t.kind === 'place' && t.id === placeB.id)).toBe(true);

    const reAdd = applyChanges(undone, [{ kind: 'addVisit', dayId, place: placeA, title: placeA.name, timing: null, minimumStayMinutes: null, costMinor: null }], now);
    expect(reAdd.ok, 'addVisit must respect place tombstone version after Undo').toBe(true);
    if (!reAdd.ok) return;
    expect(reAdd.document.core.places.some(p => p.id === placeA.id)).toBe(true);
    expect(reAdd.document.core.tombstones.some(t => t.kind === 'place' && t.id === placeA.id)).toBe(false);

    // replaceVisit targeting a still-tombstoned place B while a live visit exists.
    const visitId = reAdd.document.core.visits[0]!.id;
    const replaced = applyChanges(reAdd.document, [{ kind: 'replaceVisit', visitId, place: placeB, title: placeB.name,
      timing: null, minimumStayMinutes: null, costMinor: null }], now);
    expect(replaced.ok, 'replaceVisit must respect place tombstone version after Undo').toBe(true);
    if (replaced.ok) {
      expect(replaced.document.core.places.some(p => p.id === placeB.id)).toBe(true);
      expect(replaced.document.core.tombstones.some(t => t.kind === 'place' && t.id === placeB.id)).toBe(false);
    }

    // Same-day moveVisit without atIndex appends to end of post-removal list (never exceeds targetAfterRemoval.length).
    const sample = createSampleTrip('杭州', 1, now);
    const sDay = sample.core.days[0]!;
    expect(sDay.visitIds.length).toBeGreaterThanOrEqual(2);
    const first = sDay.visitIds[0]!;
    const moved = applyChanges(sample, [{ kind: 'moveVisit', visitId: first, targetDayId: sDay.id }], now);
    expect(moved.ok, 'same-day moveVisit without atIndex must succeed').toBe(true);
    if (moved.ok) {
      const ids = moved.document.core.days[0]!.visitIds;
      expect(ids).toHaveLength(sDay.visitIds.length);
      expect(ids.at(-1)).toBe(first);
      expect(ids[0]).toBe(sDay.visitIds[1]);
    }
    const clamped = applyChanges(sample, [{ kind: 'moveVisit', visitId: first, targetDayId: sDay.id, atIndex: 999 }], now);
    expect(clamped.ok).toBe(true);
  });

  it('reviewWithExceptions handles parkVisit like other removal-class changes and never unlocks a locked visit for parking', () => {
    const nowIso = new Date().toISOString();
    const base = createSampleTrip('杭州', 1, nowIso);
    const visitId = base.core.visits[0]!.id;
    const locked = setStopProtection(base, { kind: 'SET_STOP_PROTECTION', visitId, locked: true, reason: 'manual' }, nowIso);
    expect(locked.ok).toBe(true);
    if (!locked.ok) return;
    const lockedDoc = locked.document;
    const proposal: PlanProposal = {
      id: 'park-locked-proposal', baseRevision: lockedDoc.revision, createdAt: nowIso, expiresAt: new Date(Date.parse(nowIso) + 900_000).toISOString(),
      summary: '暂移已保护站点', changes: [{ kind: 'parkVisit', visitId }], sources: [], validation: { status: 'DRAFT', findings: [] },
    };
    for (const approved of [[visitId], []] as const) {
      const res = reviewWithExceptions(lockedDoc, proposal, approved);
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.code).toBe('PROPOSAL_REJECTED');
        expect(res.document).toEqual(lockedDoc);
      }
    }
    expect(lockedDoc.core.unscheduledPlaces).toHaveLength(0);
    // Unlocked parkVisit still works normally through domain commands.
    expect(applyChanges(base, [{ kind: 'parkVisit', visitId }], nowIso).ok).toBe(true);
  });
});
