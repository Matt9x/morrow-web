import type { ActorTripView, ActorPreference, Day, DomainErrorCode, EntityKind, EntityRef, Evaluation, EvaluationContext, ManualCommand,
  OperationReceipt, PrivateChecklistItem, PrivateNote, SavedBefore, SharedChecklistItem, StoredOperation, TripPreference, TripSnapshot, UnscheduledPlace } from './types.ts';
import { DEFAULT_CURRENCY, DEFAULT_TIME_ZONE, PRIVATE_SCOPED_KINDS } from './types.ts';
import { canonicalJson, cloneJson, DomainValidationError, validateCommand, validateContext, validateTripSnapshot } from './validation.ts';

const rejected = (code: DomainErrorCode): Evaluation => ({ status: 'REJECTED', code });
const activeMember = (snapshot: TripSnapshot, actorId: string) => snapshot.trip.members.find((member) => member.actorId === actorId && member.active);
const canEditPublic = (snapshot: TripSnapshot, actorId: string) => {
  const member = activeMember(snapshot, actorId);
  return member?.role === 'owner' || member?.role === 'editor';
};
/** Private-scoped kinds are keyed by (creatorId, id); every other kind by id. */
const isPrivateKind = (kind: EntityKind): boolean => PRIVATE_SCOPED_KINDS.has(kind);
const scopedKey = (kind: EntityKind, id: string, creatorId: string | null): string =>
  isPrivateKind(kind) ? `${creatorId ?? ''}\u0000${id}` : id;
const findTombstone = (snapshot: TripSnapshot, kind: EntityKind, id: string, creatorId: string | null = null) =>
  snapshot.tombstones.find((entry) => entry.kind === kind && entry.id === id &&
    (!isPrivateKind(kind) || entry.creatorId === creatorId));
const getItems = (snapshot: TripSnapshot, kind: EntityKind): Array<{ id: string; version: number; creatorId?: string }> => {
  switch (kind) {
    case 'day': return snapshot.days;
    case 'place': return snapshot.places;
    case 'visit': return snapshot.visits;
    case 'private-note': return snapshot.privateNotes;
    case 'unscheduled-place': return snapshot.unscheduledPlaces;
    case 'trip-preference': return snapshot.tripPreferences;
    case 'actor-preference': return snapshot.actorPreferences;
    case 'shared-checklist-item': return snapshot.sharedChecklistItems;
    case 'private-checklist-item': return snapshot.privateChecklistItems;
  }
};
const findItem = (snapshot: TripSnapshot, kind: EntityKind, id: string, creatorId: string | null = null) =>
  getItems(snapshot, kind).find((entry) => entry.id === id &&
    (!isPrivateKind(kind) || (entry as { creatorId?: string }).creatorId === creatorId));
const entityVersion = (snapshot: TripSnapshot, kind: EntityKind, id: string, creatorId: string | null = null) =>
  findItem(snapshot, kind, id, creatorId)?.version ?? findTombstone(snapshot, kind, id, creatorId)?.version ?? 0;
const removeTombstone = (snapshot: TripSnapshot, kind: EntityKind, id: string) => {
  snapshot.tombstones = snapshot.tombstones.filter((entry) => entry.kind !== kind || entry.id !== id);
};
const removePrivateTombstone = (snapshot: TripSnapshot, kind: EntityKind, id: string, creatorId: string) => {
  snapshot.tombstones = snapshot.tombstones.filter((entry) => entry.kind !== kind || entry.id !== id || entry.creatorId !== creatorId);
};
const replaceById = <T extends { id: string }>(items: T[], item: T) => {
  const index = items.findIndex((entry) => entry.id === item.id);
  if (index === -1) items.push(item); else items[index] = item;
};
const removeById = <T extends { id: string }>(items: T[], id: string) => {
  const index = items.findIndex((entry) => entry.id === id);
  if (index !== -1) items.splice(index, 1);
};
/** Replace within a creator-scoped collection, matching on (creatorId, id). */
const replaceScoped = <T extends { id: string; creatorId: string }>(items: T[], item: T) => {
  const index = items.findIndex((entry) => entry.id === item.id && entry.creatorId === item.creatorId);
  if (index === -1) items.push(item); else items[index] = item;
};
const removeScoped = <T extends { id: string; creatorId: string }>(items: T[], id: string, creatorId: string) => {
  const index = items.findIndex((entry) => entry.id === id && entry.creatorId === creatorId);
  if (index !== -1) items.splice(index, 1);
};
/** Replace within a collection whose records are unique by id, except that
 *  actor-private collections are unique by (creatorId, id). */
