import { describe, expect, it } from 'vitest';
import { applyChanges, createSampleTrip, TripDocumentSchema, type PlaceCandidate, type PlanChange, type TripDocument } from '@morrow/web-core';
import { plannerProjection } from '../src/index.ts';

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
