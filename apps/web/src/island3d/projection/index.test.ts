import { describe, expect, it } from 'vitest';
import { applyChanges, createSampleTrip, createTripDocument, type PlaceCandidate, type PlanChange, type PlanProposal, type TripDocument } from '@morrow/web-core';
import { projectDay } from './index';

const future = '2099-12-31T23:59:59.000Z';

function makeProposal(doc: TripDocument, changes: PlanChange[], patch: Partial<PlanProposal> = {}): PlanProposal {
  return {
    id: 'proposal-fixture', baseRevision: doc.revision, createdAt: '2026-12-01T00:00:00.000Z', expiresAt: future,
    summary: 'projection fixture', changes, sources: [], validation: { status: 'DRAFT', findings: [] }, ...patch,
  };
}

function place(id: string, name: string, date: string): PlaceCandidate {
  return { id, name, coordinate: null, address: null, adcode: null, provenance: 'SYNTHETIC',
    retrievedAt: '2026-12-01T00:00:00.000Z', expiresAt: future, applicableDate: date, estimated: true };
}

function blankTwoDayTrip(): TripDocument {
  const request = { ...createSampleTrip().request, dayCount: 2, totalBudgetMinor: null, hotel: null, hotelCostMinor: null };
  return createTripDocument(request, '2026-12-01T00:00:00.000Z');
}

function addVisit(doc: TripDocument, dayIndex: number, id: string, name: string): PlanChange {
  const day = doc.core.days[dayIndex];
  return { kind: 'addVisit', dayId: day.id, place: place(id, name, day.date), title: name,
    timing: null, minimumStayMinutes: null, costMinor: null };
}

