import { PRIVATE_SCOPED_KINDS, projectActorTrip, type StoredOperation } from '@morrow/domain';
import { currencyDefinition, TripDocumentSchema, type TripDocument } from '@morrow/web-core';
import type { StoredTrip } from './storage.ts';
import { defaultSessionActorId, type Session } from './security.ts';

/**
 * Resolve the caller's domain actor for a stored trip (never stored.actorId):
 * - If session.actorId is an active member, use it directly.
 * - Unbound default-scope sessions (same ownerScope household/browser principal) act as THIS trip's creator
 *   per request WITHOUT mutating or persisting session.actorId, so the same browser can own many trips
 *   (each TripDocument gets its own random creatorId).
 * - Sessions explicitly bound to a non-member identity get null (403), never a silent fallback to creator.
 */
export function resolveCallerActor(stored: StoredTrip, session: Session): string | null {
  const isActiveMember = (id: string) => stored.document.core.trip.members.some(m => m.actorId === id && m.active);
  if (isActiveMember(session.actorId)) return session.actorId;
  if (session.actorId === defaultSessionActorId(session.ownerScope)) return stored.document.core.trip.creatorId;
  return null;
}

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

/** Merge only the caller's own private records; never let a peer view wipe another member's private data. */
export function mergePrivateFields(storedDoc: TripDocument, incomingDoc: TripDocument, domainActorId: string): TripDocument {
  const incomingCore = incomingDoc.core;
  const privateKey = (kind: string, creatorId: string | null, id: string) => `${kind}\0${creatorId}\0${id}`;
  const tombstones = new Map<string, TripDocument['core']['tombstones'][number]>();
  for (const t of storedDoc.core.tombstones) {
    // Public entity tombstones follow the client submission so Undo/restoreDocument can resurrect
    // a deleted public entity without an old server tombstone conflicting with the live entity.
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
