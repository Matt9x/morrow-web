import { z } from 'zod';
import { isTimeZone, migrateSnapshotV1ToV2, validateTripSnapshot, withTripLocale } from '@morrow/domain';
import { currencyDefinition, isCurrency } from './trip-locale.ts';
import { readProtection } from './protection.ts';

const nonempty = z.string().trim().min(1);
const money = z.number().int().safe().nonnegative().nullable();
const protectionReason = z.enum(['booking', 'transit', 'appointment', 'completed', 'manual']);
const protectionRecord = z.object({ locked: z.boolean(), reason: protectionReason.optional() }).strict();
const legacyProtection = z.enum(['fixed', 'completed']);
const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/)
  .refine((value) => z.iso.date().safeParse(value.slice(0, 10)).success);
/** Accepts the canonical record and the v1 string form, always emitting the canonical record. */
export const ProtectionSchema = z.union([protectionRecord, legacyProtection]).transform((value) => readProtection(value)!);
const protection = ProtectionSchema;
const bufferMinutes = z.number().int().min(0).max(1440);
const fact = z.object({ provenance: z.enum(['AMAP', 'USER', 'SYNTHETIC']), retrievedAt: z.string().nullable(),
  expiresAt: z.string().nullable(), applicableDate: z.string().nullable(), estimated: z.boolean() });
export const TripRequestSchema = z.object({ city: nonempty, startDate: z.iso.date(), dayCount: z.number().int().min(1).max(7),
  people: z.number().int().min(1).max(100), hotel: z.string().nullable(), hotelCostMinor: money, totalBudgetMinor: money,
  dailyStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), dailyEnd: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  maxWalkMeters: z.number().int().nonnegative().nullable(), maxTransfers: z.number().int().nonnegative().nullable(),
  mustVisit: z.array(nonempty), preferences: z.array(z.string()), naturalLanguage: z.string() }).strict();
export const PlaceCandidateSchema = z.object({ id: nonempty, name: nonempty,
  coordinate: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), crs: z.literal('GCJ-02') }).nullable(),
  address: z.string().nullable(), adcode: z.string().nullable(), citycode: z.string().regex(/^\d{2,6}$/).optional(),
  city: z.string().max(100).nullable().optional(), category: z.string().max(300).nullable().optional(),
  typecode: z.string().max(30).nullable().optional(), openingHoursText: z.string().max(500).nullable().optional(),
  averageCostMinor: money.optional(), indoorOutdoor: z.enum(['indoor', 'outdoor', 'mixed', 'unknown']).optional(),
  distanceMeters: z.number().int().nonnegative().nullable().optional(), ...fact.shape }).strict();
export const RouteFactSchema = z.object({ fromPlaceId: nonempty, toPlaceId: nonempty, mode: z.enum(['walk', 'transit', 'drive', 'unknown']),
  departureTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  distanceMeters: z.number().int().nonnegative().nullable(), durationMinutes: z.number().int().nonnegative().nullable(),
  walkingMeters: z.number().int().nonnegative().nullable(), transfers: z.number().int().nonnegative().nullable(), fareMinor: money,
  tollsMinor: money.optional(),
  segments: z.array(z.object({ mode: z.enum(['walk', 'bus', 'subway', 'unknown']), name: nonempty,
    distanceMeters: z.number().int().nonnegative().nullable(), durationMinutes: z.number().int().nonnegative().nullable() }).strict()).optional(),
  ...fact.shape }).strict();
export const VisitDetailsSchema = z.object({ mustVisit: z.boolean(), protection: protection.optional(), bufferBeforeMinutes: bufferMinutes.optional(), costMinor: money,
  internalWalkMeters: z.number().int().nonnegative().nullable(),
  booking: z.object({ category: z.enum(['lodging', 'transit', 'activity', 'other']),
    confirmedAt: localDateTime.nullable(),
    trainCode: z.string().max(40).nullable(), remark: z.string().max(1000).nullable() }).strict().optional(),
  openingWindow: z.object({ start: z.string(), end: z.string() }).nullable() }).strict();
const changeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('replaceVisit'), visitId: nonempty, place: PlaceCandidateSchema, title: nonempty,
    timing: z.object({ arrival: z.string(), depart: z.string() }).nullable(), minimumStayMinutes: z.number().int().nonnegative().nullable(),
    costMinor: money, internalWalkMeters: z.number().int().nonnegative().nullable().optional(), openingWindow: VisitDetailsSchema.shape.openingWindow.optional() }).strict(),
  z.object({ kind: z.literal('addVisit'), dayId: nonempty, atIndex: z.number().int().nonnegative().optional(), place: PlaceCandidateSchema, title: nonempty,
    timing: z.object({ arrival: z.string(), depart: z.string() }).nullable(), minimumStayMinutes: z.number().int().nonnegative().nullable(), costMinor: money,
    mustVisit: z.boolean().optional(), internalWalkMeters: z.number().int().nonnegative().nullable().optional(),
    openingWindow: z.object({ start: z.string(), end: z.string() }).nullable().optional() }).strict(),
  z.object({ kind: z.literal('updateVisit'), visitId: nonempty, title: nonempty.optional(), protection: protection.nullable().optional(), bufferBeforeMinutes: bufferMinutes.optional(), timing: z.object({ arrival: z.string(), depart: z.string() }).nullable().optional(),
    minimumStayMinutes: z.number().int().nonnegative().nullable().optional(), costMinor: money.optional(), mustVisit: z.boolean().optional(),
    internalWalkMeters: z.number().int().nonnegative().nullable().optional(), openingWindow: z.object({ start: z.string(), end: z.string() }).nullable().optional(),
    booking: VisitDetailsSchema.shape.booking.nullable() }).strict(),
  z.object({ kind: z.literal('removeVisit'), visitId: nonempty }).strict(),
  z.object({ kind: z.literal('moveVisit'), visitId: nonempty, targetDayId: nonempty, atIndex: z.number().int().nonnegative().optional() }).strict(),
  z.object({ kind: z.literal('setConstraints'), request: TripRequestSchema.partial() }).strict(),
  z.object({ kind: z.literal('setAnchor'), dayId: nonempty, anchor: PlaceCandidateSchema.nullable(), endAnchor: PlaceCandidateSchema.nullable().optional() }).strict(),
  z.object({ kind: z.literal('replaceDayRoutes'), dayId: nonempty, legs: z.array(RouteFactSchema) }).strict(),
  z.object({ kind: z.literal('parkVisit'), visitId: nonempty, note: z.string().max(500).nullable().optional(), unscheduledId: nonempty.optional() }).strict(),
  z.object({ kind: z.literal('schedulePlace'), unscheduledId: nonempty, dayId: nonempty, atIndex: z.number().int().nonnegative().optional(),
    title: nonempty.optional(), timing: z.object({ arrival: z.string(), depart: z.string() }).nullable().optional(),
    minimumStayMinutes: z.number().int().nonnegative().nullable().optional(), costMinor: money.optional() }).strict(),
  z.object({ kind: z.literal('addUnscheduledPlace'), place: PlaceCandidateSchema, note: z.string().max(500).nullable().optional(), unscheduledId: nonempty.optional() }).strict(),
  z.object({ kind: z.literal('removeUnscheduledPlace'), unscheduledId: nonempty }).strict(),
  z.object({ kind: z.literal('upsertChecklistItem'), scope: z.enum(['shared', 'private']), itemId: nonempty.optional(),
    category: nonempty, label: nonempty, checked: z.boolean().optional() }).strict(),
  z.object({ kind: z.literal('deleteChecklistItem'), scope: z.enum(['shared', 'private']), itemId: nonempty }).strict(),
  z.object({ kind: z.literal('upsertPrivateNote'), noteId: nonempty.optional(), visitId: nonempty.nullable().optional(), body: nonempty }).strict(),
  z.object({ kind: z.literal('deletePrivateNote'), noteId: nonempty }).strict(),
]);
const commonDocumentShape = { schemaVersion: z.literal(1), id: nonempty, revision: z.number().int().nonnegative(), updatedAt: z.string(),
  confirmedDecisions: z.array(z.string()), core: z.unknown(), request: TripRequestSchema,
  dayDetails: z.record(z.string(), z.object({ anchor: PlaceCandidateSchema.nullable(), endAnchor: PlaceCandidateSchema.nullable().optional(),
    legs: z.array(RouteFactSchema), legSlots: z.array(z.number().int().nonnegative()).optional(),
  }).strict().refine(day => !day.legSlots || (day.legSlots.length === day.legs.length &&
    day.legSlots.every((slot, i, slots) => i === 0 || slot > slots[i - 1]!)))),
  visitDetails: z.record(z.string(), VisitDetailsSchema), placeDetails: z.record(z.string(), PlaceCandidateSchema).default({}), facts: z.array(RouteFactSchema),
  events: z.array(z.object({ kind: z.enum(['travel', 'stay', 'buffer']), start: z.string(), end: z.string(), visitId: z.string().nullable() }).strict()) };
