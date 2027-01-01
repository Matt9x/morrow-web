import { parseAbsoluteInstant, validateTripSnapshot, type EntityKind, type EvaluationContext, type TripSnapshot } from '@morrow/domain';
import { invalidateRouteFacts } from './routes.ts';
import { ProposalSchema, RouteFactSchema, TripDocumentSchema, TripRequestSchema } from './schemas.ts';
import { isLocked, normalizeDocumentProtection, PROTECTION_REASONS, writeProtection } from './protection.ts';
import type { ApplyErrorCode, ApplyResult, PlanChange, PlanProposal, RouteFact, SetStopProtectionCommand, TripDocument, TripRequest, ValidationFinding } from './types.ts';
import { blankDetails, candidateForPlace, command, ctx, id, instant, publicDocument, resolveActorId, snapshotEntityVersion } from './document.ts';
import { protectedAnchorFindings, validatePlan } from './validation.ts';

function applyOne(doc: TripDocument, change: PlanChange, ledger: EvaluationContext['operationLedger'], requestedActorId?: string): EvaluationContext['operationLedger'] {
  let current = doc.core; let nextLedger = ledger; const actorId = resolveActorId(current, requestedActorId);
  const before = { ...doc, dayDetails: { ...doc.dayDetails } };
  const affected = new Set<string>();
  const apply = (payload: Record<string, unknown>) => { const made = command(current, actorId, payload, nextLedger); current = made.snapshot; nextLedger = made.ledger; };
  switch (change.kind) {
    case 'addVisit':
    case 'replaceVisit': {
      const replaced = change.kind === 'replaceVisit' ? current.visits.find(v => v.id === change.visitId) : undefined;
      const day = current.days.find(d => d.id === (change.kind === 'addVisit' ? change.dayId : replaced?.dayId));
      if (!day || (change.kind === 'replaceVisit' && !replaced)) throw new Error('missing visit or day');
      const placeId = change.place.id; const existed = current.places.find((p) => p.id === placeId);
      apply({ kind: 'upsertPlace', placeId, expectedEntityVersion: snapshotEntityVersion(current, 'place', placeId), name: change.place.name,
        coordinate: change.place.coordinate ? { latitude: change.place.coordinate.latitude, longitude: change.place.coordinate.longitude, crs: 'GCJ-02' } : null,
        timeZone: current.trip.timeZone });
      const freshDay = current.days.find(d => d.id === day.id)!;
      const visitId = replaced?.id ?? id('visit');
      const atIndex = change.kind === 'addVisit' ? change.atIndex ?? freshDay.visitIds.length : freshDay.visitIds.indexOf(visitId);
      apply({ kind: 'upsertVisit', visitId, expectedEntityVersion: replaced?.version ?? 0, expectedDayVersion: freshDay.version,
        dayId: day.id, placeId, atIndex, title: change.title, timing: change.timing, minimumStayMinutes: change.minimumStayMinutes });
      doc.placeDetails[change.place.id] = structuredClone(change.place);
      doc.visitDetails[visitId] = { mustVisit: (change.kind === 'addVisit' ? change.mustVisit : undefined) ?? doc.request.mustVisit.includes(change.place.name), costMinor: change.costMinor,
        internalWalkMeters: change.internalWalkMeters ?? null, openingWindow: change.openingWindow ?? null };
      affected.add(day.id);
      if (existed) for (const other of current.visits) if (other.placeId === placeId) affected.add(other.dayId);
      break;
    }
    case 'updateVisit': {
      const visit = current.visits.find((v) => v.id === change.visitId); if (!visit) throw new Error('missing visit');
      const day = current.days.find((d) => d.id === visit.dayId)!; const index = day.visitIds.indexOf(visit.id);
      apply({ kind: 'upsertVisit', visitId: visit.id, expectedEntityVersion: visit.version, expectedDayVersion: day.version, dayId: visit.dayId,
        placeId: visit.placeId, atIndex: index, title: change.title ?? visit.title, timing: change.timing === undefined ? visit.timing : change.timing,
        minimumStayMinutes: change.minimumStayMinutes === undefined ? visit.minimumStayMinutes : change.minimumStayMinutes });
      const details = doc.visitDetails[visit.id] ?? blankDetails();
      doc.visitDetails[visit.id] = { ...details, ...(change.costMinor !== undefined ? { costMinor: change.costMinor } : {}),
        ...(change.mustVisit !== undefined ? { mustVisit: change.mustVisit } : {}), ...(change.internalWalkMeters !== undefined ? { internalWalkMeters: change.internalWalkMeters } : {}),
        ...(change.openingWindow !== undefined ? { openingWindow: change.openingWindow } : {}) };
      // Null clears the record; an omitted booking keeps the existing private fields.
      if (change.booking === null) delete doc.visitDetails[visit.id]!.booking;
      else if (change.booking !== undefined) doc.visitDetails[visit.id]!.booking = structuredClone(change.booking);
      if (change.protection !== undefined) writeProtection(doc.visitDetails[visit.id]!, change.protection);
      if (change.bufferBeforeMinutes !== undefined) doc.visitDetails[visit.id]!.bufferBeforeMinutes = change.bufferBeforeMinutes;
      if (change.timing !== undefined) affected.add(visit.dayId);
      break;
    }
    case 'removeVisit': {
      const visit = current.visits.find((v) => v.id === change.visitId); if (!visit) throw new Error('missing visit');
      const day = current.days.find((d) => d.id === visit.dayId)!;
      apply({ kind: 'deleteVisit', visitId: visit.id, expectedEntityVersion: visit.version, expectedDayVersion: day.version });
      delete doc.visitDetails[visit.id]; affected.add(day.id); break;
    }
    case 'moveVisit': {
      const visit = current.visits.find((v) => v.id === change.visitId); const target = current.days.find((d) => d.id === change.targetDayId);
      if (!visit || !target) throw new Error('missing visit or day'); const source = current.days.find((d) => d.id === visit.dayId)!;
      const afterRemovalLength = source.id === target.id ? Math.max(0, target.visitIds.length - 1) : target.visitIds.length;
      const atIndex = Math.min(change.atIndex ?? afterRemovalLength, afterRemovalLength);
      apply({ kind: 'moveVisit', visitId: visit.id, expectedEntityVersion: visit.version, expectedSourceDayVersion: source.version,
        expectedTargetDayVersion: target.version, targetDayId: target.id, atIndex, timing: visit.timing });
      affected.add(source.id); affected.add(target.id); break;
    }
    case 'setConstraints': {
      if (change.request.city !== undefined && change.request.city !== doc.request.city ||
          change.request.startDate !== undefined && change.request.startDate !== doc.request.startDate ||
          change.request.dayCount !== undefined && change.request.dayCount !== doc.request.dayCount)
        throw new TypeError('STRUCTURAL_CHANGE_UNSUPPORTED');
      const affectsRoutes = change.request.dailyStart !== undefined && change.request.dailyStart !== doc.request.dailyStart ||
        change.request.dailyEnd !== undefined && change.request.dailyEnd !== doc.request.dailyEnd;
      doc.request = TripRequestSchema.parse({ ...doc.request, ...change.request }) as TripRequest;
      if (affectsRoutes) for (const day of current.days) affected.add(day.id);
      break;
    }
    case 'setAnchor': {
      if (!doc.dayDetails[change.dayId]) throw new Error('missing day');
      const previous = doc.dayDetails[change.dayId]!; const nextEnd = change.endAnchor === undefined ? change.anchor : change.endAnchor;
      const changed = JSON.stringify(previous.anchor) !== JSON.stringify(change.anchor) || JSON.stringify(previous.endAnchor ?? null) !== JSON.stringify(nextEnd);
      doc.dayDetails[change.dayId] = { ...previous, anchor: change.anchor, endAnchor: nextEnd };
      if (changed) affected.add(change.dayId);
      break;
    }
    case 'replaceDayRoutes': {
      if (!doc.dayDetails[change.dayId]) throw new Error('missing day');
      change.legs.forEach((f) => RouteFactSchema.parse(f));
      const { legSlots, ...details } = doc.dayDetails[change.dayId]!;
      doc.dayDetails[change.dayId] = { ...details, legs: structuredClone(change.legs) }; break;
    }
    case 'parkVisit': {
      const visit = current.visits.find(v => v.id === change.visitId); if (!visit) throw new Error('missing visit');
      const day = current.days.find(d => d.id === visit.dayId)!;
      if (isLocked(doc.visitDetails[visit.id]?.protection)) throw new Error('locked visit cannot be parked');
      apply({ kind: 'parkVisit', visitId: visit.id, expectedEntityVersion: visit.version, expectedDayVersion: day.version,
        unscheduledId: change.unscheduledId ?? id('pool'), note: change.note ?? null });
      delete doc.visitDetails[visit.id];
      affected.add(day.id);
      break;
    }
    case 'schedulePlace': {
      const pooled = current.unscheduledPlaces.find(u => u.id === change.unscheduledId); if (!pooled) throw new Error('missing pooled place');
      const day = current.days.find(d => d.id === change.dayId); if (!day) throw new Error('missing day');
      const place = current.places.find(p => p.id === pooled.placeId); if (!place) throw new Error('missing pooled core place');
      const visitId = id('visit');
      const atIndex = Math.min(change.atIndex ?? day.visitIds.length, day.visitIds.length);
      apply({ kind: 'schedulePlace', unscheduledId: pooled.id, expectedUnscheduledVersion: pooled.version, expectedDayVersion: day.version,
        visitId, dayId: day.id, atIndex, title: (change.title ?? '').trim() || place.name,
        timing: change.timing ?? null, minimumStayMinutes: change.minimumStayMinutes ?? null });
      doc.placeDetails[place.id] = structuredClone(candidateForPlace(doc, place.id));
      const averageCost = doc.placeDetails[place.id]?.averageCostMinor ?? null;
      doc.visitDetails[visitId] = { mustVisit: doc.request.mustVisit.includes(place.name), costMinor: change.costMinor !== undefined ? change.costMinor : averageCost,
        internalWalkMeters: null, openingWindow: null };
      affected.add(day.id);
      break;
    }
    case 'addUnscheduledPlace': {
      const existed = current.places.find(p => p.id === change.place.id);
      apply({ kind: 'upsertPlace', placeId: change.place.id, expectedEntityVersion: existed?.version ?? snapshotEntityVersion(current, 'place', change.place.id),
        name: change.place.name, coordinate: change.place.coordinate ? { latitude: change.place.coordinate.latitude, longitude: change.place.coordinate.longitude, crs: 'GCJ-02' } : null,
        timeZone: current.trip.timeZone });
      doc.placeDetails[change.place.id] = structuredClone(change.place);
      if (!current.unscheduledPlaces.some(u => u.placeId === change.place.id)) {
        const requestedId = change.unscheduledId ?? id('pool');
        apply({ kind: 'upsertUnscheduledPlace', unscheduledId: requestedId, expectedEntityVersion: snapshotEntityVersion(current, 'unscheduled-place', requestedId),
          placeId: change.place.id, note: change.note ?? null });
      }
      break;
    }
    case 'removeUnscheduledPlace': {
      const pooled = current.unscheduledPlaces.find(u => u.id === change.unscheduledId); if (!pooled) throw new Error('missing pooled place');
      apply({ kind: 'deleteUnscheduledPlace', unscheduledId: pooled.id, expectedEntityVersion: pooled.version });
      break;
    }
    case 'upsertChecklistItem': {
      const category = change.category.trim(); const label = change.label.trim();
      if (!category || !label) throw new Error('checklist category and label must be non-empty');
      const itemId = change.itemId ?? id('check');
      const kind: EntityKind = change.scope === 'shared' ? 'shared-checklist-item' : 'private-checklist-item';
      const existing = change.scope === 'shared'
        ? current.sharedChecklistItems.find(item => item.id === itemId)
        : current.privateChecklistItems.find(item => item.id === itemId && item.creatorId === actorId);
      const checked = change.checked ?? existing?.checked ?? false;
      apply(change.scope === 'shared'
        ? { kind: 'upsertSharedChecklistItem', itemId, expectedEntityVersion: existing?.version ?? snapshotEntityVersion(current, kind, itemId), category, label, checked }
        : { kind: 'upsertPrivateChecklistItem', itemId, expectedEntityVersion: existing?.version ?? snapshotEntityVersion(current, kind, itemId, actorId), category, label, checked });
      break;
    }
    case 'deleteChecklistItem': {
      if (change.scope === 'shared') {
        const item = current.sharedChecklistItems.find(entry => entry.id === change.itemId); if (!item) throw new Error('missing shared checklist item');
        apply({ kind: 'deleteSharedChecklistItem', itemId: item.id, expectedEntityVersion: item.version });
      } else {
        const item = current.privateChecklistItems.find(entry => entry.id === change.itemId && entry.creatorId === actorId); if (!item) throw new Error('missing private checklist item');
        apply({ kind: 'deletePrivateChecklistItem', itemId: item.id, expectedEntityVersion: item.version });
      }
      break;
    }
    case 'upsertPrivateNote': {
      const body = change.body.trim(); if (!body) throw new Error('private note body must not be empty');
      const noteId = change.noteId ?? id('note');
      const existing = current.privateNotes.find(note => note.id === noteId && note.creatorId === actorId);
      const visitId = change.visitId === undefined ? (existing?.visitId ?? null) : change.visitId;
      apply({ kind: 'upsertPrivateNote', noteId, expectedEntityVersion: existing?.version ?? snapshotEntityVersion(current, 'private-note', noteId, actorId), visitId, body });
      break;
    }
    case 'deletePrivateNote': {
      const note = current.privateNotes.find(entry => entry.id === change.noteId && entry.creatorId === actorId); if (!note) throw new Error('missing private note');
      apply({ kind: 'deletePrivateNote', noteId: note.id, expectedEntityVersion: note.version });
      break;
    }
  }
  doc.core = current;
  if (affected.size) invalidateRouteFacts(before, doc, affected);
  return nextLedger;
}

