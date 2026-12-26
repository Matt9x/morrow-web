import type { ItineraryProtectionReason } from '@morrow/domain';
import {
  applyChanges,
  createId,
  createTripDocument,
  type PlanChange,
  type TripDocument,
  type TripRequest,
} from '@morrow/web-core';

export type ImportedStop = {
  itemId: string;
  dayIndex: number;
  title: string;
  startTime: string | null;
  endTime: string | null;
  costMinor: number | null;
  locked: boolean;
  protectionReason?: ItineraryProtectionReason;
};

export type ImportedTripInput = {
  city: string;
  startDate: string;
  dayCount: number;
  stops: ImportedStop[];
};

function clockMinutes(value: string): number {
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}

function earliest(values: string[]): string | null {
  if (!values.length) return null;
  return values.reduce((first, next) => clockMinutes(next) < clockMinutes(first) ? next : first);
}

function latest(values: string[]): string | null {
  if (!values.length) return null;
  return values.reduce((first, next) => clockMinutes(next) > clockMinutes(first) ? next : first);
}

/**
 * The imported text is the only source of a daily window here. Widen the
 * default 09:00–18:00 only when the pasted schedule itself requires it, and
 * never infer a visit time when only one clock value is known.
 */
function dayWindow(stops: ImportedStop[]): { start: string; end: string } {
  const starts = stops.map((stop) => stop.startTime).filter((value): value is string => Boolean(value));
  const ends = stops.map((stop) => stop.endTime).filter((value): value is string => Boolean(value));
  const start = earliest([...starts, '09:00']) ?? '09:00';
  const end = latest([...ends, '18:00']) ?? '18:00';
  return end > start ? { start, end } : { start, end: '23:59' };
}

function timingFor(date: string, stop: ImportedStop): { arrival: string; depart: string } | null {
  if (!stop.startTime || !stop.endTime || stop.endTime <= stop.startTime) return null;
  return { arrival: `${date}T${stop.startTime}:00+08:00`, depart: `${date}T${stop.endTime}:00+08:00` };
}

/**
 * Builds the complete local document before the caller opens one IndexedDB
 * transaction. Every imported place is USER-provided and estimated, never
 * verified; locked stops are written as canonical protection records.
 */
export function buildImportedTrip(input: ImportedTripInput, now = new Date().toISOString()): TripDocument {
  const city = input.city.trim();
  if (!city) throw new Error('请填写城市后再创建行程。');
  if (!Number.isInteger(input.dayCount) || input.dayCount < 1 || input.dayCount > 7) throw new Error('粘贴行程需要在 1–7 天以内。');
  if (!input.stops.length) throw new Error('至少选择一项要导入的安排。');
  if (input.stops.some((stop) => stop.dayIndex < 0 || stop.dayIndex >= input.dayCount)) throw new Error('有安排的天次超出当前行程天数，请返回修改。');

  const window = dayWindow(input.stops);
  const request: TripRequest = {
    city,
    startDate: input.startDate,
    dayCount: input.dayCount,
    people: 1,
    hotel: null,
    hotelCostMinor: null,
    totalBudgetMinor: null,
    dailyStart: window.start,
    dailyEnd: window.end,
    maxWalkMeters: null,
    maxTransfers: null,
    mustVisit: [],
    preferences: [],
    naturalLanguage: '',
  };
  const base = createTripDocument(request, now);
  const placeIds = input.stops.map(() => createId('place'));
  const changes: PlanChange[] = input.stops.map((stop, index) => ({
    kind: 'addVisit',
    dayId: base.core.days[stop.dayIndex]!.id,
    place: {
      id: placeIds[index]!,
      name: stop.title,
      coordinate: null,
      address: null,
      adcode: null,
      provenance: 'USER',
      retrievedAt: null,
      expiresAt: null,
      applicableDate: null,
      estimated: true,
    },
    title: stop.title,
    timing: timingFor(base.core.days[stop.dayIndex]!.date, stop),
    minimumStayMinutes: stop.startTime && stop.endTime && stop.endTime > stop.startTime
      ? clockMinutes(stop.endTime) - clockMinutes(stop.startTime)
      : null,
    costMinor: stop.costMinor,
    mustVisit: false,
    internalWalkMeters: null,
    openingWindow: null,
  }));
  const applied = applyChanges(base, changes, now);
  if (!applied.ok) throw new Error(applied.findings[0]?.message ?? '导入草案未能写入行程。');

  const document = applied.document;
  for (const [index, stop] of input.stops.entries()) {
    if (!stop.locked) continue;
    const visit = document.core.visits.find((candidate) => candidate.placeId === placeIds[index]);
    if (!visit) throw new Error('锁定项未能对应到行程安排。');
    document.visitDetails[visit.id] = {
      ...document.visitDetails[visit.id]!,
      protection: { locked: true, reason: stop.protectionReason ?? 'manual' },
    };
  }
  return document;
}
