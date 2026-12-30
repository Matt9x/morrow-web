import { describe, expect, it } from 'vitest';
import { applyChanges, createTripDocument, localInstant, routeLegAt, type PlaceCandidate, type PlanChange, type RouteFact, type TripDocument } from '@morrow/web-core';
import { buildShareModel } from './share-model';

const now = '2031-06-01T00:00:00Z';
const nowMs = Date.parse(now);
const date = '2031-07-01';

function candidate(id: string, name: string, dayDate: string, overrides: Partial<PlaceCandidate> = {}): PlaceCandidate {
  return {
    id, name, coordinate: { latitude: 30.25, longitude: 120.16, crs: 'GCJ-02' }, address: null, adcode: null,
    provenance: 'AMAP', retrievedAt: '2031-05-01T00:00:00Z', expiresAt: '2031-12-31T23:59:59Z', applicableDate: dayDate, estimated: false,
    ...overrides,
  };
}

function leg(fromPlaceId: string, toPlaceId: string, dayDate: string, mode: RouteFact['mode'], overrides: Partial<RouteFact> = {}): RouteFact {
  return {
    fromPlaceId, toPlaceId, mode, distanceMeters: 2000, durationMinutes: 15, walkingMeters: 300, transfers: 0,
    fareMinor: mode === 'walk' || mode === 'drive' ? 0 : 400, provenance: 'AMAP', retrievedAt: '2031-05-01T00:00:00Z',
    expiresAt: '2031-12-31T23:59:59Z', applicableDate: dayDate, estimated: false, ...overrides,
  };
}

type BuiltTrip = { doc: TripDocument; days: TripDocument['core']['days'] };

function makeTrip(timeZone = 'Asia/Shanghai', dayCount = 3, startDate = date): BuiltTrip {
  const base = createTripDocument({
    city: '杭州', startDate, dayCount, people: 2, hotel: '秘密民宿名称 CANARY_HOTEL', hotelCostMinor: 20_000, totalBudgetMinor: 500_000,
    dailyStart: '00:00', dailyEnd: '23:59', maxWalkMeters: 50_000, maxTransfers: 20, mustVisit: [], preferences: [], naturalLanguage: '',
    currency: 'CNY', timeZone,
  }, now);
  const days = base.core.days as BuiltTrip['days'];
  const changes: PlanChange[] = [];
  for (const [dayIndex, day] of days.entries()) {
    const home = candidate(`home-${dayIndex}`, `住宿起点${dayIndex}`, day.date);
    const p1 = candidate(`poi-${dayIndex}-1`, `第${dayIndex + 1}天景点甲`, day.date);
    const p2 = candidate(`poi-${dayIndex}-2`, `第${dayIndex + 1}天景点乙`, day.date);
    const t1 = dayIndex === 2 ? null : { arrival: localInstant(day.date, dayIndex === 0 ? '09:00' : '10:00', timeZone)!, depart: localInstant(day.date, dayIndex === 0 ? '10:30' : '11:30', timeZone)! };
    changes.push(
      { kind: 'setAnchor', dayId: day.id, anchor: home, endAnchor: home },
      { kind: 'addVisit', dayId: day.id, atIndex: 0, place: p1, title: p1.name, timing: t1, minimumStayMinutes: 60, costMinor: 1000, internalWalkMeters: 300, openingWindow: { start: '00:00', end: '23:59' } },
      { kind: 'addVisit', dayId: day.id, atIndex: 1, place: p2, title: p2.name, timing: { arrival: localInstant(day.date, '14:00', timeZone)!, depart: localInstant(day.date, '15:00', timeZone)! }, minimumStayMinutes: 30, costMinor: 1000, internalWalkMeters: 300, openingWindow: { start: '00:00', end: '23:59' } },
      {
        kind: 'replaceDayRoutes', dayId: day.id, legs: [
          leg(home.id, p1.id, day.date, 'transit'),
          leg(p1.id, p2.id, day.date, dayIndex === 0 ? 'walk' : 'transit'),
          leg(p2.id, home.id, day.date, 'walk'),
        ],
      },
    );
  }
  const applied = applyChanges(base, changes, now);
  if (!applied.ok) throw new Error(`fixture failed: ${applied.code}`);
  return { doc: applied.document, days: applied.document.core.days };
}