export function applyChanges(docInput: TripDocument, changesInput: PlanChange[], now = new Date().toISOString(), expectedRevision?: number, actorId?: string): ApplyResult {
  const fail = (code: ApplyErrorCode, finding: ValidationFinding | ValidationFinding[], validation = validatePlan(docInput, now)): ApplyResult =>
    ({ ok: false, document: docInput, code, findings: Array.isArray(finding) ? finding : [finding], validation });
  const parsed = TripDocumentSchema.safeParse(docInput);
  if (!parsed.success || !Array.isArray(changesInput) || changesInput.length === 0 || !instant(now)) return fail('MALFORMED', { code: 'MALFORMED', severity: 'FAIL', message: '行程或变更数据结构无效。', entityId: null });
  if (expectedRevision !== undefined && expectedRevision !== docInput.revision) return fail('STALE_REVISION', { code: 'STALE_REVISION', severity: 'FAIL', message: '行程已更新，请基于最新版本重新应用。', entityId: docInput.id });
  if (!changesInput.every(isValidChange)) return fail('MALFORMED', { code: 'MALFORMED', severity: 'FAIL', message: '变更类型或字段无效。', entityId: null });
  const unsupported = changesInput.find((change) => change.kind === 'setConstraints' &&
    (change.request.city !== undefined && change.request.city !== docInput.request.city ||
      change.request.startDate !== undefined && change.request.startDate !== docInput.request.startDate ||
      change.request.dayCount !== undefined && change.request.dayCount !== docInput.request.dayCount));
  if (unsupported) return fail('STRUCTURAL_CHANGE_UNSUPPORTED', { code: 'STRUCTURAL_CHANGE_UNSUPPORTED', severity: 'FAIL',
    message: '暂不支持直接修改城市、出发日期或天数，请新建行程。', entityId: docInput.id });
  const anchorFindings = protectedAnchorFindings(docInput, changesInput);
  if (anchorFindings.length) return fail('PROPOSAL_REJECTED', anchorFindings);
  const working = normalizeDocumentProtection(parsed.data); let ledger: EvaluationContext['operationLedger'] = [];
  try {
    for (const raw of changesInput) {
      const change = raw as PlanChange;
      ledger = applyOne(working, change, ledger, actorId);
    }
    working.revision += 1; working.updatedAt = new Date(instant(now)!).toISOString();
    const validation = validatePlan(working, now);
    return { ok: true, document: working, validation };
  } catch {
    return fail('BATCH_FAILED', { code: 'BATCH_FAILED', severity: 'FAIL', message: '整组变更未应用：至少一项与当前行程冲突。', entityId: null });
  }
}
/**
 * SET_STOP_PROTECTION: the user's own decision about one activity anchor.
 * It rewrites only the protection record and advances the document revision, so every
 * preview still bound to the previous revision becomes stale instead of overwriting the lock.
 */
