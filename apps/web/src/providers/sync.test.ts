import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSampleTrip, exportBackup, type TripDocument } from '@morrow/web-core';
import {
  adoptRemoteTrip, decidePullMerge, overwriteCloudTrip, planConversationPull, pullAndMergeSyncTrips,
  markTripSynced, pushConversationAfterTurn, pushSyncTrip, pushSyncTripAfterApply, readConversationSyncMeta, readSyncRevisions,
  readTripSyncMeta, restoreConversationFromSync, sameSharedPlan, saveLocalTripCopy, saveSyncRevision, sendSyncCommand,
  syncMessagesToTurns, turnsToSyncMessages, conversationMessagesHash, pullSyncConversation, writeTripSyncMeta,
} from './sync.ts';

afterEach(() => vi.unstubAllGlobals());

function stubStorage() {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
  });
  return store;
}

type FakeStore = Parameters<typeof pullAndMergeSyncTrips>[0];
function makeStore(initial: TripDocument[] = []) {
  const rows = new Map<string, TripDocument>(initial.map(doc => [doc.id, structuredClone(doc)]));
  const savedCalls: Array<{ id: string; expectedRevision: number | null }> = [];
  const store: FakeStore = {
    list: async () => [...rows.values()].map(doc => structuredClone(doc)),
    get: async id => rows.has(id) ? structuredClone(rows.get(id)!) : undefined,
    save: async (doc, opts) => {
      const current = rows.get(doc.id);
      if (current ? current.revision !== opts.expectedRevision : opts.expectedRevision !== null) throw new Error('CONFLICT');
      const next = structuredClone(doc);
      next.revision = current ? current.revision + 1 : 0;
      next.updatedAt = new Date().toISOString();
      rows.set(doc.id, next);
      savedCalls.push({ id: doc.id, expectedRevision: opts.expectedRevision });
      return structuredClone(next);
    },
  };
  return { store, rows, savedCalls };
}

