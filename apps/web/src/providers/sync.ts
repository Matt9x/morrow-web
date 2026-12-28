import type { TripDocument } from '@morrow/web-core';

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
