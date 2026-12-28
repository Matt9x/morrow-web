import { PRIVATE_SCOPED_KINDS, projectActorTrip, type StoredOperation } from '@morrow/domain';
import { currencyDefinition, TripDocumentSchema, type TripDocument } from '@morrow/web-core';
import type { StoredTrip } from './storage.ts';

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

export function canEdit(stored: StoredTrip): boolean {
  const member = stored.document.core.trip.members.find(m => m.actorId === stored.actorId && m.active);
  return member?.role === 'owner' || member?.role === 'editor';
}

/** Merge only the caller's own private records; never let a peer view wipe another member's private data. */
export function mergePrivateFields(storedDoc: TripDocument, incomingDoc: TripDocument, domainActorId: string): TripDocument {
  const incomingCore = incomingDoc.core;
  const privateKey = (kind: string, creatorId: string | null, id: string) => `${kind}\0${creatorId}\0${id}`;
  const tombstones = new Map<string, TripDocument['core']['tombstones'][number]>();
  for (const t of storedDoc.core.tombstones) {
    if (!PRIVATE_SCOPED_KINDS.has(t.kind) || t.creatorId !== domainActorId)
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
  const visitDetails: TripDocument['visitDetails'] = { ...incomingDoc.visitDetails };
  for (const [visitId, details] of Object.entries(storedDoc.visitDetails)) {
    if (details.booking && visitDetails[visitId] && !visitDetails[visitId]!.booking) {
      visitDetails[visitId] = { ...visitDetails[visitId]!, booking: structuredClone(details.booking) };
    }
  }
  return TripDocumentSchema.parse({ ...incomingDoc, core, visitDetails }) as TripDocument;
}
