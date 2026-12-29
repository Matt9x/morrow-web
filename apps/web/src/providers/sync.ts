import { cloneTripDocument, createId, publicTripDocument, type TripDocument } from '@morrow/web-core';

async function syncFetch(path: string, token: string, method: 'GET' | 'PUT' | 'POST', body?: unknown, signal?: AbortSignal): Promise<any> {
  const response = await fetch('/api/sync/' + path, {
    method, signal, redirect: 'error', credentials: 'same-origin',
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(method !== 'GET' ? { 'X-CSRF-Token': token } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(data?.error?.message || `同步请求失败（HTTP ${response.status}）`);
    (error as Error & { code?: string; currentRevision?: number; currentVersion?: number }).code = data?.error?.code;
    (error as Error & { currentRevision?: number; currentVersion?: number }).currentRevision = data?.currentRevision;
    (error as Error & { currentVersion?: number }).currentVersion = data?.currentVersion;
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
const SYNC_META_STORAGE_KEY = 'morrow.syncMeta.v1';
const SYNC_CONVERSATION_STORAGE_KEY = 'morrow.syncConversations.v1';

function storageGet(key: string): string | null {
  try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; }
}
function storageSet(key: string, value: string): void {
  try { globalThis.localStorage?.setItem(key, value); } catch { /* localStorage is optional */ }
}

/** Persist known server CAS revisions in localStorage so a page reload never falls back to expectedRevision=null on existing trips. */
export function readSyncRevisions(): Record<string, number> {
  try {
    const raw = storageGet(SYNC_REVISION_STORAGE_KEY);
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
    storageSet(SYNC_REVISION_STORAGE_KEY, JSON.stringify(all));
  } catch { /* localStorage unavailable; push still works for this session */ }
}

function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0') + ':' + input.length;
}

function sharedPlanPayload(a: TripDocument) {
  const pa = publicTripDocument(a);
  return [
    pa.core.trip.planningVersion, pa.core.days, pa.core.places, pa.core.visits, pa.core.unscheduledPlaces,
    pa.core.sharedChecklistItems, pa.core.tripPreferences, pa.request, pa.dayDetails, pa.visitDetails,
  ] as const;
}

export function sharedPlanSignature(doc: TripDocument): string {
  return fnv1a(JSON.stringify(sharedPlanPayload(doc)));
}

export function sameSharedPlan(a: TripDocument, b: TripDocument): boolean {
  const pa = publicTripDocument(a);
  const pb = publicTripDocument(b);
  return pa.core.trip.planningVersion === pb.core.trip.planningVersion &&
    JSON.stringify(pa.core.days) === JSON.stringify(pb.core.days) &&
    JSON.stringify(pa.core.places) === JSON.stringify(pb.core.places) &&
    JSON.stringify(pa.core.visits) === JSON.stringify(pb.core.visits) &&
    JSON.stringify(pa.core.unscheduledPlaces) === JSON.stringify(pb.core.unscheduledPlaces) &&
    JSON.stringify(pa.core.sharedChecklistItems) === JSON.stringify(pb.core.sharedChecklistItems) &&
    JSON.stringify(pa.core.tripPreferences) === JSON.stringify(pb.core.tripPreferences) &&
    JSON.stringify(pa.request) === JSON.stringify(pb.request) &&
    JSON.stringify(pa.dayDetails) === JSON.stringify(pb.dayDetails) &&
    JSON.stringify(pa.visitDetails) === JSON.stringify(pb.visitDetails);
}

// ---------------------------------------------------------------------------
// Operator-complete sync signature (includes the current operator's private fields)
// ---------------------------------------------------------------------------

const compareOwnerId = (a: { creatorId?: string; id: string }, b: { creatorId?: string; id: string }) =>
  `${a.creatorId ?? ''}\u0000${a.id}`.localeCompare(`${b.creatorId ?? ''}\u0000${b.id}`);

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).filter(key => record[key] !== undefined).sort()
      .map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * Full local state for the current operator: shared plan PLUS visitDetails[*].booking, core.privateNotes,
 * core.privateChecklistItems and core.actorPreferences. Never sent to a server or model — only hashed/compared locally.
 */
function tripSyncPayload(doc: TripDocument) {
  const pa = publicTripDocument(doc);
  const bookingsByVisit: Record<string, unknown> = {};
  for (const visitId of Object.keys(doc.visitDetails).sort()) {
    bookingsByVisit[visitId] = doc.visitDetails[visitId]?.booking ?? null;
  }
  return {
    shared: sharedPlanPayload(doc),
    ownPrivate: {
      bookingsByVisit,
      privateNotes: [...doc.core.privateNotes].sort(compareOwnerId),
      privateChecklistItems: [...doc.core.privateChecklistItems].sort(compareOwnerId),
      actorPreferences: [...doc.core.actorPreferences].sort(compareOwnerId),
    },
  };
}

export function tripSyncSignature(doc: TripDocument): string {
  return fnv1a(canonicalJson(tripSyncPayload(doc)));
}

export function sameTripForActor(a: TripDocument, b: TripDocument): boolean {
  return canonicalJson(tripSyncPayload(a)) === canonicalJson(tripSyncPayload(b));
}

export type TripSyncMeta = { lastSyncedHash?: string; lastSyncedAt?: string };

function readAllTripSyncMeta(): Record<string, TripSyncMeta> {
  try {
    const raw = storageGet(SYNC_META_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, TripSyncMeta> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        out[key] = {
          ...(typeof record.lastSyncedHash === 'string' ? { lastSyncedHash: record.lastSyncedHash } : {}),
          ...(typeof record.lastSyncedAt === 'string' ? { lastSyncedAt: record.lastSyncedAt } : {}),
        };
      }
    }
    return out;
  } catch { return {}; }
}