describe('sync API client', () => {
  it('sends CAS trip PUTs with CSRF and surfaces structured conflict codes', async () => {
    const doc = createSampleTrip('杭州', 1);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ document: doc, revision: 1, planningVersion: 0 }))
      .mockResolvedValueOnce(Response.json({ error: { code: 'STALE_REVISION', message: 'stale' }, currentRevision: 2 }, { status: 409 }));
    vi.stubGlobal('fetch', fetchMock);

    const first = await pushSyncTrip(doc, 'csrf-token', null);
    expect(first.revision).toBe(1);
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/sync/trips/${encodeURIComponent(doc.id)}`);
    expect(fetchMock.mock.calls[0]![1]!.method).toBe('PUT');
    expect((fetchMock.mock.calls[0]![1]!.headers as Record<string, string>)['X-CSRF-Token']).toBe('csrf-token');

    await expect(pushSyncTrip(doc, 'csrf-token', null)).rejects.toMatchObject({ code: 'STALE_REVISION', currentRevision: 2 });
  });

  it('sends domain commands and pulls conversations with session credentials', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ document: {}, revision: 2, planningVersion: 1, replayed: false, receipt: {} }))
      .mockResolvedValueOnce(Response.json({ conversationId: 'c1', version: 3, messages: [] }));
    vi.stubGlobal('fetch', fetchMock);
    await sendSyncCommand('t1', { kind: 'upsertTripPreference' }, 'tok');
    expect(fetchMock.mock.calls[0]![1]!.method).toBe('POST');
    await pullSyncConversation('c1', 'tok');
    expect(fetchMock.mock.calls[1]![1]!.method).toBe('GET');
  });

  it('persists server CAS revision in localStorage (survives refresh) and handles STALE_REVISION without blind overwrite', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
    });
    const doc = createSampleTrip('杭州', 1);
    // 1st push: null expectedRevision (new trip) -> server returns revision 4, saved to localStorage.
    // 2nd push after simulated page reload: must send expectedRevision 4 (not null).
    // 3rd push: STALE_REVISION with diverged remote -> pull GET, return conflict, never auto-overwrite remote.
    const divergedRemote = structuredClone(doc);
    divergedRemote.core.visits[0]!.title = '远端其他设备改过的标题';
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ document: doc, revision: 4, planningVersion: 1 }))
      .mockResolvedValueOnce(Response.json({ document: doc, revision: 5, planningVersion: 1 }))
      .mockResolvedValueOnce(Response.json({ error: { code: 'STALE_REVISION', message: 'stale' }, currentRevision: 8 }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ document: divergedRemote, revision: 8, planningVersion: 1 }));
    vi.stubGlobal('fetch', fetchMock);

    const first = await pushSyncTripAfterApply(doc, 'tok');
    expect(first).toEqual({ status: 'synced', revision: 4 });
    expect(readSyncRevisions()[doc.id]).toBe(4);

    const second = await pushSyncTripAfterApply(doc, 'tok');
    expect(second).toEqual({ status: 'synced', revision: 5 });
    const body2 = JSON.parse(String(fetchMock.mock.calls[1]![1]!.body));
    expect(body2.expectedRevision).toBe(4); // persisted revision survived "reload"

    const third = await pushSyncTripAfterApply(doc, 'tok');
    expect(third.status).toBe('conflict');
    expect(fetchMock).toHaveBeenCalledTimes(4); // 3 PUT attempts + 1 GET pull, NO blind re-PUT over diverged remote
    expect(fetchMock.mock.calls[3]![1]!.method).toBe('GET');
    expect(readSyncRevisions()[doc.id]).toBe(5); // local known revision not advanced past unmerged remote

    // Diverged-empty check: identical remote after 409 converges locally without second PUT.
    const sameRemoteFetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { code: 'STALE_REVISION', message: 'stale' }, currentRevision: 6 }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ document: doc, revision: 6, planningVersion: 1 }));
    vi.stubGlobal('fetch', sameRemoteFetch);
    const converged = await pushSyncTripAfterApply(doc, 'tok');
    expect(converged).toEqual({ status: 'synced', revision: 6 });
    expect(readSyncRevisions()[doc.id]).toBe(6);
  });

  it('sameSharedPlan compares request, dayDetails and visitDetails while ignoring private-only differences', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, String(v)); },
      removeItem: (k: string) => { store.delete(k); },
    });
    const doc = createSampleTrip('杭州', 1);
    const vid = doc.core.visits[0]!.id;
    doc.visitDetails[vid] = { ...doc.visitDetails[vid]!, booking: { category: 'activity', confirmedAt: null, trainCode: null, remark: 'LOCAL_ONLY_BOOKING' } };
    doc.core.privateNotes = [{ id: 'n1', tripId: doc.core.trip.id, creatorId: doc.core.trip.creatorId, visitId: null, body: 'PRIVATE', version: 1 }];

    // Remote without local creator-private fields, but identical shared plan -> converged.
    const remoteSharedEqual = structuredClone(doc);
    delete remoteSharedEqual.visitDetails[vid]!.booking;
    remoteSharedEqual.core.privateNotes = [];
    expect(sameSharedPlan(remoteSharedEqual, doc)).toBe(true);

    // Only request.maxWalkMeters changed on remote -> NOT equal (previously misreported as converged).
    const diffRequest = structuredClone(remoteSharedEqual);
    diffRequest.request.maxWalkMeters = (diffRequest.request.maxWalkMeters ?? 4000) + 1;
    expect(sameSharedPlan(diffRequest, doc)).toBe(false);

    // Only dayDetails changed -> NOT equal.
    const dayId = doc.core.days[0]!.id;
    const diffDayDetails = structuredClone(remoteSharedEqual);
    diffDayDetails.dayDetails[dayId] = { ...diffDayDetails.dayDetails[dayId]!, legs: [{ ...doc.core.visits[0]!.timing!, fromPlaceId: 'a', toPlaceId: 'b', mode: 'walk', distanceMeters: 10, durationMinutes: 3, walkingMeters: 10, transfers: 0, fareMinor: 0, provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: doc.request.startDate, estimated: false } as never] };
    expect(sameSharedPlan(diffDayDetails, doc)).toBe(false);

    // Only visitDetails.protection changed -> NOT equal.
    const diffVisitDetails = structuredClone(remoteSharedEqual);
    diffVisitDetails.visitDetails[vid] = { ...diffVisitDetails.visitDetails[vid]!, protection: { locked: true, reason: 'manual' } };
    expect(sameSharedPlan(diffVisitDetails, doc)).toBe(false);

    // End-to-end: 409 with remote differing ONLY in request constraint surfaces conflict (no blind convergence).
    const staleThenRemote = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { code: 'STALE_REVISION', message: 'stale' }, currentRevision: 9 }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ document: diffRequest, revision: 9, planningVersion: doc.core.trip.planningVersion }));
    vi.stubGlobal('fetch', staleThenRemote);
    const outcome = await pushSyncTripAfterApply(doc, 'tok');
    expect(outcome).toEqual({ status: 'conflict', currentRevision: 9 });
  });
});

describe('bidirectional pull/merge and conflict resolution helpers', () => {
  it('decides pull merge safely and never silently overwrites unsynced local edits', async () => {
    stubStorage();
    const local = createSampleTrip('杭州', 1);
    const remote = structuredClone(local);
    remote.core.visits[0]!.title = '云端新标题';

    expect(decidePullMerge(undefined, remote, {}).action).toBe('add');
    expect(decidePullMerge(local, structuredClone(local), {}).action).toBe('unchanged');

    // Unknown baseline + local differs from remote -> conflict (cannot prove local was not edited locally).
    expect(decidePullMerge(local, remote, {}).action).toBe('conflict');

    // Known baseline where local still matches last synced state -> clean fast-forward update.
    const { markTripSynced } = await import('./sync.ts');
    markTripSynced(local.id, local, 3);
    expect(readTripSyncMeta(local.id).lastSyncedHash).toBeDefined();
    expect(decidePullMerge(local, remote, readTripSyncMeta(local.id)).action).toBe('update');

    // Local edited again after last sync -> conflict, never overwrite.
    const dirtyLocal = structuredClone(local);
    dirtyLocal.request.maxWalkMeters = 1234;
    expect(decidePullMerge(dirtyLocal, remote, readTripSyncMeta(local.id)).action).toBe('conflict');
  });

  it('pullAndMergeSyncTrips writes clean additions/updates with CAS and records revisions for conflicts', async () => {
    stubStorage();
    const cleanLocal = createSampleTrip('杭州', 1);
    const dirtyLocal = createSampleTrip('苏州', 1);
    dirtyLocal.core.visits[0]!.title = '本地未同步改动';
    const cleanRemote = structuredClone(cleanLocal);
    cleanRemote.core.visits[0]!.title = '云端更新标题';
    const dirtyRemote = structuredClone(dirtyLocal);
    dirtyRemote.core.visits[1]!.title = '远端另一处更新';
    const addedRemote = createSampleTrip('成都', 1);

    markTripSynced(cleanLocal.id, cleanLocal, 4);
    // dirtyLocal has never been synced -> local edits must not be overwritten.
    const { store, rows } = makeStore([cleanLocal, dirtyLocal]);

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ trips: [cleanRemote, dirtyRemote, addedRemote] }))
      .mockResolvedValueOnce(Response.json({ document: cleanRemote, revision: 7, planningVersion: cleanRemote.core.trip.planningVersion }))
      .mockResolvedValueOnce(Response.json({ document: dirtyRemote, revision: 5, planningVersion: dirtyRemote.core.trip.planningVersion }))
      .mockResolvedValueOnce(Response.json({ document: addedRemote, revision: 1, planningVersion: addedRemote.core.trip.planningVersion }));
    vi.stubGlobal('fetch', fetchMock);

    const summary = await pullAndMergeSyncTrips(store, 'tok');
    expect(summary.added).toBe(1);
    expect(summary.updated).toBe(1);
    expect(summary.conflicts).toHaveLength(1);
    expect(summary.conflicts[0]!.tripId).toBe(dirtyLocal.id);

    // Dirty local trip in IndexedDB is untouched.
    expect(rows.get(dirtyLocal.id)!.core.visits[0]!.title).toBe('本地未同步改动');
    expect(readSyncRevisions()[dirtyLocal.id]).toBeUndefined();
    // Clean local trip updated via CAS against its local revision, remote CAS revision recorded.
    expect(rows.get(cleanLocal.id)!.core.visits[0]!.title).toBe('云端更新标题');
    expect(readSyncRevisions()[cleanLocal.id]).toBe(7);
    expect(readSyncRevisions()[addedRemote.id]).toBe(1);
  });

  it('adoptRemoteTrip, saveLocalTripCopy and overwriteCloudTrip only run on explicit choice', async () => {
    stubStorage();
    const local = createSampleTrip('杭州', 1);
    const remote = structuredClone(local);
    remote.core.visits[0]!.title = '云端为准版本';
    const { store, rows } = makeStore([local]);

    const fetchMock = vi.fn()
      // adoptRemoteTrip: GET remote then local save
      .mockResolvedValueOnce(Response.json({ document: remote, revision: 12, planningVersion: remote.core.trip.planningVersion }))
      // overwriteCloudTrip: GET fresh revision then PUT expectedRevision = that fresh revision
      .mockResolvedValueOnce(Response.json({ document: remote, revision: 15, planningVersion: remote.core.trip.planningVersion }))
      .mockResolvedValueOnce(Response.json({ document: local, revision: 16, planningVersion: local.core.trip.planningVersion }));
    vi.stubGlobal('fetch', fetchMock);

    const adopted = await adoptRemoteTrip(store, local.id, 'tok');
    expect(adopted.core.visits[0]!.title).toBe('云端为准版本');
    expect(readSyncRevisions()[local.id]).toBe(12);

    const copy = await saveLocalTripCopy(store, adopted, 'op-copy-1');
    expect(copy.id).not.toBe(local.id);
    expect(copy.core.trip.id).not.toBe(local.core.trip.id);
    expect(rows.get(local.id)!.core.visits[0]!.title).toBe('云端为准版本'); // original row kept intact
    expect(copy.core.visits[0]!.title).toBe('云端为准版本'); // copy reflects passed local content
    expect(rows.size).toBe(2);

    const outcome = await overwriteCloudTrip(local, 'tok');
    expect(outcome).toEqual({ status: 'synced', revision: 16 });
    const putCall = fetchMock.mock.calls.find(call => call[1]?.method === 'PUT')!;
    expect(JSON.parse(String(putCall[1]!.body)).expectedRevision).toBe(15);
    expect(fetchMock.mock.calls.filter(call => call[1]?.method === 'PUT')).toHaveLength(1);

    // If another 409 occurs during explicit overwrite, report conflict without blind retry.
    const raceFetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ document: remote, revision: 20, planningVersion: 1 }))
      .mockResolvedValueOnce(Response.json({ error: { code: 'STALE_REVISION', message: 'stale' }, currentRevision: 21 }, { status: 409 }));
    vi.stubGlobal('fetch', raceFetch);
    expect(await overwriteCloudTrip(local, 'tok')).toEqual({ status: 'conflict', currentRevision: 21 });
    expect(raceFetch).toHaveBeenCalledTimes(2);

    // Backup export of local copy never leaks privateNotes into exported core (backup format invariant preserved).
    const withPrivate = structuredClone(copy);
    withPrivate.core.privateNotes.push({ id: 'pn-x', tripId: withPrivate.core.trip.id, version: 1, creatorId: withPrivate.core.trip.creatorId, visitId: null, body: 'PRIVATE_X' });
    expect(exportBackup(withPrivate)).not.toContain('PRIVATE_X');
  });

  it('sameSharedPlan tracks pool and shared checklist changes while ignoring private checklists/notes', () => {
    const a = createSampleTrip('杭州', 1);
    const b = structuredClone(a);
    b.core.sharedChecklistItems.push({ id: 'sc1', tripId: b.core.trip.id, version: 1, creatorId: b.core.trip.creatorId, category: '证件', label: '身份证', checked: false });
    expect(sameSharedPlan(a, b)).toBe(false);

    const c = structuredClone(a);
    c.core.privateChecklistItems.push({ id: 'pc1', tripId: c.core.trip.id, version: 1, creatorId: c.core.trip.creatorId, category: '私', label: '私人物品', checked: false });
    c.core.privateNotes.push({ id: 'pn1', tripId: c.core.trip.id, version: 1, creatorId: c.core.trip.creatorId, visitId: null, body: '仅本人' });
    expect(sameSharedPlan(a, c)).toBe(true);
  });
});

describe('conversation sync restoration and CAS push', () => {
  function turnsMetaHash(turns: Array<{ question: string; reply: string }>): string {
    return conversationMessagesHash(turnsToSyncMessages(turns));
  }
  it('converts turns <-> messages safely within server size/count bounds', () => {
    const turns = [{ question: '  第一天怎么排  ', reply: '  建议去西湖  ', detail: 'x' }, { question: '', reply: '仅回复' }, { question: '第二问', reply: '' }];
    const messages = turnsToSyncMessages(turns);
    expect(messages).toEqual([
      { role: 'user', content: '第一天怎么排' },
      { role: 'assistant', content: '建议去西湖' },
      { role: 'assistant', content: '仅回复' },
      { role: 'user', content: '第二问' },
    ]);
    const roundTrip = syncMessagesToTurns([
      { role: 'assistant', content: '开场说明' }, { role: 'user', content: '问1' }, { role: 'assistant', content: '答1' },
    ]);
    expect(roundTrip).toHaveLength(2);
    expect(roundTrip[1]).toMatchObject({ question: '问1', reply: '答1' });

    const long = Array.from({ length: 100 }, (_, i) => ({ question: `q${i}`, reply: 'r'.repeat(5000) }));
    const bounded = turnsToSyncMessages(long);
    expect(bounded.length).toBeLessThanOrEqual(80);
    expect(bounded.every(m => m.content.length >= 1 && m.content.length <= 4000)).toBe(true);
  });

  it('planConversationPull restores only when local has no newer turns', () => {
    const remoteMessages = [{ role: 'user' as const, content: '远端问题' }, { role: 'assistant' as const, content: '远端回答' }];
    // Empty local -> restore remote.
    expect(planConversationPull([], remoteMessages, 3, undefined).action).toBe('restore');
    // Local clean relative to meta -> restore remote newer.
    const cleanLocal = [{ question: '旧问题', reply: '旧回答' }];
    const priorMeta = { version: 2, hash: turnsMetaHash(cleanLocal) };
    expect(planConversationPull(cleanLocal, remoteMessages, 3, priorMeta).action).toBe('restore');
    // Local clean and remote unchanged since meta -> keep local (no redundant turn rewrite).
    expect(planConversationPull(cleanLocal, turnsToSyncMessages(cleanLocal), 2, priorMeta).action).toBe('keep-local');
    // Local already has newer turns not on remote -> keep local, never overwrite.
    const localNewer = [{ question: '远端问题', reply: '远端回答' }, { question: '本地新增问题', reply: '本地新回答' }];
    const decision = planConversationPull(localNewer, remoteMessages, 3, { version: 2, hash: 'non-matching' });
    expect(decision.action).toBe('push-local');
    // Diverged local (different question on same turn) -> keep local.
    const localDiverged = [{ question: '本地另一个问题', reply: '本地回答' }];
    expect(planConversationPull(localDiverged, remoteMessages, 3, { version: 2, hash: 'x' }).action).toBe('keep-local');
  });

  it('restoreConversationFromSync pulls remote into empty local and pushConversationAfterTurn reconciles 409 safely', async () => {
    stubStorage();
    const remoteMessages = [{ role: 'user', content: '手机端提问' }, { role: 'assistant', content: '手机端回答' }];
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ conversationId: 't1', version: 4, messages: remoteMessages }));
    vi.stubGlobal('fetch', fetchMock);

    const restored = await restoreConversationFromSync('t1', 'tok', []);
    expect(restored.turns).toHaveLength(1);
    expect(restored.turns![0]).toMatchObject({ question: '手机端提问', reply: '手机端回答' });
    expect(readConversationSyncMeta('t1')?.version).toBe(4);

    // Local extended with a new turn: pushConversationAfterTurn first tries meta.version (4) -> gets 409 STALE_CONVERSATION (version 5),
    // pulls remote and only re-pushes when remote is a prefix of local.
    const localTurns = [...restored.turns!, { question: '本机追问', reply: '本机答复' }];
    const combined = [...remoteMessages, { role: 'user', content: '本机追问' }, { role: 'assistant', content: '本机答复' }];
    const pushFetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { code: 'STALE_CONVERSATION', message: 'stale' }, currentVersion: 5 }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ conversationId: 't1', version: 5, messages: remoteMessages }))
      .mockResolvedValueOnce(Response.json({ conversationId: 't1', version: 6, messages: combined }));
    vi.stubGlobal('fetch', pushFetch);
    expect(await pushConversationAfterTurn('t1', localTurns, 'tok')).toBe(true);
    expect(pushFetch.mock.calls[2]![1]!.body).toContain('"expectedVersion":5');
    expect(readConversationSyncMeta('t1')?.version).toBe(6);

    // Immediate second call with same turns skips network because hash already matches meta.
    expect(await pushConversationAfterTurn('t1', localTurns, 'tok')).toBe(true);
    expect(pushFetch).toHaveBeenCalledTimes(3);

    // Diverged remote on 409 -> never force overwrite.
    const otherRemote = [{ role: 'user', content: '其他设备完全不同的问题' }];
    const extendedTurns = [...localTurns, { question: '第三条新追问', reply: '第三条新答复' }];
    const divergedFetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { code: 'STALE_CONVERSATION', message: 'stale' }, currentVersion: 8 }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ conversationId: 't1', version: 8, messages: otherRemote }));
    vi.stubGlobal('fetch', divergedFetch);
    expect(await pushConversationAfterTurn('t1', extendedTurns, 'tok')).toBe(false);
    expect(divergedFetch).toHaveBeenCalledTimes(2);
  });
});
