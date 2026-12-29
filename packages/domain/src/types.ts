export type Role = 'owner' | 'editor' | 'viewer';
export type Member = { actorId: string; role: Role; active: boolean };
export type Timing = { arrival: string; depart: string };
export type Money = { amountMinor: number; currency: string; minorUnitExponent: number };
export type Coordinate = { latitude: number; longitude: number; crs: 'WGS84' | 'GCJ-02' | 'BD-09' };
export const DEFAULT_CURRENCY = 'CNY';
export const DEFAULT_TIME_ZONE = 'Asia/Shanghai';
export type TripLocale = { currency: string; timeZone: string };
export type Trip = TripLocale & { id: string; creatorId: string; ownerId: string; title: string;
  planningVersion: number; membershipVersion: number; members: Member[]; budget: Money | null };
export type Day = { id: string; tripId: string; version: number; date: string; timeZone: string; visitIds: string[] };
export type Place = { id: string; tripId: string; version: number; name: string;
  coordinate: Coordinate | null; timeZone: string };
export type Visit = { id: string; tripId: string; version: number; creatorId: string;
  dayId: string; placeId: string; title: string; timing: Timing | null; minimumStayMinutes: number | null };
export type PrivateNote = { id: string; tripId: string; version: number; creatorId: string;
  visitId: string | null; body: string };

/** A place the traveller keeps but has not assigned to a calendar day.
 *  Shortening a trip must move overflow visits here instead of deleting them.
 *  Distinct from Visit: no timing, no position within a day. */
export type UnscheduledPlace = { id: string; tripId: string; version: number; creatorId: string;
  placeId: string; note: string | null };

/** Closed preference vocabulary. An unknown dimension or value is rejected so a
 *  typo cannot persist as a distinct preference. */
export type PreferenceDimension = 'companion' | 'pace' | 'theme' | 'place' | 'budget';

/** Trip preferences are shared and advance planningVersion.
 *  Actor preferences are creator-private and advance privateRevision. */
export type TripPreference = { id: string; tripId: string; version: number; creatorId: string;
  dimension: PreferenceDimension; values: string[] };
export type ActorPreference = TripPreference;

/** Shared checklist items are part of the peer projection and advance
 *  planningVersion. Private ones are creator-only and advance privateRevision. */
export type SharedChecklistItem = { id: string; tripId: string; version: number; creatorId: string;
  category: string; label: string; checked: boolean };
export type PrivateChecklistItem = SharedChecklistItem;

/** Entity kinds are split by their concurrency scope so that CAS semantics are
 *  never ambiguous: kinds in PRIVATE_SCOPED_KINDS are keyed by (creatorId, id)
 *  and advance the actor-private revision; every other kind is keyed by id and
 *  advances the shared planning version. */
export type EntityKind =
  | 'day' | 'place' | 'visit' | 'unscheduled-place'
  | 'private-note' | 'actor-preference' | 'private-checklist-item'
  | 'trip-preference' | 'shared-checklist-item';

export const PRIVATE_SCOPED_KINDS: ReadonlySet<EntityKind> = new Set<EntityKind>([
  'private-note', 'actor-preference', 'private-checklist-item',
]);

export type Tombstone = { kind: EntityKind; id: string; version: number; creatorId: string | null };

export type TripSnapshot = { schemaVersion: 2; localRevision: number; trip: Trip;
  days: Day[]; places: Place[]; visits: Visit[]; privateNotes: PrivateNote[];
  unscheduledPlaces: UnscheduledPlace[]; tripPreferences: TripPreference[]; actorPreferences: ActorPreference[];
  sharedChecklistItems: SharedChecklistItem[]; privateChecklistItems: PrivateChecklistItem[];
  privateRevisions: Array<{ actorId: string; revision: number }>; tombstones: Tombstone[] };

