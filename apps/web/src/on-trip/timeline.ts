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
  /** Explicit day to display even when previewClock is not active (e.g. preview-date selector without preview time). */
  focusDayId?: string;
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
  /** Suggested latest departure instant from origin (ISO); null when leg travel time is unknown (never assumes 0m leg). */
  latestDepartAt: string | null;
  /** Known incoming travel minutes from route facts; null when no route fact exists (never fabricated). */
  legMinutes: number | null;
  /** Milliseconds until latestDepartAt (negative = past suggested departure). Null when timing or legMinutes is unknown. */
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
  const date = preview.dayId ? fallbackDate : (preview.date ?? fallbackDate);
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

function incomingLegMinutes(doc: TripDocument, dayId: string, date: string, placeId: string, index: number, visitIds: string[]): number | null {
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

/** Days ordered chronologically by local date (shared by timeline and preview-day selectors). */
export function sortedTripDays(doc: TripDocument): TripDocument['core']['days'] {
  return [...doc.core.days].sort((a, b) => a.date.localeCompare(b.date));
}

export type FocusCountdownSummary = {
  /** True only when phase === 'during' and focus is a timed stop with departure info. */
  live: boolean;
  primaryLabel: string;
  /** Formatted countdown text when live; strictly null when not live. */
  primaryValue: string | null;
  primarySub: string;
  secondaryKind: 'depart' | 'next-arrival' | 'none';
  secondaryHeading: string;
  secondaryStopTitle: string | null;
  secondaryValueText: string;
  /** True when showing a placeholder like 待核路线耗时 instead of a clock/countdown. */
  secondaryValueMuted: boolean;
  /** Factual lines; countdown strings are never included unless live === true. */
  secondaryLines: string[];
  anchorNoteText: string | null;
};

/**
 * Pure view model for the focus-card countdown boxes:
 * - active stop: main countdown = time left until this stop's end; secondary points at next stop / nextAnchor arrival.
 * - upcoming/next/past focus: main = arrival station buffer countdown; secondary = latest departure (only if leg known).
 * - Never emits countdown strings when not live, and never renders mustArriveBy as latest departure when leg is unknown.
 */
export function summarizeFocusCountdown(timeline: OnTripTimeline): FocusCountdownSummary {
  const focus = timeline.focus;
  if (!focus || !focus.timed || !focus.departure) {
    return {
      live: false, primaryLabel: '进站余量倒计时', primaryValue: null, primarySub: '',
      secondaryKind: 'none', secondaryHeading: '', secondaryStopTitle: null,
      secondaryValueText: '', secondaryValueMuted: false, secondaryLines: [], anchorNoteText: null,
    };
  }
  const live = timeline.phase === 'during';
  const tz = timeline.timeZone;
  const dep = focus.departure;

  if (focus.status === 'active' && focus.departMs !== null) {
    const hintStop = (timeline.next && timeline.next.id !== focus.id && timeline.next.timed && timeline.next.departure ? timeline.next : null)
      ?? (timeline.nextAnchor && timeline.nextAnchor.id !== focus.id && timeline.nextAnchor.timed && timeline.nextAnchor.departure ? timeline.nextAnchor : null);
    let secondaryKind: FocusCountdownSummary['secondaryKind'] = 'none';
    let secondaryHeading = '';
    let secondaryStopTitle: string | null = null;
    let secondaryValueText = '';
    let secondaryValueMuted = false;
    let secondaryLines: string[] = [];
    if (hintStop?.departure) {
      const hd = hintStop.departure;
      const arriveClock = tripClock(hd.mustArriveBy ?? undefined, tz);
      secondaryKind = 'next-arrival';
      secondaryHeading = hintStop.id === timeline.next?.id ? '下一站进站提示' : '下一锁定锚点提示';
      secondaryStopTitle = hintStop.title;
      secondaryValueText = live ? (formatCountdown(hd.arriveInMs) ?? '') : `最迟 ${arriveClock} 到站`;
      const departLine = hd.legMinutes !== null && hd.latestDepartAt
        ? `建议最晚出发 ${tripClock(hd.latestDepartAt, tz)}${live && hd.departInMs !== null ? `（${formatCountdown(hd.departInMs)}）` : ''}`
        : '建议最晚出发：待核路线耗时';
      secondaryLines = [`最迟 ${arriveClock} 到站（预留 ${hd.bufferMinutes} 分钟）`, departLine];
    } else {
      secondaryHeading = '后续安排';
      secondaryValueText = '暂无待赶锚点';
      secondaryValueMuted = true;
    }
    const anchorNoteText = timeline.nextAnchor && timeline.nextAnchor.id !== focus.id && timeline.nextAnchor.id !== hintStop?.id && timeline.nextAnchor.departure
      ? `下一锁定锚点：${timeline.nextAnchor.title}（${timeline.nextAnchor.timeWindowText}）${live ? ` · 最迟 ${tripClock(timeline.nextAnchor.departure.mustArriveBy ?? undefined, tz)} 到站（余 ${formatCountdown(timeline.nextAnchor.departure.arriveInMs)}）` : ''}`
      : null;
    return {
      live,
      primaryLabel: '距本站结束还剩',
      primaryValue: live ? formatCountdown(focus.departMs - timeline.nowMs) : null,
      primarySub: `本站时段 ${focus.timeWindowText} · 按已排结束时刻计算`,
      secondaryKind, secondaryHeading, secondaryStopTitle, secondaryValueText, secondaryValueMuted, secondaryLines, anchorNoteText,
    };
  }

  const mustArriveClock = tripClock(dep.mustArriveBy ?? undefined, tz);
  const hasDepartClock = dep.legMinutes !== null && dep.latestDepartAt !== null;
  const secondaryLines = hasDepartClock
    ? [...(live && dep.departInMs !== null ? [`距建议出发：${formatCountdown(dep.departInMs)}`] : []), `接驳约 ${dep.legMinutes} 分钟`]
    : ['最迟到站时刻已知，补充接驳路线后再算最晚出发'];
  const anchorNoteText = timeline.nextAnchor && timeline.nextAnchor.id !== focus.id && timeline.nextAnchor.departure
    ? `下一锁定锚点：${timeline.nextAnchor.title}（${timeline.nextAnchor.timeWindowText}）${live ? ` · 最迟 ${tripClock(timeline.nextAnchor.departure.mustArriveBy ?? undefined, tz)} 到站（余 ${formatCountdown(timeline.nextAnchor.departure.arriveInMs)}）` : ''}`
    : null;
  return {
    live,
    primaryLabel: '进站余量倒计时',
    primaryValue: live ? formatCountdown(dep.arriveInMs) : null,
    primarySub: `最迟 ${mustArriveClock} 到站 · 预留 ${dep.bufferMinutes} 分钟`,
    secondaryKind: 'depart',
    secondaryHeading: '建议最晚出发',
    secondaryStopTitle: null,
    secondaryValueText: hasDepartClock ? tripClock(dep.latestDepartAt!, tz) : '待核路线耗时',
    secondaryValueMuted: !hasDepartClock,
    secondaryLines,
    anchorNoteText,
  };
}

/**
 * Pure on-trip timeline projection. Uses only trip `timeZone` and injected clocks (never host-local getters).
 */
export function computeOnTripTimeline(doc: TripDocument, options: OnTripTimelineOptions = {}): OnTripTimeline {
  const timeZone = doc.core.trip.timeZone || DEFAULT_TIME_ZONE;
  const realNowMs = (options.now !== undefined ? toEpochMs(options.now) : null) ?? Date.now();

  const daysSorted = sortedTripDays(doc);
  const minDate = daysSorted[0]?.date ?? doc.request.startDate;
  const maxDate = daysSorted.at(-1)?.date
    ?? new Date(Date.parse(`${minDate}T00:00:00Z`) + Math.max(0, doc.request.dayCount - 1) * 86_400_000).toISOString().slice(0, 10);

  const real = computePhase(realNowMs, timeZone, minDate, maxDate);
  const pc = options.previewClock;
  const pcDayId = pc && typeof pc === 'object' && !(pc instanceof Date) ? pc.dayId : undefined;
  const overrideDayId = pcDayId ?? options.focusDayId;
  const explicitPcDate = pc && typeof pc === 'object' && !(pc instanceof Date) && !pc.dayId ? pc.date : undefined;
  const targetDate = pcDayId
    ? (doc.core.days.find(d => d.id === pcDayId)?.date ?? real.todayDate)
    : (explicitPcDate ?? (overrideDayId ? (doc.core.days.find(d => d.id === overrideDayId)?.date ?? real.todayDate) : real.todayDate));

  let previewMs: number | null = null;
  if (pc !== null && pc !== undefined) {
    const normalized = pc && typeof pc === 'object' && !(pc instanceof Date) ? { date: targetDate, time: pc.time } : pc;
    previewMs = resolvePreviewClock(normalized, timeZone, targetDate);
  }
  const isPreview = previewMs !== null;
  const nowMs = previewMs ?? realNowMs;
  const eff = computePhase(nowMs, timeZone, minDate, maxDate);

  let focusedDay = eff.phase === 'before' ? daysSorted[0]
    : eff.phase === 'after' ? daysSorted.at(-1)
    : daysSorted.find(d => d.date === eff.todayDate) ?? daysSorted.find(d => d.date >= eff.todayDate) ?? daysSorted.at(-1);
  if (overrideDayId) {
    const requested = daysSorted.find(d => d.id === overrideDayId);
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
      const legMinutes = incomingLegMinutes(doc, focusedDay.id, focusedDay.date, visit.placeId, index, focusedDay.visitIds);
      const latestDepartMs = legMinutes !== null ? mustArriveMs - legMinutes * 60_000 : null;
      departure = {
        bufferMinutes,
        mustArriveBy: new Date(mustArriveMs).toISOString(),
        latestDepartAt: latestDepartMs !== null ? new Date(latestDepartMs).toISOString() : null,
        legMinutes,
        departInMs: latestDepartMs !== null ? latestDepartMs - nowMs : null,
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
