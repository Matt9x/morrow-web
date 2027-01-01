import { describe, expect, it } from 'vitest';
import { evaluateCommand, evaluateUndo, migrateSnapshotV1ToV2, projectActorTrip, projectPeerTrip, SnapshotMigrationError, type ManualCommand } from '@morrow/domain';
import {
  applyChanges, applyProposal, createId, createSampleTrip, createTripDocument, currencyDefinition,
  exportBackup, exportMarkdown, importBackup, isLocked, protectedAnchorFindings, publicTripDocument,
  restoreDocument, cloneTripDocument, TripDocumentSchema, type PlaceCandidate, type PlanChange, type PlanProposal, type TripDocument,
} from '../src/index.ts';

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

describe('domain compatibility and preference visibility', () => {
  it('upgrades only v1 snapshots and initializes both preference scopes', () => {
    const { trip, localRevision, days, places, visits, privateNotes, privateRevisions, tombstones } = createSampleTrip('杭州', 1).core;
    const legacy = { schemaVersion: 1, trip, localRevision, days, places, visits, privateNotes, privateRevisions, tombstones };
    const migrated = migrateSnapshotV1ToV2(legacy);
    expect(migrated).toMatchObject({ schemaVersion: 2, tripPreferences: [], actorPreferences: [] });
    expect(migrated.trip).not.toBe(trip);
    expect(() => migrateSnapshotV1ToV2(migrated)).toThrow(SnapshotMigrationError);
  });

  it('shares trip preferences but never projects personal preferences to peers or another actor', () => {
    const core = createSampleTrip('杭州', 1).core;
    const owner = { actorId: core.trip.ownerId, operationLedger: [], currencyDefinitions: [currencyDefinition(core.trip.currency)] };
    const viewer = { ...owner, actorId: 'viewer' };
    core.trip.members.push({ actorId: viewer.actorId, role: 'viewer', active: true });
    const common = { tripId: core.trip.id, expectedMembershipVersion: core.trip.membershipVersion,
      preferenceId: 'pace', dimension: 'pace' as const, expectedEntityVersion: 0 };
    const shared = evaluateCommand(core, { ...common, kind: 'upsertTripPreference', opId: 'shared',
      values: ['relaxed'], expectedPlanningVersion: core.trip.planningVersion }, owner);
    if (shared.status !== 'TRANSITION') throw new Error('shared preference rejected');
    const personal = evaluateCommand(shared.next, { ...common, kind: 'upsertActorPreference', opId: 'private', values: ['intensive'] }, viewer);
    if (personal.status !== 'TRANSITION') throw new Error('private preference rejected');
    expect(personal.next.trip.planningVersion).toBe(shared.next.trip.planningVersion);
    expect(personal.pendingOperation.receipt.privateRevision).toBe(1);
    expect(projectActorTrip(personal.next, viewer).ownActorPreferences).toEqual(personal.next.actorPreferences);
    expect(projectActorTrip(personal.next, owner).ownActorPreferences).toEqual([]);
    const peer = projectPeerTrip(personal.next, viewer);
    expect(peer.tripPreferences[0]?.values).toEqual(['relaxed']);
    expect(Object.keys(peer).sort()).toEqual(['days', 'places', 'sharedChecklistItems', 'trip', 'tripPreferences', 'unscheduledPlaces', 'visits']);
    peer.tripPreferences[0]!.values.length = 0;
    expect(personal.next.tripPreferences[0]?.values).toEqual(['relaxed']);
    expect(() => projectPeerTrip(personal.next, { ...viewer, actorId: 'outsider' })).toThrow('NOT_AUTHORIZED');
  });
});

