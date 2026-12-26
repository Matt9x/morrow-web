import { describe, expect, it } from 'vitest';
import { isLocked, validatePlan } from '@morrow/web-core';
import { buildImportedTrip } from './build.ts';

const stops = [
  { itemId: 'a', dayIndex: 0, title: '深圳北 → 杭州东 G100', startTime: '08:15', endTime: null, costMinor: null, locked: true, protectionReason: 'booking' as const },
  { itemId: 'b', dayIndex: 0, title: '浙江省博物馆', startTime: '14:00', endTime: '16:30', costMinor: 4500, locked: true, protectionReason: 'appointment' as const },
  { itemId: 'c', dayIndex: 1, title: '灵隐寺', startTime: '09:30', endTime: '11:00', costMinor: null, locked: false },
];

describe('buildImportedTrip', () => {
  it('creates a DRAFT document with locked protections and estimated places', () => {
    const document = buildImportedTrip({ city: '杭州', startDate: '2026-12-20', dayCount: 2, stops }, '2026-12-01T00:00:00Z');
    expect(document.request).toMatchObject({ city: '杭州', startDate: '2026-12-20', dayCount: 2, people: 1, hotel: null, totalBudgetMinor: null });
    expect(document.request.dailyStart).toBe('08:15');
    expect(document.request.dailyEnd).toBe('18:00');
    expect(document.core.visits).toHaveLength(3);
    expect(document.core.places.every((place) => place.coordinate === null)).toBe(true);
    expect(Object.values(document.placeDetails).every((place) => place.provenance === 'USER' && place.estimated && place.retrievedAt === null)).toBe(true);
    expect(document.core.visits.filter((visit) => isLocked(document.visitDetails[visit.id]?.protection))).toHaveLength(2);
    expect(validatePlan(document, '2026-12-01T00:00:00Z').status).toBe('DRAFT');
  });

  it('preserves the reason and timing only when both ends are known', () => {
    const document = buildImportedTrip({ city: '杭州', startDate: '2026-12-20', dayCount: 2, stops }, '2026-12-01T00:00:00Z');
    const museum = document.core.visits.find((visit) => visit.title === '浙江省博物馆')!;
    const details = document.visitDetails[museum.id]!;
    expect(details.protection).toEqual({ locked: true, reason: 'appointment' });
    expect(details.costMinor).toBe(4500);
    expect(museum.timing).toEqual({ arrival: '2026-12-20T14:00:00+08:00', depart: '2026-12-20T16:30:00+08:00' });
    expect(museum.minimumStayMinutes).toBe(150);

    const train = document.core.visits.find((visit) => visit.title.includes('G100'))!;
    expect(train.timing).toBeNull();
    expect(train.minimumStayMinutes).toBeNull();
  });

  it('leaves an unlocked item without a protection record', () => {
    const document = buildImportedTrip({ city: '杭州', startDate: '2026-12-20', dayCount: 2, stops }, '2026-12-01T00:00:00Z');
    const lingyin = document.core.visits.find((visit) => visit.title === '灵隐寺')!;
    expect(document.visitDetails[lingyin.id]?.protection).toBeUndefined();
    expect(isLocked(document.visitDetails[lingyin.id]?.protection)).toBe(false);
  });

  it('rejects empty or over-long drafts before touching storage', () => {
    expect(() => buildImportedTrip({ city: '', startDate: '2026-12-20', dayCount: 1, stops: [stops[0]!] })).toThrow('请填写城市');
    expect(() => buildImportedTrip({ city: '杭州', startDate: '2026-12-20', dayCount: 8, stops: [stops[0]!] })).toThrow('1–7 天');
    expect(() => buildImportedTrip({ city: '杭州', startDate: '2026-12-20', dayCount: 1, stops: [] })).toThrow('至少选择');
  });
});