describe('island 3D day projection', () => {
  it('preserves visitIds order and classifies the Hangzhou example sites', () => {
    const doc = createSampleTrip();
    const day = doc.core.days[0];
    const result = projectDay(doc, 0, null);
    expect(result.preview).toBeNull();
    expect(result.current.map(site => site.id)).toEqual(day.visitIds);
    expect(result.current.map(site => site.order)).toEqual(day.visitIds.map((_, index) => index));
    expect(result.current.map(site => site.kind)).toEqual(['home', 'garden']);
    expect(projectDay(doc, 1, null).current[1].kind).toBe('museum');
    expect(result.current[0].hour).toBe(10);
    expect(result.current[0].locked).toBe(false);
  });

  it('converts arrival instants to Shanghai local hours including minute fractions', () => {
    const doc = createSampleTrip();
    const first = doc.core.visits.find(visit => visit.id === doc.core.days[0].visitIds[0])!;
    first.timing = { arrival: '2027-05-01T01:30:00.000Z', depart: '2027-05-01T03:00:00.000Z' };
    expect(projectDay(doc, 0, null).current[0].hour).toBe(9.5);
    doc.core.trip.timeZone = 'Asia/Tokyo';
    expect(projectDay(doc, 0, null).current[0].hour).toBe(10.5);
  });

  it('projects a replacement in both lists and leaves private booking fields out', () => {
    const doc = createSampleTrip();
    const day = doc.core.days[0];
    const visit = doc.core.visits.find(item => item.id === day.visitIds[0])!;
    doc.visitDetails[visit.id].booking = { category: 'activity', confirmedAt: null, trainCode: null, remark: 'private fixture' };
    const proposal = makeProposal(doc, [{ kind: 'replaceVisit', visitId: visit.id, place: place('museum-1', '杭州博物馆', day.date),
      title: '杭州博物馆', timing: visit.timing, minimumStayMinutes: visit.minimumStayMinutes,
      costMinor: doc.visitDetails[visit.id].costMinor ?? null }]);

    const result = projectDay(doc, 0, proposal);
    const oldSite = result.current.find(site => site.id === visit.id)!;
    const replacement = result.preview!.find(site => site.id === visit.id)!;
    expect(oldSite).toMatchObject({ title: visit.title, diff: 'replaced' });
    expect(replacement).toMatchObject({ title: '杭州博物馆', kind: 'museum', diff: 'replaced' });
    expect(oldSite).not.toHaveProperty('booking');
    expect(replacement).not.toHaveProperty('booking');
  });

  it('marks updated sites in current and preview', () => {
    const doc = createSampleTrip();
    const visitId = doc.core.days[0].visitIds[0];
    const result = projectDay(doc, 0, makeProposal(doc, [{ kind: 'updateVisit', visitId, title: '杭州博物馆' }]));
    expect(result.current[0]).toMatchObject({ diff: 'changed' });
    expect(result.preview![0]).toMatchObject({ title: '杭州博物馆', kind: 'museum', diff: 'changed' });
  });

  it('marks added candidates only in preview and assigns deterministic display IDs', () => {
    const doc = createSampleTrip();
    const proposal = makeProposal(doc, [addVisit(doc, 0, 'tea-1', '湖滨茶馆')]);
    const first = projectDay(doc, 0, proposal);
    const second = projectDay(doc, 0, proposal);
    const added = first.preview!.find(site => site.diff === 'added')!;
    expect(added).toMatchObject({ title: '湖滨茶馆', kind: 'tea', diff: 'added' });
    expect(first.current.some(site => site.id === added.id)).toBe(false);
    expect(first.preview).toEqual(second.preview);
    expect(added.id).toMatch(/^preview:proposal-fixture:/);
  });

  it('marks removed sites in current only', () => {
    const doc = createSampleTrip();
    const visitId = doc.core.days[0].visitIds[0];
    const result = projectDay(doc, 0, makeProposal(doc, [{ kind: 'removeVisit', visitId }]));
    expect(result.current.find(site => site.id === visitId)?.diff).toBe('removed');
    expect(result.preview!.some(site => site.id === visitId)).toBe(false);
  });

  it('marks cross-day moves at the source and destination', () => {
    const blank = blankTwoDayTrip();
    const seeded = applyChanges(blank, [addVisit(blank, 0, 'move-me', '西湖公园'), addVisit(blank, 1, 'stay', '杭州博物馆')], '2026-12-02T00:00:00.000Z');
    expect(seeded.ok).toBe(true);
    if (!seeded.ok) return;
    const doc = seeded.document;
    const visitId = doc.core.days[0].visitIds[0];
    const proposal = makeProposal(doc, [{ kind: 'moveVisit', visitId, targetDayId: doc.core.days[1].id, atIndex: 0 }]);
    const source = projectDay(doc, 0, proposal);
    const destination = projectDay(doc, 1, proposal);
    expect(source.current[0]).toMatchObject({ id: visitId, diff: 'moved' });
    expect(source.preview!.some(site => site.id === visitId)).toBe(false);
    expect(destination.current.some(site => site.id === visitId)).toBe(false);
    expect(destination.preview![0]).toMatchObject({ id: visitId, diff: 'moved' });
  });

  it('returns no preview for stale, expired, conflicting, or protected-item proposals', () => {
    const doc = createSampleTrip();
    const visitId = doc.core.days[0].visitIds[0];
    const change: PlanChange = { kind: 'updateVisit', visitId, title: '杭州博物馆' };
    const stale = makeProposal(doc, [change], { baseRevision: doc.revision - 1 });
    const expired = makeProposal(doc, [change], { expiresAt: '2000-01-01T00:00:00.000Z' });
    const conflict = makeProposal(doc, [change], { validation: { status: 'CONFLICT', findings: [] } });
    expect(projectDay(doc, 0, stale).preview).toBeNull();
    expect(projectDay(doc, 0, expired).preview).toBeNull();
    expect(projectDay(doc, 0, conflict).preview).toBeNull();

    const protectedDoc = structuredClone(doc);
    protectedDoc.visitDetails[visitId].protection = { locked: true, reason: 'manual' };
    const blocked = projectDay(protectedDoc, 0, makeProposal(protectedDoc, [change]));
    expect(blocked.preview).toBeNull();
    expect(blocked.current[0]).toMatchObject({ locked: true });
    expect(blocked.current[0]).not.toHaveProperty('diff');
  });

  it('returns an empty current list for an invalid day index', () => {
    expect(projectDay(createSampleTrip(), -1, null)).toEqual({ current: [], preview: null });
    expect(projectDay(createSampleTrip(), 99, null)).toEqual({ current: [], preview: null });
  });
});
