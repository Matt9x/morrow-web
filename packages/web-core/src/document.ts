import { DEFAULT_CURRENCY, DEFAULT_TIME_ZONE, PRIVATE_SCOPED_KINDS, evaluateCommand, parseAbsoluteInstant, type EntityKind, type EvaluationContext, type ManualCommand, type TripLocale, type TripSnapshot } from '@morrow/domain';
import { currencyDefinition } from './trip-locale.ts';
import { TripDocumentSchema, TripRequestSchema } from './schemas.ts';
import type { BackupDocument, PlaceCandidate, RouteFact, TripDocument, TripRequest } from './types.ts';
const instant = (v: string | undefined): number | undefined => parseAbsoluteInstant(v);
export function createId(prefix = 'web'): string {
  const webCrypto = globalThis.crypto;
  if (typeof webCrypto?.randomUUID === 'function') return `${prefix}_${webCrypto.randomUUID()}`;
  if (typeof webCrypto?.getRandomValues !== 'function') throw new Error('Secure random ID generation is unavailable');
  const bytes = webCrypto.getRandomValues(new Uint8Array(16));
  return `${prefix}_${Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')}`;
}
const id = (prefix: string) => createId(prefix);
const ctx = (actorId: string, currency: string, operationLedger: EvaluationContext['operationLedger'] = []): EvaluationContext =>
  ({ actorId, operationLedger, currencyDefinitions: [currencyDefinition(currency)] });

const PRIVATE_OR_CREATE_COMMANDS = new Set<string>([
  'createTrip', 'upsertPrivateNote', 'deletePrivateNote', 'upsertActorPreference', 'deleteActorPreference',
  'upsertPrivateChecklistItem', 'deletePrivateChecklistItem',
]);

function command(snapshot: TripSnapshot | null, actorId: string, payload: Record<string, unknown>, ledger: EvaluationContext['operationLedger'] = []): { snapshot: TripSnapshot; ledger: EvaluationContext['operationLedger'] } {
  const base = { tripId: snapshot?.trip.id ?? String(payload.tripId), opId: id('op'), expectedMembershipVersion: snapshot?.trip.membershipVersion ?? 0 };
  const isPrivate = PRIVATE_OR_CREATE_COMMANDS.has(String(payload.kind));
  const full = snapshot
    ? { ...base, ...(isPrivate ? {} : { expectedPlanningVersion: snapshot.trip.planningVersion }), ...payload }
    : { ...base, ...payload };
  const result = evaluateCommand(snapshot, full as ManualCommand, ctx(actorId, snapshot?.trip.currency ?? String(payload.currency), ledger));
  if (result.status !== 'TRANSITION') throw new Error(result.status === 'REJECTED' ? `Domain rejected command: ${result.code}` : 'Unexpected command replay');
  return { snapshot: result.next, ledger: [...ledger, result.pendingOperation] };
}

/** Resolve the acting member for local commands: explicit active member wins, otherwise trip.creatorId. */
export function resolveActorId(snapshot: Pick<TripSnapshot, 'trip'>, requestedActorId?: string | null): string {
  const fallback = snapshot.trip.creatorId;
  if (!requestedActorId) return fallback;
  if (requestedActorId === fallback) return fallback;
  return snapshot.trip.members.some(member => member.actorId === requestedActorId && member.active) ? requestedActorId : fallback;
}

/** Version matching domain `currentVersion` (live entity version, else tombstone version, else 0). */
function snapshotEntityVersion(snapshot: TripSnapshot, kind: EntityKind, entityId: string, creatorId: string | null = null): number {
  const isPrivate = PRIVATE_SCOPED_KINDS.has(kind);
  const list = (kind === 'unscheduled-place' ? snapshot.unscheduledPlaces
    : kind === 'shared-checklist-item' ? snapshot.sharedChecklistItems
      : kind === 'private-checklist-item' ? snapshot.privateChecklistItems
        : kind === 'private-note' ? snapshot.privateNotes
          : kind === 'place' ? snapshot.places : []) as Array<{ id: string; version: number; creatorId?: string }>;
  const live = list.find(entry => entry.id === entityId && (!isPrivate || entry.creatorId === creatorId));
  if (live) return live.version;
  const tombstone = snapshot.tombstones.find(entry => entry.kind === kind && entry.id === entityId && (!isPrivate || entry.creatorId === creatorId));
  return tombstone?.version ?? 0;
}

function candidateForPlace(doc: TripDocument, placeId: string): PlaceCandidate {
  const existing = doc.placeDetails[placeId];
  if (existing) return existing;
  const core = doc.core.places.find(place => place.id === placeId);
  return {
    id: placeId, name: core?.name ?? placeId,
    coordinate: core?.coordinate?.crs === 'GCJ-02' ? { latitude: core.coordinate.latitude, longitude: core.coordinate.longitude, crs: 'GCJ-02' } : null,
    address: null, adcode: null, provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true,
  };
}