export type CommandBase = { opId: string; tripId: string; expectedMembershipVersion: number };
export type PublicBase = CommandBase & { expectedPlanningVersion: number };
export type ManualCommand =
  | (CommandBase & Partial<TripLocale> & { kind: 'createTrip'; title: string; budget: Money | null })
  | (PublicBase & { kind: 'addDay'; dayId: string; date: string; timeZone: string })
  | (PublicBase & { kind: 'upsertPlace'; placeId: string; expectedEntityVersion: number; name: string;
      coordinate: Coordinate | null; timeZone: string })
  | (PublicBase & { kind: 'upsertVisit'; visitId: string; expectedEntityVersion: number; expectedDayVersion: number;
      dayId: string; placeId: string; atIndex: number; title: string; timing: Timing | null; minimumStayMinutes: number | null })
  | (PublicBase & { kind: 'moveVisit'; visitId: string; expectedEntityVersion: number; expectedSourceDayVersion: number;
      expectedTargetDayVersion: number; targetDayId: string; atIndex: number; timing: Timing | null })
  | (PublicBase & { kind: 'deleteVisit'; visitId: string; expectedEntityVersion: number; expectedDayVersion: number })
  | (CommandBase & { kind: 'upsertPrivateNote'; noteId: string; expectedEntityVersion: number; visitId: string | null; body: string })
  | (CommandBase & { kind: 'deletePrivateNote'; noteId: string; expectedEntityVersion: number })
  /** Remove a visit from its day and keep its place in the unscheduled pool. */
  | (PublicBase & { kind: 'parkVisit'; visitId: string; expectedEntityVersion: number; expectedDayVersion: number;
      unscheduledId: string; note: string | null })
  /** Assign a pooled place to a day, creating a visit and consuming the pool entry. */
  | (PublicBase & { kind: 'schedulePlace'; unscheduledId: string; expectedUnscheduledVersion: number;
      expectedDayVersion: number; visitId: string; dayId: string; atIndex: number; title: string;
      timing: Timing | null; minimumStayMinutes: number | null })
  /** Add or update an entry in the unscheduled pool directly (for an existing place in core.places). */
  | (PublicBase & { kind: 'upsertUnscheduledPlace'; unscheduledId: string; expectedEntityVersion: number;
      placeId: string; note: string | null })
  /** Remove an unscheduled pool entry without deleting its underlying place. */
  | (PublicBase & { kind: 'deleteUnscheduledPlace'; unscheduledId: string; expectedEntityVersion: number })
  | (PublicBase & { kind: 'upsertTripPreference'; preferenceId: string; expectedEntityVersion: number;
      dimension: PreferenceDimension; values: string[] })
  | (PublicBase & { kind: 'deleteTripPreference'; preferenceId: string; expectedEntityVersion: number })
  | (CommandBase & { kind: 'upsertActorPreference'; preferenceId: string; expectedEntityVersion: number;
      dimension: PreferenceDimension; values: string[] })
  | (CommandBase & { kind: 'deleteActorPreference'; preferenceId: string; expectedEntityVersion: number })
  | (PublicBase & { kind: 'upsertSharedChecklistItem'; itemId: string; expectedEntityVersion: number;
      category: string; label: string; checked: boolean })
  | (PublicBase & { kind: 'deleteSharedChecklistItem'; itemId: string; expectedEntityVersion: number })
  | (CommandBase & { kind: 'upsertPrivateChecklistItem'; itemId: string; expectedEntityVersion: number;
      category: string; label: string; checked: boolean })
  | (CommandBase & { kind: 'deletePrivateChecklistItem'; itemId: string; expectedEntityVersion: number });

export type OperationReceipt = { tripId: string; actorId: string; opId: string; kind: string;
  planningVersion: number | null; privateRevision: number | null; undoOf: string | null };
export type EntityRef = { kind: EntityKind; id: string; creatorId: string | null };
export type SavedBefore = EntityRef & { value: Day | Place | Visit | PrivateNote | UnscheduledPlace |
  TripPreference | ActorPreference | SharedChecklistItem | PrivateChecklistItem | null };
export type StoredOperation = { tripId: string; actorId: string; opId: string; canonicalCommand: string;
  receipt: OperationReceipt; before: SavedBefore[]; after: Array<EntityRef & { version: number }> };
export type PeerTripView = { trip: Trip; days: Day[]; places: Place[]; visits: Visit[];
  unscheduledPlaces: UnscheduledPlace[]; tripPreferences: TripPreference[];
  sharedChecklistItems: SharedChecklistItem[] };
export type ActorTripView = PeerTripView & { ownPrivateNotes: PrivateNote[]; ownPrivateRevision: number;
  ownActorPreferences: ActorPreference[]; ownPrivateChecklistItems: PrivateChecklistItem[] };
export type DomainErrorCode = 'INVALID_INPUT' | 'NOT_AUTHORIZED' | 'NOT_FOUND' | 'CONFLICT' |
  'OP_ID_CONFLICT' | 'UNDO_NOT_AVAILABLE' | 'CURRENCY_UNKNOWN';
export type EvaluationContext = { actorId: string; operationLedger: readonly StoredOperation[];
  currencyDefinitions: ReadonlyArray<{ code: string; minorUnitExponent: number }> };
export type Evaluation =
  | { status: 'TRANSITION'; next: TripSnapshot; pendingOperation: StoredOperation }
  | { status: 'REPLAY'; receipt: OperationReceipt }
  | { status: 'REJECTED'; code: DomainErrorCode };

/** Selection limit per preference dimension; `null` means unlimited. */
export const PREFERENCE_SELECTION_LIMITS: Readonly<Record<PreferenceDimension, number | null>> = Object.freeze({
  companion: 1, pace: 1, theme: 3, place: 3, budget: 1,
});

/** Allowed tag ids per dimension. */
export const PREFERENCE_VALUES: Readonly<Record<PreferenceDimension, readonly string[]>> = Object.freeze({
  companion: Object.freeze(['any', 'solo', 'family', 'couple', 'friends', 'elders']),
  pace: Object.freeze(['any', 'relaxed', 'balanced', 'intensive']),
  theme: Object.freeze(['any', 'relax', 'food', 'photo', 'culture', 'family-fun', 'outdoor', 'city-life']),
  place: Object.freeze(['any', 'landmark', 'hidden-gem', 'nature', 'waterside', 'history', 'art',
    'city-walk', 'street-life', 'theme-park', 'wildlife', 'night-view', 'leisure']),
  budget: Object.freeze(['any', 'thrifty', 'practical', 'value', 'time-saving', 'premium']),
});
