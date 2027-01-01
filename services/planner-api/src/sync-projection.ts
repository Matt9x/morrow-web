import { PRIVATE_SCOPED_KINDS, projectActorTrip, type StoredOperation } from '@morrow/domain';
import { currencyDefinition, TripDocumentSchema, type TripDocument } from '@morrow/web-core';
import type { PlannerStorage, StoredAgentRun, StoredTrip } from './storage.ts';
import { defaultSessionActorId, type Session } from './security.ts';

export function domainContext(doc: TripDocument, ledger: StoredOperation[], actorId: string) {
  return { actorId, operationLedger: ledger, currencyDefinitions: [currencyDefinition(doc.core.trip.currency)] };
}

export function projectForActor(stored: StoredTrip, actorOverride?: string): TripDocument {
  const doc = stored.document;
  const actorId = actorOverride ?? stored.actorId;
  const view = projectActorTrip(doc.core, domainContext(doc, stored.ledger, actorId));
  const privateKind = (kind: string) => PRIVATE_SCOPED_KINDS.has(kind as never);
  const core = {
    ...doc.core, trip: view.trip, days: view.days, places: view.places, visits: view.visits,
    unscheduledPlaces: view.unscheduledPlaces, tripPreferences: view.tripPreferences, sharedChecklistItems: view.sharedChecklistItems,
    privateNotes: view.ownPrivateNotes, actorPreferences: view.ownActorPreferences, privateChecklistItems: view.ownPrivateChecklistItems,
    privateRevisions: [{ actorId, revision: view.ownPrivateRevision }],
    tombstones: doc.core.tombstones.filter(t => !privateKind(t.kind) || t.creatorId === actorId),
  };
  const isCreator = actorId === doc.core.trip.creatorId;
  const visitDetails = Object.fromEntries(Object.entries(doc.visitDetails).map(([id, details]) => {
    if (isCreator || !details.booking) return [id, details];
    const { booking: _privateBooking, ...rest } = details;
    return [id, rest];
  }));
  return TripDocumentSchema.parse({ ...doc, core, visitDetails }) as TripDocument;
}

export function canEdit(stored: StoredTrip, actorId: string = stored.actorId): boolean {
  const member = stored.document.core.trip.members.find(m => m.actorId === actorId && m.active);
  return member?.role === 'owner' || member?.role === 'editor';
}

export type ResourceAccess = 'read' | 'write';
export type TripLookupIndex = Map<string, StoredTrip>;

/** Single-pass request-scoped index keyed by stored tripId, document.id and core.trip.id. */
export function buildTripLookupIndex(trips: Iterable<StoredTrip>): TripLookupIndex {
  const index: TripLookupIndex = new Map();
  for (const trip of trips) {
    index.set(trip.tripId, trip);
    index.set(trip.document.id, trip);
    index.set(trip.document.core.trip.id, trip);
  }
  return index;
}

/** Mirrors resolveCallerActor membership rules: active member keeps its actorId; unbound default-scope session acts as creator. */
function resolveTripActor(stored: StoredTrip, session: Session): string | null {
  const isActiveMember = stored.document.core.trip.members.some(m => m.actorId === session.actorId && m.active);
  if (isActiveMember) return session.actorId;
  if (session.actorId === defaultSessionActorId(session.ownerScope)) return stored.document.core.trip.creatorId;
  return null;
}

/** Mirrors resolveCallerActor membership rules for read-style resource checks. */
function canAccessTripDocument(stored: StoredTrip, session: Session): boolean {
  return resolveTripActor(stored, session) !== null;
}

/** Write access follows canEdit: only active owners/editors (or the unbound default-scope session acting as creator). */
function canWriteTripDocument(stored: StoredTrip, session: Session): boolean {
  const actorId = resolveTripActor(stored, session);
  return actorId !== null && canEdit(stored, actorId);
}

function findResourceTrip(ownerScope: string, tripOrDocId: string | null | undefined, storage: PlannerStorage, tripIndex?: TripLookupIndex): StoredTrip | undefined {
  if (!tripOrDocId) return undefined;
  if (tripIndex) return tripIndex.get(tripOrDocId);
  const direct = storage.getTrip(ownerScope, tripOrDocId);
  if (direct) return direct;
  return storage.listTrips(ownerScope).find(item => item.document.id === tripOrDocId || item.document.core.trip.id === tripOrDocId);
}

/**
 * Trip-bound conversations: read allows any active member; write (PUT / plan-run persistence) requires canEdit.
 * Non-trip conversation namespaces fall back to the session actorId that first recorded them.
 */
export function canAccessConversation(
  ownerScope: string, conversationId: string, session: Session, storage: PlannerStorage,
  access: ResourceAccess = 'read', tripIndex?: TripLookupIndex,
): boolean {
  const trip = findResourceTrip(ownerScope, conversationId, storage, tripIndex);
  if (trip) return access === 'write' ? canWriteTripDocument(trip, session) : canAccessTripDocument(trip, session);
  if (storage.isTripDeleted(ownerScope, conversationId)) return false;
  const conversation = storage.getConversation(ownerScope, conversationId);
  if (!conversation) return true; // New conversation namespace with no prior messages; nothing to disclose or overwrite.
  if (conversation.actorId) return conversation.actorId === session.actorId;
  return session.actorId === defaultSessionActorId(session.ownerScope);
}