export function setStopProtection(docInput: TripDocument, command: SetStopProtectionCommand, now = new Date().toISOString(), expectedRevision?: number): ApplyResult {
  const invalid = (code: ApplyErrorCode, message: string, entityId: string | null): ApplyResult =>
    ({ ok: false, document: docInput, code, findings: [{ code, severity: 'FAIL', message, entityId }], validation: validatePlan(docInput, now) });
  const parsed = TripDocumentSchema.safeParse(docInput);
  if (!parsed.success || !instant(now)) return invalid('MALFORMED', '行程数据结构无效。', null);
  if (!command || command.kind !== 'SET_STOP_PROTECTION' || typeof command.visitId !== 'string' || !command.visitId ||
      typeof command.locked !== 'boolean' || (command.reason !== undefined && !PROTECTION_REASONS.includes(command.reason)))
    return invalid('MALFORMED', '保护设置命令无效。', null);
  if (expectedRevision !== undefined && expectedRevision !== docInput.revision) return invalid('STALE_REVISION', '行程已更新，请基于最新版本重新设置保护。', docInput.id);
  if (!docInput.core.visits.some((visit) => visit.id === command.visitId)) return invalid('MALFORMED', '要保护的安排已不存在。', command.visitId);
  const working = normalizeDocumentProtection(parsed.data);
  const details = working.visitDetails[command.visitId] ?? blankDetails();
  working.visitDetails[command.visitId] = details;
  writeProtection(details, command.locked ? { locked: true, reason: command.reason ?? 'manual' } : null);
  working.revision += 1; working.updatedAt = new Date(instant(now)!).toISOString();
  return { ok: true, document: working, validation: validatePlan(working, now) };
}
// Only replay this actor’s changed private rows. Never rewrite unrelated rows or their versions.
function restorePrivateCollections(current: TripSnapshot, before: TripSnapshot, actorId: string): TripSnapshot {
  let snapshot = current;
  let ledger: EvaluationContext['operationLedger'] = [];
  const apply = (payload: Record<string, unknown>) => {
    const made = command(snapshot, actorId, payload, ledger);
    snapshot = made.snapshot; ledger = made.ledger;
  };
  const items = new Map(before.privateChecklistItems.filter(i => i.creatorId === actorId).map(i => [i.id, i]));
  for (const item of current.privateChecklistItems) if (item.creatorId === actorId) {
    const previous = items.get(item.id);
    if (!previous) apply({ kind: 'deletePrivateChecklistItem', itemId: item.id, expectedEntityVersion: item.version });
    else if (previous.category === item.category && previous.label === item.label && previous.checked === item.checked) items.delete(item.id);
  }
  for (const item of items.values()) {
    apply({ kind: 'upsertPrivateChecklistItem', itemId: item.id,
      expectedEntityVersion: snapshotEntityVersion(snapshot, 'private-checklist-item', item.id, actorId), category: item.category, label: item.label, checked: item.checked });
  }
  const notes = new Map(before.privateNotes.filter(n => n.creatorId === actorId).map(n => [n.id, n]));
  for (const note of current.privateNotes) if (note.creatorId === actorId) {
    const previous = notes.get(note.id);
    if (!previous) apply({ kind: 'deletePrivateNote', noteId: note.id, expectedEntityVersion: note.version });
    else if (previous.body === note.body && previous.visitId === note.visitId) notes.delete(note.id);
  }
  for (const note of notes.values()) {
    apply({ kind: 'upsertPrivateNote', noteId: note.id,
      expectedEntityVersion: snapshotEntityVersion(snapshot, 'private-note', note.id, actorId), visitId: note.visitId, body: note.body });
  }
  return snapshot;
}

