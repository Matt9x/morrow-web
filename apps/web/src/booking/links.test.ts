import { describe, expect, it } from 'vitest';
import { createSampleTrip, createTripDocument, applyChanges } from '@morrow/web-core';
import { buildBookingLinks } from './links.ts';

function fixture() {
  const empty = createTripDocument({ city: '杭州 西湖区', startDate: '2027-05-01', dayCount: 1, people: 2, hotel: null, hotelCostMinor: null,
    totalBudgetMinor: null, dailyStart: '09:00', dailyEnd: '18:00', maxWalkMeters: null, maxTransfers: null, mustVisit: [], preferences: [], naturalLanguage: '' });
  const added = applyChanges(empty, [{ kind: 'addVisit', dayId: empty.core.days[0]!.id,
    place: { id: 'lake', name: '湖滨 88', coordinate: { latitude: 30.25, longitude: 120.16, crs: 'GCJ-02' }, address: null, adcode: null,
      provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: false },
    title: '湖滨 88', timing: null, minimumStayMinutes: null, costMinor: null }]);
  if (!added.ok) throw new Error(added.code);
  return { doc: added.document, visitId: added.document.core.visits[0]!.id };
}

describe('booking external links', () => {
  it.each(['杭州', '上海', '重庆', '广州', '成都', '苏州'])('provides offline AMap links for all 14 %s landmarks', city => {
    const doc = createSampleTrip(city, 7);
    const positions = new Set<string>();
    for (const visit of doc.core.visits) {
      const point = doc.placeDetails[visit.placeId]!;
      expect(point).toMatchObject({ coordinate: { crs: 'GCJ-02' }, provenance: 'SYNTHETIC', estimated: true });
      const position = point.coordinate!.longitude + ',' + point.coordinate!.latitude;
      const links = Object.fromEntries(buildBookingLinks(doc, visit.id).map(link => [link.label, new URL(link.href)]));
      expect(links['高德地点']!.searchParams.get('position')).toBe(position);
      expect(links['高德导航']!.searchParams.get('to')).toBe(position + ',' + point.name);
      expect(links['高德导航']!.searchParams.get('mode')).toBe('bus');
      positions.add(position);
    }
    expect(positions.size).toBe(14);
  });

  it.each(Object.entries({ 杭州: 17, 上海: 2, 重庆: 4, 广州: 32, 成都: 28, 苏州: 14 }))('opens the Ctrip hotel list for %s', (city, id) => {
    const { doc, visitId } = fixture();
    for (const value of [city, ` ${city}市 `]) {
      doc.request.city = value;
      const hotel = buildBookingLinks(doc, visitId).find(link => link.label === '携程酒店')!;
      expect(new URL(hotel.href).searchParams.get('city')).toBe(String(id));
    }
  });

  it.each([['walk', 'walk'], ['transit', 'bus'], ['drive', 'car'], ['unknown', 'car']] as const)(
    'uses the incoming %s leg for AMap, including partial routes', (mode, expected) => {
      const doc = createSampleTrip('杭州', 1);
      const day = doc.core.days[0]!;
      const { legs } = doc.dayDetails[day.id]!;
      const visitId = day.visitIds[1]!;
      doc.core.places[1]!.coordinate = { latitude: 30.28, longitude: 120.16, crs: 'GCJ-02' };
      legs[1]!.mode = mode;
      legs[2]!.mode = 'walk';
      const navigation = () => new URL(buildBookingLinks(doc, visitId).find(link => link.label === '高德导航')!.href);
      expect(navigation().searchParams.get('mode')).toBe(expected);
      legs.shift();
      expect(navigation().searchParams.get('mode')).toBe(expected);
      legs[0]!.fromPlaceId = 'unrelated';
      expect(navigation().searchParams.get('mode')).toBe('car');
    });

  it('encodes city, place, date and coordinates into Amap and Ctrip links', () => {
    const { doc, visitId } = fixture();
    const links = buildBookingLinks(doc, visitId);
    const byLabel = Object.fromEntries(links.map((link) => [link.label, new URL(link.href)]));
    expect(byLabel['高德地点']!.origin).toBe('https://uri.amap.com');
    expect(byLabel['高德地点']!.searchParams.get('position')).toBe('120.16,30.25');
    expect(byLabel['高德导航']!.searchParams.get('coordinate')).toBe('gaode');
    expect(byLabel['高德搜索']!.searchParams.get('city')).toBe('杭州 西湖区');
    expect(byLabel['高德搜索']!.searchParams.get('keyword')).toBe('杭州 西湖区 湖滨 88');
    expect(byLabel['携程酒店']!.origin).toBe('https://hotels.ctrip.com');
    expect(byLabel['携程酒店']!.searchParams.get('checkin')).toBe('2027-05-01');
    expect(byLabel['携程酒店']!.searchParams.get('checkout')).toBe('2027-05-02');
    expect(byLabel['携程火车票']!.searchParams.get('dStationName')).toBe('杭州 西湖区');
    expect(byLabel['携程火车票']!.searchParams.get('dDate')).toBe('2027-05-01');
    expect(links.some(({ href }) => href.includes('private') || href.includes('token'))).toBe(false);
  });

  it('uses location search when coordinates are unknown and returns no links for a missing visit', () => {
    const { doc, visitId } = fixture();
    doc.core.places[0]!.coordinate = null;
    doc.request.city = '杭州';
    const links = buildBookingLinks(doc, visitId);
    expect(new URL(links.find(l => l.label === '携程酒店')!.href).searchParams.get('city')).toBe('17');
    expect(links.map(({ label }) => label)).not.toContain('高德地点');
    expect(links.map(({ label }) => label)).not.toContain('高德导航');
    expect(links.map(({ label }) => label)).toContain('高德搜索');
    expect(buildBookingLinks(doc, 'missing')).toEqual([]);
  });
});
