import type { Coordinate, EvaluationContext, ManualCommand, Money, PreferenceDimension, TripSnapshot } from './types.ts';
import { PREFERENCE_SELECTION_LIMITS, PREFERENCE_VALUES, PRIVATE_SCOPED_KINDS } from './types.ts';
import { parseAbsoluteInstant } from './absolute-time.ts';

export class DomainValidationError extends Error {
  readonly code: 'INVALID_INPUT' | 'CURRENCY_UNKNOWN';
  constructor(code: 'INVALID_INPUT' | 'CURRENCY_UNKNOWN' = 'INVALID_INPUT') { super(code); this.code = code; }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.length !== keys.length || ownKeys.some((key) => typeof key !== 'string' || !keys.includes(key))) return false;
  return ownKeys.every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor?.enumerable === true && 'value' in descriptor;
  });
}

function string(value: unknown, allowEmpty = false): value is string {
  return typeof value === 'string' && (allowEmpty || value.trim().length > 0);
}

function safeInteger(value: unknown, min = 0): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4)); const month = Number(value.slice(5, 7)); const day = Number(value.slice(8, 10));
  if (year < 1 || month < 1 || month > 12) return false;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const lengths = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= lengths[month - 1]!;
}

export function isTimeZone(value: unknown): value is string {
  if (!string(value)) return false;
  try { new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0); return true; } catch { return false; }
}

function isMoney(value: unknown, currencies: EvaluationContext['currencyDefinitions']): value is Money | null {
  if (value === null) return true;
  if (!isRecord(value) || !exactKeys(value, ['amountMinor', 'currency', 'minorUnitExponent']) ||
      !safeInteger(value.amountMinor, Number.MIN_SAFE_INTEGER) || !string(value.currency) || !safeInteger(value.minorUnitExponent)) return false;
  const definition = currencies.find((item) => item.code === value.currency);
  if (!definition) throw new DomainValidationError('CURRENCY_UNKNOWN');
  return definition.minorUnitExponent === value.minorUnitExponent;
}

function isCoordinate(value: unknown): value is Coordinate | null {
  if (value === null) return true;
  return isRecord(value) && exactKeys(value, ['latitude', 'longitude', 'crs']) &&
    typeof value.latitude === 'number' && Number.isFinite(value.latitude) && value.latitude >= -90 && value.latitude <= 90 &&
    typeof value.longitude === 'number' && Number.isFinite(value.longitude) && value.longitude >= -180 && value.longitude <= 180 &&
    ['WGS84', 'GCJ-02', 'BD-09'].includes(String(value.crs));
}

function isTiming(value: unknown): boolean {
  if (value === null) return true;
  if (!isRecord(value) || !exactKeys(value, ['arrival', 'depart'])) return false;
  return isInstantText(value.arrival) && isInstantText(value.depart);
}

function isInstantText(value: unknown): value is string {
  return typeof value === 'string' && parseAbsoluteInstant(value) !== undefined;
}

function denseArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value) || Reflect.ownKeys(value).length !== value.length + 1) return false;
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor?.enumerable || !('value' in descriptor)) return false;
  }
  return true;
}

/** Preference values must be a dense, duplicate-free subset of the closed
 *  vocabulary for the dimension, sized within that dimension's limit. */
function isPreferenceValues(value: unknown, dimension: PreferenceDimension): value is string[] {
  if (!denseArray(value) || value.length === 0) return false;
  const allowed = PREFERENCE_VALUES[dimension];
  const limit = PREFERENCE_SELECTION_LIMITS[dimension];
  if (limit !== null && value.length > limit) return false;
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'string' || !allowed.includes(entry) || seen.has(entry)) return false;
    seen.add(entry);
  }
  return true;
}

