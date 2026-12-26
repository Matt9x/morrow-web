import type { ActorTripView, EvaluationContext, PeerTripView, TripSnapshot } from './types.ts';
import { actorViewForInternal } from './commands.ts';
import { cloneJson, validateContext, validateTripSnapshot } from './validation.ts';

function safeSnapshot(snapshot: TripSnapshot, context: EvaluationContext): TripSnapshot {
  validateContext(context);
  const checked = validateTripSnapshot(snapshot, context);
  if (!checked.trip.members.some((member) => member.actorId === context.actorId && member.active)) throw new TypeError('NOT_AUTHORIZED');
  return checked;
}

/** Peer projection is an explicit field whitelist: actor-private preferences and
 *  private checklist items never appear here, and new fields default to not
 *  shared. */
export function projectPeerTrip(snapshot: TripSnapshot, context: EvaluationContext): PeerTripView {
  const checked = safeSnapshot(snapshot, context);
  return {
    trip: cloneJson(checked.trip),
    days: cloneJson(checked.days),
    places: cloneJson(checked.places),
    visits: cloneJson(checked.visits),
    unscheduledPlaces: cloneJson(checked.unscheduledPlaces),
    tripPreferences: cloneJson(checked.tripPreferences),
    sharedChecklistItems: cloneJson(checked.sharedChecklistItems),
  };
}

export function projectActorTrip(snapshot: TripSnapshot, context: EvaluationContext): ActorTripView {
  return actorViewForInternal(safeSnapshot(snapshot, context), context);
}
