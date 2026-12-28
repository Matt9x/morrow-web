import { DEFAULT_CURRENCY, DEFAULT_TIME_ZONE, type TripSnapshot } from './types.ts';
import { cloneJson } from './validation.ts';

/** Raised when a v1 snapshot cannot be migrated because it is structurally
 *  invalid or already carries v2-only fields. */
export class SnapshotMigrationError extends Error {
  constructor(message: string) { super(message); this.name = 'SnapshotMigrationError'; }
}

const V1_KEYS = ['schemaVersion', 'localRevision', 'trip', 'days', 'places', 'visits', 'privateNotes',
  'privateRevisions', 'tombstones'] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownKeysAreExactly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
}

/** Add only missing fields. Explicit invalid values must still fail validation. */
export function withTripLocale(trip: unknown): unknown {
  if (!isPlainRecord(trip) || ('currency' in trip && 'timeZone' in trip)) return trip;
  const currency = isPlainRecord(trip.budget) ? trip.budget.currency : DEFAULT_CURRENCY;
  return { currency, timeZone: DEFAULT_TIME_ZONE, ...trip };
}

/**
 * Migrate a schemaVersion 1 snapshot to schemaVersion 2.
 *
 * Pure and non-mutating: the input is never modified, and the returned value is a
 * detached deep copy. The migration is deliberately explicit rather than
 * automatic — a store that opens a v1 database with v2 code must keep failing
 * closed, because auto-migrating a shared document would silently diverge
 * between collaborators.
 *
 * Migration is idempotent: migrating an already-v2 snapshot throws instead of
 * pretending to succeed, so callers cannot accidentally double-migrate.
 */
export function migrateSnapshotV1ToV2(value: unknown): TripSnapshot {
  if (!isPlainRecord(value)) throw new SnapshotMigrationError('snapshot must be an object');
  if (value.schemaVersion !== 1) {
    throw new SnapshotMigrationError(`expected schemaVersion 1, received ${String(value.schemaVersion)}`);
  }
  if (!ownKeysAreExactly(value, V1_KEYS)) {
    throw new SnapshotMigrationError('v1 snapshot does not carry exactly the v1 field set');
  }
  for (const key of ['days', 'places', 'visits', 'privateNotes', 'privateRevisions', 'tombstones'] as const) {
    if (!Array.isArray(value[key])) throw new SnapshotMigrationError(`${key} must be an array`);
  }
  const migrated = {
    schemaVersion: 2,
    localRevision: value.localRevision,
    trip: cloneJson(withTripLocale(value.trip)),
    days: cloneJson(value.days),
    places: cloneJson(value.places),
    visits: cloneJson(value.visits),
    privateNotes: cloneJson(value.privateNotes),
    unscheduledPlaces: [] as TripSnapshot['unscheduledPlaces'],
    tripPreferences: [] as TripSnapshot['tripPreferences'],
    actorPreferences: [] as TripSnapshot['actorPreferences'],
    sharedChecklistItems: [] as TripSnapshot['sharedChecklistItems'],
    privateChecklistItems: [] as TripSnapshot['privateChecklistItems'],
    privateRevisions: cloneJson(value.privateRevisions),
    tombstones: cloneJson(value.tombstones),
  };
  return migrated as TripSnapshot;
}

/** Downgrade is intentionally unsupported: dropping v2-only collections would
 *  silently discard user data. */
export function migrateSnapshotV2ToV1(): never {
  throw new SnapshotMigrationError('downgrade from schemaVersion 2 to 1 is not supported');
}
