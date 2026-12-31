import { DEFAULT_TIME_ZONE } from '@morrow/domain';
import { readProtection } from './protection.ts';
import { tripClock } from './trip-locale.ts';
import type { TripDocument } from './types.ts';

export type IcsExportOptions = {
  /**
   * Default station/entry advance reminder in minutes for fixed-transit, booked, or locked stops
   * that do not set `visitDetails.bufferBeforeMinutes`. Defaults to 30.
   */
  stationBufferMinutes?: number;
  /** DTSTAMP source. Defaults to `doc.updatedAt` (then epoch) so identical exports stay byte-identical. */
  now?: Date | string;
};

const MAX_LINE_OCTETS = 75;
const DEFAULT_REMINDER_MINUTES = 30;
const textEncoder = new TextEncoder();

/**
 * RFC 5545 §3.3.11 TEXT escaping: backslash, CRLF/LF/CR, semicolon and comma.
 * Other C0/C1 controls (excluding tab, already untouched) are stripped so content lines never inject raw breaks.
 */
export function escapeIcsText(value: string): string {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u0080-\u009F]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/**
 * RFC 5545 §3.1 line folding: at most 75 UTF-8 octets per physical line (excluding CRLF),
 * continuation lines start with one space, and multi-byte code points are never split.
 */
export function foldIcsLine(logicalLine: string): string[] {
  const clean = logicalLine.replace(/\r\n|\r|\n/g, '');
  if (!clean) return [''];
  const physical: string[] = [];
  let current = '';
  let currentBytes = 0;
  for (const char of clean) {
    const charBytes = textEncoder.encode(char).byteLength;
    if (currentBytes + charBytes > MAX_LINE_OCTETS && current) {
      physical.push(current);
      current = ` ${char}`;
      currentBytes = 1 + charBytes;
    } else {
      current += char;
      currentBytes += charBytes;
    }
  }
  if (current) physical.push(current);
  return physical;
}

