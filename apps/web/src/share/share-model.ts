import {
  DEFAULT_TIME_ZONE, isLocked, publicTripDocument, readProtection, routeLegAt, tripClock, validatePlan,
} from '@morrow/web-core';
import type { RouteFact, TripDocument } from '@morrow/web-core';

export type ShareStyle = 'rail' | 'island';
export type ShareScope = 'day' | 'trip';
export type ShareVerificationStatus = 'verified' | 'pending';
export type ShareBadge = '已锁定' | '已订';

export type ShareModelOptions = {
  style?: ShareStyle;
  scope?: ShareScope;
  /** Selected day when `scope === 'day'`. Defaults to `dayIndex` then the first chronological day. */
  dayId?: string;
  /** 0-based index into chronological trip days (fallback when `dayId` is not given/found). */
  dayIndex?: number;
  /** Clock used for verification/freshness checks. Defaults to `Date.now()`. */
  now?: Date | number | string;
};

export type ShareStop = {
  id: string;
  index: number; // 1-based sequence within the day
  title: string;
  timed: boolean;
  timeText: string;
  arrivalClock: string | null;
  departClock: string | null;
  /** Incoming leg transport mode label ('公共交通' | '步行' | '驾车'), or null when unknown (never fabricated). */
  transportLabel: string | null;
  status: ShareVerificationStatus;
  statusLabel: '已核' | '待核';
  isLocked: boolean;
  isBooked: boolean;
  badges: ShareBadge[];
};

export type ShareDay = {
  id: string;
  date: string;
  dayNumber: number; // 1-based position in the full itinerary (preserved in single-day scope)
  weekdayLabel: string;
  dateLabel: string;
  label: string;
  stops: ShareStop[];
  transportLabels: string[];
};

export type ShareModel = {
  city: string;
  title: string;
  timeZone: string;
  style: ShareStyle;
  scope: ShareScope;
  /** Selected date range (equals the single day's date for `scope === 'day'`). */
  startDate: string;
  endDate: string;
  dateRangeText: string;
  tripStartDate: string;
  tripEndDate: string;
  /** Selected day count (always `days.length`). */
  dayCount: number;
  totalDayCount: number;
  totalStops: number;
  days: ShareDay[];
};

const TRANSPORT_LABELS: Record<RouteFact['mode'], string | null> = {
  walk: '步行', transit: '公共交通', drive: '驾车', unknown: null,
};

function normalizeStyle(value: unknown): ShareStyle {
  return value === 'island' ? 'island' : 'rail';
}

function normalizeScope(value: unknown): ShareScope {
  return value === 'trip' || value === 'full' || value === 'all' ? 'trip' : 'day';
}

function toNowMs(now: ShareModelOptions['now']): number {
  if (now instanceof Date) return Number.isFinite(now.getTime()) ? now.getTime() : Date.now();
  if (typeof now === 'number') return Number.isFinite(now) ? now : Date.now();
  if (typeof now === 'string') {
    const ms = Date.parse(now);
    return Number.isFinite(ms) ? ms : Date.now();
  }
  return Date.now();
}

function utcWeekdayLabel(date: string): string {
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(ms)) return '';
  return new Intl.DateTimeFormat('zh-CN', { timeZone: 'UTC', weekday: 'short' }).format(new Date(ms));
}

function shortDateLabel(date: string): string {
  const parts = date.split('-').map(Number);
  return parts.length === 3 && parts.every(Number.isFinite) ? `${parts[1]}月${parts[2]}日` : date;
}

/** Matches workbench `placeFresh` semantics with an explicit clock (never trusts expired or undated facts). */
function sourceIsFresh(source: TripDocument['placeDetails'][string] | undefined, dayDate: string, nowMs: number): boolean {
  return Boolean(source && source.retrievedAt && source.expiresAt
    && (!source.applicableDate || source.applicableDate === dayDate)
    && Date.parse(source.expiresAt) > nowMs);
}

function incomingTransportLabel(doc: TripDocument, day: TripDocument['core']['days'][number], visitId: string, index: number): string | null {
  const dayDetails = doc.dayDetails[day.id];
  if (!dayDetails) return null;
  const visit = doc.core.visits.find(item => item.id === visitId);
  if (!visit) return null;
  const previousId = index > 0 ? doc.core.visits.find(item => item.id === day.visitIds[index - 1])?.placeId : undefined;
  const fromPlaceId = index === 0 ? dayDetails.anchor?.id ?? previousId : previousId;
  const matches = (leg: RouteFact | undefined): leg is RouteFact => Boolean(
    leg && leg.toPlaceId === visit.placeId
      && (!fromPlaceId || leg.fromPlaceId === fromPlaceId)
      && (!leg.applicableDate || leg.applicableDate === day.date),
  );
  const slotLeg = routeLegAt(dayDetails, index);
  const leg = matches(slotLeg) ? slotLeg : (!dayDetails.legSlots ? dayDetails.legs.find(matches) : undefined);
  return leg ? TRANSPORT_LABELS[leg.mode] ?? null : null;
}

/**
 * Builds the share-card projection.
 * Runs `publicTripDocument` first and only extracts public city/date/timeline facts:
 * city, dates, daily time windows, incoming transport mode labels, verified/pending status,
 * and locked/booked badges. Never reads private notes, private checklists, actor preferences
 * or any booking field into the output (only a non-sensitive boolean existence check for `已订`).
 */
