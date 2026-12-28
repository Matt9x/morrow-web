import { parseAbsoluteInstant } from '@morrow/domain';
import type { DayDetails, RouteFact, TripDocument } from './types.ts';

/** Slots are inbound to each visit, followed by the return leg. Gaps are not routes. */
export function routeLegAt(day: DayDetails | undefined, slot: number): RouteFact | undefined {
  if (!day) return undefined;
  // Older partial days can start at the first visit, without an origin leg.
  return day.legs[day.legSlots ? day.legSlots.indexOf(slot) : slot - (day.anchor ? 0 : 1)];
}

export function reusableTransit(leg: RouteFact | undefined, from: string, to: string, date: string, departure: string | undefined, now: number) {
  return leg?.provenance === 'AMAP' && !leg.estimated && leg.mode === 'transit' && leg.durationMinutes !== null &&
    leg.fromPlaceId === from && leg.toPlaceId === to && leg.applicableDate === date &&
    leg.departureTime === (departure ?? '09:00') && (parseAbsoluteInstant(leg.retrievedAt ?? '') ?? Infinity) <= now &&
    (parseAbsoluteInstant(leg.expiresAt ?? '') ?? -Infinity) > now ? leg : undefined;
}

type Day = TripDocument['core']['days'][number];

function routeEdges(doc: TripDocument, day: Day, details: DayDetails) {
  const visits = new Map(doc.core.visits.map(visit => [visit.id, visit]));
  const places = new Map(doc.core.places.map(place => [place.id, place]));
  // Visit identity distinguishes repeated trips through the same pair of places.
  // Exclude version counters and presentation-only edits from routing inputs.
  const node = (key: string, place: Pick<TripDocument['core']['places'][number], 'id' | 'coordinate'> | null | undefined,
    arrival?: string, depart?: string) => place && ({
      id: place.id, key: [key, place.id, place.coordinate?.latitude, place.coordinate?.longitude, place.coordinate?.crs, arrival, depart],
    });
  const nodes = [
    node('start', details.anchor, undefined, doc.request.dailyStart),
    ...day.visitIds.map(id => {
      const visit = visits.get(id)!;
      return node('visit:' + id, places.get(visit.placeId), visit.timing?.arrival, visit.timing?.depart);
    }),
    node('end', details.endAnchor, doc.request.dailyEnd),
  ];
  return nodes.slice(1).map((to, slot) => {
    const from = nodes[slot];
    return from && to ? { slot, key: JSON.stringify([from.key, to.key]), fromPlaceId: from.id, toPlaceId: to.id } : null;
  });
}

type Pair = Pick<RouteFact, 'fromPlaceId' | 'toPlaceId'>;
const pairKey = (date: string | null, edge: Pair) => JSON.stringify([date, edge.fromPlaceId, edge.toPlaceId]);
const slotKey = (leg: RouteFact) => JSON.stringify([pairKey(leg.applicableDate, leg), leg.mode, leg.departureTime]);

/** Re-index untouched edges in the new order. Never assign a surviving leg to a gap. */
export function invalidateRouteFacts(before: TripDocument, doc: TripDocument, changedDays: Set<string>): void {
  const removed = new Set<string>();
  const retained = new Set<string>();
  for (const day of before.core.days) {
    if (!changedDays.has(day.id)) continue;
    const previous = before.dayDetails[day.id];
    const details = doc.dayDetails[day.id];
    if (!previous || !details || (!previous.legs.length && !doc.facts.length)) continue;
    const oldEdges = routeEdges(before, day, previous);
    const next = doc.core.days.find(current => current.id === day.id)!;
    const newEdges = routeEdges(doc, next, details);
    const slots = new Map(newEdges.flatMap(edge => edge ? [[edge.key, edge.slot] as const] : []));
    const drop = (edge: Pair) => {
      removed.add(pairKey(day.date, edge));
      removed.add(pairKey(null, edge));
    };
    for (const edge of oldEdges) if (edge && !slots.has(edge.key)) drop(edge);
    const kept: { slot: number; leg: RouteFact }[] = [];
    previous.legs.forEach((leg, index) => {
      const edge = oldEdges[previous.legSlots?.[index] ?? index + (previous.anchor ? 0 : 1)];
      const slot = edge && slots.get(edge.key);
      if (slot == null || !edge || edge.fromPlaceId !== leg.fromPlaceId || edge.toPlaceId !== leg.toPlaceId) {
        drop(leg);
        return;
      }
      kept.push({ slot, leg });
      retained.add(slotKey(leg));
    });
    kept.sort((a, b) => a.slot - b.slot);
    const updated = { ...details, legs: kept.map(item => item.leg) };
    if (kept.some((item, i) => item.slot !== i)) updated.legSlots = kept.map(item => item.slot);
    else delete updated.legSlots;
    doc.dayDetails[day.id] = updated;
  }
  doc.facts = doc.facts.filter(fact => !removed.has(pairKey(fact.applicableDate, fact)) || retained.has(slotKey(fact)));
}
