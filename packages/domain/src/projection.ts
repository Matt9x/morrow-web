import type { ActorTripView, EvaluationContext, PeerTripView, TripSnapshot } from './types.ts';
import { validateTripSnapshot } from './validation.ts';

function safeSnapshot(snapshot: TripSnapshot, context: EvaluationContext): TripSnapshot {
  // Validation checks the context and returns a detached deep copy.
  const checked = validateTripSnapshot(snapshot, context);
  if (!checked.trip.members.some((member) => member.actorId === context.actorId && member.active)) throw new TypeError('NOT_AUTHORIZED');
  return checked;
}

/** Explicit whitelist shared by both projections. New fields are private by default. */
function sharedFields(checked: TripSnapshot): PeerTripView {
  const { trip, days, places, visits, unscheduledPlaces, tripPreferences, sharedChecklistItems } = checked;
  return { trip, days, places, visits, unscheduledPlaces, tripPreferences, sharedChecklistItems };
}

export function projectPeerTrip(snapshot: TripSnapshot, context: EvaluationContext): PeerTripView {
  return sharedFields(safeSnapshot(snapshot, context));
}

export function projectActorTrip(snapshot: TripSnapshot, context: EvaluationContext): ActorTripView {
  const checked = safeSnapshot(snapshot, context);
  const { actorId } = context;
  return {
    ...sharedFields(checked),
    ownPrivateNotes: checked.privateNotes.filter(note => note.creatorId === actorId),
    ownPrivateRevision: checked.privateRevisions.find(entry => entry.actorId === actorId)?.revision ?? 0,
    ownActorPreferences: checked.actorPreferences.filter(entry => entry.creatorId === actorId),
    ownPrivateChecklistItems: checked.privateChecklistItems.filter(entry => entry.creatorId === actorId),
  };
}
