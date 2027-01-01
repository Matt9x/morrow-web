import type { TripSnapshot } from '@morrow/domain';

export type Provenance = 'AMAP' | 'USER' | 'SYNTHETIC';
export type FactProvenance = { provenance: Provenance; retrievedAt: string | null; expiresAt: string | null;
  applicableDate: string | null; estimated: boolean };
export type IndoorOutdoor = 'indoor' | 'outdoor' | 'mixed' | 'unknown';
export type PlaceCandidate = FactProvenance & { id: string; name: string;
  coordinate: { latitude: number; longitude: number; crs: 'GCJ-02' } | null; address: string | null; adcode: string | null; citycode?: string;
  /** AMap POI metadata (extensions=all), optional so older stored documents remain valid. */
  city?: string | null; category?: string | null; typecode?: string | null; openingHoursText?: string | null;
  averageCostMinor?: number | null; indoorOutdoor?: IndoorOutdoor; distanceMeters?: number | null };
export type RouteFact = FactProvenance & { fromPlaceId: string; toPlaceId: string; departureTime?: string;
  mode: 'walk' | 'transit' | 'drive' | 'unknown'; distanceMeters: number | null; durationMinutes: number | null;
  walkingMeters: number | null; transfers: number | null; fareMinor: number | null;
  /** Driving tolls per vehicle only. Never a full taxi/fuel fare and never multiplied by passenger count. */
  tollsMinor?: number | null;
  segments?: Array<{ mode: 'walk' | 'bus' | 'subway' | 'unknown'; name: string; distanceMeters: number | null; durationMinutes: number | null }> };

export type TripRequest = { city: string; startDate: string; dayCount: number; people: number; hotel: string | null;
  hotelCostMinor: number | null; totalBudgetMinor: number | null; dailyStart: string; dailyEnd: string;
  maxWalkMeters: number | null; maxTransfers: number | null; mustVisit: string[]; preferences: string[]; naturalLanguage: string };
export type ProtectionReason = 'booking' | 'transit' | 'appointment' | 'completed' | 'manual';
/** Canonical protection record. `locked` makes the activity a hard anchor for rule checks. */
export type Protection = { locked: boolean; reason?: ProtectionReason };
/** v1 shape still readable from older IndexedDB rows and JSON backups; normalized on read. */
export type LegacyProtection = 'fixed' | 'completed';
export type ProtectionInput = Protection | LegacyProtection;
export type VisitDetails = { mustVisit: boolean; costMinor: number | null; internalWalkMeters: number | null;
  protection?: Protection; bufferBeforeMinutes?: number;
  /** Creator-private booking metadata. Planner inputs must project explicit fields and omit this record. */
  booking?: BookingDetails;
  openingWindow: { start: string; end: string } | null };
export type BookingDetails = { category: 'lodging' | 'transit' | 'activity' | 'other';
  confirmedAt: string | null; trainCode: string | null; remark: string | null };
export type DayDetails = { anchor: PlaceCandidate | null; endAnchor?: PlaceCandidate | null; legs: RouteFact[];
  /** Positions in the full itinerary for a partially invalidated route. Omitted for dense legs. */
  legSlots?: number[] };
export type PlanEvent = { kind: 'travel' | 'stay' | 'buffer'; start: string; end: string; visitId: string | null };