/** Existing stored trip access check; unknown ids pass so new local trips can still be planned. */
export function canAccessTripResource(
  ownerScope: string, tripOrDocId: string | null | undefined, session: Session, storage: PlannerStorage,
  access: ResourceAccess = 'read', tripIndex?: TripLookupIndex,
): boolean {
  const trip = findResourceTrip(ownerScope, tripOrDocId, storage, tripIndex);
  if (!trip) return !tripOrDocId || !storage.isTripDeleted(ownerScope, tripOrDocId);
  return access === 'write' ? canWriteTripDocument(trip, session) : canAccessTripDocument(trip, session);
}

/** Trace visibility follows the owning trip's membership when known, else the session actorId that produced it. */
export function canAccessAgentRun(
  ownerScope: string, run: Pick<StoredAgentRun, 'tripId' | 'actorId'>, session: Session, storage: PlannerStorage,
  tripIndex?: TripLookupIndex,
): boolean {
  const trip = findResourceTrip(ownerScope, run.tripId, storage, tripIndex);
  if (trip) return canAccessTripDocument(trip, session);
  if (run.actorId) return run.actorId === session.actorId;
  return session.actorId === defaultSessionActorId(session.ownerScope);
}

/** Merge only the caller's own private records; never let a peer view wipe another member's private data. */
export function mergePrivateFields(storedDoc: TripDocument, incomingDoc: TripDocument, domainActorId: string): TripDocument {
  const incomingCore = incomingDoc.core;
  const privateKey = (kind: string, creatorId: string | null, id: string) => `${kind}\0${creatorId}\0${id}`;
  const tombstones = new Map<string, TripDocument['core']['tombstones'][number]>();
  for (const t of storedDoc.core.tombstones) {
    if (PRIVATE_SCOPED_KINDS.has(t.kind) && t.creatorId !== domainActorId)
      tombstones.set(privateKey(t.kind, t.creatorId, t.id), t);
  }
  for (const t of incomingCore.tombstones) {
    if (!PRIVATE_SCOPED_KINDS.has(t.kind) || t.creatorId === domainActorId)
      tombstones.set(privateKey(t.kind, t.creatorId, t.id), t);
  }
  const core = {
    ...incomingCore,
    privateNotes: [
      ...storedDoc.core.privateNotes.filter(n => n.creatorId !== domainActorId),
      ...incomingCore.privateNotes.filter(n => n.creatorId === domainActorId),
    ],
    actorPreferences: [
      ...storedDoc.core.actorPreferences.filter(n => n.creatorId !== domainActorId),
      ...incomingCore.actorPreferences.filter(n => n.creatorId === domainActorId),
    ],
    privateChecklistItems: [
      ...storedDoc.core.privateChecklistItems.filter(n => n.creatorId !== domainActorId),
      ...incomingCore.privateChecklistItems.filter(n => n.creatorId === domainActorId),
    ],
    privateRevisions: [
      ...storedDoc.core.privateRevisions.filter(r => r.actorId !== domainActorId),
      ...incomingCore.privateRevisions.filter(r => r.actorId === domainActorId),
    ],
    tombstones: [...tombstones.values()],
  };
  const liveVisitIds = new Set(incomingCore.visits.map(v => v.id));
  const visitDetails: TripDocument['visitDetails'] = Object.fromEntries(
    Object.entries(incomingDoc.visitDetails).filter(([id]) => liveVisitIds.has(id)),
  );
  const isCreator = domainActorId === storedDoc.core.trip.creatorId;
  if (!isCreator) {
    // Booking is creator-private and omitted from peer projections:
    // - Non-creators can NEVER add or overwrite booking fields.
    // - Omitting booking (as a peer view does) must never delete creator bookings either.
    for (const [visitId, details] of Object.entries(visitDetails)) {
      if (!details || !('booking' in details)) continue;
      const { booking: _ignoredForged, ...rest } = details;
      visitDetails[visitId] = rest;
    }
    for (const [visitId, details] of Object.entries(storedDoc.visitDetails)) {
      // Only keep bookings on visits that still exist in the merged itinerary (never resurrect orphan details).
      if (!details.booking || !incomingCore.visits.some(v => v.id === visitId)) continue;
      const base = visitDetails[visitId] ?? {
        mustVisit: details.mustVisit, costMinor: details.costMinor,
        internalWalkMeters: details.internalWalkMeters, openingWindow: details.openingWindow,
      };
      visitDetails[visitId] = { ...base, booking: structuredClone(details.booking) };
    }
  }
  // Creator is authoritative for booking records, including intentional deletions (never force-restored).
  return TripDocumentSchema.parse({ ...incomingDoc, core, visitDetails }) as TripDocument;
}
