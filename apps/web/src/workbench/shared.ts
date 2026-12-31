import type { openTripStore } from '@morrow/web-store';
import { createId } from '@morrow/web-core';
import type { PlanProposal, PlaceCandidate, ProtectionReason } from '@morrow/web-core';
import type { Turn } from '../conversation/Conversation';
import type { ReviewTarget } from '../conversation/diff';

export const staticDemo = import.meta.env.MODE === 'demo';

export type Pane = 'itinerary' | 'map' | 'assistant';
export type Health = { ready: boolean; serverAvailable?: boolean; modelConfigured: boolean; mapConfigured: boolean; liveEnabled: boolean; quotaConfirmed: boolean; model: string; reasons: string[] };
export type ClientConfig = { amapJsKey: string | null; amapServiceHost: string };
export type TripStore = Awaited<ReturnType<typeof openTripStore>>;
export type StoreOp = { expectedRevision: number | null; opId: string };

export const opId = () => createId('op');

export const placeSourceLabel = (source?: PlaceCandidate) => source?.provenance === 'AMAP' ? '高德' : source?.provenance === 'USER' ? '自填' : source?.provenance === 'SYNTHETIC' ? '合成' : '来源未知';
export const placeFresh = (source: PlaceCandidate | undefined, dayDate: string) => Boolean(source && (!source.applicableDate || source.applicableDate === dayDate) && source.retrievedAt && source.expiresAt && Date.parse(source.expiresAt) > Date.now());
export const placeFreshness = (source: PlaceCandidate | undefined, dayDate: string) => !source ? '来源未知'
  : source.applicableDate && source.applicableDate !== dayDate ? '日期不符'
    : !source.retrievedAt || !source.expiresAt ? '时效未知' : placeFresh(source, dayDate) ? '有效' : '已过期';
export const itineraryDate = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'short' });
export const dateLabel = (date: string) => itineraryDate.format(new Date(`${date}T12:00:00`));

export function loadSavedTurns(tripId: string): Turn[] {
  try {
    const raw = localStorage.getItem(`morrow.turns.${tripId}`);
    const parsed = raw ? JSON.parse(raw) as unknown : null;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(item => item && typeof item === 'object' && typeof (item as Turn).question === 'string' && typeof (item as Turn).reply === 'string')
      .slice(-16) as Turn[];
  } catch { return []; }
}
export function saveLocalTurns(tripId: string, turns: Turn[]) {
  try { localStorage.setItem(`morrow.turns.${tripId}`, JSON.stringify(turns.slice(-16))); } catch { /* Storage is optional. */ }
}

/** Conversation turns bound to the exact trip document they belong to. */
export type TurnsBinding = { docId: string | undefined; turns: Turn[] };
export function initialTurnsBinding(docId: string | undefined, load: (id: string) => Turn[]): TurnsBinding {
  return { docId, turns: docId ? load(docId) : [] };
}
export function bindTurnsForDoc(current: TurnsBinding, docId: string | undefined, load: (id: string) => Turn[]): TurnsBinding {
  if (current.docId === docId) return current;
  return { docId, turns: docId ? load(docId) : [] };
}
export function updateBoundTurns(binding: TurnsBinding, action: Turn[] | ((prev: Turn[]) => Turn[])): TurnsBinding {
  return { docId: binding.docId, turns: typeof action === 'function' ? action(binding.turns) : action };
}
export function turnsBelongTo(binding: TurnsBinding, docId: string | undefined): boolean {
  return Boolean(docId) && binding.docId === docId;
}
/** Only persist turns locally under a trip id when the binding currently belongs to that trip. */
export function localTurnsWriteTarget(binding: TurnsBinding, docId: string | undefined): string | null {
  return turnsBelongTo(binding, docId) ? docId! : null;
}
/** Use live turns only when they belong to the requested trip; otherwise load that trip's own baseline. */
export function baselineTurnsForTrip(binding: TurnsBinding, tripId: string, load: (id: string) => Turn[]): Turn[] {
  return binding.docId === tripId ? binding.turns : load(tripId);
}
export function errText(error: unknown) {
  if (!(error instanceof Error)) return '暂时无法完成，请重试。';
  if (error.message === 'STALE_REVISION' || error.message === 'CONFLICT') return '行程版本已更新或建议已过期，请刷新后重试。';
  if (error.message === 'PROPOSAL_REJECTED') return '规则复核未通过，已保留原行程。';
  return error.message;
}
export const INPUT_REQUIRED_CODES = new Set(['PROPOSAL_MISSING', 'USER_CHOICE_REQUIRED']);
export const requiresUserInput = (proposal: PlanProposal) => proposal.changes.length === 0 || proposal.validation.findings.some((finding) => INPUT_REQUIRED_CODES.has(finding.code));
export const PROTECTION_REASON_LABELS: Record<ProtectionReason, string> = {
  booking: '已预订', transit: '已订交通', appointment: '已预约', completed: '已完成', manual: '手动锁定',
};
export type FocusTarget = { kind: 'visit' | 'route' | 'trip'; id: string };
export type ReviewFocus = { source: 'proposal' | 'trip'; item: ReviewTarget };
export const escapeSelector = (value: string) => (typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(value) : value);

export function sanitizeFilenameSegment(value: string | undefined, fallback = 'morrow'): string {
  const cleaned = (value ?? '').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  return cleaned || fallback;
}

export const download = (filename: string, contents: string | Blob, type: string) => {
  const blob = typeof contents === 'string' ? new Blob([contents], { type }) : contents;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url; anchor.download = filename;
  document.body.append(anchor); anchor.click(); anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};