const replaceEntity = (snapshot: TripSnapshot, kind: EntityKind, item: { id: string; creatorId?: string }): void => {
  const target = item as { id: string; creatorId?: string };
  switch (kind) {
    case 'day': replaceById(snapshot.days, item as Day); break;
    case 'place': replaceById(snapshot.places, item as never); break;
    case 'visit': replaceById(snapshot.visits, item as never); break;
    case 'unscheduled-place': replaceById(snapshot.unscheduledPlaces, item as UnscheduledPlace); break;
    case 'trip-preference': replaceById(snapshot.tripPreferences, item as TripPreference); break;
    case 'shared-checklist-item': replaceById(snapshot.sharedChecklistItems, item as SharedChecklistItem); break;
    case 'private-note': replaceScoped(snapshot.privateNotes, item as PrivateNote); break;
    case 'actor-preference': replaceScoped(snapshot.actorPreferences, item as ActorPreference); break;
    case 'private-checklist-item': replaceScoped(snapshot.privateChecklistItems, item as never); break;
  }
  void target;
};
/** Remove an entity by kind, honouring creator scoping for private kinds. */
const removeEntity = (snapshot: TripSnapshot, kind: EntityKind, id: string, creatorId: string | null): void => {
  switch (kind) {
    case 'day': removeById(snapshot.days, id); break;
    case 'place': removeById(snapshot.places, id); break;
    case 'visit': removeById(snapshot.visits, id); break;
    case 'unscheduled-place': removeById(snapshot.unscheduledPlaces, id); break;
    case 'trip-preference': removeById(snapshot.tripPreferences, id); break;
    case 'shared-checklist-item': removeById(snapshot.sharedChecklistItems, id); break;
    case 'private-note': removeScoped(snapshot.privateNotes, id, creatorId!); break;
    case 'actor-preference': removeScoped(snapshot.actorPreferences, id, creatorId!); break;
    case 'private-checklist-item': removeScoped(snapshot.privateChecklistItems, id, creatorId!); break;
  }
};
const saved = (snapshot: TripSnapshot, kind: EntityKind, id: string, creatorId: string | null = null): SavedBefore => ({
  kind, id, creatorId, value: cloneJson((findItem(snapshot, kind, id, creatorId) ?? null) as SavedBefore['value']),
});
function currentVersion(snapshot: TripSnapshot, kind: EntityKind, id: string, creatorId: string | null = null): number {
  return entityVersion(snapshot, kind, id, creatorId);
}
function makeReceipt(snapshot: TripSnapshot, actorId: string, opId: string, kind: string, undoOf: string | null,
  privateRevision: number | null = null): OperationReceipt {
  return { tripId: snapshot.trip.id, actorId, opId, kind,
    planningVersion: privateRevision === null ? snapshot.trip.planningVersion : null, privateRevision, undoOf };
}
function makeOperation(snapshot: TripSnapshot, actorId: string, opId: string, commandText: string, kind: string,
  before: SavedBefore[], after: EntityRef[], undoOf: string | null = null,
  privateRevision: number | null = null): StoredOperation {
  const receipt = makeReceipt(snapshot, actorId, opId, kind, undoOf, privateRevision);
  return { tripId: snapshot.trip.id, actorId, opId, canonicalCommand: commandText, receipt,
    before: cloneJson(before), after: after.map((target) => ({ ...target, version: currentVersion(snapshot, target.kind, target.id, target.creatorId) })) };
}
function operationFor(context: EvaluationContext, tripId: string, actorId: string, opId: string): StoredOperation | undefined {
  return context.operationLedger.find((entry) => entry.tripId === tripId && entry.actorId === actorId && entry.opId === opId);
}
function finish(next: TripSnapshot, operation: StoredOperation, context: EvaluationContext): Evaluation {
  try { validateTripSnapshot(next, context); } catch { return rejected('INVALID_INPUT'); }
  return { status: 'TRANSITION', next: cloneJson(next), pendingOperation: cloneJson(operation) };
}
function nextVersion(snapshot: TripSnapshot, kind: EntityKind, id: string, creatorId: string | null = null): number { return currentVersion(snapshot, kind, id, creatorId) + 1; }
function validateNewContext(context: EvaluationContext) {
  try { validateContext(context); return true; } catch { return false; }
}