/** Restore a prior planning state through domain commands so entity versions and tombstones remain monotonic. */
export function restoreDocument(currentInput: TripDocument, beforeInput: TripDocument, now = new Date().toISOString(), requestedActorId?: string): TripDocument {
  const current = TripDocumentSchema.parse(currentInput) as TripDocument;
  const before = TripDocumentSchema.parse(beforeInput) as TripDocument;
  if (!instant(now) || current.core.trip.id !== before.core.trip.id ||
      current.core.days.map((d) => d.id).join('\0') !== before.core.days.map((d) => d.id).join('\0'))
    throw new TypeError('Cannot restore across a different trip or day structure');
  let snapshot = current.core; let ledger: EvaluationContext['operationLedger'] = []; const actorId = resolveActorId(snapshot, requestedActorId);
  if (snapshot.trip.members.some(member => member.active && member.actorId === actorId && member.role === 'viewer')) {
    // A viewer may only undo their own private changes. Keep the live itinerary and membership,
    // including changes by editors that were not present in the operation's before-image.
    const core = restorePrivateCollections(snapshot, before.core, actorId);
    if (core === snapshot) throw new Error('UNDO_NOT_AVAILABLE');
    return TripDocumentSchema.parse({ ...current, core, revision: current.revision + 1, updatedAt: new Date(instant(now)!).toISOString() });
  }
  const apply = (payload: Record<string, unknown>) => { const made = command(snapshot, actorId, payload, ledger); snapshot = made.snapshot; ledger = made.ledger; };
  for (const visit of [...snapshot.visits]) {
    const day = snapshot.days.find((d) => d.id === visit.dayId)!;
    apply({ kind: 'deleteVisit', visitId: visit.id, expectedEntityVersion: visit.version, expectedDayVersion: day.version });
  }
  for (const place of before.core.places) {
    const existing = snapshot.places.find((p) => p.id === place.id);
    const expectedEntityVersion = existing?.version ?? snapshot.tombstones.find((t) => t.kind === 'place' && t.id === place.id)?.version ?? 0;
    apply({ kind: 'upsertPlace', placeId: place.id, expectedEntityVersion, name: place.name,
      coordinate: place.coordinate, timeZone: place.timeZone });
  }
  for (const dayBefore of before.core.days) for (const [atIndex, visitId] of dayBefore.visitIds.entries()) {
    const visit = before.core.visits.find((v) => v.id === visitId)!; const day = snapshot.days.find((d) => d.id === dayBefore.id)!;
    const existingVersion = snapshot.visits.find((v) => v.id === visit.id)?.version ??
      snapshot.tombstones.find((t) => t.kind === 'visit' && t.id === visit.id)?.version ?? 0;
    apply({ kind: 'upsertVisit', visitId: visit.id, expectedEntityVersion: existingVersion, expectedDayVersion: day.version,
      dayId: day.id, placeId: visit.placeId, atIndex, title: visit.title, timing: visit.timing, minimumStayMinutes: visit.minimumStayMinutes });
  }
  // Reconcile unscheduled pool (public, keyed by id).
  const beforePoolIds = new Set(before.core.unscheduledPlaces.map(entry => entry.id));
  for (const entry of [...snapshot.unscheduledPlaces]) if (!beforePoolIds.has(entry.id)) {
    apply({ kind: 'deleteUnscheduledPlace', unscheduledId: entry.id, expectedEntityVersion: entry.version });
  }
  for (const entry of before.core.unscheduledPlaces) {
    apply({ kind: 'upsertUnscheduledPlace', unscheduledId: entry.id,
      expectedEntityVersion: snapshotEntityVersion(snapshot, 'unscheduled-place', entry.id), placeId: entry.placeId, note: entry.note });
  }
  // Reconcile shared checklist (public).
  const beforeSharedIds = new Set(before.core.sharedChecklistItems.map(entry => entry.id));
  for (const item of [...snapshot.sharedChecklistItems]) if (!beforeSharedIds.has(item.id)) {
    apply({ kind: 'deleteSharedChecklistItem', itemId: item.id, expectedEntityVersion: item.version });
  }
  for (const item of before.core.sharedChecklistItems) {
    apply({ kind: 'upsertSharedChecklistItem', itemId: item.id,
      expectedEntityVersion: snapshotEntityVersion(snapshot, 'shared-checklist-item', item.id), category: item.category, label: item.label, checked: item.checked });
  }
  snapshot = restorePrivateCollections(snapshot, before.core, actorId);
  const preservedPlaceIds = new Set(before.core.places.map((p) => p.id));
  const pooledPlaceIds = new Set(snapshot.unscheduledPlaces.map((p) => p.placeId));
  const removedPlaces = snapshot.places.filter((p) => !preservedPlaceIds.has(p.id) && !pooledPlaceIds.has(p.id));
  if (removedPlaces.length) {
    snapshot.places = snapshot.places.filter((p) => !removedPlaces.some((removed) => removed.id === p.id));
    for (const place of removedPlaces) snapshot.tombstones.push({ kind: 'place', id: place.id, version: place.version + 1, creatorId: null });
    snapshot.trip.planningVersion += 1; snapshot.localRevision += 1;
    snapshot = validateTripSnapshot(snapshot, ctx(actorId, snapshot.trip.currency));
  }
  const restored: TripDocument = { ...structuredClone(before), core: snapshot,
    revision: Math.max(current.revision, before.revision) + 1, updatedAt: new Date(instant(now)!).toISOString() };
  TripDocumentSchema.parse(restored);
  return restored;
}
function isValidChange(value: unknown): value is PlanChange {
  return ProposalSchema.safeParse({ id: 'validation', baseRevision: 0, createdAt: '2027-01-01T00:00:00Z', expiresAt: '2027-01-02T00:00:00Z',
    summary: '', changes: [value], sources: [], validation: { status: 'DRAFT', findings: [] } }).success;
}