describe('P2 domain upsert/delete unscheduled place commands via evaluateCommand', () => {
  it('supports upsertUnscheduledPlace and deleteUnscheduledPlace with CAS, versions and evaluateUndo', () => {
    const doc = createTripDocument({ city: '杭州', startDate: '2026-12-25', dayCount: 1, people: 2, hotel: null, hotelCostMinor: null,
      totalBudgetMinor: null, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: null, maxTransfers: null, mustVisit: [], preferences: [], naturalLanguage: '' }, now);
    const ctx = { actorId: doc.core.trip.creatorId, operationLedger: [] as never[], currencyDefinitions: [currencyDefinition('CNY')] };
    let core = doc.core;
    const placeCmd: ManualCommand = { kind: 'upsertPlace', tripId: core.trip.id, opId: 'p1', expectedMembershipVersion: core.trip.membershipVersion,
      expectedPlanningVersion: core.trip.planningVersion, placeId: 'pl-pool', expectedEntityVersion: 0, name: '茶馆', coordinate: null, timeZone: 'Asia/Shanghai' };
    const r1 = evaluateCommand(core, placeCmd, ctx);
    if (r1.status !== 'TRANSITION') throw new Error('place failed');
    core = r1.next;

    const upCmd: ManualCommand = { kind: 'upsertUnscheduledPlace', tripId: core.trip.id, opId: 'u1', expectedMembershipVersion: core.trip.membershipVersion,
      expectedPlanningVersion: core.trip.planningVersion, unscheduledId: 'un-1', expectedEntityVersion: 0, placeId: 'pl-pool', note: '备选喝茶' };
    const r2 = evaluateCommand(core, upCmd, ctx);
    if (r2.status !== 'TRANSITION') throw new Error('upsert pool failed');
    core = r2.next;
    expect(core.unscheduledPlaces).toHaveLength(1);
    expect(core.unscheduledPlaces[0]).toMatchObject({ id: 'un-1', placeId: 'pl-pool', note: '备选喝茶', version: 1 });

    // Wrong expectedEntityVersion is rejected with CONFLICT.
    const stale = evaluateCommand(core, { ...upCmd, opId: 'u-stale', expectedEntityVersion: 0 }, { ...ctx, operationLedger: [...ctx.operationLedger, r1.pendingOperation, r2.pendingOperation] });
    expect(stale.status).toBe('REJECTED');

    const ledger = [r1.pendingOperation, r2.pendingOperation];
    const r3 = evaluateCommand(core, { kind: 'deleteUnscheduledPlace', tripId: core.trip.id, opId: 'd1',
      expectedMembershipVersion: core.trip.membershipVersion, expectedPlanningVersion: core.trip.planningVersion,
      unscheduledId: 'un-1', expectedEntityVersion: 1 }, { ...ctx, operationLedger: ledger });
    if (r3.status !== 'TRANSITION') throw new Error('delete pool failed');
    expect(r3.next.unscheduledPlaces).toHaveLength(0);
    expect(r3.next.tombstones.some(t => t.kind === 'unscheduled-place' && t.id === 'un-1' && t.version === 2)).toBe(true);

    const afterDelete = { ...ctx, operationLedger: [...ledger, r3.pendingOperation] };
    const undo = evaluateUndo(r3.next, 'd1', 'undo-d1', afterDelete);
    if (undo.status !== 'TRANSITION') throw new Error('undo pool deletion failed');
    expect(undo.next.unscheduledPlaces).toEqual([{ ...r2.next.unscheduledPlaces[0], version: 3 }]);
    expect(undo.next.tombstones.some(t => t.id === 'un-1')).toBe(false);
    expect(undo.pendingOperation.receipt.undoOf).toBe('d1');
    expect(evaluateUndo(undo.next, 'd1', 'undo-d1', {
      ...ctx, operationLedger: [...afterDelete.operationLedger, undo.pendingOperation],
    })).toMatchObject({ status: 'REPLAY', receipt: undo.pendingOperation.receipt });
    expect(evaluateUndo(r3.next, 'u1', 'undo-u1', afterDelete)).toEqual({ status: 'REJECTED', code: 'CONFLICT' });

    // Re-creating a tombstoned pool id with tombstone version advances monotonically.
    const r4 = evaluateCommand(r3.next, { kind: 'upsertUnscheduledPlace', tripId: core.trip.id, opId: 'u2',
      expectedMembershipVersion: core.trip.membershipVersion, expectedPlanningVersion: r3.next.trip.planningVersion,
      unscheduledId: 'un-1', expectedEntityVersion: 2, placeId: 'pl-pool', note: '回归' },
    { ...ctx, operationLedger: [...ledger, r3.pendingOperation] });
    expect(r4.status).toBe('TRANSITION');
    if (r4.status === 'TRANSITION') expect(r4.next.unscheduledPlaces[0]?.version).toBe(3);
  });
});