/** Commands that touch only actor-private state (or create the trip). They carry
 *  no expectedPlanningVersion and advance privateRevision instead of
 *  planningVersion. */
const PRIVATE_COMMANDS: ReadonlySet<string> = new Set<string>([
  'createTrip', 'upsertPrivateNote', 'deletePrivateNote',
  'upsertActorPreference', 'deleteActorPreference',
  'upsertPrivateChecklistItem', 'deletePrivateChecklistItem',
]);

export function evaluateCommand(snapshotInput: TripSnapshot | null, commandInput: ManualCommand, context: EvaluationContext): Evaluation {
  if (!validateNewContext(context)) return rejected('INVALID_INPUT');
  let command: ManualCommand;
  try { command = validateCommand(commandInput, context); } catch (error) {
    return rejected(error instanceof DomainValidationError ? error.code : 'INVALID_INPUT');
  }
  const actorId = context.actorId;
  let snapshot: TripSnapshot | null = null;
  if (snapshotInput !== null) {
    try { snapshot = validateTripSnapshot(snapshotInput, context); } catch { return rejected('INVALID_INPUT'); }
  }
  if (snapshot === null) {
    if (command.kind !== 'createTrip') return rejected('NOT_FOUND');
    if (command.expectedMembershipVersion !== 0) return rejected('CONFLICT');
  } else {
    if (snapshot.trip.id !== command.tripId) return rejected('NOT_FOUND');
    const member = activeMember(snapshot, actorId);
    if (!member) return rejected('NOT_AUTHORIZED');
    const privateCommand = PRIVATE_COMMANDS.has(command.kind);
    if (!privateCommand && command.kind !== 'createTrip' && !canEditPublic(snapshot, actorId)) return rejected('NOT_AUTHORIZED');
    if (command.kind !== 'createTrip' && command.expectedMembershipVersion !== snapshot.trip.membershipVersion) return rejected('CONFLICT');
  }
  let canonicalCommand: string;
  try { canonicalCommand = canonicalJson({ tripId: command.tripId, actorId, command }); } catch { return rejected('INVALID_INPUT'); }
  const existing = operationFor(context, command.tripId, actorId, command.opId);
  if (existing) return existing.canonicalCommand === canonicalCommand ? { status: 'REPLAY', receipt: cloneJson(existing.receipt) } : rejected('OP_ID_CONFLICT');
  if (command.kind === 'createTrip') {
    if (snapshot !== null) return rejected('CONFLICT');
    const trip = { id: command.tripId, creatorId: actorId, ownerId: actorId, title: command.title,
      currency: command.currency ?? command.budget?.currency ?? DEFAULT_CURRENCY, timeZone: command.timeZone ?? DEFAULT_TIME_ZONE,
      planningVersion: 0, membershipVersion: 0, members: [{ actorId, role: 'owner' as const, active: true }], budget: cloneJson(command.budget) };
    const next: TripSnapshot = { schemaVersion: 2, localRevision: 1, trip, days: [], places: [], visits: [], privateNotes: [],
      unscheduledPlaces: [], tripPreferences: [], actorPreferences: [], sharedChecklistItems: [], privateChecklistItems: [],
      privateRevisions: [{ actorId, revision: 0 }], tombstones: [] };
    const operation = makeOperation(next, actorId, command.opId, canonicalCommand, command.kind, [], []);
    return finish(next, operation, context);
  }
  if (!snapshot) return rejected('NOT_FOUND');
  const next = cloneJson(snapshot);
  const before: SavedBefore[] = [];
  const targets: EntityRef[] = [];
  let privateRevision: number | null = null;
  const expectEntityVersion = (kind: EntityKind, id: string, expected: number, creatorId: string | null = null) => currentVersion(snapshot!, kind, id, creatorId) === expected;
  const publicCas = PRIVATE_COMMANDS.has(command.kind) ||
    (command as { expectedPlanningVersion?: number }).expectedPlanningVersion === snapshot.trip.planningVersion;
  if (!publicCas) return rejected('CONFLICT');
  const saveTarget = (kind: EntityKind, id: string, creatorId: string | null = null) => {
    before.push(saved(snapshot!, kind, id, creatorId)); targets.push({ kind, id, creatorId });
  };
  switch (command.kind) {
    case 'addDay': {
      if (next.days.some((day) => day.id === command.dayId)) return rejected('CONFLICT');
      if (!expectEntityVersion('day', command.dayId, 0)) return rejected('CONFLICT');
      saveTarget('day', command.dayId);
      next.days.push({ id: command.dayId, tripId: next.trip.id, version: nextVersion(snapshot, 'day', command.dayId),
        date: command.date, timeZone: command.timeZone, visitIds: [] });
      removeTombstone(next, 'day', command.dayId);
      break;
    }
    case 'upsertPlace': {
      if (!expectEntityVersion('place', command.placeId, command.expectedEntityVersion)) return rejected('CONFLICT');
      saveTarget('place', command.placeId);
      const version = nextVersion(snapshot, 'place', command.placeId);
      replaceById(next.places, { id: command.placeId, tripId: next.trip.id, version, name: command.name,
        coordinate: cloneJson(command.coordinate), timeZone: command.timeZone });
      removeTombstone(next, 'place', command.placeId);
      break;
    }
    case 'upsertVisit': {
      const day = snapshot.days.find((entry) => entry.id === command.dayId);
      const place = snapshot.places.find((entry) => entry.id === command.placeId);
      if (!day || !place) return rejected('NOT_FOUND');
      if (day.version !== command.expectedDayVersion || !expectEntityVersion('visit', command.visitId, command.expectedEntityVersion)) return rejected('CONFLICT');
      const current = snapshot.visits.find((entry) => entry.id === command.visitId);
      const index = day.visitIds.indexOf(command.visitId);
      if (current && (current.dayId !== command.dayId || index !== command.atIndex)) return rejected('CONFLICT');
      if (!current && (command.atIndex > day.visitIds.length || snapshot.visits.some((entry) => entry.id === command.visitId))) return rejected('CONFLICT');
      saveTarget('visit', command.visitId); saveTarget('day', day.id);
      const nextDay = next.days.find((entry) => entry.id === day.id)!;
      if (!current) nextDay.visitIds.splice(command.atIndex, 0, command.visitId);
      nextDay.version += 1;
      replaceById(next.visits, { id: command.visitId, tripId: next.trip.id, version: nextVersion(snapshot, 'visit', command.visitId),
        creatorId: current?.creatorId ?? actorId, dayId: command.dayId, placeId: command.placeId, title: command.title,
        timing: cloneJson(command.timing), minimumStayMinutes: command.minimumStayMinutes });
      removeTombstone(next, 'visit', command.visitId);
      break;
    }
    case 'moveVisit': {
      const visit = snapshot.visits.find((entry) => entry.id === command.visitId);
      const source = visit && snapshot.days.find((entry) => entry.id === visit.dayId);
      const target = snapshot.days.find((entry) => entry.id === command.targetDayId);
      if (!visit || !source || !target) return rejected('NOT_FOUND');
      if (visit.version !== command.expectedEntityVersion || source.version !== command.expectedSourceDayVersion || target.version !== command.expectedTargetDayVersion) return rejected('CONFLICT');
      const sourceIndex = source.visitIds.indexOf(visit.id);
      if (sourceIndex === -1) return rejected('INVALID_INPUT');
      const targetAfterRemoval = source.id === target.id ? source.visitIds.filter((id) => id !== visit.id) : target.visitIds;
      if (command.atIndex > targetAfterRemoval.length) return rejected('INVALID_INPUT');
      saveTarget('visit', visit.id); saveTarget('day', source.id);
      if (target.id !== source.id) saveTarget('day', target.id);
      const nextSource = next.days.find((entry) => entry.id === source.id)!;
      const nextTarget = next.days.find((entry) => entry.id === target.id)!;
      nextSource.visitIds.splice(sourceIndex, 1);
      if (source.id === target.id) nextSource.visitIds.splice(command.atIndex, 0, visit.id);
      else nextTarget.visitIds.splice(command.atIndex, 0, visit.id);
      nextSource.version += 1;
      if (source.id !== target.id) nextTarget.version += 1;
      replaceById(next.visits, { ...cloneJson(visit), version: visit.version + 1, dayId: target.id, timing: cloneJson(command.timing) });
      break;
    }
    case 'deleteVisit': {
      const visit = snapshot.visits.find((entry) => entry.id === command.visitId);
      const day = visit && snapshot.days.find((entry) => entry.id === visit.dayId);
      if (!visit || !day) return rejected('NOT_FOUND');
      if (visit.version !== command.expectedEntityVersion || day.version !== command.expectedDayVersion) return rejected('CONFLICT');
      saveTarget('visit', visit.id); saveTarget('day', day.id);
      const nextDay = next.days.find((entry) => entry.id === day.id)!;
      nextDay.visitIds = nextDay.visitIds.filter((id) => id !== visit.id); nextDay.version += 1;
      removeById(next.visits, visit.id);
      next.tombstones.push({ kind: 'visit', id: visit.id, version: visit.version + 1, creatorId: visit.creatorId });
      break;
    }
    case 'upsertPrivateNote': {
      const current = findItem(snapshot, 'private-note', command.noteId, actorId) as PrivateNote | undefined;
      if (!expectEntityVersion('private-note', command.noteId, command.expectedEntityVersion, actorId)) return rejected('CONFLICT');
      if (command.visitId !== null && !snapshot.visits.some((entry) => entry.id === command.visitId) && !findTombstone(snapshot, 'visit', command.visitId)) return rejected('NOT_FOUND');
      saveTarget('private-note', command.noteId, actorId);
      const note: PrivateNote = { id: command.noteId, tripId: next.trip.id, version: nextVersion(snapshot, 'private-note', command.noteId, actorId),
        creatorId: current?.creatorId ?? actorId, visitId: command.visitId, body: command.body };
      const noteIndex = next.privateNotes.findIndex((entry) => entry.id === command.noteId && entry.creatorId === actorId);
      if (noteIndex === -1) next.privateNotes.push(note); else next.privateNotes[noteIndex] = note;
      removePrivateTombstone(next, 'private-note', command.noteId, actorId);
      privateRevision = advancePrivateRevision(next, actorId);
      break;
    }
    case 'deletePrivateNote': {
      const note = findItem(snapshot, 'private-note', command.noteId, actorId) as PrivateNote | undefined;
      if (!note) return rejected('NOT_FOUND');
      if (note.version !== command.expectedEntityVersion) return rejected('CONFLICT');
      saveTarget('private-note', note.id, actorId);
      next.privateNotes = next.privateNotes.filter((entry) => entry.id !== note.id || entry.creatorId !== actorId);
      next.tombstones.push({ kind: 'private-note', id: note.id, version: note.version + 1, creatorId: note.creatorId });
      privateRevision = advancePrivateRevision(next, actorId);
      break;
    }
    case 'parkVisit': {
      // Move a visit out of its day into the unscheduled pool. The visit is
      // deleted and its place is preserved, so shortening a trip never destroys
      // a place the traveller already chose.
      const visit = snapshot.visits.find((entry) => entry.id === command.visitId);
      const day = visit && snapshot.days.find((entry) => entry.id === visit.dayId);
      if (!visit || !day) return rejected('NOT_FOUND');
      if (visit.version !== command.expectedEntityVersion || day.version !== command.expectedDayVersion) return rejected('CONFLICT');
      if (snapshot.unscheduledPlaces.some((entry) => entry.id === command.unscheduledId) ||
          !expectEntityVersion('unscheduled-place', command.unscheduledId, 0)) return rejected('CONFLICT');
      saveTarget('visit', visit.id); saveTarget('day', day.id); saveTarget('unscheduled-place', command.unscheduledId);
      const nextDay = next.days.find((entry) => entry.id === day.id)!;
      nextDay.visitIds = nextDay.visitIds.filter((id) => id !== visit.id); nextDay.version += 1;
      removeById(next.visits, visit.id);
      next.tombstones.push({ kind: 'visit', id: visit.id, version: visit.version + 1, creatorId: visit.creatorId });
      next.unscheduledPlaces.push({ id: command.unscheduledId, tripId: next.trip.id,
        version: nextVersion(snapshot, 'unscheduled-place', command.unscheduledId),
        creatorId: actorId, placeId: visit.placeId, note: command.note });
      removeTombstone(next, 'unscheduled-place', command.unscheduledId);
      break;
    }
    case 'schedulePlace': {
      // Assign a pooled place to a day, creating a visit and consuming the entry.
      const unscheduled = snapshot.unscheduledPlaces.find((entry) => entry.id === command.unscheduledId);
      const day = snapshot.days.find((entry) => entry.id === command.dayId);
      if (!unscheduled || !day) return rejected('NOT_FOUND');
      if (unscheduled.version !== command.expectedUnscheduledVersion || day.version !== command.expectedDayVersion) return rejected('CONFLICT');
      if (command.atIndex > day.visitIds.length) return rejected('INVALID_INPUT');
      if (snapshot.visits.some((entry) => entry.id === command.visitId) ||
          !expectEntityVersion('visit', command.visitId, 0)) return rejected('CONFLICT');
      saveTarget('unscheduled-place', unscheduled.id, unscheduled.creatorId);
      saveTarget('day', day.id); saveTarget('visit', command.visitId);
      const nextDay = next.days.find((entry) => entry.id === day.id)!;
      nextDay.visitIds.splice(command.atIndex, 0, command.visitId); nextDay.version += 1;
      replaceById(next.visits, { id: command.visitId, tripId: next.trip.id,
        version: nextVersion(snapshot, 'visit', command.visitId), creatorId: actorId,
        dayId: command.dayId, placeId: unscheduled.placeId, title: command.title,
        timing: cloneJson(command.timing), minimumStayMinutes: command.minimumStayMinutes });
      removeById(next.unscheduledPlaces, unscheduled.id);
      next.tombstones.push({ kind: 'unscheduled-place', id: unscheduled.id,
        version: unscheduled.version + 1, creatorId: unscheduled.creatorId });
      removeTombstone(next, 'visit', command.visitId);
      break;
    }
    case 'upsertUnscheduledPlace': {
      const current = findItem(snapshot, 'unscheduled-place', command.unscheduledId) as UnscheduledPlace | undefined;
      if (!expectEntityVersion('unscheduled-place', command.unscheduledId, command.expectedEntityVersion)) return rejected('CONFLICT');
      if (!snapshot.places.some((entry) => entry.id === command.placeId)) return rejected('NOT_FOUND');
      saveTarget('unscheduled-place', command.unscheduledId);
      const entry: UnscheduledPlace = {
        id: command.unscheduledId, tripId: next.trip.id, version: nextVersion(snapshot, 'unscheduled-place', command.unscheduledId),
        creatorId: current?.creatorId ?? actorId, placeId: command.placeId, note: command.note,
      };
      replaceById(next.unscheduledPlaces, entry);
      removeTombstone(next, 'unscheduled-place', command.unscheduledId);
      break;
    }
    case 'deleteUnscheduledPlace': {
      const current = findItem(snapshot, 'unscheduled-place', command.unscheduledId) as UnscheduledPlace | undefined;
      if (!current) return rejected('NOT_FOUND');
      if (current.version !== command.expectedEntityVersion) return rejected('CONFLICT');
      saveTarget('unscheduled-place', current.id);
      removeById(next.unscheduledPlaces, current.id);
      next.tombstones.push({ kind: 'unscheduled-place', id: current.id, version: current.version + 1, creatorId: current.creatorId });
      break;
    }
    case 'upsertTripPreference': {
      if (!expectEntityVersion('trip-preference', command.preferenceId, command.expectedEntityVersion)) return rejected('CONFLICT');
      // One record per dimension keeps "the current preference" unambiguous.
      const clash = snapshot.tripPreferences.find((entry) => entry.dimension === command.dimension && entry.id !== command.preferenceId);
      if (clash) return rejected('CONFLICT');
      saveTarget('trip-preference', command.preferenceId);
      replaceById(next.tripPreferences, { id: command.preferenceId, tripId: next.trip.id,
        version: nextVersion(snapshot, 'trip-preference', command.preferenceId), creatorId: actorId,
        dimension: command.dimension, values: [...command.values] });
      removeTombstone(next, 'trip-preference', command.preferenceId);
      break;
    }
    case 'deleteTripPreference': {
      const preference = snapshot.tripPreferences.find((entry) => entry.id === command.preferenceId);
      if (!preference) return rejected('NOT_FOUND');
      if (preference.version !== command.expectedEntityVersion) return rejected('CONFLICT');
      saveTarget('trip-preference', preference.id);
      removeById(next.tripPreferences, preference.id);
      next.tombstones.push({ kind: 'trip-preference', id: preference.id, version: preference.version + 1, creatorId: null });
      break;
    }
    case 'upsertActorPreference': {
      const current = findItem(snapshot, 'actor-preference', command.preferenceId, actorId) as ActorPreference | undefined;
      if (!expectEntityVersion('actor-preference', command.preferenceId, command.expectedEntityVersion, actorId)) return rejected('CONFLICT');
      const clash = snapshot.actorPreferences.find((entry) => entry.creatorId === actorId &&
        entry.dimension === command.dimension && entry.id !== command.preferenceId);
      if (clash) return rejected('CONFLICT');
      saveTarget('actor-preference', command.preferenceId, actorId);
      replaceScoped(next.actorPreferences, { id: command.preferenceId, tripId: next.trip.id,
        version: nextVersion(snapshot, 'actor-preference', command.preferenceId, actorId),
        creatorId: current?.creatorId ?? actorId, dimension: command.dimension, values: [...command.values] });
      removePrivateTombstone(next, 'actor-preference', command.preferenceId, actorId);
      privateRevision = advancePrivateRevision(next, actorId);
      break;
    }
    case 'deleteActorPreference': {
      const preference = findItem(snapshot, 'actor-preference', command.preferenceId, actorId) as ActorPreference | undefined;
      if (!preference) return rejected('NOT_FOUND');
      if (preference.version !== command.expectedEntityVersion) return rejected('CONFLICT');
      saveTarget('actor-preference', preference.id, actorId);
      removeScoped(next.actorPreferences, preference.id, actorId);
      next.tombstones.push({ kind: 'actor-preference', id: preference.id, version: preference.version + 1, creatorId: actorId });
      privateRevision = advancePrivateRevision(next, actorId);
      break;
    }
    case 'upsertSharedChecklistItem': {
      if (!expectEntityVersion('shared-checklist-item', command.itemId, command.expectedEntityVersion)) return rejected('CONFLICT');
      const clash = snapshot.sharedChecklistItems.find((entry) => entry.category === command.category &&
        entry.label === command.label && entry.id !== command.itemId);
      if (clash) return rejected('CONFLICT');
      saveTarget('shared-checklist-item', command.itemId);
      replaceById(next.sharedChecklistItems, { id: command.itemId, tripId: next.trip.id,
        version: nextVersion(snapshot, 'shared-checklist-item', command.itemId), creatorId: actorId,
        category: command.category, label: command.label, checked: command.checked });
      removeTombstone(next, 'shared-checklist-item', command.itemId);
      break;
    }
    case 'deleteSharedChecklistItem': {
      const item = snapshot.sharedChecklistItems.find((entry) => entry.id === command.itemId);
      if (!item) return rejected('NOT_FOUND');
      if (item.version !== command.expectedEntityVersion) return rejected('CONFLICT');
      saveTarget('shared-checklist-item', item.id);
      removeById(next.sharedChecklistItems, item.id);
      next.tombstones.push({ kind: 'shared-checklist-item', id: item.id, version: item.version + 1, creatorId: null });
      break;
    }
    case 'upsertPrivateChecklistItem': {
      const current = findItem(snapshot, 'private-checklist-item', command.itemId, actorId) as PrivateChecklistItem | undefined;
      if (!expectEntityVersion('private-checklist-item', command.itemId, command.expectedEntityVersion, actorId)) return rejected('CONFLICT');
      const clash = snapshot.privateChecklistItems.find((entry) => entry.creatorId === actorId &&
        entry.category === command.category && entry.label === command.label && entry.id !== command.itemId);
      if (clash) return rejected('CONFLICT');
      saveTarget('private-checklist-item', command.itemId, actorId);
      replaceScoped(next.privateChecklistItems, { id: command.itemId, tripId: next.trip.id,
        version: nextVersion(snapshot, 'private-checklist-item', command.itemId, actorId),
        creatorId: current?.creatorId ?? actorId, category: command.category, label: command.label, checked: command.checked });
      removePrivateTombstone(next, 'private-checklist-item', command.itemId, actorId);
      privateRevision = advancePrivateRevision(next, actorId);
      break;
    }
    case 'deletePrivateChecklistItem': {
      const item = findItem(snapshot, 'private-checklist-item', command.itemId, actorId) as PrivateChecklistItem | undefined;
      if (!item) return rejected('NOT_FOUND');
      if (item.version !== command.expectedEntityVersion) return rejected('CONFLICT');
      saveTarget('private-checklist-item', item.id, actorId);
      removeScoped(next.privateChecklistItems, item.id, actorId);
      next.tombstones.push({ kind: 'private-checklist-item', id: item.id, version: item.version + 1, creatorId: actorId });
      privateRevision = advancePrivateRevision(next, actorId);
      break;
    }
  }
  next.localRevision += 1;
  if (privateRevision === null) next.trip.planningVersion += 1;
  const operation = makeOperation(next, actorId, command.opId, canonicalCommand, command.kind, before, targets, null, privateRevision);
  return finish(next, operation, context);
}