export function readTripSyncMeta(tripId: string): TripSyncMeta {
  return readAllTripSyncMeta()[tripId] ?? {};
}

export function writeTripSyncMeta(tripId: string, patch: Partial<TripSyncMeta>): void {
  const all = readAllTripSyncMeta();
  all[tripId] = { ...all[tripId], ...patch };
  storageSet(SYNC_META_STORAGE_KEY, JSON.stringify(all));
}

export function markTripSynced(tripId: string, document: TripDocument, revision: number): void {
  saveSyncRevision(tripId, revision);
  writeTripSyncMeta(tripId, { lastSyncedHash: tripSyncSignature(document), lastSyncedAt: new Date().toISOString() });
}

export type SyncPushOutcome = { status: 'synced'; revision: number } | { status: 'conflict'; currentRevision: number | null };

/**
 * CAS push after a local commit (proposal apply, manual edit, protection change, undo):
 * - Uses persisted last-known server revision (survives refresh).
 * - On STALE_REVISION, pulls remote: only converges without re-pushing when remote already equals local;
 *   when remote diverged, never overwrites remote and reports conflict so the UI can surface it.
 */
export async function pushSyncTripAfterApply(document: TripDocument, token: string, signal?: AbortSignal): Promise<SyncPushOutcome> {
  const known = readSyncRevisions()[document.id];
  try {
    const result = await pushSyncTrip(document, token, known ?? null, undefined, signal);
    saveSyncRevision(document.id, result.revision);
    writeTripSyncMeta(document.id, { lastSyncedHash: tripSyncSignature(document), lastSyncedAt: new Date().toISOString() });
    return { status: 'synced', revision: result.revision };
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== 'STALE_REVISION') throw error;
    const remote = await pullSyncTrip(document.id, token, signal);
    if (sameTripForActor(remote.document, document)) {
      markTripSynced(document.id, remote.document, remote.revision);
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

// ---------------------------------------------------------------------------
// Pull & merge into local IndexedDB without ever silently overwriting local edits
// ---------------------------------------------------------------------------

type StoreLike = {
  list(): Promise<TripDocument[]>;
  get(id: string): Promise<TripDocument | undefined>;
  save(document: TripDocument, options: { expectedRevision: number | null; opId: string }): Promise<TripDocument>;
};

export type PullMergeDecision = 'add' | 'update' | 'unchanged' | 'conflict';

export function decidePullMerge(
  local: TripDocument | undefined,
  remote: TripDocument,
  meta: TripSyncMeta,
): { action: PullMergeDecision; reason: string } {
  if (!local) return { action: 'add', reason: '本地尚无此行程，直接拉取保存。' };
  if (sameTripForActor(local, remote)) return { action: 'unchanged', reason: '本地与云端内容一致。' };
  const localSignature = tripSyncSignature(local);
  if (meta.lastSyncedHash && meta.lastSyncedHash === localSignature) {
    return { action: 'update', reason: '本地自上次同步后未改动，安全更新为云端版本。' };
  }
  return { action: 'conflict', reason: '本地存在未同步的修改，已保留本地版本，未自动覆盖。' };
}

export type SyncConflictItem = {
  tripId: string;
  kind: 'push' | 'pull';
  local: TripDocument | null;
  remote: TripDocument | null;
  remoteRevision: number | null;
  message: string;
};

export type PullMergeSummary = {
  added: number;
  updated: number;
  unchanged: number;
  conflicts: SyncConflictItem[];
  totalRemote: number;
};

export async function pullAndMergeSyncTrips(store: StoreLike, token: string, signal?: AbortSignal): Promise<PullMergeSummary> {
  const remoteDocs = await listSyncTrips(token, signal);
  const summary: PullMergeSummary = { added: 0, updated: 0, unchanged: 0, conflicts: [], totalRemote: remoteDocs.length };
  for (const item of remoteDocs.slice(0, 50)) {
    signal?.throwIfAborted();
    const fresh = await pullSyncTrip(item.id, token, signal);
    const local = await store.get(item.id);
    const decision = decidePullMerge(local, fresh.document, readTripSyncMeta(item.id));
    if (decision.action === 'add') {
      await store.save(fresh.document, { expectedRevision: null, opId: createId('pull') });
      markTripSynced(item.id, fresh.document, fresh.revision);
      summary.added++;
    } else if (decision.action === 'unchanged') {
      markTripSynced(item.id, fresh.document, fresh.revision);
      summary.unchanged++;
    } else if (decision.action === 'update' && local) {
      try {
        const saved = await store.save(fresh.document, { expectedRevision: local.revision, opId: createId('pull') });
        markTripSynced(item.id, saved, fresh.revision);
        summary.updated++;
      } catch (error) {
        // Another tab wrote concurrently: never overwrite, surface as a conflict for explicit choice.
        summary.conflicts.push({ tripId: item.id, kind: 'pull', local: (await store.get(item.id)) ?? local ?? null,
          remote: fresh.document, remoteRevision: fresh.revision, message: decision.reason });
        void error;
      }
    } else {
      summary.conflicts.push({ tripId: item.id, kind: 'pull', local: local ?? null, remote: fresh.document,
        remoteRevision: fresh.revision, message: decision.reason });
    }
  }
  return summary;
}

/** Explicit user choice: replace this device's copy of a trip with the server's current version. */
export async function adoptRemoteTrip(store: StoreLike, tripId: string, token: string, signal?: AbortSignal) {
  const fresh = await pullSyncTrip(tripId, token, signal);
  const local = await store.get(tripId);
  const saved = await store.save(fresh.document, {
    expectedRevision: local ? local.revision : null, opId: createId('adopt'),
  });
  markTripSynced(saved.id, fresh.document, fresh.revision);
  return saved;
}

/** Explicit user choice: overwrite cloud with local using a freshly pulled server CAS revision. Never blind-retries. */
export async function overwriteCloudTrip(local: TripDocument, token: string, signal?: AbortSignal): Promise<SyncPushOutcome> {
  const remote = await pullSyncTrip(local.id, token, signal);
  try {
    const result = await pushSyncTrip(local, token, remote.revision, undefined, signal);
    markTripSynced(local.id, local, result.revision);
    return { status: 'synced', revision: result.revision };
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== 'STALE_REVISION') throw error;
    const current = (error as { currentRevision?: number }).currentRevision;
    return { status: 'conflict', currentRevision: typeof current === 'number' ? current : null };
  }
}

/** Explicit user choice: keep the local version as an independent local copy (fresh IDs) without touching cloud or original. */
export async function saveLocalTripCopy(store: StoreLike, local: TripDocument, opId: string): Promise<TripDocument> {
  const copy = cloneTripDocument(local);
  return store.save(copy, { expectedRevision: null, opId });
}

// ---------------------------------------------------------------------------
// Conversation sync helpers (restore on open only when local has no newer turns)
// ---------------------------------------------------------------------------

export type SyncMessage = { role: 'user' | 'assistant'; content: string };
export type LocalTurnLike = { question: string; reply: string; detail?: string };

export type ConversationSyncMeta = { version: number; hash: string };

function readAllConversationMeta(): Record<string, ConversationSyncMeta> {
  try {
    const parsed = JSON.parse(storageGet(SYNC_CONVERSATION_STORAGE_KEY) || '{}') as Record<string, unknown>;
    const out: Record<string, ConversationSyncMeta> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (value && typeof value === 'object') {
        const record = value as Record<string, unknown>;
        if (typeof record.version === 'number' && Number.isSafeInteger(record.version) && record.version >= 0 && typeof record.hash === 'string') {
          out[key] = { version: record.version, hash: record.hash };
        }
      }
    }
    return out;
  } catch { return {}; }
}