describe('P2 web-core PlanChange for pool, checklists and private notes', () => {
  it('adds candidates directly to pool, schedules them into a chosen day and never invents walk/time facts', () => {
    const base = createSampleTrip('杭州', 3, now);
    const poolPlace = candidate('pool-tea', '湖畔茶室', { averageCostMinor: 6800, indoorOutdoor: 'indoor' });
    const withPool = ok(base, [{ kind: 'addUnscheduledPlace', place: poolPlace, note: '下雨备选' }]);
    expect(withPool.core.unscheduledPlaces).toHaveLength(1);
    expect(withPool.placeDetails['pool-tea']?.name).toBe('湖畔茶室');
    expect(withPool.core.places.some(p => p.id === 'pool-tea')).toBe(true);

    // Adding same place again does not duplicate pool entry.
    const sameAgain = ok(withPool, [{ kind: 'addUnscheduledPlace', place: poolPlace }]);
    expect(sameAgain.core.unscheduledPlaces).toHaveLength(1);

    const poolId = sameAgain.core.unscheduledPlaces[0]!.id;
    const targetDay = sameAgain.core.days[2]!;
    const scheduled = ok(sameAgain, [{ kind: 'schedulePlace', unscheduledId: poolId, dayId: targetDay.id }]);
    expect(scheduled.core.unscheduledPlaces).toHaveLength(0);
    expect(targetDay.visitIds.length + 1).toBe(scheduled.core.days[2]!.visitIds.length);
    const newVisitId = scheduled.core.days[2]!.visitIds.at(-1)!;
    const newVisit = scheduled.core.visits.find(v => v.id === newVisitId)!;
    expect(newVisit.title).toBe('湖畔茶室');
    expect(newVisit.timing).toBeNull(); // never fabricate timing
    expect(scheduled.visitDetails[newVisitId]).toMatchObject({ internalWalkMeters: null, costMinor: 6800 }); // cost from AMap averageCostMinor, walk stays null
    const validation = TripDocumentSchema.parse(scheduled);
    expect(validation.id).toBe(scheduled.id);
  });

  it('parks unlocked visits (invalidating routes and preserving place) and blocks locked visits with protection rules', () => {
    const base = createSampleTrip('杭州', 1, now);
    const firstVisitId = base.core.days[0]!.visitIds[0]!;
    const placeId = base.core.visits[0]!.placeId;
    const dayLegsBefore = base.dayDetails[base.core.days[0]!.id]!.legs.length;
    expect(dayLegsBefore).toBeGreaterThan(0);

    const parked = ok(base, [{ kind: 'parkVisit', visitId: firstVisitId, note: '下次再去' }]);
    expect(parked.core.visits.some(v => v.id === firstVisitId)).toBe(false);
    expect(parked.core.days[0]!.visitIds.includes(firstVisitId)).toBe(false);
    expect(parked.core.unscheduledPlaces.some(u => u.placeId === placeId && u.note === '下次再去')).toBe(true);
    expect(parked.core.places.some(p => p.id === placeId)).toBe(true); // place kept in core.places
    expect(parked.visitDetails[firstVisitId]).toBeUndefined(); // no orphan visit details
    expect(parked.revision).toBe(base.revision + 1);

    // Lock second visit and verify parkVisit is rejected by protectedAnchorFindings and applyChanges atomically.
    const secondVisitId = base.core.days[0]!.visitIds[1]!;
    const lockedDoc = structuredClone(base);
    lockedDoc.visitDetails[secondVisitId] = { ...lockedDoc.visitDetails[secondVisitId]!, protection: { locked: true, reason: 'booking' } };
    const findings = protectedAnchorFindings(lockedDoc, [{ kind: 'parkVisit', visitId: secondVisitId }]);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ severity: 'FAIL', code: 'PROTECTED_ANCHOR_TOUCHED', entityId: secondVisitId });
    expect(findings[0]!.message).toContain('待排池');

    const mixed = applyChanges(lockedDoc, [
      { kind: 'addUnscheduledPlace', place: candidate('p-new', '新备选馆') },
      { kind: 'parkVisit', visitId: secondVisitId },
    ], now);
    expect(mixed.ok).toBe(false);
    if (!mixed.ok) expect(mixed.code).toBe('PROPOSAL_REJECTED');
    expect(lockedDoc.core.unscheduledPlaces).toHaveLength(0); // whole batch rolled back
    expect(isLocked(lockedDoc.visitDetails[secondVisitId]?.protection)).toBe(true);
  });

  it('handles shared vs private checklists with domain scope revisions, upsert edit/toggle and delete', () => {
    const base = createSampleTrip('杭州', 1, now);
    const planningBefore = base.core.trip.planningVersion;
    const withShared = ok(base, [{ kind: 'upsertChecklistItem', scope: 'shared', itemId: 'chk-shared-1', category: '证件', label: '身份证', checked: false }]);
    expect(withShared.core.sharedChecklistItems).toHaveLength(1);
    expect(withShared.core.privateChecklistItems).toHaveLength(0);
    expect(withShared.core.trip.planningVersion).toBe(planningBefore + 1); // shared advances planningVersion

    const withPrivate = ok(withShared, [{ kind: 'upsertChecklistItem', scope: 'private', itemId: 'chk-priv-1', category: '私', label: '胃药（私人）' }]);
    expect(withPrivate.core.privateChecklistItems).toHaveLength(1);
    expect(withPrivate.core.trip.planningVersion).toBe(withShared.core.trip.planningVersion); // private does NOT advance planningVersion
    expect(withPrivate.core.privateRevisions.find(r => r.actorId === withPrivate.core.trip.creatorId)!.revision).toBeGreaterThan(
      base.core.privateRevisions.find(r => r.actorId === base.core.trip.creatorId)?.revision ?? 0,
    );
    expect(withPrivate.revision).toBe(withShared.revision + 1); // doc revision always advances

    // Toggle checked & edit label (preserving checked when omitted).
    const toggled = ok(withPrivate, [{ kind: 'upsertChecklistItem', scope: 'shared', itemId: 'chk-shared-1', category: '证件', label: '身份证', checked: true }]);
    expect(toggled.core.sharedChecklistItems[0]!.checked).toBe(true);
    const renamed = ok(toggled, [{ kind: 'upsertChecklistItem', scope: 'shared', itemId: 'chk-shared-1', category: '证件', label: '身份证+护照' }]);
    expect(renamed.core.sharedChecklistItems[0]).toMatchObject({ label: '身份证+护照', checked: true });

    // Duplicate category+label in same scope is rejected atomically by domain.
    const dup = applyChanges(renamed, [{ kind: 'upsertChecklistItem', scope: 'shared', category: '证件', label: '身份证+护照' }], now);
    expect(dup.ok).toBe(false);
    expect(dup.document).toEqual(renamed);

    // Delete both scopes.
    const afterDelete = ok(renamed, [
      { kind: 'deleteChecklistItem', scope: 'shared', itemId: 'chk-shared-1' },
      { kind: 'deleteChecklistItem', scope: 'private', itemId: 'chk-priv-1' },
    ]);
    expect(afterDelete.core.sharedChecklistItems).toHaveLength(0);
    expect(afterDelete.core.privateChecklistItems).toHaveLength(0);
    expect(afterDelete.core.tombstones.some(t => t.kind === 'shared-checklist-item' && t.id === 'chk-shared-1')).toBe(true);
    expect(afterDelete.core.tombstones.some(t => t.kind === 'private-checklist-item' && t.id === 'chk-priv-1' && t.creatorId === afterDelete.core.trip.creatorId)).toBe(true);
  });

  it('manages private notes linked to whole trip or a visit (even locked), with validation and undo restore', () => {
    const base = createSampleTrip('杭州', 1, now);
    const visitId = base.core.visits[0]!.id;
    const planningBefore = base.core.trip.planningVersion;

    const step1 = ok(base, [
      { kind: 'upsertPrivateNote', noteId: 'note-trip', visitId: null, body: '全程备用现金放在内袋' },
      { kind: 'upsertPrivateNote', noteId: 'note-visit', visitId, body: '这个站点旁边有自家停车位' },
    ]);
    expect(step1.core.privateNotes).toHaveLength(2);
    expect(step1.core.trip.planningVersion).toBe(planningBefore); // private notes advance privateRevision only

    // Lock visit, then update its note body (without passing visitId -> preserved).
    const locked = ok(step1, [{ kind: 'updateVisit', visitId, protection: { locked: true, reason: 'manual' } }]);
    const edited = ok(locked, [{ kind: 'upsertPrivateNote', noteId: 'note-visit', body: '改到北门停车场（仅本人可见）' }]);
    const editedNote = edited.core.privateNotes.find(n => n.id === 'note-visit')!;
    expect(editedNote.body).toContain('北门');
    expect(editedNote.visitId).toBe(visitId);

    // Invalid visitId reference is rejected by domain.
    const bad = applyChanges(edited, [{ kind: 'upsertPrivateNote', visitId: 'no-such-visit', body: '孤儿备注' }], now);
    expect(bad.ok).toBe(false);
    expect(bad.document).toEqual(edited);

    // Pool + checklist + notes complex round-trip through restoreDocument (undo).
    const beforeBig = ok(edited, [
      { kind: 'addUnscheduledPlace', place: candidate('pool-x', '备用展馆'), unscheduledId: 'pool-x-1', note: '备选' },
      { kind: 'upsertChecklistItem', scope: 'shared', itemId: 'sc-1', category: '衣物', label: '雨衣', checked: false },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'pc-1', category: '私', label: '身份证', checked: true },
    ]);
    const afterBig = ok(beforeBig, [
      { kind: 'parkVisit', visitId: edited.core.days[0]!.visitIds[1] },
      { kind: 'schedulePlace', unscheduledId: 'pool-x-1', dayId: beforeBig.core.days[0]!.id },
      { kind: 'upsertChecklistItem', scope: 'shared', itemId: 'sc-1', category: '衣物', label: '雨衣', checked: true },
      { kind: 'deleteChecklistItem', scope: 'private', itemId: 'pc-1' },
      { kind: 'upsertPrivateNote', noteId: 'note-trip', visitId: null, body: '已经花完了' },
      { kind: 'deletePrivateNote', noteId: 'note-visit' },
    ]);
    const restored = restoreDocument(afterBig, beforeBig, '2026-12-20T09:00:00.000Z');
    expect(restored.core.unscheduledPlaces.map(u => ({ placeId: u.placeId, note: u.note }))).toEqual(
      beforeBig.core.unscheduledPlaces.map(u => ({ placeId: u.placeId, note: u.note })),
    );
    expect(restored.core.sharedChecklistItems.map(i => [i.category, i.label, i.checked])).toEqual(
      beforeBig.core.sharedChecklistItems.map(i => [i.category, i.label, i.checked]),
    );
    expect(restored.core.privateChecklistItems.map(i => [i.label, i.checked])).toEqual(
      beforeBig.core.privateChecklistItems.map(i => [i.label, i.checked]),
    );
    expect(restored.core.privateNotes.map(n => [n.id, n.body, n.visitId])).toEqual(
      beforeBig.core.privateNotes.map(n => [n.id, n.body, n.visitId]),
    );
    expect(restored.core.visits.length).toBe(beforeBig.core.visits.length);
    expect(restored.revision).toBeGreaterThan(afterBig.revision);

    // Undo all the way back to step1-equivalent state via second restore keeps versions monotonic.
    const restoredTwice = restoreDocument(restored, edited, '2026-12-20T10:00:00.000Z');
    expect(restoredTwice.core.unscheduledPlaces).toHaveLength(0);
    expect(restoredTwice.core.sharedChecklistItems).toHaveLength(0);
    expect(restoredTwice.core.privateChecklistItems).toHaveLength(0);
    expect(restoredTwice.core.privateNotes.map(n => n.id).sort()).toEqual(edited.core.privateNotes.map(n => n.id).sort());
  });

  it('publicTripDocument never leaks private notes/checklists/preferences or booking, and proposals cannot write private fields', () => {
    let doc = createSampleTrip('杭州', 1, now);
    const visitId = doc.core.visits[0]!.id;
    doc = ok(doc, [
      { kind: 'addUnscheduledPlace', place: candidate('shared-pool-place', '公开待排展馆') },
      { kind: 'upsertChecklistItem', scope: 'shared', itemId: 'pub-chk', category: '公共', label: ' PUBLIC_CANARY ' },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'priv-chk', category: '私密', label: 'PRIVATE_CHECKLIST_SECRET_X' },
      { kind: 'upsertPrivateNote', noteId: 'priv-note', visitId, body: 'PRIVATE_NOTE_SECRET_X' },
    ]);
    doc.visitDetails[visitId]!.booking = { category: 'activity', confirmedAt: null, trainCode: null, remark: 'BOOKING_SECRET_X' };
    doc.core.actorPreferences.push({ id: 'ap1', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, dimension: 'pace', values: ['relaxed'] });

    const clean = publicTripDocument(doc);
    const serialized = JSON.stringify(clean);
    for (const bad of ['PRIVATE_CHECKLIST_SECRET_X', 'PRIVATE_NOTE_SECRET_X', 'BOOKING_SECRET_X']) expect(serialized).not.toContain(bad);
    expect(clean.core.privateNotes).toEqual([]);
    expect(clean.core.privateChecklistItems).toEqual([]);
    expect(clean.core.actorPreferences).toEqual([]);
    expect(clean.visitDetails[visitId]!.booking).toBeUndefined();
    // Shared fields survive public projection.
    expect(clean.core.sharedChecklistItems.some(i => i.label === 'PUBLIC_CANARY')).toBe(true);
    expect(clean.core.unscheduledPlaces.some(u => u.placeId === 'shared-pool-place')).toBe(true);

    // Model proposals cannot write private notes/checklists.
    const proposal: PlanProposal = { id: 'p1', baseRevision: doc.revision, createdAt: now, expiresAt: '2026-12-20T09:00:00.000Z',
      summary: '尝试写私人字段', changes: [{ kind: 'upsertPrivateNote', body: 'AI 写入私人笔记' }], sources: [], validation: { status: 'DRAFT', findings: [] } };
    const rejected = applyProposal(doc, proposal, now);
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.code).toBe('PROPOSAL_REJECTED');
  });

  it('keeps Backup v1 backward compatible while round-tripping pool and shared checklist, and exportMarkdown is optional & private-free', () => {
    let doc = createSampleTrip('杭州', 1, now);
    doc = ok(doc, [
      { kind: 'addUnscheduledPlace', place: candidate('bk-pool-place', '备份备选地点'), note: '备选备注', unscheduledId: 'bk-u1' },
      { kind: 'upsertChecklistItem', scope: 'shared', itemId: 'bk-sc', category: '证件', label: '身份证', checked: true },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'bk-pc', category: '私', label: 'PRIVATE_MD_CHECK_CANARY' },
      { kind: 'upsertPrivateNote', body: 'PRIVATE_MD_NOTE_CANARY' },
    ]);
    const rawBackup = JSON.parse(exportBackup(doc));
    expect(rawBackup.version).toBe(1);
    expect(rawBackup.document.core.privateNotes).toBeUndefined();
    expect(rawBackup.document.core.privateChecklistItems).toBeUndefined();
    expect(rawBackup.document.core.unscheduledPlaces).toEqual([{ placeId: 'bk-pool-place', note: '备选备注' }]);
    expect(rawBackup.document.core.sharedChecklistItems).toEqual([{ category: '证件', label: '身份证', checked: true }]);

    const imported = importBackup(rawBackup, now);
    expect(imported.id).not.toBe(doc.id);
    expect(imported.core.unscheduledPlaces).toHaveLength(1);
    const importedPoolPlaceId = imported.core.unscheduledPlaces[0]!.placeId;
    expect(imported.core.places.some(p => p.id === importedPoolPlaceId && p.name === '备份备选地点')).toBe(true);
    expect(imported.core.unscheduledPlaces[0]!.note).toBe('备选备注');
    expect(imported.core.sharedChecklistItems).toHaveLength(1);
    expect(imported.core.sharedChecklistItems[0]).toMatchObject({ label: '身份证', checked: true });
    expect(imported.core.privateNotes).toHaveLength(0); // backups never carry private notes

    // Old v1 backup without pool/sharedChecklist keys still imports cleanly.
    const legacy = structuredClone(rawBackup);
    delete legacy.document.core.unscheduledPlaces;
    delete legacy.document.core.sharedChecklistItems;
    const legacyImported = importBackup(legacy, now);
    expect(legacyImported.core.unscheduledPlaces).toEqual([]);
    expect(legacyImported.core.sharedChecklistItems).toEqual([]);

    // Markdown optional sections.
    const plainMd = exportMarkdown(doc);
    expect(plainMd).not.toContain('## 共享清单');
    expect(plainMd).not.toContain('## 备选 / 待排地点');
    const richMd = exportMarkdown(doc, { includeSharedChecklist: true, includeUnscheduledPlaces: true });
    expect(richMd).toContain('## 共享清单');
    expect(richMd).toContain('[x] [证件] 身份证');
    expect(richMd).toContain('## 备选 / 待排地点');
    expect(richMd).toContain('备份备选地点');
    expect(richMd).not.toContain('PRIVATE_MD_CHECK_CANARY');
    expect(richMd).not.toContain('PRIVATE_MD_NOTE_CANARY');
    expect(createId('x')).toContain('x_');
  });
});