export function buildShareModel(doc: TripDocument, options?: ShareModelOptions | ShareScope): ShareModel {
  const clean = publicTripDocument(doc); // mandatory privacy projection first
  const opts: ShareModelOptions = typeof options === 'string' ? { scope: options } : (options ?? {});
  const style = normalizeStyle(opts.style);
  const scope = normalizeScope(opts.scope);
  const nowMs = toNowMs(opts.now);
  const nowIso = new Date(nowMs).toISOString();
  const timeZone = clean.core.trip.timeZone || DEFAULT_TIME_ZONE;
  const city = (clean.request.city || clean.core.trip.title || '旅行').trim() || '旅行';

  const chronologicalDays = [...clean.core.days].sort((a, b) => a.date.localeCompare(b.date));
  let selectedDays = chronologicalDays;
  if (scope === 'day') {
    const byId = opts.dayId ? chronologicalDays.findIndex(day => day.id === opts.dayId) : -1;
    const byIndex = opts.dayIndex !== undefined && Number.isInteger(opts.dayIndex) && opts.dayIndex >= 0
      ? opts.dayIndex : 0;
    const chosenIndex = byId >= 0 ? byId : Math.min(byIndex, Math.max(0, chronologicalDays.length - 1));
    selectedDays = chronologicalDays.length ? [chronologicalDays[chosenIndex]!] : [];
  }

  const visitsById = new Map(clean.core.visits.map(visit => [visit.id, visit]));
  const placesById = new Map(clean.core.places.map(place => [place.id, place]));
  const validation = validatePlan(clean, nowIso);
  const findingsByVisit = new Map<string, number>();
  for (const finding of validation.findings) {
    if (!finding.entityId) continue;
    findingsByVisit.set(finding.entityId, (findingsByVisit.get(finding.entityId) ?? 0) + 1);
  }

  const days: ShareDay[] = selectedDays.map((day) => {
    const dayNumber = chronologicalDays.findIndex(item => item.id === day.id) + 1 || 1;
    const weekdayLabel = utcWeekdayLabel(day.date);
    const dateLabel = shortDateLabel(day.date);
    const stops: ShareStop[] = [];
    for (const [position, visitId] of day.visitIds.entries()) {
      const visit = visitsById.get(visitId);
      if (!visit) continue;
      const place = placesById.get(visit.placeId);
      const details = clean.visitDetails[visit.id];
      const protection = readProtection(details?.protection);
      const arrivalMs = visit.timing ? Date.parse(visit.timing.arrival) : NaN;
      const departMs = visit.timing ? Date.parse(visit.timing.depart) : NaN;
      const timed = Boolean(visit.timing && Number.isFinite(arrivalMs) && Number.isFinite(departMs));
      const arrivalClock = timed ? tripClock(visit.timing!.arrival, timeZone) : null;
      const departClock = timed ? tripClock(visit.timing!.depart, timeZone) : null;
      const transportLabel = incomingTransportLabel(clean, day, visit.id, position);
      const verified = (findingsByVisit.get(visit.id) ?? 0) === 0
        && Boolean(sourceIsFresh(clean.placeDetails[visit.placeId], day.date, nowMs))
        && !clean.placeDetails[visit.placeId]?.estimated;
      const locked = isLocked(details?.protection);
      // `publicTripDocument` removes the whole booking record; UI-saved bookings always carry
      // protection reason booking/transit, and the boolean existence check covers legacy/unlocked fixtures.
      const booked = Boolean(doc.visitDetails[visit.id]?.booking)
        || protection?.reason === 'booking' || protection?.reason === 'transit';
      const badges: ShareBadge[] = [...(locked ? (['已锁定'] as const) : []), ...(booked ? (['已订'] as const) : [])];
      stops.push({
        id: visit.id,
        index: position + 1,
        title: visit.title || place?.name || '未命名地点',
        timed,
        timeText: arrivalClock && departClock ? `${arrivalClock}–${departClock}` : '时间待定',
        arrivalClock,
        departClock,
        transportLabel,
        status: verified ? 'verified' : 'pending',
        statusLabel: verified ? '已核' : '待核',
        isLocked: locked,
        isBooked: booked,
        badges,
      });
    }
    const transportLabels = [...new Set(stops.flatMap(stop => stop.transportLabel ? [stop.transportLabel] : []))];
    return {
      id: day.id, date: day.date, dayNumber, weekdayLabel, dateLabel,
      label: `第 ${dayNumber} 天 · ${dateLabel}`,
      stops, transportLabels,
    };
  });

  const tripStartDate = chronologicalDays[0]?.date ?? clean.request.startDate;
  const tripEndDate = chronologicalDays.at(-1)?.date ?? tripStartDate;
  const startDate = days[0]?.date ?? tripStartDate;
  const endDate = days.at(-1)?.date ?? startDate;
  const dateRangeText = scope === 'day' && days[0]
    ? `${days[0].date} ${days[0].weekdayLabel}`.trim()
    : tripStartDate === tripEndDate ? tripStartDate : `${tripStartDate} – ${tripEndDate}`;

  return {
    city,
    title: `${city}行程`,
    timeZone,
    style,
    scope,
    startDate,
    endDate,
    dateRangeText,
    tripStartDate,
    tripEndDate,
    dayCount: days.length,
    totalDayCount: chronologicalDays.length,
    totalStops: days.reduce((sum, day) => sum + day.stops.length, 0),
    days,
  };
}

/** Alias for callers that prefer `create*` naming. */
export const createShareModel = buildShareModel;
