import { currencyDefinition, readProtection } from '@morrow/web-core';
import type { PlaceCandidate, RouteFact, TripDocument } from '@morrow/web-core';

export function boundedMapSet<K, V>(map: Map<K, V>, key: K, value: V, max = 1200): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value!);
}

export function corePlaceCandidate(place: TripDocument['core']['places'][number], document: TripDocument): PlaceCandidate {
  const detail = document.placeDetails[place.id];
  if (detail) return detail;
  return {
    id: place.id, name: place.name,
    coordinate: place.coordinate?.crs === 'GCJ-02' ? { latitude: place.coordinate.latitude, longitude: place.coordinate.longitude, crs: 'GCJ-02' } : null,
    address: null, adcode: null, provenance: 'USER', retrievedAt: document.updatedAt ?? null, expiresAt: null, applicableDate: null, estimated: false,
  };
}

/** Shared cold-start prewarm for browser-direct and server planners: placeDetails, anchors, legs, facts and core places. */
export function prewarmDocumentFacts(document: TripDocument, places: Map<string, PlaceCandidate>, routes: Map<string, RouteFact>,
  factKeyFn: (route: RouteFact) => string): { placeCount: number; routeCount: number } {
  let placeCount = 0; let routeCount = 0;
  const addPlace = (place: PlaceCandidate | null | undefined) => {
    if (!place?.id) return;
    if (!places.has(place.id)) placeCount++;
    boundedMapSet(places, place.id, place);
  };
  const addRoute = (route: RouteFact | undefined) => {
    if (!route) return;
    const key = factKeyFn(route);
    if (!routes.has(key)) routeCount++;
    boundedMapSet(routes, key, route);
  };
  for (const candidate of Object.values(document.placeDetails ?? {})) addPlace(candidate);
  for (const place of document.core.places) addPlace(places.get(place.id) ?? corePlaceCandidate(place, document));
  for (const day of document.core.days) {
    const details = document.dayDetails[day.id];
    addPlace(details?.anchor); addPlace(details?.endAnchor);
    for (const leg of details?.legs ?? []) {
      addRoute(leg);
      for (const pid of [leg.fromPlaceId, leg.toPlaceId]) {
        if (places.has(pid)) continue;
        const core = document.core.places.find(p => p.id === pid);
        if (core) addPlace(corePlaceCandidate(core, document));
      }
    }
  }
  for (const fact of document.facts ?? []) addRoute(fact);
  return { placeCount, routeCount };
}

export function plannerProjection(document: TripDocument) {
  const core = document.core;
  const visitPlaceIds = new Set(core.visits.map((visit) => visit.placeId));
  for (const pooled of core.unscheduledPlaces ?? []) visitPlaceIds.add(pooled.placeId);
  for (const day of core.days) {
    const anchor = document.dayDetails[day.id]?.anchor; const end = document.dayDetails[day.id]?.endAnchor;
    if (anchor) visitPlaceIds.add(anchor.id);
    if (end) visitPlaceIds.add(end.id);
  }
  const projectedPlaces = new Map<string, PlaceCandidate>();
  for (const candidate of Object.values(document.placeDetails ?? {})) if (visitPlaceIds.has(candidate.id)) projectedPlaces.set(candidate.id, candidate);
  for (const day of core.days) {
    for (const candidate of [document.dayDetails[day.id]?.anchor, document.dayDetails[day.id]?.endAnchor]) {
      if (candidate) projectedPlaces.set(candidate.id, candidate);
    }
  }
  for (const place of core.places) {
    if (!visitPlaceIds.has(place.id)) continue;
    const existing = projectedPlaces.get(place.id);
    projectedPlaces.set(place.id, existing ?? corePlaceCandidate(place, document));
  }
  return {
    budget: document.request.totalBudgetMinor === null ? null : { amountMinor: document.request.totalBudgetMinor,
      currency: core.trip.currency, minorUnitExponent: currencyDefinition(core.trip.currency).minorUnitExponent },
    days: core.days.map(day => ({ id: day.id, date: day.date, timeZone: day.timeZone, visitIds: [...day.visitIds],
      start: document.dayDetails[day.id]?.anchor ? { id: document.dayDetails[day.id].anchor!.id, name: document.dayDetails[day.id].anchor!.name } : null,
      end: document.dayDetails[day.id]?.endAnchor ? { id: document.dayDetails[day.id].endAnchor!.id, name: document.dayDetails[day.id].endAnchor!.name } : null })),
    places: [...projectedPlaces.values()].map(place => ({ id: place.id, name: place.name,
      coordinate: place.coordinate ? { latitude: place.coordinate.latitude, longitude: place.coordinate.longitude, crs: place.coordinate.crs } : null,
      citycode: place.citycode ?? null, category: place.category ?? null, indoorOutdoor: place.indoorOutdoor ?? 'unknown',
      openingHoursText: place.openingHoursText ?? null, averageCostMinor: place.averageCostMinor ?? null })),
    visits: core.visits.map((visit) => ({ id: visit.id, dayId: visit.dayId, placeId: visit.placeId, title: visit.title,
      timing: visit.timing ? { arrival: visit.timing.arrival, depart: visit.timing.depart } : null, minimumStayMinutes: visit.minimumStayMinutes,
      costMinor: document.visitDetails[visit.id]?.costMinor ?? null,
      internalWalkMeters: document.visitDetails[visit.id]?.internalWalkMeters ?? null,
      openingWindow: document.visitDetails[visit.id]?.openingWindow ?? null,
      mustVisit: document.visitDetails[visit.id]?.mustVisit ?? false,
      protection: readProtection(document.visitDetails[visit.id]?.protection) ?? null,
      bufferBeforeMinutes: document.visitDetails[visit.id]?.bufferBeforeMinutes ?? 0 })),
    confirmedDecisions: (document.confirmedDecisions ?? []).slice(-40),
    tripPreferences: core.tripPreferences.map(item => ({ dimension: item.dimension, values: [...item.values] })),
    unscheduledPlaces: core.unscheduledPlaces.map(item => ({
      placeId: item.placeId, name: core.places.find(place => place.id === item.placeId)?.name ?? item.placeId, note: item.note ?? null,
    })),
    preferences: (document.request.preferences ?? []).slice(0, 40),
  };
}
