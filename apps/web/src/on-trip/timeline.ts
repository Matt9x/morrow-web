import {
  DEFAULT_TIME_ZONE, isLocked, localInstant, readProtection, requiresDepartureSlot, routeLegAt, tripClock,
} from '@morrow/web-core';
import type { BookingDetails, ProtectionReason, RouteFact, TripDocument } from '@morrow/web-core';

export type OnTripPhase = 'before' | 'during' | 'after';
export type OnTripStopStatus = 'active' | 'next' | 'upcoming' | 'past' | 'completed';

export const ON_TRIP_STATUS_LABELS: Record<OnTripStopStatus, string> = {
  active: '进行中',
  next: '下一站',
  upcoming: '即将出发',
  past: '已过时段',
  completed: '已完成',
};

export type PreviewClockInput =
  | string
  | number
  | Date
  | { dayId?: string; date?: string; time: string };

export type OnTripTimelineOptions = {
  /** Real clock source. Defaults to Date.now(). Never read via host-local date getters. */
  now?: Date | number | string;
  /** Injected preview clock for non-trip days or portfolio demos. Null/undefined uses real time. */
  previewClock?: PreviewClockInput | null;
  /** Default station/entry buffer minutes when a stop has no visitDetails.bufferBeforeMinutes. */
  stationBufferMinutes?: number;
};

export type OnTripBookingSummary = {
  category: BookingDetails['category'];
  categoryLabel: string;
  trainCode: string | null;
  confirmedClock: string | null;
  remark: string | null;
  text: string;
};

export type OnTripDepartureInfo = {
  /** Effective station/entry buffer (进站余量) in minutes. */
  bufferMinutes: number;
  /** Latest safe arrival instant at the venue/station gate (ISO), null when no arrival clock exists. */
  mustArriveBy: string | null;
  /** Suggested latest departure instant from origin (ISO); falls back to mustArriveBy when leg time is unknown. */
  latestDepartAt: string | null;
  /** Known incoming travel minutes from route facts; null when no route fact exists (never fabricated). */
  legMinutes: number | null;
  /** Milliseconds until latestDepartAt (negative = past suggested departure). Null when no timing. */
  departInMs: number | null;
  /** Milliseconds until mustArriveBy (进站余量倒计时). Null when no timing. */
  arriveInMs: number | null;
  /** True when computed against a live locked anchor (locked && reason !== 'completed'). */
  fromLockedAnchor: boolean;
};

export type OnTripStop = {
  id: string;
  placeId: string;
  dayId: string;
  dayDate: string;
  /** Position within day.visitIds. */
  index: number;
  title: string;
  timed: boolean;
  arrivalAt: string | null;
  departAt: string | null;
  arrivalMs: number | null;
  departMs: number | null;
  arrivalClock: string | null;
  departClock: string | null;
  timeWindowText: string;
  status: OnTripStopStatus;
  isCompleted: boolean;
  isLocked: boolean;
  lockReason: ProtectionReason | null;
  mustVisit: boolean;
  hasBooking: boolean;
  booking: OnTripBookingSummary | null;
  /** Null for untimed stops so no caller can render a fabricated buffer. */
  bufferMinutes: number | null;
  /** Null for untimed stops. */
  departure: OnTripDepartureInfo | null;
  /** 1-based sequence position among uncompleted untimed stops on the focused day. */
  queuePosition: number | null;
};

export type OnTripDaySummary = {
  id: string;
  date: string;
  /** 1-based chronological day number. */
  dayNumber: number;
  label: string;
};

export type OnTripTimeline = {
  phase: OnTripPhase;
  realPhase: OnTripPhase;
  isPreview: boolean;
  timeZone: string;
  nowMs: number;
  realNowMs: number;
  todayDate: string;
  /** Calendar days until start date in trip timeZone: positive before, 0 on Day 1, negative after trip ends. */
  daysUntilStart: number;
  day: OnTripDaySummary | null;
  stops: OnTripStop[];
  timedStops: OnTripStop[];
  /** timing === null stops in strict itinerary order for sequential check-in (顺序打卡列表). */
  untimedStops: OnTripStop[];
  current: OnTripStop | null;
  next: OnTripStop | null;
  focus: OnTripStop | null;
  /** Nearest upcoming live locked anchor (booking/transit/manual, not completed) on the focused day. */
  nextAnchor: OnTripStop | null;
  completedCount: number;
  totalCount: number;
};

