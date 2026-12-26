import { applyChanges, createTripDocument, type PlanChange, type TripDocument } from '@morrow/web-core';
import { at, place, route, type Alternative, type Occasion } from './assess';
const tag = 'MORROW_FAMILY_PILOT_20261122';
export function createFamilySample(): TripDocument {
  const doc = createTripDocument({ city: '苏州', startDate: '2026-11-21', dayCount: 2, people: 3,
    hotel: null, hotelCostMinor: null, totalBudgetMinor: 240000, dailyStart: '08:00', dailyEnd: '18:00',
    maxWalkMeters: 4000, maxTransfers: null, mustVisit: [], preferences: ['SYNTHETIC PUBLIC SAMPLE', tag],
    naturalLanguage: '家庭周末合成样例。周日下午 13:00，16:30 的返程已订，需预留 20 分钟进站。' });
  const now = new Date().toISOString();
  const places = {
    hotel: place('住宿点', 'family-hotel', true), saturday: place('周六既定行程', 'family-saturday', true),
    garden: place('上午园林', 'family-garden', true), lunch: place('预约午餐', 'family-lunch', true),
    park: place('户外公园', 'family-park', true), train: place('返程车站', 'family-train', true),
    end: place('返程列车', 'family-end', true)
  };
  const rows = [
    [['saturday', '10:00', '16:00', 500]],
    [['garden', '09:30', '11:15', 600], ['lunch', '12:00', '13:00', 0], ['park', '13:30', '15:20', 1050], ['train', '16:30', '16:31', 0]]
  ] as const;
  const changes: PlanChange[] = [];
  for (const [i, day] of doc.core.days.entries()) {
    const end = i === 0 ? places.hotel : places.end;
    const visits = rows[i]!;
    const chain = [places.hotel, ...visits.map(v => places[v[0]]), end];
    const timesAndWalk = i === 0 ? [[20, 100], [20, 100]] : [[20, 100], [20, 100], [30, 100], [25, 250], [0, 0]];
    for (const [key, arrival, depart, internalWalkMeters] of visits) {
      changes.push({ kind: 'addVisit', dayId: day.id, place: places[key], title: places[key].name,
        timing: { arrival: at(day.date, arrival), depart: at(day.date, depart) }, minimumStayMinutes: null,
        costMinor: null, internalWalkMeters, openingWindow: null });
    }
    changes.push({ kind: 'setAnchor', dayId: day.id, anchor: places.hotel, endAnchor: end });
    changes.push({ kind: 'replaceDayRoutes', dayId: day.id, legs: chain.slice(1).map((to, n) =>
      route(chain[n]!.id, to.id, day.date, n === 0 ? doc.request.dailyStart : visits[n - 1]![2],
        { minutes: timesAndWalk[n]![0]!, walking: timesAndWalk[n]![1]! }, true, now)) });
  }
  const made = applyChanges(doc, changes, now, doc.revision);
  if (!made.ok) throw new Error('周末课题行程未能建立。');
  for (const visit of made.document.core.visits) {
    if (visit.placeId === places.park.id) continue;
    const meta = made.document.visitDetails[visit.id]!;
    meta.protection = visit.placeId === places.train.id ? { locked: true, reason: 'booking' } : { locked: true, reason: 'completed' };
    if (visit.placeId === places.train.id) meta.bufferBeforeMinutes = 20;
  }
  return made.document;
}

// Presets only apply to the unaltered neighbouring places and date from the frozen task.
export function sampleOptions(doc: TripDocument, targetId: string, occasion: Occasion): Alternative[] {
  const target = doc.core.visits.find(s => s.id === targetId);
  const day = doc.core.days.find(d => d.id === target?.dayId);
  if (!doc.request.preferences.includes(tag) || !target || !day || day.date !== '2026-11-22') return [];
  const i = day.visitIds.indexOf(targetId);
  const previous = doc.core.visits.find(v => v.id === day.visitIds[i - 1]);
  const next = doc.core.visits.find(v => v.id === day.visitIds[i + 1]);
  if (target.title !== '户外公园' || previous?.title !== '预约午餐' || previous.timing?.depart !== at(day.date, '13:00') || next?.title !== '返程车站') return [];
  const exhibit = (id: string, name: string, depart: string, minutes: number, totalWalk: number): Alternative =>
    ({ id, name, action: 'replace', place: place(name, id, true), arrival: '13:30', depart, indoor: true,
      internalWalk: totalWalk - 200, inbound: { minutes: 30, walking: 100 }, outbound: { minutes, walking: 100 }, simulated: true, alternateExhibit: true });
  const near = exhibit('family-near', '近处室内展馆', '15:20', 25, 900);
  const far = exhibit('family-far', '远处特展', '15:50', 30, 1050);
  const tea = { ...exhibit('family-tea', '室内茶室', '14:45', 25, 350), alternateExhibit: false };
  if (occasion === 'add') return [far, near];
  if (occasion === 'rain') return [near, tea, far];
  return [tea, near, far, { id: 'family-direct', name: '直接返站', action: 'remove', place: null, arrival: '', depart: '',
    indoor: null, internalWalk: null, inbound: { minutes: 30, walking: 220 }, outbound: { minutes: null, walking: null }, simulated: true }];
}