const blankDetails = () => ({ mustVisit: false, costMinor: null, internalWalkMeters: null, openingWindow: null });

/**
 * Shared wire-safe projection for any planning/route-estimate request leaving the browser:
 * strips booking records, private notes, actor preferences, private checklist items,
 * private revisions and private-scoped tombstones. Never mutates the caller's document.
 */
export function publicTripDocument(docInput: TripDocument): TripDocument {
  const doc = structuredClone(docInput);
  for (const details of Object.values(doc.visitDetails)) delete details.booking;
  doc.core.privateNotes = [];
  doc.core.privateChecklistItems = [];
  doc.core.privateRevisions = [];
  doc.core.actorPreferences = [];
  const privateKinds = new Set(['private-note', 'actor-preference', 'private-checklist-item']);
  doc.core.tombstones = doc.core.tombstones.filter(entry => !privateKinds.has(entry.kind));
  return doc;
}

export function createTripDocument(input: TripRequest & Partial<TripLocale>, now = new Date().toISOString()): TripDocument {
  return initializeTrip(input, now);
}

function initializeTrip(input: TripRequest & Partial<TripLocale>, now: string, original?: BackupDocument['core']['trip']): TripDocument {
  const { timeZone = DEFAULT_TIME_ZONE, currency = DEFAULT_CURRENCY, ...requestInput } = input;
  const request = TripRequestSchema.parse(requestInput) as TripRequest;
  if (!instant(now)) throw new TypeError('now must be an absolute instant');
  const tripId = id('trip'); const ownerId = id('owner'); let ledger: EvaluationContext['operationLedger'] = [];
  let made = command(null, ownerId, { kind: 'createTrip', tripId, title: original?.title ?? `${request.city} ${request.dayCount}日游`,
    budget: original?.budget ?? null, currency, timeZone, expectedMembershipVersion: 0 }, ledger); let core = made.snapshot; ledger = made.ledger;
  const dayDetails: TripDocument['dayDetails'] = {};
  for (let index = 0; index < request.dayCount; index++) {
    const [year, month, dayOfMonth] = request.startDate.split('-').map(Number);
    const date = new Date(0); date.setUTCHours(0, 0, 0, 0); date.setUTCFullYear(year!, month! - 1, dayOfMonth! + index);
    const dayDate = date.toISOString().slice(0, 10); const dayId = id('day');
    made = command(core, ownerId, { kind: 'addDay', dayId, date: dayDate, timeZone }, ledger);
    core = made.snapshot; ledger = made.ledger;
    dayDetails[dayId] = { anchor: null, endAnchor: null, legs: [] };
  }
  return { schemaVersion: 1, id: id('doc'), revision: 0, updatedAt: new Date(instant(now)!).toISOString(), confirmedDecisions: [],
    core, request, dayDetails, visitDetails: {}, placeDetails: {}, facts: [], events: [] };
}

function publicDocument(doc: TripDocument): BackupDocument {
  const { id, title, budget, currency, timeZone } = doc.core.trip;
  const core = { trip: { id, title, budget, currency, timeZone },
    days: doc.core.days.map(({ id: dayId, date, visitIds }) => ({ id: dayId, date, visitIds })),
    places: doc.core.places.map(({ id: placeId, name, coordinate, timeZone }) => ({ id: placeId, name, coordinate, timeZone })),
    visits: doc.core.visits.map(({ id: visitId, dayId, placeId, title, timing, minimumStayMinutes }) => ({ id: visitId, dayId, placeId, title, timing, minimumStayMinutes })),
    unscheduledPlaces: doc.core.unscheduledPlaces.map(u => ({ placeId: u.placeId, note: u.note ?? null })),
    sharedChecklistItems: doc.core.sharedChecklistItems.map(i => ({ category: i.category, label: i.label, checked: i.checked })) };
  return { ...doc, core };
}

/**
 * Local deep clone for non-destructive conflict resolution ("save as independent local copy"):
 * mints fresh doc/trip/day/place/visit/pool/checklist/note IDs while preserving the operator's local
 * bookings, privateNotes (visitId remapped), privateChecklistItems, actorPreferences, unscheduled pool and shared checklist.
 * Unlike exportBackup, this never leaves this device unless the user explicitly pushes the new copy.
 */