export function readConversationSyncMeta(conversationId: string): ConversationSyncMeta | undefined {
  return readAllConversationMeta()[conversationId];
}

export function saveConversationSyncMeta(conversationId: string, meta: ConversationSyncMeta): void {
  const all = readAllConversationMeta();
  all[conversationId] = meta;
  storageSet(SYNC_CONVERSATION_STORAGE_KEY, JSON.stringify(all));
}

export function turnsToSyncMessages(turns: readonly LocalTurnLike[]): SyncMessage[] {
  const messages: SyncMessage[] = [];
  for (const turn of turns) {
    const question = (turn.question ?? '').trim().slice(0, 4000);
    const reply = (turn.reply ?? '').trim().slice(0, 4000);
    if (question) messages.push({ role: 'user', content: question });
    if (reply) messages.push({ role: 'assistant', content: reply });
  }
  return messages.slice(-80);
}

export function syncMessagesToTurns(messages: readonly SyncMessage[]): LocalTurnLike[] {
  const turns: LocalTurnLike[] = [];
  let pendingQuestion: string | null = null;
  for (const message of messages) {
    if (!message || typeof message.content !== 'string' || !message.content.trim()) continue;
    if (message.role === 'user') {
      if (pendingQuestion !== null) turns.push({ question: pendingQuestion, reply: '', detail: '从云端会话恢复' });
      pendingQuestion = message.content.slice(0, 4000);
    } else {
      turns.push({ question: pendingQuestion ?? '（云端同步的助手回复）', reply: message.content.slice(0, 4000), detail: '从云端会话恢复' });
      pendingQuestion = null;
    }
  }
  if (pendingQuestion !== null) turns.push({ question: pendingQuestion, reply: '', detail: '从云端会话恢复' });
  return turns.slice(-16);
}

