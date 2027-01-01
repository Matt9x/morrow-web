import { type EvaluationContext } from '@morrow/domain';
import { tripClock } from './trip-locale.ts';
import { BackupSchema, TripDocumentSchema, TripRequestSchema } from './schemas.ts';
import type { Backup, BackupDocument, MarkdownExportOptions, RouteFact, TripDocument, TripRequest } from './types.ts';
import { command, id, initializeTrip, instant, publicDocument, publicTripDocument } from './document.ts';
import { validatePlan } from './validation.ts';

export function exportBackup(docInput: TripDocument): string {
  const doc = TripDocumentSchema.parse(docInput) as TripDocument;
  return JSON.stringify(BackupSchema.parse({ format: 'morrow-trip-backup', version: 1, document: publicDocument(publicTripDocument(doc)) }));
}
export function importBackup(input: string | unknown, now = new Date().toISOString()): TripDocument {
  const parsedInput = typeof input === 'string' ? JSON.parse(input) : input;
  const backup = BackupSchema.parse(parsedInput) as Backup;
  const old = backup.document as BackupDocument; const req = TripRequestSchema.parse(old.request) as TripRequest;
  const core = old.core;
  if (core.days.length < 1 || core.days.length > 7) throw new TypeError('Backup itinerary has an invalid number of days');
  const doc = initializeTrip({ ...req, dayCount: core.days.length, startDate: core.days[0]?.date ?? req.startDate,
    currency: core.trip.currency, timeZone: core.trip.timeZone }, now, core.trip);
  const oldDoc = old; doc.confirmedDecisions = [...oldDoc.confirmedDecisions];
  let ledger: EvaluationContext['operationLedger'] = []; let snap = doc.core; const owner = snap.trip.creatorId;
  const dayMap = new Map<string, string>(); const placeMap = new Map<string, string>(); const visitMap = new Map<string, string>();
  const mappedPlaceId = (oldId: string): string => { let value = placeMap.get(oldId); if (!value) { value = id('place'); placeMap.set(oldId, value); } return value; };
  const remapCandidate = (candidate: TripDocument['dayDetails'][string]['anchor']) => candidate ? { ...structuredClone(candidate), id: mappedPlaceId(candidate.id) } : null;
  const remapFact = (fact: RouteFact): RouteFact => ({ ...structuredClone(fact), fromPlaceId: mappedPlaceId(fact.fromPlaceId), toPlaceId: mappedPlaceId(fact.toPlaceId) });
  for (let i = 0; i < core.days.length; i++) dayMap.set(old.core.days[i]!.id, snap.days[i]!.id);
  for (const p of core.places) {
    const placeId = mappedPlaceId(p.id);
    const made = command(snap, owner, { kind: 'upsertPlace', placeId, expectedEntityVersion: 0, name: p.name, coordinate: p.coordinate, timeZone: p.timeZone }, ledger);
    snap = made.snapshot; ledger = made.ledger;
  }
  for (const [oldPlaceId, candidate] of Object.entries(oldDoc.placeDetails)) {
    const newPlaceId = mappedPlaceId(oldPlaceId);
    if (snap.places.some((place) => place.id === newPlaceId)) doc.placeDetails[newPlaceId] = { ...structuredClone(candidate), id: newPlaceId };
  }
  const visitsById = new Map(core.visits.map(visit => [visit.id, visit]));
  for (const sourceDay of core.days) for (const oldVisitId of sourceDay.visitIds) {
    const v = visitsById.get(oldVisitId)!;
    const dayId = dayMap.get(sourceDay.id)!; const day = snap.days.find((d) => d.id === dayId)!;
    const visitId = id('visit'); visitMap.set(v.id, visitId);
    const made = command(snap, owner, { kind: 'upsertVisit', visitId, expectedEntityVersion: 0, expectedDayVersion: day.version,
      dayId, placeId: placeMap.get(old.core.places.find((p) => p.id === v.placeId)!.id)!, atIndex: day.visitIds.length,
      title: v.title, timing: v.timing, minimumStayMinutes: v.minimumStayMinutes }, ledger);
    snap = made.snapshot; ledger = made.ledger;
  }
  for (const item of core.sharedChecklistItems ?? []) {
    const made = command(snap, owner, { kind: 'upsertSharedChecklistItem', itemId: id('check'), expectedEntityVersion: 0,
      category: item.category, label: item.label, checked: item.checked }, ledger);
    snap = made.snapshot; ledger = made.ledger;
  }
  for (const item of core.unscheduledPlaces ?? []) {
    const mappedPlaceId = placeMap.get(item.placeId);
    if (!mappedPlaceId || !snap.places.some(place => place.id === mappedPlaceId)) continue;
    const made = command(snap, owner, { kind: 'upsertUnscheduledPlace', unscheduledId: id('pool'), expectedEntityVersion: 0,
      placeId: mappedPlaceId, note: item.note ?? null }, ledger);
    snap = made.snapshot; ledger = made.ledger;
  }
  doc.core = snap;
  for (const oldId of Object.keys(oldDoc.dayDetails)) {
    const newId = dayMap.get(oldId); if (newId) {
      const detail = oldDoc.dayDetails[oldId]!;
      doc.dayDetails[newId] = { anchor: remapCandidate(detail.anchor), endAnchor: remapCandidate(detail.endAnchor ?? null),
        legs: detail.legs.map(remapFact), ...(detail.legSlots && { legSlots: [...detail.legSlots] }) };
    }
  }
  for (const [oldId, value] of Object.entries(oldDoc.visitDetails)) { const newId = visitMap.get(oldId); if (newId) doc.visitDetails[newId] = structuredClone(value); }
  doc.facts = oldDoc.facts.map(remapFact);
  doc.events = oldDoc.events.map((event) => ({ ...event, visitId: event.visitId ? visitMap.get(event.visitId) ?? null : null }));
  doc.revision = 0; doc.updatedAt = new Date(instant(now)!).toISOString();
  TripDocumentSchema.parse(doc); return doc;
}