export type PlanChange =
  | { kind: 'addVisit'; dayId: string; atIndex?: number; place: PlaceCandidate; title: string; timing: { arrival: string; depart: string } | null;
      minimumStayMinutes: number | null; costMinor: number | null; mustVisit?: boolean; internalWalkMeters?: number | null;
      openingWindow?: { start: string; end: string } | null }
  | { kind: 'replaceVisit'; visitId: string; place: PlaceCandidate; title: string; timing: { arrival: string; depart: string } | null;
      minimumStayMinutes: number | null; costMinor: number | null; internalWalkMeters?: number | null; openingWindow?: VisitDetails['openingWindow'] }
  | { kind: 'updateVisit'; visitId: string; title?: string; timing?: { arrival: string; depart: string } | null;
      protection?: ProtectionInput | null; bufferBeforeMinutes?: number;
      minimumStayMinutes?: number | null; costMinor?: number | null; mustVisit?: boolean; internalWalkMeters?: number | null;
      openingWindow?: { start: string; end: string } | null; booking?: BookingDetails | null }
  | { kind: 'removeVisit'; visitId: string }
  | { kind: 'moveVisit'; visitId: string; targetDayId: string; atIndex?: number }
  | { kind: 'setConstraints'; request: Partial<TripRequest> }
  | { kind: 'setAnchor'; dayId: string; anchor: PlaceCandidate | null; endAnchor?: PlaceCandidate | null }
  | { kind: 'replaceDayRoutes'; dayId: string; legs: RouteFact[] }
  | { kind: 'parkVisit'; visitId: string; note?: string | null; unscheduledId?: string }
  | { kind: 'schedulePlace'; unscheduledId: string; dayId: string; atIndex?: number; title?: string;
      timing?: { arrival: string; depart: string } | null; minimumStayMinutes?: number | null; costMinor?: number | null }
  | { kind: 'addUnscheduledPlace'; place: PlaceCandidate; note?: string | null; unscheduledId?: string }
  | { kind: 'removeUnscheduledPlace'; unscheduledId: string }
  | { kind: 'upsertChecklistItem'; scope: 'shared' | 'private'; itemId?: string; category: string; label: string; checked?: boolean }
  | { kind: 'deleteChecklistItem'; scope: 'shared' | 'private'; itemId: string }
  | { kind: 'upsertPrivateNote'; noteId?: string; visitId?: string | null; body: string }
  | { kind: 'deletePrivateNote'; noteId: string };

export type MarkdownExportOptions = { includeSharedChecklist?: boolean; includeUnscheduledPlaces?: boolean };

export type ValidationFinding = { code: string; severity: 'FAIL' | 'UNKNOWN'; message: string; entityId: string | null };
/** Direct user decision about one activity anchor; never produced by the model. */
export type SetStopProtectionCommand = { kind: 'SET_STOP_PROTECTION'; visitId: string; locked: boolean; reason?: ProtectionReason };
export type ValidationResult = { status: 'FEASIBLE' | 'DRAFT' | 'CONFLICT'; findings: ValidationFinding[] };
export type ProposalValidation = ValidationResult;
export type PlanProposal = { id: string; baseRevision: number; createdAt: string; expiresAt: string; summary: string;
  changes: PlanChange[]; sources: RouteFact[]; validation: ValidationResult };
export type TripDocument = { schemaVersion: 1; id: string; revision: number; updatedAt: string;
  confirmedDecisions: string[]; core: TripSnapshot; request: TripRequest;
  dayDetails: Record<string, DayDetails>; visitDetails: Record<string, VisitDetails>; placeDetails: Record<string, PlaceCandidate>;
  facts: RouteFact[]; events: PlanEvent[] };
export type ApplyErrorCode = 'STALE_REVISION' | 'MALFORMED' | 'BATCH_FAILED' | 'PROPOSAL_REJECTED' | 'STRUCTURAL_CHANGE_UNSUPPORTED';
export type ApplyResult = { ok: true; document: TripDocument; validation: ValidationResult } |
  { ok: false; document: TripDocument; code: ApplyErrorCode; findings: ValidationFinding[]; validation: ValidationResult };
export type BackupCore = { trip: Pick<TripSnapshot['trip'], 'id' | 'title' | 'budget' | 'currency' | 'timeZone'>;
  days: Array<{ id: string; date: string; visitIds: string[] }>;
  places: Array<{ id: string; name: string; coordinate: TripSnapshot['places'][number]['coordinate']; timeZone: string }>;
  visits: Array<{ id: string; dayId: string; placeId: string; title: string; timing: TripSnapshot['visits'][number]['timing']; minimumStayMinutes: number | null }>;
  unscheduledPlaces?: Array<{ placeId: string; note: string | null }>;
  sharedChecklistItems?: Array<{ category: string; label: string; checked: boolean }> };
export type BackupDocument = Omit<TripDocument, 'core'> & { core: BackupCore };
export type Backup = { format: 'morrow-trip-backup'; version: 1; document: BackupDocument };
