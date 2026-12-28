import { describe, expect, it } from 'vitest';
import { migrateSnapshotV1ToV2 } from '@morrow/domain';
import {
  applyChanges, createSampleTrip, createTripDocument, currencyDefinition, exportBackup, exportMarkdown, importBackup,
  amountText, displayMoney, localInstant, parseAmount, TripDocumentSchema, validatePlan,
} from '../src/index.ts';

const now = '2031-01-04T02:00:00Z';
const defaults = { currency: 'CNY', timeZone: 'Asia/Shanghai' };

describe('trip currency and time zone', () => {
  it('round-trips integer minor units without rounding a foreign amount or silently converting a fare', () => {
    for (const [currency, text] of [['JPY', '12345'], ['CNY', '123.45'], ['KWD', '12.345']] as const) {
      expect(amountText(12345, currency)).toBe(text);
      expect(parseAmount(text, currency)).toBe(12345);
      expect(parseAmount('', currency)).toBeNull();
    }
    expect(parseAmount('12.5', 'JPY')).toBeUndefined();
    expect(parseAmount('0.001', 'CNY')).toBeUndefined();
    expect(displayMoney(5400, 'CNY')).toBe('¥54');
    const doc = createSampleTrip('杭州', 1, now);
    doc.core.trip.currency = 'JPY';
    doc.dayDetails[doc.core.days[0]!.id]!.legs[0]!.provenance = 'AMAP';
    expect(validatePlan(doc, now).findings.map(f => f.code)).toContain('BUDGET_UNKNOWN');
  });

  it('normalizes pre-locale snapshots and v1 JSON without changing originals, costs or locks', () => {
    const doc = createSampleTrip('杭州', 1, now);
    expect(doc.core.trip).toMatchObject(defaults);
    const first = doc.core.visits[0]!;
    doc.visitDetails[first.id]!.protection = { locked: true, reason: 'booking' };
    doc.core.trip.budget = { currency: 'CNY', minorUnitExponent: 2, amountMinor: 12345 };
    const backup = JSON.parse(exportBackup(doc));
    delete backup.document.core.trip.currency;
    delete backup.document.core.trip.timeZone;
    const prior = structuredClone(backup);
    const restored = importBackup(JSON.stringify(backup), now);
    expect(restored.core.trip).toMatchObject({ ...defaults, budget: doc.core.trip.budget });
    expect(restored.visitDetails[restored.core.visits[0]!.id]).toEqual(doc.visitDetails[first.id]);
    expect(restored.core.visits[0]!.timing).toEqual(first.timing);
    expect(restored.request).toEqual(doc.request);
    expect(restored.dayDetails[restored.core.days[0]!.id]!.legs).toHaveLength(3);
    expect(backup).toEqual(prior);
    const { trip, days, places, visits, privateNotes, privateRevisions, tombstones, localRevision } = doc.core;
    const { currency, timeZone, ...oldTrip } = trip;
    const v1 = { schemaVersion: 1, trip: oldTrip, days, places, visits, privateNotes, privateRevisions, tombstones, localRevision };
    expect(migrateSnapshotV1ToV2(v1).trip).toEqual(trip);
    expect(v1.trip).not.toHaveProperty('currency');
  });

  it('uses the trip clock for day windows, slot validation, places, export and backup restore', () => {
    const source = createSampleTrip('杭州', 1, now);
    const locale = { currency: 'JPY', timeZone: 'America/New_York' };
    const base = createTripDocument({ ...source.request, ...locale, startDate: '2031-07-01' }, now);
    const day = base.core.days[0]!;
    const place = Object.values(source.placeDetails)[0]!;
    const anchor = source.dayDetails[source.core.days[0]!.id]!.anchor!;
    const [inbound, , back] = source.dayDetails[source.core.days[0]!.id]!.legs;
    const result = applyChanges(base, [
      { kind: 'setAnchor', dayId: day.id, anchor },
      { kind: 'addVisit', dayId: day.id, title: place.name, place, timing: {
        arrival: '2031-07-01T14:00:00Z', depart: '2031-07-01T15:00:00Z' },
        minimumStayMinutes: 45, costMinor: 550, openingWindow: { start: '09:30', end: '11:00' } },
      { kind: 'replaceDayRoutes', dayId: day.id, legs: [
        { ...inbound!, departureTime: '09:00', applicableDate: day.date },
        { ...back!, fromPlaceId: place.id, departureTime: '11:00', applicableDate: day.date },
      ] },
    ], now);
    expect(result.ok).toBe(true);
    const doc = result.document;
    expect(doc.core.trip).toMatchObject(locale);
    expect(day.timeZone).toBe(locale.timeZone);
    expect(doc.core.places[0]!.timeZone).toBe(locale.timeZone);
    expect(result.validation.status).toBe('DRAFT');
    expect(result.validation.findings.map(f => f.code)).not.toContain('ROUTE_SLOT_UNKNOWN');
    expect(exportMarkdown(doc)).toContain('10:00–11:00');
    const copy = importBackup(exportBackup(doc), now);
    expect(copy.core.trip).toMatchObject(locale);
    expect(copy.core.days[0]!.timeZone).toBe(locale.timeZone);
    expect(copy.visitDetails[copy.core.visits[0]!.id]!.costMinor).toBe(550);
    expect(currencyDefinition('JPY').minorUnitExponent).toBe(0);
    expect(currencyDefinition('KWD').minorUnitExponent).toBe(3);
    doc.dayDetails[day.id]!.legs[0]!.durationMinutes = 61;
    expect(validatePlan(doc, now).findings.map(f => f.code)).toContain('CONNECTION_TOO_LATE');
  });

  it('handles fractional offsets, repeated hours and nonexistent civil times', () => {
    expect(localInstant('2026-11-01', '01:30', 'America/New_York')).toBe('2026-11-01T01:30:00-04:00');
    expect(localInstant('2026-03-08', '02:30', 'America/New_York')).toBeNull();
    expect(localInstant('2026-03-08', '03:30', 'America/New_York')).toBe('2026-03-08T03:30:00-04:00');
    expect(localInstant('2026-11-01', '10:00', 'Asia/Kathmandu')).toBe('2026-11-01T10:00:00+05:45');
  });

  it('rejects invalid explicit fields rather than silently defaulting', () => {
    const doc = createSampleTrip('苏州', 1, now);
    for (const patch of [{ timeZone: 'Bad/Zone' }, { currency: 'ZZZ' }, { currency: null }]) {
      const backup = JSON.parse(exportBackup(doc));
      Object.assign(backup.document.core.trip, patch);
      expect(() => importBackup(backup)).toThrow();
      const invalid = structuredClone(doc);
      Object.assign(invalid.core.trip, patch);
      expect(TripDocumentSchema.safeParse(invalid).success).toBe(false);
    }
  });
});
