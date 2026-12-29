import { publicTripDocument, type TripDocument } from '@morrow/web-core';

async function syncFetch(path: string, token: string, method: 'GET' | 'PUT' | 'POST', body?: unknown, signal?: AbortSignal): Promise<any> {
  const response = await fetch('/api/sync/' + path, {
    method, signal, redirect: 'error', credentials: 'same-origin',
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? { 'X-CSRF-Token': token } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error?.message || `同步请求失败（HTTP ${response.status}）`);
    (error as Error & { code?: string; currentRevision?: number }).code = data?.error?.code;
    (error as Error & { currentRevision?: number }).currentRevision = data?.currentRevision;
    throw error;
  }
  return data;
}

export async function listSyncTrips(token: string, signal?: AbortSignal): Promise<TripDocument[]> {
  return (await syncFetch('trips', token, 'GET', undefined, signal)).trips as TripDocument[];
}

export async function pullSyncTrip(tripId: string, token: string, signal?: AbortSignal) {
  return await syncFetch(`trips/${encodeURIComponent(tripId)}`, token, 'GET', undefined, signal) as {
    document: TripDocument; revision: number; planningVersion: number;
  };
}

export async function pushSyncTrip(document: TripDocument, token: string, expectedRevision: number | null, expectedPlanningVersion?: number, signal?: AbortSignal) {
  return await syncFetch(`trips/${encodeURIComponent(document.id)}`, token, 'PUT', {
    document, expectedRevision, ...(expectedPlanningVersion !== undefined ? { expectedPlanningVersion } : {}),
  }, signal) as { document: TripDocument; revision: number; planningVersion: number };
}

const SYNC_REVISION_STORAGE_KEY = 'morrow.syncRevisions.v1';

/** Persist known server CAS revisions in localStorage so a page reload never falls back to expectedRevision=null on existing trips. */
export function readSyncRevisions(): Record<string, number> {
  try {
    const raw = globalThis.localStorage?.getItem(SYNC_REVISION_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) out[key] = value;
    }
    return out;
  } catch { return {}; }
}

export function saveSyncRevision(tripId: string, revision: number): void {
  try {
    const all = readSyncRevisions();
    all[tripId] = revision;
    globalThis.localStorage?.setItem(SYNC_REVISION_STORAGE_KEY, JSON.stringify(all));
  } catch { /* localStorage unavailable; push still works for this session */ }
}

export function sameSharedPlan(a: TripDocument, b: TripDocument): boolean {
  const pa = publicTripDocument(a);
  const pb = publicTripDocument(b);
  return pa.core.trip.planningVersion === pb.core.trip.planningVersion &&
    JSON.stringify(pa.core.days) === JSON.stringify(pb.core.days) &&
    JSON.stringify(pa.core.visits) === JSON.stringify(pb.core.visits) &&
    JSON.stringify(pa.core.tripPreferences) === JSON.stringify(pb.core.tripPreferences) &&
    JSON.stringify(pa.request) === JSON.stringify(pb.request) &&
    JSON.stringify(pa.dayDetails) === JSON.stringify(pb.dayDetails) &&
    JSON.stringify(pa.visitDetails) === JSON.stringify(pb.visitDetails);
}

export type SyncPushOutcome = { status: 'synced'; revision: number } | { status: 'conflict'; currentRevision: number | null };

/**
 * CAS push after applying a local proposal:
 * - Uses persisted last-known server revision (survives refresh).
 * - On STALE_REVISION, pulls remote: only converges without re-pushing when remote already equals local;
 *   when remote diverged, never overwrites remote and reports conflict so the UI can surface it.
 */
export async function pushSyncTripAfterApply(document: TripDocument, token: string, signal?: AbortSignal): Promise<SyncPushOutcome> {
  const known = readSyncRevisions()[document.id];
  try {
    const result = await pushSyncTrip(document, token, known ?? null, undefined, signal);
    saveSyncRevision(document.id, result.revision);
    return { status: 'synced', revision: result.revision };
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== 'STALE_REVISION') throw error;
    const remote = await pullSyncTrip(document.id, token, signal);
    if (sameSharedPlan(remote.document, document)) {
      saveSyncRevision(document.id, remote.revision);
      return { status: 'synced', revision: remote.revision };
    }
    return { status: 'conflict', currentRevision: remote.revision };
  }
}

export async function sendSyncCommand(tripId: string, command: unknown, token: string, signal?: AbortSignal) {
  return await syncFetch(`trips/${encodeURIComponent(tripId)}/commands`, token, 'POST', { command }, signal) as {
    document: TripDocument; revision: number; planningVersion: number; replayed: boolean; receipt: unknown;
  };
}

export async function pullSyncConversation(conversationId: string, token: string, signal?: AbortSignal) {
  return await syncFetch(`conversations/${encodeURIComponent(conversationId)}`, token, 'GET', undefined, signal) as {
    conversationId: string; version: number; messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  };
}

export async function pushSyncConversation(conversationId: string, messages: Array<{ role: 'user' | 'assistant'; content: string }>, expectedVersion: number, token: string, signal?: AbortSignal) {
  return await syncFetch(`conversations/${encodeURIComponent(conversationId)}`, token, 'PUT', { messages, expectedVersion }, signal) as {
    conversationId: string; version: number; messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  };
}
