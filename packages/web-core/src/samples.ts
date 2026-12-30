import { DEFAULT_TIME_ZONE } from '@morrow/domain';
import { localInstant } from './trip-locale.ts';
import { samplePlaces } from './sample-places.ts';
import { TripDocumentSchema } from './schemas.ts';
import type { PlanChange, RouteFact, TripDocument } from './types.ts';
import { createTripDocument } from './document.ts';
import { applyChanges } from './mutations.ts';

export function createSampleTrip(city = '杭州', days = 3, now = new Date().toISOString()): TripDocument {
  if (!Object.hasOwn(samplePlaces, city) || ![1, 3, 7].includes(days)) throw new RangeError('Unsupported sample city or trip length');
  const sample = samplePlaces[city]!;
  const startDate = new Intl.DateTimeFormat('sv-SE', { timeZone: DEFAULT_TIME_ZONE }).format(Date.parse(now) + 7 * 86_400_000);
  const expiresAt = new Date(Date.parse(startDate) + days * 86_400_000).toISOString();
  const doc = createTripDocument({ city, startDate, dayCount: days, people: 2, hotel: `${city} 合成示例住宿`, hotelCostMinor: 60_000,
    totalBudgetMinor: 60_000 + days * 70_000, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: 12_000, maxTransfers: 4,
    mustVisit: [], preferences: ['SYNTHETIC PUBLIC SAMPLE'], naturalLanguage: 'Synthetic sample data; not a real itinerary.' }, now);
  const changes: PlanChange[] = [];
  for (const [dayIndex, day] of doc.core.days.entries()) {
    const date = day.date; const homeId = `sample-${city}-${dayIndex + 1}-home`;
    const source = { provenance: 'SYNTHETIC' as const, retrievedAt: now, expiresAt, applicableDate: date, estimated: true };
    const landmark = (id: string, [name, longitude, latitude]: typeof sample.anchor) => ({
      id, name, coordinate: { longitude, latitude, crs: 'GCJ-02' as const },
      address: `${city}合成示例 · 地标附近`, adcode: null, ...source,
    });
    const home = landmark(homeId, sample.anchor);
    const at = (time: string) => localInstant(date, time, doc.core.trip.timeZone)!;
    const candidates = sample.days[dayIndex]!.map((point, position) => landmark(`sample-${city}-${dayIndex + 1}-${position + 1}`, point));
    for (const [position, candidate] of candidates.entries()) {
      changes.push({ kind: 'addVisit', dayId: day.id, place: candidate, title: candidate.name,
        timing: { arrival: at(position === 0 ? '10:00' : '14:00'), depart: at(position === 0 ? '12:00' : '16:00') },
        minimumStayMinutes: 120, costMinor: 12_000 + position * 3_000, mustVisit: false, internalWalkMeters: 600 + position * 150,
        openingWindow: { start: '09:00', end: '18:00' } });
    }
    const fact = (fromPlaceId: string, toPlaceId: string, distanceMeters: number, durationMinutes: number, fareMinor: number): RouteFact => ({
      fromPlaceId, toPlaceId, mode: 'transit', distanceMeters, durationMinutes, walkingMeters: 350, transfers: 1, fareMinor,
      ...source,
      segments: [{ mode: 'walk', name: '合成步行接驳', distanceMeters: 350, durationMinutes: 6 },
        { mode: 'subway', name: `合成轨道线路 ${dayIndex + 1}`, distanceMeters: distanceMeters - 700, durationMinutes: durationMinutes - 12 },
        { mode: 'walk', name: '合成出站步行', distanceMeters: 350, durationMinutes: 6 }],
    });
    const routes = [fact(homeId, candidates[0]!.id, 4_200, 24, 400), fact(candidates[0]!.id, candidates[1]!.id, 5_100, 31, 500),
      fact(candidates[1]!.id, homeId, 3_800, 22, 400)];
    changes.push({ kind: 'setAnchor', dayId: day.id, anchor: home, endAnchor: home }, { kind: 'replaceDayRoutes', dayId: day.id, legs: routes });
    doc.events.push(
      { kind: 'travel', start: at('09:25'), end: at('09:49'), visitId: null },
      { kind: 'stay', start: at('10:00'), end: at('12:00'), visitId: null },
      { kind: 'travel', start: at('13:00'), end: at('13:31'), visitId: null },
      { kind: 'stay', start: at('14:00'), end: at('16:00'), visitId: null },
      { kind: 'travel', start: at('17:00'), end: at('17:22'), visitId: null },
    );
  }
  const applied = applyChanges(doc, changes, now, doc.revision);
  if (!applied.ok) throw new Error(`Synthetic sample construction failed: ${applied.code}`);
  applied.document.events = doc.events;
  TripDocumentSchema.parse(applied.document);
  return applied.document;
}