const base = ['kind', 'tripId', 'opId', 'expectedMembershipVersion'];
const publicBase = [...base, 'expectedPlanningVersion'];
const commandKeys: Record<string, string[]> = {
  createTrip: [...base, 'title', 'budget'],
  addDay: [...publicBase, 'dayId', 'date', 'timeZone'],
  upsertPlace: [...publicBase, 'placeId', 'expectedEntityVersion', 'name', 'coordinate', 'timeZone'],
  upsertVisit: [...publicBase, 'visitId', 'expectedEntityVersion', 'expectedDayVersion', 'dayId', 'placeId', 'atIndex', 'title', 'timing', 'minimumStayMinutes'],
  moveVisit: [...publicBase, 'visitId', 'expectedEntityVersion', 'expectedSourceDayVersion', 'expectedTargetDayVersion', 'targetDayId', 'atIndex', 'timing'],
  deleteVisit: [...publicBase, 'visitId', 'expectedEntityVersion', 'expectedDayVersion'],
  upsertPrivateNote: [...base, 'noteId', 'expectedEntityVersion', 'visitId', 'body'],
  deletePrivateNote: [...base, 'noteId', 'expectedEntityVersion'],
  parkVisit: [...publicBase, 'visitId', 'expectedEntityVersion', 'expectedDayVersion', 'unscheduledId', 'note'],
  schedulePlace: [...publicBase, 'unscheduledId', 'expectedUnscheduledVersion', 'expectedDayVersion', 'visitId', 'dayId', 'atIndex', 'title', 'timing', 'minimumStayMinutes'],
  upsertUnscheduledPlace: [...publicBase, 'unscheduledId', 'expectedEntityVersion', 'placeId', 'note'],
  deleteUnscheduledPlace: [...publicBase, 'unscheduledId', 'expectedEntityVersion'],
  upsertTripPreference: [...publicBase, 'preferenceId', 'expectedEntityVersion', 'dimension', 'values'],
  deleteTripPreference: [...publicBase, 'preferenceId', 'expectedEntityVersion'],
  upsertActorPreference: [...base, 'preferenceId', 'expectedEntityVersion', 'dimension', 'values'],
  deleteActorPreference: [...base, 'preferenceId', 'expectedEntityVersion'],
  upsertSharedChecklistItem: [...publicBase, 'itemId', 'expectedEntityVersion', 'category', 'label', 'checked'],
  deleteSharedChecklistItem: [...publicBase, 'itemId', 'expectedEntityVersion'],
  upsertPrivateChecklistItem: [...base, 'itemId', 'expectedEntityVersion', 'category', 'label', 'checked'],
  deletePrivateChecklistItem: [...base, 'itemId', 'expectedEntityVersion'],
};

/** Commands that never carry expectedPlanningVersion: they either create the
 *  trip or touch only actor-private state. */
const privateOrCreate = new Set(['createTrip', 'upsertPrivateNote', 'deletePrivateNote',
  'upsertActorPreference', 'deleteActorPreference',
  'upsertPrivateChecklistItem', 'deletePrivateChecklistItem']);