export function applyProposal(doc: TripDocument, proposalInput: PlanProposal, now = new Date().toISOString()): ApplyResult {
  const parsed = ProposalSchema.safeParse(proposalInput);
  if (!parsed.success || !instant(now) || instant(parsed.data.expiresAt) === undefined || instant(parsed.data.createdAt) === undefined)
    return { ok: false, document: doc, code: 'MALFORMED', findings: [{ code: 'MALFORMED', severity: 'FAIL', message: '方案数据无效。', entityId: null }], validation: validatePlan(doc, now) };
  if (parsed.data.baseRevision !== doc.revision || instant(doc.updatedAt) === undefined)
    return { ok: false, document: doc, code: 'STALE_REVISION', findings: [{ code: 'STALE_REVISION', severity: 'FAIL', message: '方案基于旧版本，请重新生成。', entityId: proposalInput.id }], validation: validatePlan(doc, now) };
  if (instant(parsed.data.expiresAt)! <= instant(now)!) return { ok: false, document: doc, code: 'STALE_REVISION', findings: [{ code: 'PROPOSAL_EXPIRED', severity: 'FAIL', message: '方案已过期。', entityId: proposalInput.id }], validation: validatePlan(doc, now) };
  const anchorFindings = protectedAnchorFindings(doc, proposalInput.changes);
  if (anchorFindings.length) return { ok: false, document: doc, code: 'PROPOSAL_REJECTED', findings: anchorFindings, validation: validatePlan(doc, now) };
  if (parsed.data.validation.status === 'CONFLICT' || parsed.data.validation.findings.some((f) => f.severity === 'FAIL'))
    return { ok: false, document: doc, code: 'PROPOSAL_REJECTED', findings: parsed.data.validation.findings.filter((f) => f.severity === 'FAIL'), validation: validatePlan(doc, now) };
  if (proposalInput.changes.some((c) => c.kind === 'setConstraints' && widensConstraints(doc.request, c.request)))
    return { ok: false, document: doc, code: 'PROPOSAL_REJECTED', findings: [{ code: 'CONSTRAINT_RELAXATION', severity: 'FAIL', message: '方案不能移除必去地点或放宽约束。', entityId: null }], validation: validatePlan(doc, now) };
  if (proposalInput.changes.some(c => c.kind === 'updateVisit' && (c.protection !== undefined || c.bufferBeforeMinutes !== undefined || c.mustVisit === false || c.booking !== undefined)))
    return { ok: false, document: doc, code: 'PROPOSAL_REJECTED', findings: [{ code: 'PROTECTION_CHANGE', severity: 'FAIL', message: '请手动更改保护设置。', entityId: null }], validation: validatePlan(doc, now) };
  if (proposalInput.changes.some(c => c.kind === 'upsertPrivateNote' || c.kind === 'deletePrivateNote' ||
      c.kind === 'upsertChecklistItem' || c.kind === 'deleteChecklistItem' ||
      c.kind === 'addUnscheduledPlace' || c.kind === 'removeUnscheduledPlace'))
    return { ok: false, document: doc, code: 'PROPOSAL_REJECTED', findings: [{ code: 'PRIVATE_CHANGE', severity: 'FAIL', message: '私人笔记、清单与候选池整理只能由用户手动操作。', entityId: null }], validation: validatePlan(doc, now) };
  if (proposalInput.changes.some((c) => (c.kind === 'removeVisit' || c.kind === 'replaceVisit' || c.kind === 'parkVisit') && (doc.visitDetails[c.visitId]?.mustVisit ||
      doc.request.mustVisit.some((name) => name.toLocaleLowerCase() === (doc.core.places.find((p) => p.id === doc.core.visits.find((v) => v.id === c.visitId)?.placeId)?.name ?? '').toLocaleLowerCase()))))
    return { ok: false, document: doc, code: 'PROPOSAL_REJECTED', findings: [{ code: 'MUST_VISIT_REMOVAL', severity: 'FAIL', message: '方案不能移除已锁定必去地点。', entityId: null }], validation: validatePlan(doc, now) };
  const result = applyChanges(doc, proposalInput.changes, now, proposalInput.baseRevision);
  if (!result.ok) return result;
  const originalIds = new Set(doc.core.visits.map(v => v.id));
  for (const previous of doc.core.visits) {
    const minimum = previous.minimumStayMinutes;
    if (minimum === null) continue;
    const retained = result.document.core.visits.find(v => v.id === previous.id);
    const samePlace = retained ? [retained].filter(v => v.placeId === previous.placeId) :
      result.document.core.visits.filter(v => !originalIds.has(v.id) && v.dayId === previous.dayId && v.placeId === previous.placeId);
    if (samePlace.some(v => v.minimumStayMinutes === null || v.minimumStayMinutes < minimum))
      return { ok: false, document: doc, code: 'PROPOSAL_REJECTED',
        findings: [{ code: 'MINIMUM_STAY_RELAXATION', severity: 'FAIL', message: '同一项活动的最低停留时长只能由用户放宽。', entityId: previous.id }],
        validation: validatePlan(doc, now) };
  }
  for (const visit of doc.core.visits.filter(v => isLocked(doc.visitDetails[v.id]?.protection))) {
    // Adding a place with a reused ID may indirectly rewrite a locked node's coordinates.
    const before = doc.core.places.find(p => p.id === visit.placeId);
    const after = result.document.core.places.find(p => p.id === visit.placeId);
    if (before?.name !== after?.name || JSON.stringify(before?.coordinate) !== JSON.stringify(after?.coordinate))
      return { ok: false, document: doc, code: 'PROPOSAL_REJECTED', findings: [{ code: 'VISIT_PROTECTED', severity: 'FAIL', message: '方案会改动已保护地点。', entityId: visit.id }], validation: validatePlan(doc, now) };
  }
  const merged = structuredClone(result.document); merged.facts.push(...proposalInput.sources.map((f) => RouteFactSchema.parse(f) as RouteFact));
  const validation = validatePlan(merged, now);
  if (validation.status === 'CONFLICT') return { ok: false, document: doc, code: 'PROPOSAL_REJECTED',
    findings: validation.findings.filter((f) => f.severity === 'FAIL'), validation: validatePlan(doc, now) };
  if (planningValues(doc) === planningValues(merged)) return { ok: false, document: doc, code: 'PROPOSAL_REJECTED',
    findings: [{ code: 'PROPOSAL_NO_EFFECT', severity: 'FAIL', message: '这份提案没有改变行程或补充新的路线依据。', entityId: null }],
    validation: validatePlan(doc, now) };
  return { ...result, document: merged, validation };
}