describe('share-model: privacy projection and scope structure', () => {
  it('forces publicTripDocument first: 0 leak of private fields/booking.remark, keeps locked/booked badges, never mutates source', () => {
    const { doc } = makeTrip();
    const first = doc.core.visits[0]!;
    const second = doc.core.visits[1]!;
    doc.visitDetails[first.id]!.booking = { category: 'transit', confirmedAt: null, trainCode: 'CANARY_TRAIN_CODE', remark: 'CANARY_BOOKING_REMARK' };
    doc.visitDetails[second.id]!.protection = { locked: true, reason: 'manual' };
    doc.core.privateNotes.push({ id: 'pn', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, visitId: first.id, body: 'CANARY_PRIVATE_NOTE' });
    doc.core.privateChecklistItems.push({ id: 'pc', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, category: 'x', label: 'CANARY_PRIVATE_CHECKLIST', checked: false });
    doc.core.actorPreferences.push({ id: 'ap', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, dimension: 'pace', values: ['CANARY_ACTOR_PREF'] });
    doc.confirmedDecisions.push('CANARY_CONFIRMED_DECISION');

    const model = buildShareModel(doc, { scope: 'trip', style: 'rail', now });
    const serialized = JSON.stringify(model);
    expect(serialized).not.toContain('CANARY_');
    for (const forbidden of ['privatenotes', 'privatechecklistitems', 'actorpreferences', 'remark', 'booking', 'traincode', 'confirmeddecisions', '自然语言']) {
      expect(serialized.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }

    const mFirst = model.days[0]!.stops[0]!;
    const mSecond = model.days[0]!.stops[1]!;
    expect(mFirst.isBooked).toBe(true);
    expect(mFirst.badges).toContain('已订');
    expect(mSecond.isLocked).toBe(true);
    expect(mSecond.badges).toContain('已锁定');
    expect(mSecond.isBooked).toBe(false);

    // Never mutates the input document.
    expect(doc.core.privateNotes).toHaveLength(1);
    expect(doc.visitDetails[first.id]!.booking?.remark).toBe('CANARY_BOOKING_REMARK');
  });

  it('supports 全程 and 单日 scopes with correct day numbers, stop counts and chronological ordering', () => {
    const { doc } = makeTrip();
    // Shuffle storage order to prove chronological sorting.
    doc.core.days = [doc.core.days[2]!, doc.core.days[0]!, doc.core.days[1]!];

    const full = buildShareModel(doc, { scope: 'trip', style: 'island', now });
    expect(full.scope).toBe('trip');
    expect(full.style).toBe('island');
    expect(full.city).toBe('杭州');
    expect(full.days).toHaveLength(3);
    expect(full.dayCount).toBe(3);
    expect(full.totalDayCount).toBe(3);
    expect(full.totalStops).toBe(6);
    expect(full.days.map(day => day.dayNumber)).toEqual([1, 2, 3]);
    expect(full.startDate).toBe('2031-07-01');
    expect(full.endDate).toBe('2031-07-03');

    const targetDay = full.days[2]!;
    const single = buildShareModel(doc, { scope: 'day', dayId: targetDay.id, now });
    expect(single.scope).toBe('day');
    expect(single.days).toHaveLength(1);
    expect(single.dayCount).toBe(1);
    expect(single.totalDayCount).toBe(3);
    expect(single.days[0]!.dayNumber).toBe(3); // original day position preserved
    expect(single.days[0]!.date).toBe('2031-07-03');
    expect(single.startDate).toBe('2031-07-03');
    expect(single.endDate).toBe('2031-07-03');
    expect(single.totalStops).toBe(targetDay.stops.length);

    const byIndex = buildShareModel(doc, { scope: 'day', dayIndex: 1, now });
    expect(byIndex.days[0]!.dayNumber).toBe(2);
    const defaultDay = buildShareModel(doc, { now });
    expect(defaultDay.scope).toBe('day');
    expect(defaultDay.days[0]!.dayNumber).toBe(1);
    expect(defaultDay.style).toBe('rail');
  });

  it('extracts timeline in trip timezone, transport labels, verified/pending status and lock/book badges only', () => {
    const { doc } = makeTrip('America/New_York', 1, '2031-07-01');
    const d = doc.core.days[0]!;
    const v0 = doc.core.visits.find(v => v.id === d.visitIds[0])!;
    const v1 = doc.core.visits.find(v => v.id === d.visitIds[1])!;
    // Place on New York local time 09:00–10:30 (EDT = 13:00Z–14:30Z).
    v0.timing = { arrival: '2031-07-01T13:00:00Z', depart: '2031-07-01T14:30:00Z' };
    doc.visitDetails[v0.id]!.protection = { locked: true, reason: 'manual' };
    // Locked anchors require an explicit transit departureTime slot (same rule as workbench 待核 badge).
    doc.dayDetails[d.id]!.legs[0] = { ...doc.dayDetails[d.id]!.legs[0]!, departureTime: '00:00' };
    doc.visitDetails[v1.id]!.protection = { locked: false };
    // Make v1 stale so it is honestly marked 待核 instead of borrowing freshness.
    doc.placeDetails[v1.placeId] = { ...doc.placeDetails[v1.placeId]!, expiresAt: '2031-06-02T00:00:00Z', estimated: true };

    const model = buildShareModel(doc, { scope: 'day', dayId: d.id, now });
    const [s0, s1] = model.days[0]!.stops;
    expect(model.timeZone).toBe('America/New_York');
    expect(s0!.arrivalClock).toBe('09:00'); // trip timezone, not host timezone
    expect(s0!.departClock).toBe('10:30');
    expect(s0!.timeText).toBe('09:00–10:30');
    expect(s0!.timed).toBe(true);
    expect(s0!.transportLabel).toBe('公共交通');
    expect(s0!.status).toBe('verified');
    expect(s0!.statusLabel).toBe('已核');
    expect(s0!.badges).toContain('已锁定');
    expect(s0!.badges).not.toContain('已订');

    expect(s1!.transportLabel).toBe('步行');
    expect(s1!.status).toBe('pending');
    expect(s1!.statusLabel).toBe('待核');
    expect(s1!.badges).toEqual([]);
    expect(model.days[0]!.transportLabels).toEqual(['公共交通', '步行']);
  });

  it('never labels expired places or untimed unknown facts as verified when clock advances', () => {
    const { doc } = makeTrip('Asia/Shanghai', 1);
    const v0 = doc.core.visits[0]!;
    doc.placeDetails[v0.placeId] = {
      ...doc.placeDetails[v0.placeId]!,
      retrievedAt: '2031-05-31T00:00:00Z', expiresAt: '2031-06-01T02:00:00Z', estimated: false, applicableDate: doc.core.days[0]!.date,
    };
    // Keep legs non-expired so only place freshness changes across the two clock points.
    const modelEarly = buildShareModel(doc, { scope: 'trip', now: '2031-06-01T00:30:00Z' });
    const modelLate = buildShareModel(doc, { scope: 'trip', now: '2031-06-01T03:00:00Z' });
    expect(modelEarly.days[0]!.stops[0]!.status).toBe('verified');
    expect(modelLate.days[0]!.stops[0]!.status).toBe('pending');
    expect(routeLegAt(doc.dayDetails[doc.core.days[0]!.id], 0)?.mode).toBe('transit');
  });
});