function advancePrivateRevision(snapshot: TripSnapshot, actorId: string): number {
  const entry = snapshot.privateRevisions.find((revision) => revision.actorId === actorId);
  if (entry) { entry.revision += 1; return entry.revision; }
  snapshot.privateRevisions.push({ actorId, revision: 1 });
  return 1;
}

export function evaluateUndo(snapshotInput: TripSnapshot, originalOpId: string, undoOpId: string, context: EvaluationContext): Evaluation {
  if (!validateNewContext(context) || typeof originalOpId !== 'string' || !originalOpId || typeof undoOpId !== 'string' || !undoOpId) return rejected('INVALID_INPUT');
  let snapshot: TripSnapshot;
  try { snapshot = validateTripSnapshot(snapshotInput, context); } catch { return rejected('INVALID_INPUT'); }
  const actorId = context.actorId;
  const member = activeMember(snapshot, actorId);
  if (!member) return rejected('NOT_AUTHORIZED');
  const original = operationFor(context, snapshot.trip.id, actorId, originalOpId);
  if (!original || original.after.length === 0 || original.receipt.undoOf !== null) return rejected('UNDO_NOT_AVAILABLE');
  if (original.after.some((target) => !isPrivateKind(target.kind)) && !canEditPublic(snapshot, actorId)) return rejected('NOT_AUTHORIZED');
  const undoCommand = { kind: 'undo', tripId: snapshot.trip.id, actorId, originalOpId, undoOpId };
  const canonicalCommand = canonicalJson(undoCommand);
  const replay = operationFor(context, snapshot.trip.id, actorId, undoOpId);
  if (replay) return replay.canonicalCommand === canonicalCommand ? { status: 'REPLAY', receipt: cloneJson(replay.receipt) } : rejected('OP_ID_CONFLICT');
  if (context.operationLedger.some((entry) => entry.tripId === snapshot.trip.id && entry.actorId === actorId && entry.receipt.undoOf === originalOpId)) return rejected('UNDO_NOT_AVAILABLE');
  for (const target of original.after) if (currentVersion(snapshot, target.kind, target.id, target.creatorId) !== target.version) return rejected('CONFLICT');
  const next = cloneJson(snapshot);
  const before = original.after.map((target) => saved(snapshot, target.kind, target.id, target.creatorId));
  const targets: EntityRef[] = original.after.map(({ kind, id, creatorId }) => ({ kind, id, creatorId }));
  const privateTouched = targets.some((target) => isPrivateKind(target.kind));
  for (const previous of original.before) {
    const version = nextVersion(snapshot, previous.kind, previous.id, previous.creatorId);
    if (isPrivateKind(previous.kind)) removePrivateTombstone(next, previous.kind, previous.id, previous.creatorId!);
    else removeTombstone(next, previous.kind, previous.id);
    if (previous.value === null) {
      removeEntity(next, previous.kind, previous.id, previous.creatorId);
      next.tombstones.push({ kind: previous.kind, id: previous.id, version, creatorId: previous.creatorId });
    } else {
      const restored = { ...cloneJson(previous.value), version };
      replaceEntity(next, previous.kind, restored as { id: string; creatorId?: string });
    }
  }
  next.localRevision += 1;
  if (privateTouched) advancePrivateRevision(next, actorId); else next.trip.planningVersion += 1;
  let checked: TripSnapshot;
  try { checked = validateTripSnapshot(next, context); } catch { return rejected('CONFLICT'); }
  const operation = makeOperation(checked, actorId, undoOpId, canonicalCommand, 'undo', before, targets, originalOpId,
    privateTouched ? checked.privateRevisions.find((entry) => entry.actorId === actorId)!.revision : null);
  return finish(checked, operation, context);
}

export function actorViewForInternal(snapshot: TripSnapshot, context: EvaluationContext): ActorTripView {
  const actorId = context.actorId;
  return {
    trip: cloneJson(snapshot.trip), days: cloneJson(snapshot.days), places: cloneJson(snapshot.places), visits: cloneJson(snapshot.visits),
    unscheduledPlaces: cloneJson(snapshot.unscheduledPlaces),
    tripPreferences: cloneJson(snapshot.tripPreferences),
    sharedChecklistItems: cloneJson(snapshot.sharedChecklistItems),
    ownPrivateNotes: cloneJson(snapshot.privateNotes.filter((note) => note.creatorId === actorId)),
    ownPrivateRevision: snapshot.privateRevisions.find((entry) => entry.actorId === actorId)?.revision ?? 0,
    ownActorPreferences: cloneJson(snapshot.actorPreferences.filter((entry) => entry.creatorId === actorId)),
    ownPrivateChecklistItems: cloneJson(snapshot.privateChecklistItems.filter((entry) => entry.creatorId === actorId)),
  };
}
