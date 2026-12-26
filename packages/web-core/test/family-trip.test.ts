import { describe, expect, it } from 'vitest';
import { applyChanges, applyProposal, createTripDocument, exportBackup, importBackup, validatePlan,
  type PlaceCandidate, type PlanChange, type PlanProposal, type RouteFact, type TripDocument } from '../src/index.ts';

// Simulated, complete provider responses keep unrelated UNKNOWN findings out of the timing tests.
const day = '2026-11-21', now = '2026-11-17T04:00:00Z';
const evidence = { provenance: 'AMAP' as const, estimated: false, applicableDate: day,
  retrievedAt: '2026-11-17T03:00:00Z', expiresAt: '2026-11-27T03:00:00Z' };
const at = (clock: string) => day + 'T' + clock + ':00+08:00';
const place = (id: string): PlaceCandidate => ({ ...evidence, id, name: id, address: null, coordinate: null, adcode: null });
const leg = (from: string, to: string, departureTime: string, minutes: number): RouteFact => ({
  ...evidence, fromPlaceId: from, toPlaceId: to, mode: 'transit', departureTime,
  durationMinutes: minutes, walkingMeters: 40, transfers: 0, fareMinor: 100, distanceMeters: 500,
});

function schedule(doc: TripDocument, changes: PlanChange[]): TripDocument {
  const result = applyChanges(doc, changes, now, doc.revision);
  if (!result.ok) throw new Error(JSON.stringify(result.findings));
  return result.document;
}

function singleDay(): TripDocument {
  const doc = createTripDocument({ city: '苏州', startDate: day, dayCount: 1, people: 3, hotel: null, hotelCostMinor: 0,
    totalBudgetMinor: 100000, dailyStart: '08:00', dailyEnd: '18:00', maxWalkMeters: 4000, maxTransfers: 3,
    mustVisit: [], preferences: [], naturalLanguage: '' }, now);
  const dayId = doc.core.days[0]!.id;
  return schedule(doc, [
    { kind: 'setAnchor', dayId, anchor: place('home'), endAnchor: place('station') },
    { kind: 'addVisit', dayId, place: place('museum'), title: '展馆', minimumStayMinutes: 30, costMinor: 0,
      internalWalkMeters: 100, openingWindow: { start: '08:00', end: '20:00' },
      timing: { arrival: at('16:55'), depart: at('17:55') } },
    { kind: 'replaceDayRoutes', dayId, legs: [leg('home','museum','08:00',20), leg('museum','station','17:55',5)] },
  ]);
}

function proposal(doc: TripDocument, changes: PlanChange[]): PlanProposal {
  return { id: 'family-preview', baseRevision: doc.revision, createdAt: now, expiresAt: '2026-11-17T04:15:00Z',
    summary: '一个待确认的局部变更', changes, sources: [], validation: { status: 'DRAFT', findings: [] } };
}

describe('confirmed family-trip state', () => {
  it('imports the saved day order and remaps fixed and completed records with their buffers', () => {
    let doc = singleDay();
    const fixed = doc.core.visits[0]!;
    const dayId = fixed.dayId;
    doc = schedule(doc, [{ kind: 'updateVisit', visitId: fixed.id, protection: 'fixed', bufferBeforeMinutes: 20 },
      { kind: 'addVisit', dayId, atIndex: 0, place: place('garden'), title: '早先的园林', minimumStayMinutes: null,
        costMinor: null, timing: { arrival: at('10:00'), depart: at('11:00') } }]);
    const firstId = doc.core.days[0]!.visitIds[0]!;
    doc = schedule(doc, [{ kind: 'updateVisit', visitId: firstId, protection: 'completed' }]);
    const imported = importBackup(exportBackup(doc), now);
    const [importedFirst, importedFixed] = imported.core.days[0]!.visitIds;
    const importedTitles = imported.core.days[0]!.visitIds.map(id => imported.core.visits.find(v => v.id === id)?.title);
    expect(importedTitles).toEqual(['早先的园林', '展馆']);
    expect(importedFirst).not.toBe(firstId);
    expect(importedFixed).not.toBe(fixed.id);
    expect(imported.visitDetails[importedFirst!]!.protection).toEqual({ locked: true, reason: 'completed' });
    expect(imported.visitDetails[importedFixed!]).toMatchObject({ protection: { locked: true, reason: 'manual' }, bufferBeforeMinutes: 20 });
  });

  it('rejects an end-anchor connection that finishes after the daily deadline', () => {
    const doc = singleDay();
    expect(validatePlan(doc, now).status).toBe('FEASIBLE');
    doc.dayDetails[doc.core.days[0]!.id]!.legs[1]!.durationMinutes = 30;
    expect(validatePlan(doc, now).status).toBe('CONFLICT');
  });

  it.each(['09:00', undefined])('keeps an old end-leg departure (%s) unverified for the actual afternoon slot', (legacyTime) => {
    const doc = singleDay();
    const last = doc.dayDetails[doc.core.days[0]!.id]!.legs[1]!;
    if (legacyTime === undefined) delete last.departureTime;
    else last.departureTime = legacyTime;
    expect(validatePlan(doc, now).status).toBe('DRAFT');
  });

  it('rejects a proposal that directly moves a fixed visit or rewrites its shared place via a new visit', () => {
    const original = singleDay();
    const visit = original.core.visits[0]!;
    const doc = schedule(original, [{ kind: 'updateVisit', visitId: visit.id, protection: 'fixed', bufferBeforeMinutes: 20 }]);
    const changes: PlanChange[] = [
      { kind: 'updateVisit', visitId: visit.id, timing: { arrival: at('15:55'), depart: at('16:55') } },
      { kind: 'addVisit', dayId: visit.dayId, place: { ...place('museum'), name: '另一座展馆' },
        title: '替换地点资料', timing: null, minimumStayMinutes: null, costMinor: null },
    ];
    for (const change of changes) {
      const result = applyProposal(doc, proposal(doc, [change]), now);
      expect(result).toMatchObject({ ok: false, code: 'PROPOSAL_REJECTED' });
      expect(result.document).toEqual(doc);
    }
  });

  it('does not apply an otherwise valid preview after the user edited the current trip', () => {
    const before = singleDay();
    const preview = proposal(before, [{ kind: 'updateVisit', visitId: before.core.visits[0]!.id, title: '展馆新安排' }]);
    expect(applyProposal(before, preview, now).ok).toBe(true);
    const current = schedule(before, [{ kind: 'setConstraints', request: { totalBudgetMinor: 95000 } }]);
    expect(applyProposal(current, preview, now)).toMatchObject({ ok: false, code: 'STALE_REVISION', document: current });
  });
});
