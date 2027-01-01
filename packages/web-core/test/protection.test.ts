import { describe, expect, it } from 'vitest';
import { applyChanges, applyProposal, createTripDocument, exportBackup, importBackup, isLocked, protectedAnchorFindings,
  readProtection, setStopProtection, TripDocumentSchema, validatePlan,
  type PlanChange, type PlanProposal, type TripDocument } from '../src/index.ts';

const day = '2026-11-21', now = '2026-11-17T04:00:00Z';
const evidence = { provenance: 'AMAP' as const, estimated: false, applicableDate: day,
  retrievedAt: '2026-11-17T03:00:00Z', expiresAt: '2026-11-27T03:00:00Z' };
const at = (clock: string) => `${day}T${clock}:00+08:00`;
const place = (id: string, name = id) => ({ ...evidence, id, name, address: null, coordinate: null, adcode: null });
const leg = (from: string, to: string, departureTime: string, minutes: number) => ({
  ...evidence, fromPlaceId: from, toPlaceId: to, mode: 'transit' as const, departureTime,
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
    { kind: 'addVisit', dayId, place: place('museum', '展馆'), title: '展馆', minimumStayMinutes: 30, costMinor: 0,
      internalWalkMeters: 100, openingWindow: { start: '08:00', end: '20:00' },
      timing: { arrival: at('16:55'), depart: at('17:55') } },
    { kind: 'replaceDayRoutes', dayId, legs: [leg('home', 'museum', '08:00', 20), leg('museum', 'station', '17:55', 5)] },
  ]);
}

function proposal(doc: TripDocument, changes: PlanChange[]): PlanProposal {
  return { id: 'preview', baseRevision: doc.revision, createdAt: now, expiresAt: '2026-11-17T04:15:00Z',
    summary: '一个待确认的局部变更', changes, sources: [], validation: { status: 'DRAFT', findings: [] } };
}

function lock(doc: TripDocument, reason: 'booking' | 'transit' | 'appointment' | 'completed' | 'manual' = 'booking'): TripDocument {
  const result = setStopProtection(doc, { kind: 'SET_STOP_PROTECTION', visitId: doc.core.visits[0]!.id, locked: true, reason }, now);
  if (!result.ok) throw new Error(JSON.stringify(result.findings));
  return result.document;
}

describe('SET_STOP_PROTECTION command', () => {
  it('locks with a reason, advances the revision and leaves the input untouched', () => {
    const doc = singleDay(); const visit = doc.core.visits[0]!;
    const locked = setStopProtection(doc, { kind: 'SET_STOP_PROTECTION', visitId: visit.id, locked: true, reason: 'booking' }, now);
    expect(locked.ok).toBe(true);
    if (!locked.ok) return;
    expect(locked.document.visitDetails[visit.id]!.protection).toEqual({ locked: true, reason: 'booking' });
    expect(locked.document.revision).toBe(doc.revision + 1);
    expect(locked.document.updatedAt).toBe(new Date(now).toISOString());
    expect(doc.visitDetails[visit.id]!.protection).toBeUndefined();
    const unlocked = setStopProtection(locked.document, { kind: 'SET_STOP_PROTECTION', visitId: visit.id, locked: false }, now);
    expect(unlocked.ok).toBe(true);
    if (!unlocked.ok) return;
    expect(unlocked.document.visitDetails[visit.id]!.protection).toBeUndefined();
    expect(unlocked.document.revision).toBe(doc.revision + 2);
  });

  it('defaults a lock without a reason to manual and keeps every stated reason', () => {
    const doc = singleDay(); const visit = doc.core.visits[0]!;
    const manual = setStopProtection(doc, { kind: 'SET_STOP_PROTECTION', visitId: visit.id, locked: true }, now);
    expect(manual.ok && manual.document.visitDetails[visit.id]!.protection).toEqual({ locked: true, reason: 'manual' });
    for (const reason of ['booking', 'transit', 'appointment', 'completed', 'manual'] as const) {
      const result = setStopProtection(doc, { kind: 'SET_STOP_PROTECTION', visitId: visit.id, locked: true, reason }, now);
      expect(result.ok && result.document.visitDetails[visit.id]!.protection).toEqual({ locked: true, reason });
    }
  });

  it('refuses unknown stops, unknown reasons and stale revisions', () => {
    const doc = singleDay(); const visit = doc.core.visits[0]!;
    expect(setStopProtection(doc, { kind: 'SET_STOP_PROTECTION', visitId: 'missing', locked: true }, now))
      .toMatchObject({ ok: false, code: 'MALFORMED', document: doc });
    expect(setStopProtection(doc, { kind: 'SET_STOP_PROTECTION', visitId: visit.id, locked: true, reason: 'weather' as never }, now))
      .toMatchObject({ ok: false, code: 'MALFORMED' });
    expect(setStopProtection(doc, { kind: 'SET_STOP_PROTECTION', visitId: visit.id, locked: true }, now, doc.revision + 1))
      .toMatchObject({ ok: false, code: 'STALE_REVISION' });
  });
});