function toEpochMs(value: unknown): number | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value !== 'string' || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function utcDateTime(ms: number): string {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function compactDate(date: string): string {
  return date.replace(/-/g, '');
}

function nextCalendarDate(date: string): string {
  const start = Date.parse(`${date}T00:00:00Z`);
  return new Date(start + 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');
}

function nonNegativeInt(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
}

/** Stable UID for one visit so re-importing an edited export updates the existing calendar entry. */
export function icsEventUid(visitId: string): string {
  return `${encodeURIComponent(visitId)}@morrow`;
}

/**
 * Zero-dependency RFC 5545 `.ics` exporter.
 * - Timed visits emit exact UTC `DTSTART`/`DTEND` instants (`Z`, no VTIMEZONE needed) and preserve the trip
 *   timezone via `X-WR-TIMEZONE` plus local clock text in `DESCRIPTION`.
 * - Untimed visits emit `VALUE=DATE` all-day events (`DTEND` is the exclusive next calendar date).
 * - Fixed transit / booked / locked stops (excluding already completed ones) emit a `DISPLAY` `VALARM`
 *   with `TRIGGER:-PT{N}M`, using per-visit `bufferBeforeMinutes` then `options.stationBufferMinutes` (default 30).
 * - Privacy: built strictly from an allowlist of public itinerary fields. Never reads private notes,
 *   private checklists, actor preferences, booking remarks or raw booking payloads into output.
 */
export function exportIcs(doc: TripDocument, options: IcsExportOptions = {}): string {
  const timeZone = doc.core.trip.timeZone || DEFAULT_TIME_ZONE;
  const dtstampMs = toEpochMs(options.now) ?? toEpochMs(doc.updatedAt) ?? 0;
  const dtstamp = utcDateTime(dtstampMs);
  const defaultBuffer = nonNegativeInt(options.stationBufferMinutes) ?? DEFAULT_REMINDER_MINUTES;
  const city = (doc.request.city || doc.core.trip.title || '旅行').trim();

  const visitsById = new Map(doc.core.visits.map(visit => [visit.id, visit]));
  const placesById = new Map(doc.core.places.map(place => [place.id, place]));
  const days = [...doc.core.days].sort((a, b) => a.date.localeCompare(b.date));

  const logicalLines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Morrow//Morrow Travel Planner//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(`${city}行程`)}`,
    `X-WR-TIMEZONE:${escapeIcsText(timeZone)}`,
  ];

  const seenVisitIds = new Set<string>();
  for (const day of days) {
    const dayDate = /^\d{4}-\d{2}-\d{2}$/.test(day.date) ? day.date : doc.request.startDate;
    for (const visitId of day.visitIds) {
      if (seenVisitIds.has(visitId)) continue;
      const visit = visitsById.get(visitId);
      if (!visit) continue;
      seenVisitIds.add(visit.id);

      const details = doc.visitDetails[visit.id];
      const place = placesById.get(visit.placeId);
      const protection = readProtection(details?.protection);
      const hasBooking = Boolean(details?.booking); // boolean fact only; booking fields are never serialized
      const summary = (visit.title || place?.name || '行程站点').trim() || '行程站点';
      const sequence = nonNegativeInt(visit.version) ?? 0;

      logicalLines.push('BEGIN:VEVENT');
      logicalLines.push(`UID:${escapeIcsText(icsEventUid(visit.id))}`);
      logicalLines.push(`DTSTAMP:${dtstamp}`);
      logicalLines.push(`SEQUENCE:${sequence}`);

      const arrivalMs = visit.timing ? toEpochMs(visit.timing.arrival) : null;
      const departMs = visit.timing ? toEpochMs(visit.timing.depart) : null;
      const timed = arrivalMs !== null && departMs !== null;
      let localWindowText = '时间待定';
      if (timed && arrivalMs !== null && departMs !== null) {
        const fallbackDuration = Math.max(1, visit.minimumStayMinutes ?? 60);
        const endMs = departMs > arrivalMs ? departMs : arrivalMs + fallbackDuration * 60_000;
        const endIso = departMs > arrivalMs ? visit.timing!.depart : new Date(endMs).toISOString();
        logicalLines.push(`DTSTART:${utcDateTime(arrivalMs)}`);
        logicalLines.push(`DTEND:${utcDateTime(endMs)}`);
        localWindowText = `${tripClock(visit.timing!.arrival, timeZone)}–${tripClock(endIso, timeZone)}`;
      } else {
        logicalLines.push(`DTSTART;VALUE=DATE:${compactDate(dayDate)}`);
        logicalLines.push(`DTEND;VALUE=DATE:${nextCalendarDate(dayDate)}`);
      }

      logicalLines.push(`SUMMARY:${escapeIcsText(summary)}`);
      const placeName = place?.name?.trim() || '';
      const address = doc.placeDetails[visit.placeId]?.address?.trim() || '';
      const location = address && placeName && !address.includes(placeName)
        ? `${placeName}，${address}`
        : (address || placeName);
      if (location) logicalLines.push(`LOCATION:${escapeIcsText(location)}`);
      logicalLines.push(`DESCRIPTION:${escapeIcsText(`向野行程 · 行程时区 ${timeZone} · 当地时间 ${localWindowText}`)}`);

      const isCompleted = protection?.locked === true && protection.reason === 'completed';
      const isFixedOrBooked = hasBooking || protection?.reason === 'transit'
        || protection?.reason === 'booking' || protection?.reason === 'appointment';
      const needsReminder = !isCompleted && (protection?.locked === true || isFixedOrBooked);
      if (needsReminder) {
        const reminderMinutes = nonNegativeInt(details?.bufferBeforeMinutes) ?? defaultBuffer;
        logicalLines.push(
          'BEGIN:VALARM',
          'ACTION:DISPLAY',
          `TRIGGER:-PT${reminderMinutes}M`,
          `DESCRIPTION:${escapeIcsText(`提前提醒：${summary}`)}`,
          'END:VALARM',
        );
      }

      logicalLines.push('END:VEVENT');
    }
  }

  logicalLines.push('END:VCALENDAR');
  return `${logicalLines.flatMap(foldIcsLine).join('\r\n')}\r\n`;
}