const escapeHtml = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export function exportMarkdown(docInput: TripDocument, options: MarkdownExportOptions = {}): string {
  const doc = TripDocumentSchema.parse(docInput) as TripDocument; const validation = validatePlan(doc);
  const lines = [`# ${escapeHtml(doc.request.city)} 行程`, '', `状态：${validation.status}`, `日期：${doc.request.startDate} 起 ${doc.request.dayCount} 天`, ''];
  for (const day of doc.core.days) {
    lines.push(`## ${day.date}`, '');
    for (const visitId of day.visitIds) {
      const visit = doc.core.visits.find((v) => v.id === visitId)!; const place = doc.core.places.find((p) => p.id === visit.placeId)!;
      const clock = (value: string) => tripClock(value, doc.core.trip.timeZone);
      lines.push(`- ${visit.timing ? `${clock(visit.timing.arrival)}–${clock(visit.timing.depart)} ` : ''}${escapeHtml(place.name)}${doc.visitDetails[visit.id]?.mustVisit ? '（必去）' : ''}`);
    }
    if (!day.visitIds.length) lines.push('- 尚未安排地点'); lines.push('');
  }
  if (options.includeUnscheduledPlaces) {
    lines.push('## 备选 / 待排地点', '');
    if (!doc.core.unscheduledPlaces.length) lines.push('- 暂无待排地点');
    for (const pooled of doc.core.unscheduledPlaces) {
      const name = doc.core.places.find(p => p.id === pooled.placeId)?.name ?? pooled.placeId;
      lines.push(`- ${escapeHtml(name)}${pooled.note ? `（${escapeHtml(pooled.note)}）` : ''}`);
    }
    lines.push('');
  }
  if (options.includeSharedChecklist) {
    lines.push('## 共享清单', '');
    if (!doc.core.sharedChecklistItems.length) lines.push('- 暂无共享清单项');
    for (const item of doc.core.sharedChecklistItems) {
      lines.push(`- [${item.checked ? 'x' : ' '}] [${escapeHtml(item.category)}] ${escapeHtml(item.label)}`);
    }
    lines.push('');
  }
  if (validation.findings.length) { lines.push('## 待确认事项', ''); for (const f of validation.findings) lines.push(`- [${f.severity}] ${escapeHtml(f.message)}`); }
  if (doc.confirmedDecisions.length) { lines.push('', '## 已确认决定', ''); for (const decision of doc.confirmedDecisions) lines.push(`- ${escapeHtml(decision)}`); }
  return lines.join('\n');
}
