import { describe, expect, it } from 'vitest';
import { createTripDocument, applyChanges } from '@morrow/web-core';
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