describe('locked activities are hard anchors for the rule layer', () => {
  it('rejects every proposal that rewrites, moves, replaces or deletes a locked activity', () => {
    const doc = lock(singleDay()); const visit = doc.core.visits[0]!;
    const changes: PlanChange[] = [
      { kind: 'updateVisit', visitId: visit.id, timing: { arrival: at('15:55'), depart: at('16:55') } },
      { kind: 'updateVisit', visitId: visit.id, title: '改个名字' },
      { kind: 'updateVisit', visitId: visit.id, minimumStayMinutes: 10 },
      { kind: 'removeVisit', visitId: visit.id },
      { kind: 'moveVisit', visitId: visit.id, targetDayId: visit.dayId, atIndex: 0 },
      { kind: 'replaceVisit', visitId: visit.id, place: place('other', '另一处'), title: '另一处', timing: null, minimumStayMinutes: null, costMinor: null },
      { kind: 'addVisit', dayId: visit.dayId, place: place('museum', '改名的展馆'), title: '改名的展馆', timing: null, minimumStayMinutes: null, costMinor: null },
    ];
    for (const change of changes) {
      const findings = protectedAnchorFindings(doc, [change]);
      expect(findings, change.kind).toHaveLength(1);
      expect(findings[0]).toMatchObject({ code: 'PROTECTED_ANCHOR_TOUCHED', severity: 'FAIL', entityId: visit.id });
      const result = applyProposal(doc, proposal(doc, [change]), now);
      expect(result.ok, change.kind).toBe(false);
      if (result.ok) continue;
      expect(result.code).toBe('PROPOSAL_REJECTED');
      expect(result.findings.some((f) => f.code === 'PROTECTED_ANCHOR_TOUCHED' && f.severity === 'FAIL')).toBe(true);
      expect(result.document).toEqual(doc);
    }
  });

  it('still rejects a manual batch that edits a locked activity without restating the protection', () => {
    const doc = lock(singleDay()); const visit = doc.core.visits[0]!;
    const result = applyChanges(doc, [{ kind: 'updateVisit', visitId: visit.id, title: '手动改名' }], now, doc.revision);
    expect(result).toMatchObject({ ok: false, code: 'PROPOSAL_REJECTED', findings: [{ code: 'PROTECTED_ANCHOR_TOUCHED' }] });
  });

  it('allows an explicit user re-anchor and leaves unlocked activities editable', () => {
    const doc = lock(singleDay()); const visit = doc.core.visits[0]!;
    const reanchored = applyChanges(doc, [{ kind: 'updateVisit', visitId: visit.id,
      protection: { locked: true, reason: 'booking' }, timing: { arrival: at('15:55'), depart: at('16:55') } }], now, doc.revision);
    expect(reanchored.ok).toBe(true);
    if (reanchored.ok) expect(reanchored.document.visitDetails[visit.id]!.protection).toEqual({ locked: true, reason: 'booking' });

    const free = singleDay(); const freeVisit = free.core.visits[0]!;
    expect(protectedAnchorFindings(free, [{ kind: 'removeVisit', visitId: freeVisit.id }])).toEqual([]);
    expect(applyProposal(free, proposal(free, [{ kind: 'updateVisit', visitId: freeVisit.id, title: '新标题' }]), now).ok).toBe(true);
  });

  it('does not treat an unlocked record as an anchor', () => {
    const doc = singleDay(); const visit = doc.core.visits[0]!;
    doc.visitDetails[visit.id]!.protection = { locked: false, reason: 'manual' };
    expect(isLocked(doc.visitDetails[visit.id]!.protection)).toBe(false);
    expect(protectedAnchorFindings(doc, [{ kind: 'removeVisit', visitId: visit.id }])).toEqual([]);
  });

  it('retires a preview that was bound to the revision before the lock', () => {
    const doc = singleDay(); const visit = doc.core.visits[0]!;
    const preview = proposal(doc, [{ kind: 'updateVisit', visitId: visit.id, title: '锁之前的预览' }]);
    expect(applyProposal(doc, preview, now).ok).toBe(true);
    const locked = lock(doc);
    expect(applyProposal(locked, preview, now)).toMatchObject({ ok: false, code: 'STALE_REVISION', document: locked });
  });
});