const pad2 = (n: number) => String(n).padStart(2, '0');

function dateParts(ms: number, timeZone: string): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(ms);
  const get = (type: string) => Number(parts.find(p => p.type === type)?.value);
  return { year: get('year'), month: get('month'), day: get('day') };
}

/** Local calendar date (YYYY-MM-DD) of an epoch instant in the given IANA time zone. */
export function tripLocalDate(ms: number, timeZone: string): string {
  const p = dateParts(ms, timeZone);
  return `${String(p.year).padStart(4, '0')}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** Signed calendar-day difference toDate - fromDate using pure UTC day arithmetic (DST-safe). */
export function calendarDayDiff(fromDate: string, toDate: string): number {
  const from = Date.parse(`${fromDate}T00:00:00Z`);
  const to = Date.parse(`${toDate}T00:00:00Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return 0;
  return Math.round((to - from) / 86_400_000);
}

function toEpochMs(value: Date | number | string): number | null {
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function resolvePreviewClock(preview: PreviewClockInput | null | undefined, timeZone: string, fallbackDate: string): number | null {
  if (preview === null || preview === undefined) return null;
  if (preview instanceof Date || typeof preview === 'number') return toEpochMs(preview);
  if (typeof preview === 'string') {
    const trimmed = preview.trim();
    if (!trimmed) return null;
    // Wall-clock local datetime without zone, e.g. "2026-11-22T13:00" → resolve in trip timeZone.
    const wall = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?$/.exec(trimmed);
    if (wall) {
      const iso = localInstant(wall[1]!, wall[2]!, timeZone);
      return iso ? Date.parse(iso) : null;
    }
    return toEpochMs(trimmed);
  }
  const date = preview.date ?? fallbackDate;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(preview.time)) return null;
  const iso = localInstant(date, preview.time, timeZone);
  return iso ? Date.parse(iso) : null;
}

function computePhase(ms: number, timeZone: string, minDate: string, maxDate: string): { phase: OnTripPhase; todayDate: string; daysUntilStart: number } {
  const todayDate = tripLocalDate(ms, timeZone);
  const daysUntilStart = calendarDayDiff(todayDate, minDate);
  const phase: OnTripPhase = todayDate < minDate ? 'before' : todayDate > maxDate ? 'after' : 'during';
  return { phase, todayDate, daysUntilStart };
}

const BOOKING_CATEGORY_LABELS: Record<BookingDetails['category'], string> = {
  lodging: '住宿预订',
  transit: '车票/交通',
  activity: '活动预订',
  other: '已订安排',
};

function bookingSummaryOf(doc: TripDocument, visitId: string, timeZone: string): OnTripBookingSummary | null {
  const booking = doc.visitDetails[visitId]?.booking;
  if (!booking) return null;
  const categoryLabel = BOOKING_CATEGORY_LABELS[booking.category] ?? '已订安排';
  const trainCode = booking.trainCode?.trim() || null;
  const confirmedClock = booking.confirmedAt
    ? (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(booking.confirmedAt) ? booking.confirmedAt.slice(11, 16) : tripClock(booking.confirmedAt, timeZone) || null)
    : null;
  const remark = booking.remark?.trim() || null;
  const parts = [trainCode ? `${trainCode} 次` : categoryLabel];
  if (trainCode && booking.category !== 'transit') parts.push(categoryLabel);
  if (confirmedClock) parts.push(`${confirmedClock} 确认`);
  if (remark) parts.push(remark);
  return { category: booking.category, categoryLabel, trainCode, confirmedClock, remark, text: parts.join(' · ') };
}

function incomingLegMinutes(doc: TripDocument, dayId: string, date: string, visitId: string, placeId: string, index: number, visitIds: string[]): number | null {
  const details = doc.dayDetails[dayId];
  if (!details) return null;
  const fromPlaceId = index === 0 ? details.anchor?.id : doc.core.visits.find(v => v.id === visitIds[index - 1])?.placeId;
  const matches = (leg: RouteFact) => leg.toPlaceId === placeId
    && (!fromPlaceId || leg.fromPlaceId === fromPlaceId)
    && (!leg.applicableDate || leg.applicableDate === date);
  const slot = routeLegAt(details, index);
  const leg = slot && matches(slot) ? slot : details.legSlots ? undefined : details.legs.find(matches);
  const minutes = leg?.durationMinutes;
  return typeof minutes === 'number' && Number.isFinite(minutes) && minutes >= 0 ? minutes : null;
}