export function cloneTripDocument(docInput: TripDocument, now = new Date().toISOString()): TripDocument {
  const source = TripDocumentSchema.parse(docInput) as TripDocument;
  const timestamp = new Date(instant(now)!).toISOString();
  const out = structuredClone(source);
  const newTripId = id('trip');
  const dayMap = new Map(source.core.days.map(day => [day.id, id('day')] as const));
  const visitMap = new Map(source.core.visits.map(visit => [visit.id, id('visit')] as const));
  const placeMap = new Map<string, string>();
  const mappedPlaceId = (oldId: string): string => {
    let value = placeMap.get(oldId);
    if (!value) { value = id('place'); placeMap.set(oldId, value); }
    return value;
  };
  const remapCandidate = (candidate: TripDocument['dayDetails'][string]['anchor']) =>
    candidate ? { ...structuredClone(candidate), id: mappedPlaceId(candidate.id) } : null;
  const remapFact = (fact: RouteFact): RouteFact =>
    ({ ...structuredClone(fact), fromPlaceId: mappedPlaceId(fact.fromPlaceId), toPlaceId: mappedPlaceId(fact.toPlaceId) });

  out.id = id('doc');
  out.revision = 0;
  out.updatedAt = timestamp;
  out.core.trip = { ...out.core.trip, id: newTripId };
  out.core.localRevision = 1;
  out.core.tombstones = [];
  out.core.days = source.core.days.map(day => ({
    ...day, id: dayMap.get(day.id)!, tripId: newTripId, visitIds: day.visitIds.map(vid => visitMap.get(vid)!).filter(Boolean),
  }));
  out.core.places = source.core.places.map(place => ({ ...place, id: mappedPlaceId(place.id), tripId: newTripId }));
  out.core.visits = source.core.visits.map(visit => ({
    ...visit, id: visitMap.get(visit.id)!, tripId: newTripId, dayId: dayMap.get(visit.dayId)!, placeId: mappedPlaceId(visit.placeId),
  }));
  out.core.unscheduledPlaces = source.core.unscheduledPlaces
    .filter(entry => placeMap.has(entry.placeId) && source.core.places.some(place => place.id === entry.placeId))
    .map(entry => ({ ...entry, id: id('pool'), tripId: newTripId, placeId: mappedPlaceId(entry.placeId) }));
  out.core.sharedChecklistItems = source.core.sharedChecklistItems.map(item => ({ ...item, id: id('check'), tripId: newTripId }));
  out.core.privateChecklistItems = source.core.privateChecklistItems.map(item => ({ ...item, id: id('pcheck'), tripId: newTripId }));
  out.core.privateNotes = source.core.privateNotes.map(note => ({
    ...note, id: id('note'), tripId: newTripId,
    visitId: note.visitId ? (visitMap.get(note.visitId) ?? null) : null,
  }));
  out.core.tripPreferences = source.core.tripPreferences.map(item => ({ ...item, id: id('pref'), tripId: newTripId }));
  out.core.actorPreferences = source.core.actorPreferences.map(item => ({ ...item, id: id('apref'), tripId: newTripId }));
  // Keep privateRevisions consistent with surviving actor IDs (already member-validated by schema).

  const placeIds = new Set(out.core.places.map(place => place.id));
  const remappedPlaceDetails: TripDocument['placeDetails'] = {};
  for (const [oldKey, candidate] of Object.entries(source.placeDetails)) {
    const newKey = placeMap.get(oldKey) ?? mappedPlaceId(oldKey);
    if (placeIds.has(newKey)) remappedPlaceDetails[newKey] = { ...structuredClone(candidate), id: newKey };
  }
  for (const place of out.core.places) {
    if (!remappedPlaceDetails[place.id]) {
      remappedPlaceDetails[place.id] = {
        id: place.id, name: place.name,
        coordinate: place.coordinate ? { latitude: place.coordinate.latitude, longitude: place.coordinate.longitude, crs: 'GCJ-02' } : null,
        address: null, adcode: null, provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: place.coordinate === null,
      };
    }
  }
  out.placeDetails = remappedPlaceDetails;

  const remappedDayDetails: TripDocument['dayDetails'] = {};
  for (const day of out.core.days) {
    // Recover matching source day via new ID lookup.
    const sourceDay = source.core.days.find(item => dayMap.get(item.id) === day.id)!;
    const detail = source.dayDetails[sourceDay.id] ?? { anchor: null, endAnchor: null, legs: [] };
    remappedDayDetails[day.id] = {
      anchor: remapCandidate(detail.anchor),
      endAnchor: remapCandidate(detail.endAnchor ?? null),
      legs: detail.legs.map(remapFact),
      ...(detail.legSlots ? { legSlots: [...detail.legSlots] } : {}),
    };
  }
  out.dayDetails = remappedDayDetails;
  out.visitDetails = {};
  for (const [oldVisitId, details] of Object.entries(source.visitDetails)) {
    const newVisitId = visitMap.get(oldVisitId);
    if (newVisitId) out.visitDetails[newVisitId] = structuredClone(details); // includes booking on this local copy only
  }
  out.facts = source.facts.map(remapFact);
  out.events = source.events.map(event => ({ ...event, visitId: event.visitId ? (visitMap.get(event.visitId) ?? null) : null }));
  return TripDocumentSchema.parse(out) as TripDocument;
}

export { instant, id, ctx, command, snapshotEntityVersion, candidateForPlace, blankDetails, initializeTrip, publicDocument };