describe('private booking records', () => {
  it('distinguishes an omitted booking from an explicit clear and keeps prices and locks intact', () => {
    const doc = singleDay();
    const visitId = doc.core.visits[0]!.id;
    const booking = { category: 'transit' as const, confirmedAt: '2026-11-21T10:00', trainCode: 'TRAIN_PRIVATE', remark: 'BOOKING_PRIVATE' };
    const protection = { locked: true, reason: 'transit' as const };
    const booked = schedule(doc, [{ kind: 'updateVisit', visitId, booking, costMinor: 888, protection }]);
    const updated = schedule(booked, [{ kind: 'updateVisit', visitId, costMinor: 999, protection }]);
    expect(updated.visitDetails[visitId]!.booking).toEqual(booking);
    const backup = exportBackup(updated);
    expect(backup).not.toMatch(/TRAIN_PRIVATE|BOOKING_PRIVATE|confirmedAt/);
    expect(JSON.parse(backup).document.visitDetails[visitId]).toMatchObject({ costMinor: 999, protection });
    const clear = { kind: 'updateVisit' as const, visitId, booking: null };
    expect(applyProposal(updated, proposal(updated, [clear]), now).ok).toBe(false);
    expect(applyChanges(updated, [{ ...clear, title: '不能借机改名' }], now).ok).toBe(false);
    const cleared = schedule(updated, [clear]);
    expect(TripDocumentSchema.parse(cleared).visitDetails[visitId]).not.toHaveProperty('booking');
    expect(cleared.visitDetails[visitId]).toMatchObject({ costMinor: 999, protection });
    expect(updated.visitDetails[visitId]!.booking).toEqual(booking);
  });
});

describe('v1 compatibility', () => {
  it('normalizes the legacy string form on read and keeps unknown shapes unprotected', () => {
    expect(readProtection('fixed')).toEqual({ locked: true, reason: 'manual' });
    expect(readProtection('completed')).toEqual({ locked: true, reason: 'completed' });
    expect(readProtection({ locked: false })).toEqual({ locked: false });
    expect(readProtection('weather')).toBeUndefined();
    expect(readProtection({ locked: 'yes' })).toBeUndefined();
    const legacy = singleDay(); const visit = legacy.core.visits[0]!;
    (legacy.visitDetails[visit.id] as { protection?: unknown }).protection = 'fixed';
    expect(TripDocumentSchema.parse(legacy).visitDetails[visit.id]!.protection).toEqual({ locked: true, reason: 'manual' });
    expect(protectedAnchorFindings(legacy, [{ kind: 'removeVisit', visitId: visit.id }])).toHaveLength(1);
  });

  it('keeps the v1 departure-slot check for fixed rows and skips it for completed ones', () => {
    const base = singleDay(); const visit = base.core.visits[0]!;
    const withoutSlot = (value: 'fixed' | 'completed') => {
      const doc = structuredClone(base);
      (doc.visitDetails[visit.id] as { protection?: unknown }).protection = value;
      delete doc.dayDetails[visit.dayId]!.legs[0]!.departureTime;
      return validatePlan(doc, now).findings.map((f) => f.code);
    };
    expect(withoutSlot('fixed')).toContain('ROUTE_SLOT_UNKNOWN');
    expect(withoutSlot('completed')).not.toContain('ROUTE_SLOT_UNKNOWN');
  });

  it('imports a JSON backup that still stores the legacy string form', () => {
    const doc = singleDay(); const visit = doc.core.visits[0]!;
    const backup = JSON.parse(exportBackup(doc));
    backup.document.visitDetails[visit.id].protection = 'completed';
    const imported = importBackup(JSON.stringify(backup), now);
    const importedVisitId = imported.core.days[0]!.visitIds[0]!;
    expect(imported.visitDetails[importedVisitId]!.protection).toEqual({ locked: true, reason: 'completed' });
    expect(imported.visitDetails[importedVisitId]!.protection).not.toBe('completed');
  });
});
