import { describe, expect, it } from 'vitest';
import { localInstant } from '../src/trip-locale.ts';
import { applyChanges, createTripDocument, exportIcs, publicTripDocument } from '../src/index.ts';
import type { PlanChange, PlaceCandidate, TripDocument } from '../src/index.ts';

const now = '2031-01-04T02:00:00Z';

function candidate(id: string, name: string, date: string): PlaceCandidate {
  return {
    id, name, coordinate: { latitude: 31.23, longitude: 121.47, crs: 'GCJ-02' }, address: null, adcode: null,
    provenance: 'AMAP', retrievedAt: now, expiresAt: '2032-01-01T00:00:00Z', applicableDate: date, estimated: false,
  };
}

function buildDoc(timeZone = 'Asia/Shanghai', startDate = '2031-07-01', dayCount = 2): TripDocument {
  const base = createTripDocument({
    city: '上海', startDate, dayCount, people: 2, hotel: null, hotelCostMinor: 0, totalBudgetMinor: 100_000,
    dailyStart: '08:00', dailyEnd: '22:00', maxWalkMeters: 20_000, maxTransfers: 8, mustVisit: [], preferences: [],
    naturalLanguage: '', timeZone, currency: 'CNY',
  }, now);
  const [firstDay, secondDay] = base.core.days as [TripDocument['core']['days'][number], TripDocument['core']['days'][number]];
  const a = candidate('place-a', '外滩', firstDay.date);
  const b = candidate('place-b', '上海虹桥站', firstDay.date);
  const c = candidate('place-c', '豫园', secondDay.date);
  const d = candidate('place-d', '上海博物馆', secondDay.date);
  const at = (date: string, clock: string) => localInstant(date, clock, timeZone)!;
  const changes: PlanChange[] = [
    { kind: 'setAnchor', dayId: firstDay.id, anchor: candidate('place-home-1', '酒店A', firstDay.date), endAnchor: candidate('place-home-1', '酒店A', firstDay.date) },
    { kind: 'setAnchor', dayId: secondDay.id, anchor: candidate('place-home-2', '酒店B', secondDay.date), endAnchor: candidate('place-home-2', '酒店B', secondDay.date) },
    { kind: 'addVisit', dayId: firstDay.id, atIndex: 0, place: a, title: '外滩漫步', timing: { arrival: at(firstDay.date, '09:00'), depart: at(firstDay.date, '10:30') }, minimumStayMinutes: 60, costMinor: 0, openingWindow: { start: '08:00', end: '22:00' } },
    { kind: 'addVisit', dayId: firstDay.id, atIndex: 1, place: b, title: 'G123 次列车', timing: { arrival: at(firstDay.date, '11:30'), depart: at(firstDay.date, '12:30') }, minimumStayMinutes: 30, costMinor: 5000, openingWindow: { start: '08:00', end: '22:00' } },
    { kind: 'addVisit', dayId: secondDay.id, atIndex: 0, place: c, title: '豫园自由活动', timing: null, minimumStayMinutes: null, costMinor: 0, openingWindow: { start: '08:00', end: '20:00' } },
    { kind: 'addVisit', dayId: secondDay.id, atIndex: 1, place: d, title: '上海博物馆', timing: { arrival: at(secondDay.date, '14:00'), depart: at(secondDay.date, '16:00') }, minimumStayMinutes: 60, costMinor: 0, openingWindow: { start: '09:00', end: '17:00' } },
  ];
  const built = applyChanges(base, changes, now);
  if (!built.ok) throw new Error(`fixture failed: ${built.code}`);
  return built.document;
}

/** Unfold physical CRLF lines per RFC 5545 §3.1, asserting every physical line is ≤75 UTF-8 octets. */
function unfold(ics: string): { physical: string[]; logical: string[] } {
  expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
  expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
  const normalizedCheck = ics.replace(/\r\n/g, '');
  expect(normalizedCheck).not.toContain('\r');
  expect(normalizedCheck).not.toContain('\n');
  const physical = ics.slice(0, -2).split('\r\n');
  for (const line of physical) {
    expect(Buffer.byteLength(line, 'utf8')).toBeLessThanOrEqual(75);
    expect(Buffer.from(line, 'utf8').toString('utf8')).toBe(line); // no torn multi-byte sequences
  }
  const logical: string[] = [];
  for (const line of physical) {
    if (line.startsWith(' ') && logical.length) logical[logical.length - 1] += line.slice(1);
    else logical.push(line);
  }
  return { physical, logical };
}