// Web rows and undo snapshots are migrated in memory before validating.
// Leave the operation log and its original command fingerprints untouched.
const coreSnapshotSchema = z.unknown().transform((value, context) => {
  try {
    if (!value || typeof value !== 'object' || !('trip' in value)) throw new TypeError();
    const core = 'schemaVersion' in value && value.schemaVersion === 1 ? migrateSnapshotV1ToV2(value) : value;
    const trip = withTripLocale(core.trip);
    if (!trip || typeof trip !== 'object' || !('creatorId' in trip) || !('currency' in trip) || typeof trip.currency !== 'string') throw new TypeError();
    return validateTripSnapshot(trip === core.trip ? core : { ...core, trip }, {
      actorId: String(trip.creatorId), operationLedger: [], currencyDefinitions: [currencyDefinition(trip.currency)],
    });
  } catch {
    context.addIssue({ code: 'custom', message: 'Invalid trip snapshot.' });
    return z.NEVER;
  }
});
export const TripDocumentSchema = z.object({ ...commonDocumentShape, core: coreSnapshotSchema }).strict().superRefine((document, context) => {
  const placeIds = new Set(document.core.places.map((place) => place.id));
  for (const [key, candidate] of Object.entries(document.placeDetails)) {
    if (key !== candidate.id || !placeIds.has(key)) context.addIssue({ code: 'custom', path: ['placeDetails', key], message: 'Place candidate must match a core place ID.' });
  }
});
const backupCoreSchema = z.object({
  trip: z.preprocess(withTripLocale, z.object({ id: nonempty, title: nonempty,
    currency: z.string().refine(isCurrency), timeZone: z.string().refine(isTimeZone),
    budget: z.object({ amountMinor: z.number().int().safe(), currency: nonempty, minorUnitExponent: z.number().int().nonnegative() }).strict().nullable(),
  }).strict()),
  days: z.array(z.object({ id: nonempty, date: z.iso.date(), visitIds: z.array(nonempty) }).strict()),
  places: z.array(z.object({ id: nonempty, name: nonempty,
    coordinate: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), crs: z.enum(['WGS84', 'GCJ-02', 'BD-09']) }).strict().nullable(),
    timeZone: nonempty }).strict()),
  visits: z.array(z.object({ id: nonempty, dayId: nonempty, placeId: nonempty, title: nonempty,
    timing: z.object({ arrival: z.string(), depart: z.string() }).strict().nullable(), minimumStayMinutes: z.number().int().nonnegative().nullable() }).strict()),
  unscheduledPlaces: z.array(z.object({ placeId: nonempty, note: z.string().nullable() }).strict()).optional(),
  sharedChecklistItems: z.array(z.object({ category: nonempty, label: nonempty, checked: z.boolean() }).strict()).optional(),
}).strict().superRefine((core, context) => {
  const days = new Map(core.days.map((entry) => [entry.id, entry])); const places = new Set(core.places.map((entry) => entry.id));
  const visits = new Map(core.visits.map((entry) => [entry.id, entry]));
  if (days.size !== core.days.length || places.size !== core.places.length || visits.size !== core.visits.length) context.addIssue({ code: 'custom', message: 'Duplicate itinerary IDs.' });
  for (const day of core.days) for (const visitId of day.visitIds) {
    const visit = visits.get(visitId);
    if (!visit || visit.dayId !== day.id) context.addIssue({ code: 'custom', message: 'Invalid day-to-visit reference.' });
  }
  const orderedVisits = core.days.flatMap(day => day.visitIds);
  const ordered = new Set(orderedVisits);
  if (ordered.size !== orderedVisits.length) context.addIssue({ code: 'custom', message: 'Duplicate scheduled visit.' });
  for (const visit of core.visits) if (!days.has(visit.dayId) || !places.has(visit.placeId) || !ordered.has(visit.id))
    context.addIssue({ code: 'custom', message: 'Invalid visit reference.' });
});
const backupDocumentSchema = z.object({ ...commonDocumentShape, core: backupCoreSchema }).strict().superRefine((document, context) => {
  const placeIds = new Set(document.core.places.map((place) => place.id));
  for (const [key, candidate] of Object.entries(document.placeDetails)) {
    if (key !== candidate.id || !placeIds.has(key)) context.addIssue({ code: 'custom', path: ['placeDetails', key], message: 'Place candidate must match a backup place ID.' });
  }
});
export const ProposalSchema = z.object({ id: nonempty, baseRevision: z.number().int().nonnegative(), createdAt: z.string(), expiresAt: z.string(),
  summary: z.string(), changes: z.array(changeSchema), sources: z.array(RouteFactSchema),
  validation: z.object({ status: z.enum(['FEASIBLE', 'DRAFT', 'CONFLICT']), findings: z.array(z.object({ code: z.string(), severity: z.enum(['FAIL', 'UNKNOWN']), message: z.string(), entityId: z.string().nullable() })) }) }).strict();
export const BackupSchema = z.object({ format: z.literal('morrow-trip-backup'), version: z.literal(1), document: backupDocumentSchema }).strict();