export function validateCommand(value: unknown, context: EvaluationContext): ManualCommand {
  if (!isRecord(value) || typeof value.kind !== 'string') throw new DomainValidationError();
  const keys = value.kind === 'createTrip'
    ? [...commandKeys.createTrip!, ...['currency', 'timeZone'].filter(key => Object.hasOwn(value, key))]
    : commandKeys[value.kind];
  if (!keys || !exactKeys(value, keys) || !string(value.tripId) || !string(value.opId) ||
      !safeInteger(value.expectedMembershipVersion)) throw new DomainValidationError();
  if (!privateOrCreate.has(value.kind) && !safeInteger(value.expectedPlanningVersion)) throw new DomainValidationError();
  switch (value.kind) {
    case 'createTrip':
      if (!string(value.title) || !isMoney(value.budget, context.currencyDefinitions)) throw new DomainValidationError();
      if ('timeZone' in value && !isTimeZone(value.timeZone)) throw new DomainValidationError();
      if ('currency' in value && !context.currencyDefinitions.some(def => def.code === value.currency)) throw new DomainValidationError('CURRENCY_UNKNOWN');
      if (value.budget && value.currency && value.currency !== value.budget.currency) throw new DomainValidationError();
      break;
    case 'addDay':
      if (!string(value.dayId) || !isCalendarDate(value.date) || !isTimeZone(value.timeZone)) throw new DomainValidationError();
      break;
    case 'upsertPlace':
      if (!string(value.placeId) || !safeInteger(value.expectedEntityVersion) || !string(value.name) ||
          !isCoordinate(value.coordinate) || !isTimeZone(value.timeZone)) throw new DomainValidationError();
      break;
    case 'upsertVisit':
      if (!string(value.visitId) || !safeInteger(value.expectedEntityVersion) || !safeInteger(value.expectedDayVersion) ||
          !string(value.dayId) || !string(value.placeId) || !safeInteger(value.atIndex) || !string(value.title) ||
          !isTiming(value.timing) || !(value.minimumStayMinutes === null || safeInteger(value.minimumStayMinutes))) throw new DomainValidationError();
      break;
    case 'moveVisit':
      if (!string(value.visitId) || !safeInteger(value.expectedEntityVersion) || !safeInteger(value.expectedSourceDayVersion) ||
          !safeInteger(value.expectedTargetDayVersion) || !string(value.targetDayId) || !safeInteger(value.atIndex) || !isTiming(value.timing)) throw new DomainValidationError();
      break;
    case 'deleteVisit':
      if (!string(value.visitId) || !safeInteger(value.expectedEntityVersion) || !safeInteger(value.expectedDayVersion)) throw new DomainValidationError();
      break;
    case 'upsertPrivateNote':
      if (!string(value.noteId) || !safeInteger(value.expectedEntityVersion) || !(value.visitId === null || string(value.visitId)) || !string(value.body, true)) throw new DomainValidationError();
      break;
    case 'deletePrivateNote':
      if (!string(value.noteId) || !safeInteger(value.expectedEntityVersion)) throw new DomainValidationError();
      break;
    case 'parkVisit':
      if (!string(value.visitId) || !safeInteger(value.expectedEntityVersion) || !safeInteger(value.expectedDayVersion) ||
          !string(value.unscheduledId) || !(value.note === null || string(value.note, true))) throw new DomainValidationError();
      break;
    case 'schedulePlace':
      if (!string(value.unscheduledId) || !safeInteger(value.expectedUnscheduledVersion) || !safeInteger(value.expectedDayVersion) ||
          !string(value.visitId) || !string(value.dayId) || !safeInteger(value.atIndex) || !string(value.title) ||
          !isTiming(value.timing) || !(value.minimumStayMinutes === null || safeInteger(value.minimumStayMinutes))) throw new DomainValidationError();
      break;
    case 'upsertUnscheduledPlace':
      if (!string(value.unscheduledId) || !safeInteger(value.expectedEntityVersion) || !string(value.placeId) ||
          !(value.note === null || string(value.note, true))) throw new DomainValidationError();
      break;
    case 'deleteUnscheduledPlace':
      if (!string(value.unscheduledId) || !safeInteger(value.expectedEntityVersion)) throw new DomainValidationError();
      break;
    case 'upsertTripPreference':
    case 'upsertActorPreference':
      if (!string(value.preferenceId) || !safeInteger(value.expectedEntityVersion) ||
          !(typeof value.dimension === 'string' && Object.prototype.hasOwnProperty.call(PREFERENCE_VALUES, value.dimension)) ||
          !isPreferenceValues(value.values, value.dimension as PreferenceDimension)) throw new DomainValidationError();
      break;
    case 'deleteTripPreference':
    case 'deleteActorPreference':
      if (!string(value.preferenceId) || !safeInteger(value.expectedEntityVersion)) throw new DomainValidationError();
      break;
    case 'upsertSharedChecklistItem':
    case 'upsertPrivateChecklistItem':
      if (!string(value.itemId) || !safeInteger(value.expectedEntityVersion) || !string(value.category) ||
          !string(value.label) || typeof value.checked !== 'boolean') throw new DomainValidationError();
      break;
    case 'deleteSharedChecklistItem':
    case 'deletePrivateChecklistItem':
      if (!string(value.itemId) || !safeInteger(value.expectedEntityVersion)) throw new DomainValidationError();
      break;
  }
  return value as unknown as ManualCommand;
}

export function validateContext(context: EvaluationContext): void {
  if (!isRecord(context) || !string(context.actorId) || !denseArray(context.operationLedger) || !denseArray(context.currencyDefinitions)) throw new DomainValidationError();
  for (const currency of context.currencyDefinitions) {
    if (!isRecord(currency) || !exactKeys(currency, ['code', 'minorUnitExponent']) || !string(currency.code) || !safeInteger(currency.minorUnitExponent)) throw new DomainValidationError();
  }
}

export function cloneJson<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((entry) => cloneJson(entry)) as T;
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    Object.defineProperty(result, key, { value: cloneJson(entry), enumerable: true, configurable: true, writable: true });
  }
  return result as T;
}

function objectWithKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
  return isRecord(value) && exactKeys(value, keys);
}

export function validateTripSnapshot(value: unknown, context: EvaluationContext): TripSnapshot {
  validateContext(context);
  if (!isRecord(value) || !objectWithKeys(value, ['schemaVersion', 'localRevision', 'trip', 'days', 'places', 'visits',
        'privateNotes', 'unscheduledPlaces', 'tripPreferences', 'actorPreferences', 'sharedChecklistItems',
        'privateChecklistItems', 'privateRevisions', 'tombstones']) ||
      value.schemaVersion !== 2 || !safeInteger(value.localRevision, 1) || !denseArray(value.days) || !denseArray(value.places) ||
      !denseArray(value.visits) || !denseArray(value.privateNotes) || !denseArray(value.unscheduledPlaces) ||
      !denseArray(value.tripPreferences) || !denseArray(value.actorPreferences) ||
      !denseArray(value.sharedChecklistItems) || !denseArray(value.privateChecklistItems) ||
      !denseArray(value.privateRevisions) || !denseArray(value.tombstones)) throw new DomainValidationError();
  const trip = value.trip;
  if (!isRecord(trip) || !objectWithKeys(trip, ['id', 'creatorId', 'ownerId', 'title', 'planningVersion', 'membershipVersion', 'members', 'budget', 'currency', 'timeZone']) ||
      !isTimeZone(trip.timeZone) || !context.currencyDefinitions.some(def => def.code === trip.currency) ||
      !string(trip.id) || !string(trip.creatorId) || !string(trip.ownerId) || !string(trip.title) || !safeInteger(trip.planningVersion) ||
      !safeInteger(trip.membershipVersion) || !denseArray(trip.members) || !isMoney(trip.budget, context.currencyDefinitions)) throw new DomainValidationError();
  if (trip.budget && trip.budget.currency !== trip.currency) throw new DomainValidationError();
  const memberIds = new Set<string>();
  for (const member of trip.members) {
    if (!isRecord(member) || !objectWithKeys(member, ['actorId', 'role', 'active']) || !string(member.actorId) ||
        !['owner', 'editor', 'viewer'].includes(String(member.role)) || typeof member.active !== 'boolean' || memberIds.has(member.actorId)) throw new DomainValidationError();
    memberIds.add(member.actorId);
  }
  if (!memberIds.has(String(trip.ownerId)) || !memberIds.has(String(trip.creatorId))) throw new DomainValidationError();
  const ids = new Map<string, Set<string>>([['day', new Set()], ['place', new Set()], ['visit', new Set()],
    ['private-note', new Set()], ['unscheduled-place', new Set()], ['actor-preference', new Set()],
    ['private-checklist-item', new Set()], ['trip-preference', new Set()], ['shared-checklist-item', new Set()]]);
  for (const item of value.days) {
    if (!isRecord(item) || !objectWithKeys(item, ['id', 'tripId', 'version', 'date', 'timeZone', 'visitIds']) || !string(item.id) || item.tripId !== trip.id ||
        !safeInteger(item.version, 1) || !isCalendarDate(item.date) || !isTimeZone(item.timeZone) || !denseArray(item.visitIds) || item.visitIds.some((id) => !string(id))) throw new DomainValidationError();
    if (ids.get('day')!.has(item.id)) throw new DomainValidationError(); ids.get('day')!.add(item.id);
  }
  for (const item of value.places) {
    if (!isRecord(item) || !objectWithKeys(item, ['id', 'tripId', 'version', 'name', 'coordinate', 'timeZone']) || !string(item.id) || item.tripId !== trip.id ||
        !safeInteger(item.version, 1) || !string(item.name) || !isCoordinate(item.coordinate) || !isTimeZone(item.timeZone)) throw new DomainValidationError();
    if (ids.get('place')!.has(item.id)) throw new DomainValidationError(); ids.get('place')!.add(item.id);
  }
  for (const item of value.visits) {
    if (!isRecord(item) || !objectWithKeys(item, ['id', 'tripId', 'version', 'creatorId', 'dayId', 'placeId', 'title', 'timing', 'minimumStayMinutes']) ||
        !string(item.id) || item.tripId !== trip.id || !safeInteger(item.version, 1) || !memberIds.has(String(item.creatorId)) ||
        !string(item.dayId) || !string(item.placeId) || !string(item.title) || !isTiming(item.timing) || !(item.minimumStayMinutes === null || safeInteger(item.minimumStayMinutes))) throw new DomainValidationError();
    if (ids.get('visit')!.has(item.id)) throw new DomainValidationError(); ids.get('visit')!.add(item.id);
  }
  for (const item of value.privateNotes) {
    if (!isRecord(item) || !objectWithKeys(item, ['id', 'tripId', 'version', 'creatorId', 'visitId', 'body']) || !string(item.id) || item.tripId !== trip.id ||
        !safeInteger(item.version, 1) || item.creatorId !== context.actorId && !memberIds.has(String(item.creatorId)) ||
        !(item.visitId === null || string(item.visitId)) || !string(item.body, true)) throw new DomainValidationError();
    const privateKey = `${item.creatorId}\0${item.id}`;
    if (ids.get('private-note')!.has(privateKey)) throw new DomainValidationError(); ids.get('private-note')!.add(privateKey);
  }
  for (const item of value.unscheduledPlaces) {
    if (!isRecord(item) || !objectWithKeys(item, ['id', 'tripId', 'version', 'creatorId', 'placeId', 'note']) ||
        !string(item.id) || item.tripId !== trip.id || !safeInteger(item.version, 1) || !memberIds.has(String(item.creatorId)) ||
        !string(item.placeId) || !(item.note === null || string(item.note, true))) throw new DomainValidationError();
    if (!ids.get('place')!.has(String(item.placeId))) throw new DomainValidationError();
    if (ids.get('unscheduled-place')!.has(item.id)) throw new DomainValidationError(); ids.get('unscheduled-place')!.add(item.id);
  }
  const preferenceSeen = new Map<string, Set<string>>();
  const checkPreference = (item: Record<string, unknown>, kind: 'trip-preference' | 'actor-preference'): void => {
    if (!objectWithKeys(item, ['id', 'tripId', 'version', 'creatorId', 'dimension', 'values']) ||
        !string(item.id) || item.tripId !== trip.id || !safeInteger(item.version, 1) || !memberIds.has(String(item.creatorId)) ||
        typeof item.dimension !== 'string' || !Object.prototype.hasOwnProperty.call(PREFERENCE_VALUES, item.dimension) ||
        !isPreferenceValues(item.values, item.dimension as PreferenceDimension)) throw new DomainValidationError();
    const key = kind === 'actor-preference' ? `${item.creatorId}\0${item.id}` : String(item.id);
    if (ids.get(kind)!.has(key)) throw new DomainValidationError(); ids.get(kind)!.add(key);
    // One record per (owner, dimension): a second record for the same dimension
    // would make "the current preference" ambiguous.
    const owner = kind === 'actor-preference' ? String(item.creatorId) : '';
    const dims = preferenceSeen.get(owner) ?? new Set<string>();
    preferenceSeen.set(owner, dims);
    if (dims.has(String(item.dimension))) throw new DomainValidationError();
    dims.add(String(item.dimension));
  };
  for (const item of value.tripPreferences) checkPreference(item as Record<string, unknown>, 'trip-preference');
  for (const item of value.actorPreferences) checkPreference(item as Record<string, unknown>, 'actor-preference');
  const checklistSeen = new Map<string, Set<string>>();
  const checkChecklist = (item: Record<string, unknown>, kind: 'shared-checklist-item' | 'private-checklist-item'): void => {
    if (!objectWithKeys(item, ['id', 'tripId', 'version', 'creatorId', 'category', 'label', 'checked']) ||
        !string(item.id) || item.tripId !== trip.id || !safeInteger(item.version, 1) || !memberIds.has(String(item.creatorId)) ||
        !string(item.category) || !string(item.label) || typeof item.checked !== 'boolean') throw new DomainValidationError();
    const key = kind === 'private-checklist-item' ? `${item.creatorId}\0${item.id}` : String(item.id);
    if (ids.get(kind)!.has(key)) throw new DomainValidationError(); ids.get(kind)!.add(key);
    const owner = kind === 'private-checklist-item' ? String(item.creatorId) : '';
    const labels = checklistSeen.get(owner) ?? new Set<string>();
    checklistSeen.set(owner, labels);
    const labelKey = `${item.category}\0${item.label}`;
    if (labels.has(labelKey)) throw new DomainValidationError();
    labels.add(labelKey);
  };
  for (const item of value.sharedChecklistItems) checkChecklist(item as Record<string, unknown>, 'shared-checklist-item');
  for (const item of value.privateChecklistItems) checkChecklist(item as Record<string, unknown>, 'private-checklist-item');
  const seenVisitOrder = new Set<string>();
  for (const day of value.days as Array<Record<string, unknown>>) {
    for (const visitId of day.visitIds as string[]) {
      if (seenVisitOrder.has(visitId)) throw new DomainValidationError();
      seenVisitOrder.add(visitId);
      const visit = (value.visits as Array<Record<string, unknown>>).find((candidate) => candidate.id === visitId);
      if (!visit || visit.dayId !== day.id) throw new DomainValidationError();
    }
  }
  for (const visit of value.visits as Array<Record<string, unknown>>) {
    if (!ids.get('day')!.has(String(visit.dayId)) || !ids.get('place')!.has(String(visit.placeId)) || !seenVisitOrder.has(String(visit.id))) throw new DomainValidationError();
  }
  for (const note of value.privateNotes as Array<Record<string, unknown>>) {
    if (note.visitId !== null && !ids.get('visit')!.has(String(note.visitId)) && !value.tombstones.some((t) => isRecord(t) && t.kind === 'visit' && t.id === note.visitId)) throw new DomainValidationError();
  }
  const tombstoneKeys = new Set<string>();
  const allKinds = ['day', 'place', 'visit', 'unscheduled-place', 'private-note', 'actor-preference',
    'private-checklist-item', 'trip-preference', 'shared-checklist-item'];
  for (const tombstone of value.tombstones) {
    if (!isRecord(tombstone) || !objectWithKeys(tombstone, ['kind', 'id', 'version', 'creatorId']) ||
        !allKinds.includes(String(tombstone.kind)) || !string(tombstone.id) || !safeInteger(tombstone.version, 1) ||
        !(tombstone.creatorId === null || string(tombstone.creatorId))) throw new DomainValidationError();
    const privateScoped = PRIVATE_SCOPED_KINDS.has(tombstone.kind as never);
    const key = privateScoped ? `${tombstone.kind}\0${tombstone.creatorId}\0${tombstone.id}` : `${tombstone.kind}\0${tombstone.id}`;
    const activeKey = privateScoped ? `${tombstone.creatorId}\0${tombstone.id}` : tombstone.id;
    if (tombstoneKeys.has(key) || ids.get(String(tombstone.kind))!.has(activeKey)) throw new DomainValidationError();
    if (privateScoped && !string(tombstone.creatorId)) throw new DomainValidationError();
    tombstoneKeys.add(key);
  }
  const revisionActors = new Set<string>();
  for (const entry of value.privateRevisions) {
    if (!isRecord(entry) || !objectWithKeys(entry, ['actorId', 'revision']) || !memberIds.has(String(entry.actorId)) || !safeInteger(entry.revision) || revisionActors.has(String(entry.actorId))) throw new DomainValidationError();
    revisionActors.add(String(entry.actorId));
  }
  return cloneJson(value) as unknown as TripSnapshot;
}

export function canonicalJson(value: unknown): string {
  const active = new Set<object>();
  function visit(item: unknown): string {
    if (item === null) return 'null';
    if (typeof item === 'string' || typeof item === 'boolean') return JSON.stringify(item);
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) throw new DomainValidationError();
      return Object.is(item, -0) ? '0' : JSON.stringify(item);
    }
    if (typeof item !== 'object') throw new DomainValidationError();
    if (active.has(item)) throw new DomainValidationError();
    active.add(item);
    let result: string;
    if (Array.isArray(item)) {
      if (!denseArray(item)) throw new DomainValidationError();
      result = `[${item.map(visit).join(',')}]`;
    } else {
      if (!isRecord(item)) throw new DomainValidationError();
      const keys = Object.keys(item).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
      result = `{${keys.map((key) => `${JSON.stringify(key)}:${visit(item[key])}`).join(',')}}`;
    }
    active.delete(item);
    return result;
  }
  return visit(value);
}