function eventBlocks(logical: string[]): string[][] {
  const blocks: string[][] = [];
  let current: string[] | null = null;
  for (const line of logical) {
    if (line === 'BEGIN:VEVENT') { current = [line]; continue; }
    if (line === 'END:VEVENT' && current) { current.push(line); blocks.push(current); current = null; continue; }
    if (current) current.push(line);
  }
  return blocks;
}

describe('RFC 5545 exportIcs', () => {
  it('escapes TEXT characters and folds long UTF-8/emoji lines at ≤75 octets with exact unfolding', () => {
    const doc = buildDoc();
    const target = doc.core.visits[0]!;
    target.title = `长标题,分号;反斜杠\\换行\r\n第二行${'西湖边的超长地点名称🚄'.repeat(8)}`;
    const ics = exportIcs(doc, { now });
    const { physical, logical } = unfold(ics);
    expect(physical.some(line => line.startsWith(' '))).toBe(true); // folding actually exercised
    expect(ics).not.toContain('�');
    const summary = logical.find(line => line.startsWith('SUMMARY:'))!;
    expect(summary).toContain('长标题\\,分号\\;反斜杠\\\\换行\\n第二行');
    expect(summary).not.toContain('\n第二行'); // must be escaped literal \n, never raw LF
    const restoredTitle = summary.slice('SUMMARY:'.length)
      .replace(/\\n/g, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
    expect(restoredTitle).toBe(target.title.replace(/\r\n/g, '\n'));
    expect(logical).toContain('VERSION:2.0');
    expect(logical).toContain('CALSCALE:GREGORIAN');
    expect(logical.filter(l => l === 'BEGIN:VEVENT')).toHaveLength(4);
    expect(logical.filter(l => l === 'END:VEVENT')).toHaveLength(4);
  });

  it('exports timed visits in exact UTC instants across multiple time zones including fractional offsets and DST', () => {
    const nySummer = buildDoc('America/New_York', '2031-07-01', 2);
    const summerIcs = exportIcs(nySummer, { now });
    const { logical: summerLines } = unfold(summerIcs);
    expect(summerLines).toContain('X-WR-TIMEZONE:America/New_York');
    // 09:00–10:30 in New York on 2031-07-01 (EDT, UTC-4) = 13:00–14:30Z
    expect(summerLines).toContain('DTSTART:20310701T130000Z');
    expect(summerLines).toContain('DTEND:20310701T143000Z');
    expect(summerLines.some(line => line.includes('当地时间 09:00–10:30'))).toBe(true);
    // Never combine TZID parameter with UTC Z values.
    expect(summerLines.some(l => l.startsWith('DTSTART;TZID'))).toBe(false);

    const nyWinter = buildDoc('America/New_York', '2031-01-15', 2);
    const winterLines = unfold(exportIcs(nyWinter, { now })).logical;
    // 09:00 in New York on 2031-01-15 (EST, UTC-5) = 14:00Z
    expect(winterLines).toContain('DTSTART:20310115T140000Z');

    const kathmandu = buildDoc('Asia/Kathmandu', '2031-07-01', 2);
    const ktmLines = unfold(exportIcs(kathmandu, { now })).logical;
    expect(ktmLines).toContain('X-WR-TIMEZONE:Asia/Kathmandu');
    // 09:00 in Kathmandu (+05:45) = 03:15Z
    expect(ktmLines).toContain('DTSTART:20310701T031500Z');
  });

  it('emits VALUE=DATE all-day events for untimed visits with exclusive next-day DTEND across month/year boundaries', () => {
    const doc = buildDoc('Asia/Tokyo', '2031-12-31', 2);
    // Make the untimed visit land on Dec 31 (last day check across year boundary separately).
    const firstDay = doc.core.days[0]!;
    const untimed = doc.core.visits.find(v => v.timing === null)!;
    firstDay.visitIds = firstDay.visitIds.filter(id => id !== untimed.id);
    doc.core.days[1]!.visitIds = doc.core.days[1]!.visitIds.filter(id => id !== untimed.id);
    // Use day 2 (2032-01-01) and verify non-leap/month rollover via direct date check on 2031-12-31 fixture:
    const yearEnd = buildDoc('Asia/Shanghai', '2031-12-31', 2);
    const nyLine = eventBlocks(unfold(exportIcs(yearEnd, { now })).logical)
      .map(block => block.join('\n')).find(block => block.includes('豫园自由活动'))!;
    expect(nyLine).toContain('DTSTART;VALUE=DATE:20320101');
    expect(nyLine).toContain('DTEND;VALUE=DATE:20320102');

    // Put untimed item on first day (2031-12-31 → 20320101).
    const crossYear = buildDoc('Asia/Shanghai', '2031-12-31', 2);
    const v = crossYear.core.visits.find(item => item.timing === null)!;
    crossYear.core.days[0]!.visitIds = [v.id];
    crossYear.core.visits = [v];
    crossYear.core.days = [crossYear.core.days[0]!];
    const block = eventBlocks(unfold(exportIcs(crossYear, { now })).logical)[0]!.join('\n');
    expect(block).toContain('DTSTART;VALUE=DATE:20311231');
    expect(block).toContain('DTEND;VALUE=DATE:20320101');
    expect(block).not.toContain('VALUE=DATE;'); // parameters properly formatted
    expect(firstDay.date).toBe('2031-12-31');
  });

  it('writes VALARM with stationBufferMinutes (default 30) for transit/booking/locked stops, skipping ordinary and completed ones', () => {
    const doc = buildDoc();
    const [walk, train, untimed, museum] = doc.core.visits as [
      TripDocument['core']['visits'][number], TripDocument['core']['visits'][number],
      TripDocument['core']['visits'][number], TripDocument['core']['visits'][number],
    ];
    doc.visitDetails[train.id]!.protection = { locked: true, reason: 'transit' };
    doc.visitDetails[train.id]!.booking = { category: 'transit', confirmedAt: null, trainCode: 'G123', remark: null };
    doc.visitDetails[untimed.id]!.booking = { category: 'activity', confirmedAt: null, trainCode: null, remark: null };
    // Unlocked ordinary walk and unlocked museum get no VALARM; make museum completed-locked to verify exclusion.
    doc.visitDetails[museum.id]!.protection = { locked: true, reason: 'completed' };
    expect(walk.id).toBeTruthy();

    const defaultBlocks = eventBlocks(unfold(exportIcs(doc, { now })).logical).map(lines => lines.join('\n'));
    const blockFor = (id: string) => defaultBlocks.find(b => b.includes(`UID:${encodeURIComponent(id)}@morrow`))!;
    expect(blockFor(walk.id)).not.toContain('BEGIN:VALARM');
    expect(blockFor(museum.id)).not.toContain('BEGIN:VALARM');
    expect(blockFor(train.id)).toContain('TRIGGER:-PT30M');
    expect(blockFor(train.id)).toContain('ACTION:DISPLAY');
    expect(blockFor(untimed.id)).toContain('TRIGGER:-PT30M');

    // Option-level stationBufferMinutes overrides the 30-minute default when visit has no per-visit buffer.
    const optionBlocks = eventBlocks(unfold(exportIcs(doc, { stationBufferMinutes: 45, now })).logical).map(lines => lines.join('\n'));
    expect(optionBlocks.find(b => b.includes(`UID:${encodeURIComponent(train.id)}@morrow`))).toContain('TRIGGER:-PT45M');

    // Explicit per-visit bufferBeforeMinutes wins and is respected over option fallback.
    doc.visitDetails[train.id]!.bufferBeforeMinutes = 20;
    const perVisitBlocks = eventBlocks(unfold(exportIcs(doc, { stationBufferMinutes: 45, now })).logical).map(lines => lines.join('\n'));
    expect(perVisitBlocks.find(b => b.includes(`UID:${encodeURIComponent(train.id)}@morrow`))).toContain('TRIGGER:-PT20M');

    // Manual locked stop also receives an alarm.
    doc.visitDetails[walk.id]!.protection = { locked: true, reason: 'manual' };
    const manualBlocks = eventBlocks(unfold(exportIcs(doc, { now })).logical).map(lines => lines.join('\n'));
    expect(manualBlocks.find(b => b.includes(`UID:${encodeURIComponent(walk.id)}@morrow`))).toContain('TRIGGER:-PT30M');
  });

  it('keeps UIDs stable across edits/exports for overwrite updates and unique across visits', () => {
    const doc = buildDoc();
    const first = exportIcs(doc);
    const second = exportIcs(doc);
    expect(second).toBe(first); // deterministic byte-identical output when document unchanged

    const beforeUids = eventBlocks(unfold(first).logical).map(lines => lines.find(l => l.startsWith('UID:'))!);
    expect(new Set(beforeUids).size).toBe(beforeUids.length);
    for (const uid of beforeUids) expect(uid).toMatch(/^UID:[^\s,;:]+@morrow$/);

    const edited = structuredClone(doc);
    edited.revision += 5;
    edited.updatedAt = '2031-06-01T00:00:00Z';
    edited.core.visits[0]!.title = '改过名字的站点';
    edited.core.visits[0]!.timing = {
      arrival: localInstant(edited.core.days[0]!.date, '15:00', edited.core.trip.timeZone)!,
      depart: localInstant(edited.core.days[0]!.date, '16:00', edited.core.trip.timeZone)!,
    };
    const afterUids = eventBlocks(unfold(exportIcs(edited, { now })).logical).map(lines => lines.find(l => l.startsWith('UID:'))!);
    expect(afterUids).toEqual(beforeUids);
    // Non-folding UIDs keep UID on a single physical line too.
    expect(unfold(exportIcs(edited, { now })).physical.filter(l => l.startsWith('UID:'))).toEqual(beforeUids);
  });

  it('never leaks privateNotes, privateChecklistItems, actorPreferences, booking.remark or unlisted private context', () => {
    const doc = buildDoc();
    const visitId = doc.core.visits[1]!.id;
    doc.core.privateNotes.push({ id: 'pn1', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, visitId, body: 'CANARY_PRIVATE_NOTE' });
    doc.core.privateChecklistItems.push({ id: 'pc1', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, category: 'other', label: 'CANARY_PRIVATE_CHECKLIST', checked: false });
    doc.core.actorPreferences.push({ id: 'ap1', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, dimension: 'pace', values: ['CANARY_ACTOR_PREF'] });
    doc.visitDetails[visitId]!.booking = { category: 'transit', confirmedAt: null, trainCode: 'G123', remark: 'CANARY_BOOKING_REMARK' };
    doc.confirmedDecisions.push('CANARY_DECISION');
    doc.request.naturalLanguage = 'CANARY_NATURAL_LANGUAGE';
    doc.core.unscheduledPlaces.push({ id: 'u1', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, placeId: doc.core.places[0]!.id, note: 'CANARY_POOL_NOTE' });

    const ics = exportIcs(doc, { now });
    for (const secret of ['CANARY_PRIVATE_NOTE', 'CANARY_PRIVATE_CHECKLIST', 'CANARY_ACTOR_PREF', 'CANARY_BOOKING_REMARK', 'CANARY_DECISION', 'CANARY_NATURAL_LANGUAGE', 'CANARY_POOL_NOTE']) {
      expect(ics).not.toContain(secret);
    }
    for (const key of ['privateNotes', 'privateChecklistItems', 'actorPreferences', 'booking', 'remark', 'privateRevisions']) {
      expect(ics).not.toContain(key);
    }
    // Source document is untouched and publicTripDocument projection composes cleanly with exporter.
    expect(doc.visitDetails[visitId]!.booking?.remark).toBe('CANARY_BOOKING_REMARK');
    expect(doc.core.privateNotes).toHaveLength(1);
    expect(exportIcs(publicTripDocument(doc), { now })).not.toContain('CANARY_');
  });

  it('includes placeDetails address in LOCATION without duplicating name and aligns DESCRIPTION end time for inverted windows', () => {
    const doc = buildDoc('Asia/Shanghai', '2031-07-01', 2);
    const [first, second] = doc.core.visits as [TripDocument['core']['visits'][number], TripDocument['core']['visits'][number]];
    doc.placeDetails[first.placeId]!.address = '中山东一路';
    doc.placeDetails[second.placeId]!.address = '上海虹桥站西广场';
    // Invert depart <= arrival on the first visit; minimumStayMinutes is 60, so DTEND and DESCRIPTION end must both be 10:00.
    first.timing = {
      arrival: localInstant(doc.core.days[0]!.date, '09:00', 'Asia/Shanghai')!,
      depart: localInstant(doc.core.days[0]!.date, '08:30', 'Asia/Shanghai')!,
    };

    const blocks = eventBlocks(unfold(exportIcs(doc, { now })).logical).map(lines => lines.join('\n'));
    const firstBlock = blocks.find(b => b.includes(`UID:${encodeURIComponent(first.id)}@morrow`))!;
    const secondBlock = blocks.find(b => b.includes(`UID:${encodeURIComponent(second.id)}@morrow`))!;

    expect(firstBlock).toContain('LOCATION:外滩，中山东一路');
    expect(firstBlock).toContain('DTSTART:20310701T010000Z');
    expect(firstBlock).toContain('DTEND:20310701T020000Z');
    expect(firstBlock).toContain('当地时间 09:00–10:00');
    expect(secondBlock).toContain('LOCATION:上海虹桥站西广场');
    expect(secondBlock).not.toContain('上海虹桥站，上海虹桥站');
  });
});