const messagesHash = (messages: readonly SyncMessage[]) => fnv1a(JSON.stringify(messages));

/** Exposed for deterministic tests of conversation merge baselines. */
export function conversationMessagesHash(messages: readonly SyncMessage[]): string {
  return messagesHash(messages);
}

function isPrefix(prefix: readonly SyncMessage[], full: readonly SyncMessage[]): boolean {
  if (prefix.length > full.length) return false;
  return JSON.stringify(full.slice(0, prefix.length)) === JSON.stringify(prefix);
}

export type ConversationPullDecision =
  | { action: 'restore'; turns: LocalTurnLike[]; version: number }
  | { action: 'push-local'; messages: SyncMessage[]; expectedVersion: number }
  | { action: 'keep-local' };

export function planConversationPull(
  localTurns: readonly LocalTurnLike[],
  remoteMessages: readonly SyncMessage[],
  remoteVersion: number,
  meta?: ConversationSyncMeta,
): ConversationPullDecision {
  const localMessages = turnsToSyncMessages(localTurns);
  const cleanSinceSync = Boolean(meta && meta.hash === messagesHash(localMessages));
  if (localMessages.length === 0) {
    if (remoteMessages.length > 0) return { action: 'restore', turns: syncMessagesToTurns(remoteMessages), version: remoteVersion };
    return { action: 'keep-local' };
  }
  if (cleanSinceSync && messagesHash(remoteMessages) !== meta!.hash) {
    return { action: 'restore', turns: syncMessagesToTurns(remoteMessages), version: remoteVersion };
  }
  if (isPrefix(remoteMessages, localMessages) && messagesHash(remoteMessages) !== messagesHash(localMessages)) {
    return { action: 'push-local', messages: localMessages, expectedVersion: remoteVersion };
  }
  return { action: 'keep-local' };
}