/** Deterministic countdown text; strictly returns null for null input (untimed stops never get a countdown). */
export function formatCountdown(ms: number | null): string | null {
  if (ms === null || !Number.isFinite(ms)) return null;
  const minutes = Math.ceil(Math.abs(ms) / 60_000);
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const label = hours > 0 ? (rest > 0 ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`) : `${minutes} 分钟`;
  if (ms < 0) return `已超 ${label}`;
  return label;
}

/**
 * Pure on-trip timeline projection. Uses only trip `timeZone` and injected clocks (never host-local getters).
 */
export function computeOnTripTimeline(doc: TripDocument, options: OnTripTimelineOptions = {}): OnTripTimeline {
  const timeZone = doc.core.trip.timeZone || DEFAULT_TIME_ZONE;
  const realNowMs = (options.now !== undefined ? toEpochMs(options.now) : null) ?? Date.now();

  const daysSorted = [...doc.core.days].sort((a, b) => a.date.localeCompare(b.date));
  const minDate = daysSorted[0]?.date ?? doc.request.startDate;
  const maxDate = daysSorted.at(-1)?.date
    ?? new Date(Date.parse(`${minDate}T00:00:00Z`) + Math.max(0, doc.request.dayCount - 1) * 86_400_000).toISOString().slice(0, 10);

  const real = computePhase(realNowMs, timeZone, minDate, maxDate);
  let previewMs: number | null = null;
  const pc = options.previewClock;
  if (pc !== null && pc !== undefined) {
    const pcDayId = typeof pc === 'object' && !(pc instanceof Date) ? pc.dayId : undefined;
    const fallbackDate = pcDayId ? doc.core.days.find(d => d.id === pcDayId)?.date ?? minDate : real.todayDate;
    previewMs = resolvePreviewClock(pc, timeZone, fallbackDate);
  }
  const isPreview = previewMs !== null;
  const nowMs = previewMs ?? realNowMs;
  const eff = computePhase(nowMs, timeZone, minDate, maxDate);

  let focusedDay = eff.phase === 'before' ? daysSorted[0]
    : eff.phase === 'after' ? daysSorted.at(-1)
    : daysSorted.find(d => d.date === eff.todayDate) ?? daysSorted.find(d => d.date >= eff.todayDate) ?? daysSorted.at(-1);
  // Explicit preview dayId pins which day's timeline to inspect while keeping that day's local wall clock.
  if (pc && typeof pc === 'object' && !(pc instanceof Date) && pc.dayId) {
    const requested = doc.core.days.find(d => d.id === pc.dayId);
    if (requested) focusedDay = requested;
  }
  const focusedDayIndex = focusedDay ? daysSorted.findIndex(d => d.id === focusedDay.id) : -1;
  const daySummary: OnTripDaySummary | null = focusedDay
    ? { id: focusedDay.id, date: focusedDay.date, dayNumber: focusedDayIndex + 1, label: `Day ${focusedDayIndex + 1} · ${focusedDay.date.slice(5)}` }
    : null;

  const defaultBuffer = options.stationBufferMinutes !== undefined && Number.isInteger(options.stationBufferMinutes) && options.stationBufferMinutes >= 0
    ? options.stationBufferMinutes : 0;

  const rawStops: OnTripStop[] = focusedDay ? focusedDay.visitIds.map((id, index): OnTripStop | null => {
    const visit = doc.core.visits.find(v => v.id === id);
    if (!visit) return null;
    const details = doc.visitDetails[visit.id];
    const protection = readProtection(details?.protection);
    const completed = protection?.locked === true && protection.reason === 'completed';
    const locked = isLocked(details?.protection);
    const arrivalMs = visit.timing ? Date.parse(visit.timing.arrival) : NaN;
    const departMs = visit.timing ? Date.parse(visit.timing.depart) : NaN;
    const hasValidWindow = visit.timing !== null && Number.isFinite(arrivalMs) && Number.isFinite(departMs);
    const stopTz = focusedDay.timeZone || timeZone;
    const arrivalClock = hasValidWindow ? tripClock(visit.timing!.arrival, stopTz) : null;
    const departClock = hasValidWindow ? tripClock(visit.timing!.depart, stopTz) : null;
    const bufferMinutes = hasValidWindow ? (details?.bufferBeforeMinutes ?? defaultBuffer) : null;
    let departure: OnTripDepartureInfo | null = null;
    if (hasValidWindow && bufferMinutes !== null) {
      const mustArriveMs = arrivalMs - bufferMinutes * 60_000;
      const legMinutes = incomingLegMinutes(doc, focusedDay.id, focusedDay.date, visit.id, visit.placeId, index, focusedDay.visitIds);
      const latestDepartMs = legMinutes !== null ? mustArriveMs - legMinutes * 60_000 : mustArriveMs;
      departure = {
        bufferMinutes,
        mustArriveBy: new Date(mustArriveMs).toISOString(),
        latestDepartAt: new Date(latestDepartMs).toISOString(),
        legMinutes,
        departInMs: latestDepartMs - nowMs,
        arriveInMs: mustArriveMs - nowMs,
        fromLockedAnchor: requiresDepartureSlot(details?.protection),
      };
    }
    return {
      id: visit.id, placeId: visit.placeId, dayId: visit.dayId, dayDate: focusedDay.date, index,
      title: visit.title, timed: hasValidWindow,
      arrivalAt: hasValidWindow ? visit.timing!.arrival : null,
      departAt: hasValidWindow ? visit.timing!.depart : null,
      arrivalMs: hasValidWindow ? arrivalMs : null,
      departMs: hasValidWindow ? departMs : null,
      arrivalClock, departClock,
      timeWindowText: arrivalClock && departClock ? `${arrivalClock}–${departClock}` : '时间待定',
      status: 'upcoming' as OnTripStopStatus,
      isCompleted: completed, isLocked: locked, lockReason: protection?.reason ?? null,
      mustVisit: Boolean(details?.mustVisit),
      hasBooking: Boolean(details?.booking), booking: bookingSummaryOf(doc, visit.id, stopTz),
      bufferMinutes, departure, queuePosition: null,
    } satisfies OnTripStop;
  }).filter((s): s is OnTripStop => s !== null) : [];

  // Status assignment on the focused day.
  let nextStop: OnTripStop | null = null;
  let currentStop: OnTripStop | null = null;
  for (const stop of rawStops) {
    if (stop.isCompleted) { stop.status = 'completed'; continue; }
    if (!stop.timed) { stop.status = 'upcoming'; continue; }
    if (eff.phase === 'after') { stop.status = 'past'; continue; }
    if (eff.phase === 'during' && stop.arrivalMs !== null && stop.departMs !== null) {
      if (nowMs >= stop.arrivalMs && nowMs < stop.departMs) {
        stop.status = 'active';
        if (!currentStop || (stop.departMs ?? Infinity) < (currentStop.departMs ?? Infinity)) currentStop = stop;
        continue;
      }
      if (nowMs >= stop.departMs) { stop.status = 'past'; continue; }
    }
    stop.status = nextStop ? 'upcoming' : 'next';
    if (!nextStop) nextStop = stop;
  }

  // Sequential untimed checklist numbering (1..k among uncompleted untimed stops).
  let queueSeq = 0;
  for (const stop of rawStops) {
    if (!stop.timed && !stop.isCompleted) stop.queuePosition = ++queueSeq;
  }

  // Fallback next/focus: after active or timed-next, consider next pending untimed checklist item when no upcoming timed stop exists.
  const firstUntimedPending = rawStops.find(s => !s.timed && !s.isCompleted) ?? null;
  const nextTarget = nextStop ?? (eff.phase !== 'after' ? firstUntimedPending : null);
  const focus = eff.phase === 'after' ? null : (currentStop ?? nextTarget);
  const nextAnchor = eff.phase === 'after' ? null : rawStops.find(s =>
    !s.isCompleted && s.timed && requiresDepartureSlot(doc.visitDetails[s.id]?.protection)
    && (eff.phase === 'before' || s.departMs === null || s.departMs > nowMs)
  ) ?? null;

  return {
    phase: eff.phase, realPhase: real.phase, isPreview, timeZone,
    nowMs, realNowMs, todayDate: eff.todayDate, daysUntilStart: eff.daysUntilStart,
    day: daySummary,
    stops: rawStops,
    timedStops: rawStops.filter(s => s.timed),
    untimedStops: rawStops.filter(s => !s.timed),
    current: currentStop, next: nextTarget, focus, nextAnchor,
    completedCount: rawStops.filter(s => s.isCompleted).length,
    totalCount: rawStops.length,
  };
}