describe('non-creator actorId support and local clone (High 3, Low 3)', () => {
  function tripWithEditorBob(): TripDocument {
    const doc = createSampleTrip('杭州', 1);
    const cloned = structuredClone(doc);
    cloned.core.trip.members.push({ actorId: 'bob', role: 'editor', active: true });
    cloned.core.trip.members.push({ actorId: 'inactive-bob', role: 'editor', active: false });
    return TripDocumentSchema.parse(cloned) as TripDocument;
  }

  it('applyChanges with active editor actorId creates/edits/deletes private notes and checklists under that actor (not creatorId), with creator fallback for unknown actor', () => {
    const base = tripWithEditorBob();
    const creator = base.core.trip.creatorId;
    const visitId = base.core.visits[0]!.id;

    const beforeBob = applyChanges(base, [
      { kind: 'upsertPrivateNote', noteId: 'alice-note', visitId: null, body: '创建者自己的笔记' },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'alice-item', category: '私', label: '创建者的药' },
    ], now, base.revision);
    expect(beforeBob.ok).toBe(true);
    if (!beforeBob.ok) return;

    const bobAdded = applyChanges(beforeBob.document, [
      { kind: 'upsertPrivateNote', noteId: 'bob-note', visitId, body: 'Bob 的私密笔记' },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'bob-item', category: 'Bob私', label: 'Bob 的伞' },
    ], now, beforeBob.document.revision, 'bob');
    expect(bobAdded.ok, bobAdded.ok ? '' : JSON.stringify(bobAdded.findings)).toBe(true);
    if (!bobAdded.ok) return;

    const bobNote = bobAdded.document.core.privateNotes.find(n => n.id === 'bob-note')!;
    const bobItem = bobAdded.document.core.privateChecklistItems.find(i => i.id === 'bob-item')!;
    expect(bobNote.creatorId).toBe('bob');
    expect(bobItem.creatorId).toBe('bob');
    expect(bobNote.creatorId).not.toBe(creator);
    expect(bobAdded.document.core.privateNotes.find(n => n.id === 'alice-note')?.creatorId).toBe(creator);

    // Bob edits and deletes only his own items.
    const bobEdited = applyChanges(bobAdded.document, [
      { kind: 'upsertPrivateNote', noteId: 'bob-note', body: 'Bob 更新后的笔记' },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'bob-item', category: 'Bob私', label: 'Bob 的伞', checked: true },
    ], now, bobAdded.document.revision, 'bob');
    expect(bobEdited.ok).toBe(true);
    if (!bobEdited.ok) return;
    expect(bobEdited.document.core.privateNotes.find(n => n.id === 'bob-note')?.body).toBe('Bob 更新后的笔记');
    expect(bobEdited.document.core.privateChecklistItems.find(i => i.id === 'bob-item')?.checked).toBe(true);

    const bobDeleted = applyChanges(bobEdited.document, [
      { kind: 'deletePrivateNote', noteId: 'bob-note' },
      { kind: 'deleteChecklistItem', scope: 'private', itemId: 'bob-item' },
    ], now, bobEdited.document.revision, 'bob');
    expect(bobDeleted.ok).toBe(true);
    if (!bobDeleted.ok) return;
    expect(bobDeleted.document.core.privateNotes.some(n => n.id === 'bob-note')).toBe(false);
    expect(bobDeleted.document.core.privateChecklistItems.some(i => i.id === 'bob-item')).toBe(false);
    expect(bobDeleted.document.core.privateNotes.some(n => n.id === 'alice-note')).toBe(true);

    // Non-active / non-member actorId falls back to creatorId (backward-compatible default).
    const fallback = applyChanges(base, [
      { kind: 'upsertPrivateNote', noteId: 'fb-note', visitId: null, body: '回退创建者归属' },
    ], now, base.revision, 'not-a-member');
    expect(fallback.ok).toBe(true);
    if (fallback.ok) expect(fallback.document.core.privateNotes.find(n => n.id === 'fb-note')?.creatorId).toBe(creator);

    const inactiveFallback = applyChanges(base, [
      { kind: 'upsertPrivateNote', noteId: 'fb-note2', visitId: null, body: '非活跃成员回退' },
    ], now, base.revision, 'inactive-bob');
    expect(inactiveFallback.ok).toBe(true);
    if (inactiveFallback.ok) expect(inactiveFallback.document.core.privateNotes.find(n => n.id === 'fb-note2')?.creatorId).toBe(creator);
  });

  it('restoreDocument with actorId=bob reverts only Bob\'s private items and never touches creator\'s private notes', () => {
    const base = tripWithEditorBob();
    const creator = base.core.trip.creatorId;
    const before = ok(base, [
      { kind: 'upsertPrivateNote', noteId: 'alice-keep', visitId: null, body: 'Alice 基线笔记' },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'alice-c-keep', category: 'A', label: 'Alice 基线物品' },
    ]);
    const withBob = ok(before, [
      { kind: 'upsertPrivateNote', noteId: 'bob-new', visitId: null, body: 'Bob 新增笔记（应被撤销）' },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'bob-new-c', category: 'B', label: 'Bob 新增物品（应被撤销）' },
    ]);
    // Apply Bob's entries with actorId=bob so they belong to Bob.
    const bobStateRes = applyChanges(before, [
      { kind: 'upsertPrivateNote', noteId: 'bob-new', visitId: null, body: 'Bob 新增笔记（应被撤销）' },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'bob-new-c', category: 'B', label: 'Bob 新增物品（应被撤销）' },
    ], now, before.revision, 'bob');
    expect(bobStateRes.ok).toBe(true);
    if (!bobStateRes.ok) return;
    void withBob;

    const restored = restoreDocument(bobStateRes.document, before, now, 'bob');
    expect(restored.core.privateNotes.some(n => n.id === 'bob-new')).toBe(false);
    expect(restored.core.privateChecklistItems.some(i => i.id === 'bob-new-c')).toBe(false);
    const aliceNote = restored.core.privateNotes.find(n => n.id === 'alice-keep');
    expect(aliceNote?.body).toBe('Alice 基线笔记');
    expect(aliceNote?.creatorId).toBe(creator);
    expect(restored.core.privateChecklistItems.find(i => i.id === 'alice-c-keep')?.label).toBe('Alice 基线物品');
  });

  it('undo as a viewer restores only their own notes/checklist, not the older public plan or someone else’s rows', () => {
    const base = tripWithEditorBob();
    base.core.trip.members.push({ actorId: 'reader', role: 'viewer', active: true });
    const original = applyChanges(base, [
      { kind: 'upsertPrivateNote', noteId: 'shared-id', body: '之前的备注' },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'keep', category: '证件', label: '护照' },
    ], now, base.revision, 'reader');
    if (!original.ok) throw new Error(original.code);
    const current = ok(original.document, [
      { kind: 'upsertPrivateNote', noteId: 'shared-id', body: '创建者的备注' },
      { kind: 'updateVisit', visitId: base.core.visits[0]!.id, title: '创建者调整后的站点' },
      { kind: 'setConstraints', request: { people: 5 } },
    ]);
    const edited = applyChanges(current, [
      { kind: 'upsertPrivateNote', noteId: 'shared-id', body: '更新的备注' },
      { kind: 'deleteChecklistItem', scope: 'private', itemId: 'keep' },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'remove', category: '衣物', label: '帽子' },
    ], now, current.revision, 'reader');
    if (!edited.ok) throw new Error(edited.code);
    const restored = restoreDocument(edited.document, original.document, now, 'reader');
    expect(restored.core.trip).toEqual(current.core.trip);
    expect(restored.core.visits).toEqual(current.core.visits);
    expect(restored.core.days).toEqual(current.core.days);
    expect(restored.request.people).toBe(5);
    expect(restored.core.privateNotes.find(n => n.creatorId === 'reader')).toMatchObject({ body: '之前的备注', version: 3 });
    expect(restored.core.privateNotes.find(n => n.creatorId === base.core.trip.creatorId)).toEqual(current.core.privateNotes.find(n => n.creatorId === base.core.trip.creatorId));
    expect(restored.core.privateChecklistItems.map(i => [i.id, i.label])).toEqual([['keep', '护照']]);
    expect(restored.core.privateRevisions.find(r => r.actorId === 'reader')!.revision).toBeGreaterThan(edited.document.core.privateRevisions.find(r => r.actorId === 'reader')!.revision);
    expect(restored.revision).toBe(edited.document.revision + 1);
  });

  it('schedulePlace marks mustVisit consistently with addVisit and cloneTripDocument regenerates IDs while preserving private fields', () => {
    const base = createTripDocument({
      city: '苏州', startDate: '2027-05-01', dayCount: 1, people: 2, hotel: null, hotelCostMinor: null,
      totalBudgetMinor: null, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: 5000, maxTransfers: null,
      mustVisit: ['苏州博物馆'], preferences: [], naturalLanguage: '',
    }, now);
    const pooled = ok(base, [{ kind: 'addUnscheduledPlace', place: candidate('must-pool-p', '苏州博物馆'), unscheduledId: 'must-u1' }]);
    const scheduled = ok(pooled, [{ kind: 'schedulePlace', unscheduledId: 'must-u1', dayId: pooled.core.days[0]!.id }]);
    const newVisitId = scheduled.core.visits.at(-1)!.id;
    expect(scheduled.visitDetails[newVisitId]?.mustVisit).toBe(true);

    const withPrivate = ok(scheduled, [
      { kind: 'updateVisit', visitId: newVisitId, booking: { category: 'activity', confirmedAt: '2027-04-20T12:00', trainCode: null, remark: '预约码私密备注' } },
      { kind: 'upsertPrivateNote', noteId: 'clone-pn', visitId: newVisitId, body: '克隆保留的笔记' },
      { kind: 'upsertChecklistItem', scope: 'private', itemId: 'clone-pc', category: '私', label: '克隆保留物品' },
    ]);
    const copy = cloneTripDocument(withPrivate, now);
    expect(copy.id).not.toBe(withPrivate.id);
    expect(copy.core.trip.id).not.toBe(withPrivate.core.trip.id);
    const copyVisit = copy.core.visits.find(v => v.title === withPrivate.core.visits.at(-1)!.title)!;
    expect(copyVisit.id).not.toBe(newVisitId);
    expect(copy.visitDetails[copyVisit.id]?.booking?.remark).toBe('预约码私密备注');
    expect(copy.core.privateNotes.find(n => n.body === '克隆保留的笔记')?.visitId).toBe(copyVisit.id);
    expect(copy.core.privateChecklistItems.map(i => i.label)).toContain('克隆保留物品');
    expect(copy.core.unscheduledPlaces.map(u => u.placeId)).toHaveLength(0); // scheduled consumed pool entry; copy reflects that
  });
});