/** Pull remote conversation when opening a trip. Never overwrites newer local turns. */
export async function restoreConversationFromSync(
  tripId: string, token: string, localTurns: readonly LocalTurnLike[], signal?: AbortSignal,
): Promise<{ turns?: LocalTurnLike[] }> {
  try {
    const remote = await pullSyncConversation(tripId, token, signal);
    const decision = planConversationPull(localTurns, remote.messages, remote.version, readConversationSyncMeta(tripId));
    if (decision.action === 'restore') {
      saveConversationSyncMeta(tripId, { version: remote.version, hash: messagesHash(remote.messages) });
      return { turns: decision.turns };
    }
    if (decision.action === 'push-local') {
      try {
        const pushed = await pushSyncConversation(tripId, decision.messages, decision.expectedVersion, token, signal);
        saveConversationSyncMeta(tripId, { version: pushed.version, hash: messagesHash(pushed.messages) });
      } catch { /* Diverged elsewhere: keep local, never force. */ }
    }
    return {};
  } catch {
    return {};
  }
}

/** Non-blocking conversation push after local turns advance; reconciles only if remote is a prefix of local. */
export async function pushConversationAfterTurn(
  tripId: string, turns: readonly LocalTurnLike[], token: string, signal?: AbortSignal,
): Promise<boolean> {
  const messages = turnsToSyncMessages(turns);
  if (!messages.length) return false;
  try {
    const meta = readConversationSyncMeta(tripId);
    if (meta && meta.hash === messagesHash(messages)) return true;
    const expectedVersion = meta?.version ?? 0;
    const pushed = await pushSyncConversation(tripId, messages, expectedVersion, token, signal);
    saveConversationSyncMeta(tripId, { version: pushed.version, hash: messagesHash(pushed.messages) });
    return true;
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== 'STALE_CONVERSATION') return false;
    try {
      const remote = await pullSyncConversation(tripId, token, signal);
      if (isPrefix(remote.messages, messages)) {
        const pushed = await pushSyncConversation(tripId, messages, remote.version, token, signal);
        saveConversationSyncMeta(tripId, { version: pushed.version, hash: messagesHash(pushed.messages) });
        return true;
      }
      if (JSON.stringify(remote.messages) === JSON.stringify(messages)) {
        saveConversationSyncMeta(tripId, { version: remote.version, hash: messagesHash(remote.messages) });
        return true;
      }
    } catch { /* best-effort */ }
    return false;
  }
}