/** One explicit user exception lives only in memory. Never persist an unlocked intermediate snapshot. */
export function reviewWithExceptions(doc: TripDocument, proposal: PlanProposal, approved: readonly string[]): ApplyResult {
  if (!approved.length) return applyProposal(doc, proposal);
  const working = structuredClone(doc);
  for (const id of approved) {
    const detail = working.visitDetails[id];
    if (!detail || !isLocked(detail.protection)) continue;
    if (proposal.changes.some(c => (c.kind === 'removeVisit' || c.kind === 'replaceVisit' || c.kind === 'parkVisit') && c.visitId === id)) continue;
    delete detail.protection;
  }
  const checked = applyProposal(working, proposal);
  if (!checked.ok) return { ...checked, document: doc };
  for (const id of approved) {
    if (doc.visitDetails[id]?.protection && checked.document.visitDetails[id])
      writeProtection(checked.document.visitDetails[id]!, doc.visitDetails[id]!.protection!);
  }
  const validation = validatePlan(checked.document);
  if (validation.status === 'CONFLICT') return { ok: false, document: doc, code: 'PROPOSAL_REJECTED',
    findings: validation.findings.filter(f => f.severity === 'FAIL'), validation };
  return { ...checked, validation };
}
function widensConstraints(base: TripRequest, patch: Partial<TripRequest>): boolean {
  if (patch.mustVisit && base.mustVisit.some((name) => !patch.mustVisit!.includes(name))) return true;
  if (patch.maxWalkMeters !== undefined && base.maxWalkMeters !== null && (patch.maxWalkMeters === null || patch.maxWalkMeters > base.maxWalkMeters)) return true;
  if (patch.maxTransfers !== undefined && base.maxTransfers !== null && (patch.maxTransfers === null || patch.maxTransfers > base.maxTransfers)) return true;
  if (patch.totalBudgetMinor !== undefined && base.totalBudgetMinor !== null && (patch.totalBudgetMinor === null || patch.totalBudgetMinor > base.totalBudgetMinor)) return true;
  return false;
}

function planningValues(doc: TripDocument): string {
  // The public projection excludes command and entity counters, which advance even on equal-value edits.
  const { revision, updatedAt, facts, ...values } = publicDocument(TripDocumentSchema.parse(doc) as TripDocument);
  const key = (date: string | null, from: string, to: string) => JSON.stringify([date, from, to]);
  const edges = new Set<string>();
  const placeByVisit = new Map(values.core.visits.map(v => [v.id, v.placeId]));
  for (const day of values.core.days) {
    const details = values.dayDetails[day.id];
    const nodes = [details?.anchor?.id, ...day.visitIds.map(id => placeByVisit.get(id)), details?.endAnchor?.id];
    for (let i = 1; i < nodes.length; i++) if (nodes[i-1] && nodes[i]) edges.add(key(day.date, nodes[i-1]!, nodes[i]!));
  }
  const evidence = [...facts.filter(f => edges.has(key(f.applicableDate, f.fromPlaceId, f.toPlaceId))),
    ...Object.values(values.dayDetails).flatMap(day => day.legs)];
  const distinct = [...new Set(evidence.map(f => JSON.stringify(f)))].sort();
  return JSON.stringify([values, distinct]);
}
