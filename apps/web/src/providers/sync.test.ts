import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSampleTrip, exportBackup, type TripDocument } from '@morrow/web-core';
import {
  adoptRemoteTrip, decidePullMerge, overwriteCloudTrip, planConversationPull, pullAndMergeSyncTrips,
  markTripSynced, pushConversationAfterTurn, pushSyncTrip, pushSyncTripAfterApply, readConversationSyncMeta, readSyncRevisions,
  readTripSyncMeta, restoreConversationFromSync, sameSharedPlan, saveLocalTripCopy, saveSyncRevision, sendSyncCommand,
  syncMessagesToTurns, turnsToSyncMessages, conversationMessagesHash, pullSyncConversation, writeTripSyncMeta,
  deleteSyncTrip, forSyncActor, forgetTripSync, pushViewerChanges, updateSyncMember, tripSyncSignature, sameTripForActor,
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

describe('private-field sync baseline and lossless local copy (High 2)', () => {
  function bookingOn(visitIdSuffix = 0) {
    return { category: 'transit' as const, confirmedAt: '2026-11-14T10:30', trainCode: 'G123', remark: `私有票据备注-${visitIdSuffix}` };
  }
  function docWithPrivateSeed() {
    const base = createSampleTrip('杭州', 1);
    const owner = base.core.trip.creatorId;
    const visitId = base.core.visits[0]!.id;
    const withAll: TripDocument = {
      ...structuredClone(base),
      core: {
        ...structuredClone(base.core),
        privateNotes: [{ id: 'pn-base', tripId: base.core.trip.id, version: 1, creatorId: owner, visitId, body: '基线私人笔记' }],
        privateChecklistItems: [{ id: 'pc-base', tripId: base.core.trip.id, version: 1, creatorId: owner, category: '私人物品', label: '常用药', checked: false }],
        actorPreferences: [{ id: 'ap-base', tripId: base.core.trip.id, version: 1, creatorId: owner, dimension: 'pace', values: ['relaxed'] }],
      },
      visitDetails: {
        ...structuredClone(base.visitDetails),
        [visitId]: { ...base.visitDetails[visitId]!, booking: bookingOn(0) },
      },
    };
    return { base: withAll, visitId, owner };
  }

  it('tripSyncSignature and sameTripForActor track booking, privateNotes, privateChecklistItems and actorPreferences while sameSharedPlan ignores them', () => {
    const { base } = docWithPrivateSeed();
    const variants: Array<(d: TripDocument) => void> = [
      d => { d.visitDetails[d.core.visits[0]!.id]!.booking!.remark = '改过的车票备注'; },
      d => { d.core.privateNotes[0]!.body = '改过的私人笔记'; },
      d => { d.core.privateChecklistItems[0]!.checked = true; },
      d => { d.core.actorPreferences[0]!.values = ['intensive']; },
    ];
    for (const mutate of variants) {
      const next = structuredClone(base);
      mutate(next);
      expect(sameSharedPlan(base, next)).toBe(true); // old signature would have treated these as identical
      expect(sameTripForActor(base, next)).toBe(false);
      expect(tripSyncSignature(base)).not.toBe(tripSyncSignature(next));
    }
    // Deterministic regardless of private array order and object key insertion order.
    const reordered = structuredClone(base);
    reordered.core.privateNotes.push({ ...reordered.core.privateNotes[0]!, id: 'pn-base-2', body: '第二条' });
    const reorderedCopy = structuredClone(reordered);
    reorderedCopy.core.privateNotes.reverse();
    expect(sameTripForActor(reordered, reorderedCopy)).toBe(true);
    expect(tripSyncSignature(reordered)).toBe(tripSyncSignature(reorderedCopy));
  });

  it('decidePullMerge and pullAndMergeSyncTrips never silently overwrite unsynced local private-only edits', async () => {
    stubStorage();
    const { base } = docWithPrivateSeed();
    markTripSynced(base.id, base, 3); // baseline recorded when clean
    const dirtyLocal = structuredClone(base);
    dirtyLocal.core.privateNotes.push({ id: 'pn-local', tripId: dirtyLocal.core.trip.id, version: 1, creatorId: dirtyLocal.core.trip.creatorId, visitId: null, body: '本地刚写的私密备注' });
    dirtyLocal.visitDetails[dirtyLocal.core.visits[0]!.id]!.booking!.remark = '本地刚改的车票备注';

    expect(sameSharedPlan(dirtyLocal, base)).toBe(true); // shared itinerary is unchanged!
    expect(decidePullMerge(dirtyLocal, base, readTripSyncMeta(base.id)).action).toBe('conflict');

    const { store, rows } = makeStore([dirtyLocal]);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ trips: [base] }))
      .mockResolvedValueOnce(Response.json({ document: base, revision: 3, planningVersion: base.core.trip.planningVersion }));
    vi.stubGlobal('fetch', fetchMock);

    const summary = await pullAndMergeSyncTrips(store, 'tok');
    expect(summary.updated).toBe(0);
    expect(summary.conflicts).toHaveLength(1);
    expect(rows.get(dirtyLocal.id)!.core.privateNotes.some(n => n.body === '本地刚写的私密备注')).toBe(true);
    expect(rows.get(dirtyLocal.id)!.visitDetails[dirtyLocal.core.visits[0]!.id]!.booking?.remark).toBe('本地刚改的车票备注');
    expect(fetchMock.mock.calls.some(call => call[1]?.method === 'PUT')).toBe(false);
  });

  it('pushSyncTripAfterApply 409 never silently marks private-only divergence as synced', async () => {
    stubStorage();
    const { base } = docWithPrivateSeed();
    saveSyncRevision(base.id, 5); // known server revision 5, another device advanced cloud to 6
    const dirtyLocal = structuredClone(base);
    dirtyLocal.core.privateNotes.push({ id: 'pn-push', tripId: dirtyLocal.core.trip.id, version: 1, creatorId: dirtyLocal.core.trip.creatorId, visitId: null, body: '本地私有修改绝不吞掉' });

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { code: 'STALE_REVISION', message: 'stale' }, currentRevision: 6 }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ document: base, revision: 6, planningVersion: base.core.trip.planningVersion }));
    vi.stubGlobal('fetch', fetchMock);

    const outcome = await pushSyncTripAfterApply(dirtyLocal, 'tok');
    expect(sameSharedPlan(base, dirtyLocal)).toBe(true); // public-only comparison would have returned synced
    expect(outcome.status).toBe('conflict');
    expect(readSyncRevisions()[base.id]).toBe(5); // CAS baseline NOT overwritten to hide divergence
    expect(tripSyncSignature(dirtyLocal)).not.toBe(readTripSyncMeta(base.id).lastSyncedHash);
    expect(fetchMock).toHaveBeenCalledTimes(2); // PUT + GET, zero blind retry PUT

    // Positive control: when remote genuinely has identical private state too, 409 converges cleanly to synced.
    const convergedLocal = structuredClone(dirtyLocal);
    saveSyncRevision(base.id, 5);
    const convFetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: { code: 'STALE_REVISION', message: 'stale' }, currentRevision: 7 }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ document: dirtyLocal, revision: 7, planningVersion: dirtyLocal.core.trip.planningVersion }));
    vi.stubGlobal('fetch', convFetch);
    expect(await pushSyncTripAfterApply(convergedLocal, 'tok')).toEqual({ status: 'synced', revision: 7 });
    expect(readSyncRevisions()[base.id]).toBe(7);
  });

  it('saveLocalTripCopy uses cloneTripDocument to preserve booking, privateNotes (remapped visitId), privateChecklistItems, pool and shared checklist', async () => {
    stubStorage();
    const { base } = docWithPrivateSeed();
    // Add pool and shared checklist via domain applyChanges so snapshot is fully consistent.
    const poolPlace = { id: 'pool-p-1', name: '备用展馆', coordinate: null, address: null, adcode: null, provenance: 'USER' as const, retrievedAt: null, expiresAt: null, applicableDate: null, estimated: true };
    const applied = (await import('@morrow/web-core')).applyChanges(base, [
      { kind: 'addUnscheduledPlace', place: poolPlace, unscheduledId: 'pool-1' },
      { kind: 'upsertChecklistItem', scope: 'shared', itemId: 'sc-1', category: '公共', label: '转换插头', checked: true },
    ]);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    const local = structuredClone(applied.document);
    const linkedNoteId = local.core.privateNotes[0]!.id;
    local.core.privateNotes.push({ id: 'pn-trip', tripId: local.core.trip.id, version: 1, creatorId: local.core.trip.creatorId, visitId: null, body: '整个行程的私人备忘' });

    const { store, rows } = makeStore([local]);
    const copy = await saveLocalTripCopy(store, local, 'op-copy-private-full');

    // All core entity IDs regenerated; cross-references remapped.
    expect(copy.id).not.toBe(local.id);
    expect(copy.core.trip.id).not.toBe(local.core.trip.id);
    const oldVisitIds = new Set(local.core.visits.map(v => v.id));
    const newVisitIds = new Set(copy.core.visits.map(v => v.id));
    for (const vid of newVisitIds) expect(oldVisitIds.has(vid)).toBe(false);
    for (const oldDay of local.core.days) {
      for (const oldVid of oldDay.visitIds) expect(newVisitIds.has(oldVid)).toBe(false);
    }
    const oldPlaceIds = new Set(local.core.places.map(p => p.id));
    for (const newPlace of copy.core.places) expect(oldPlaceIds.has(newPlace.id)).toBe(false);

    // Booking preserved and attached to the new visit ID.
    const correspondingNewVisit = copy.core.visits.find(v => v.title === local.core.visits[0]!.title)!;
    expect(copy.visitDetails[correspondingNewVisit.id]?.booking?.remark).toBe('私有票据备注-0');
    // Private notes preserved with visitId remapped to new visit ID (and trip-level stays null).
    const linkedNote = copy.core.privateNotes.find(n => n.id !== linkedNoteId && n.body === '基线私人笔记')!;
    expect(linkedNote).toBeDefined();
    expect(linkedNote.id).not.toBe(linkedNoteId);
    expect(linkedNote.visitId).toBe(correspondingNewVisit.id);
    expect(copy.core.privateNotes.some(n => n.body === '整个行程的私人备忘' && n.visitId === null)).toBe(true);
    // Private checklist, pool and shared checklist preserved.
    expect(copy.core.privateChecklistItems.map(i => i.label)).toEqual(['常用药']);
    expect(copy.core.unscheduledPlaces.map(u => u.note)).toHaveLength(1);
    const poolPlaceInCopy = copy.core.places.find(p => p.id === copy.core.unscheduledPlaces[0]!.placeId);
    expect(poolPlaceInCopy?.name).toBe('备用展馆');
    expect(copy.core.sharedChecklistItems.map(i => i.label)).toEqual(['转换插头']);
    expect(copy.core.actorPreferences.map(p => p.values)).toEqual([['relaxed']]);
    // Stored in IndexedDB under its own ID; original row intact.
    expect(rows.size).toBe(2);
    expect(rows.get(local.id)!.id).toBe(local.id);

    // exportBackup invariant remains: never includes privateNotes or privateChecklistItems.
    const exported = exportBackup(local);
    expect(exported).not.toContain('基线私人笔记');
    expect(exported).not.toContain('整个行程的私人备忘');
    expect(exported).not.toContain('常用药');
    expect(JSON.parse(exported).document.core.privateNotes).toBeUndefined();
    expect(JSON.parse(exported).document.core.privateChecklistItems).toBeUndefined();
  });
});


describe('sync lifecycle and viewer isolation', () => {
  it('keeps the previous CAS after a deleted remote 409, without a follow-up GET', async () => {
    stubStorage();
    const doc = createSampleTrip('杭州', 1);
    markTripSynced(doc.id, doc, 5);
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ error: { code: 'STALE_REVISION' }, currentRevision: null }, { status: 409 }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(pushSyncTripAfterApply(doc, 't')).resolves.toEqual({ status: 'conflict', currentRevision: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(readSyncRevisions()[doc.id]).toBe(5);
  });

  it('changes roles using server CAS, treats membership changes as divergence, and deletes only that trip’s metadata', async () => {
    stubStorage();
    const doc = createSampleTrip('杭州', 1);
    const changed = structuredClone(doc);
    changed.core.trip.members.push({ actorId: 'visitor', active: true, role: 'viewer' });
    changed.core.trip.membershipVersion++;
    markTripSynced(doc.id, doc, 2); saveSyncRevision('another', 5);
    expect(decidePullMerge(doc, changed, readTripSyncMeta(doc.id)).action).toBe('update');
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ document: changed, revision: 3 }))
      .mockResolvedValueOnce(Response.json({ deleted: true }));
    vi.stubGlobal('fetch', fetchMock);
    await updateSyncMember(doc.id, 'visitor', 'viewer', 2, 't');
    await deleteSyncTrip(doc.id, 3, 't');
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/sync/trips/${doc.id}/members/visitor`);
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'PATCH', headers: { 'X-CSRF-Token': 't' } });
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body)).toEqual({ expectedRevision: 2, role: 'viewer' });
    expect(fetchMock.mock.calls[1]![1]).toMatchObject({ method: 'DELETE', headers: { 'X-CSRF-Token': 't' } });
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).toEqual({ expectedRevision: 3 });
    forgetTripSync(doc.id);
    expect(readSyncRevisions()).toEqual({ another: 5 }); expect(readTripSyncMeta(doc.id)).toEqual({});
  });

  it('only sends viewer-owned note and checklist commands, including tombstones, with domain CAS', async () => {
    stubStorage();
    const remote = createSampleTrip('杭州', 1);
    const tripId = remote.core.trip.id;
    const actorId = 'visitor';
    remote.core.trip.members.push({ actorId, active: true, role: 'viewer' });
    for (const item of Object.values(remote.visitDetails)) delete item.booking;
    remote.core.privateNotes = [{ id: 'old', body: 'remove', creatorId: actorId, version: 1, tripId, visitId: null }];
    remote.core.privateChecklistItems = [{ id: 'old-check', category: '其他', label: '旧', checked: false, creatorId: actorId, version: 2, tripId }];
    const saved = structuredClone(remote);
    saved.core.privateNotes = [{ id: 'new', body: 'my note', creatorId: actorId, version: 1, tripId, visitId: null }];
    saved.core.privateChecklistItems = [{ id: 'new-check', category: '其他', label: '新', checked: true, creatorId: actorId, version: 1, tripId }];
    saved.core.tombstones.push({ kind: 'private-note', id: 'old', creatorId: actorId, version: 2 },
      { kind: 'private-checklist-item', id: 'old-check', creatorId: actorId, version: 3 });
    const local = structuredClone(saved);
    local.core.privateNotes.push({ ...saved.core.privateNotes[0]!, creatorId: local.core.trip.creatorId, body: 'OWNER_ONLY' });
    const visit = local.core.visits[0]!.id;
    local.visitDetails[visit]!.booking = { category: 'transit', trainCode: 'OWNER_TRAIN', confirmedAt: null, remark: null };
    expect(JSON.stringify(forSyncActor(local, actorId))).not.toMatch(/OWNER_ONLY|OWNER_TRAIN/);
    expect(local.visitDetails[visit]!.booking?.trainCode).toBe('OWNER_TRAIN');
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ document: remote, revision: 5 }));
    for (let i = 6; i <= 9; i++) fetchMock.mockResolvedValueOnce(Response.json({ document: saved, revision: i }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(pushViewerChanges(local, actorId, 'token')).resolves.toEqual({ status: 'synced', revision: 9 });
    const commands = fetchMock.mock.calls.slice(1).map(([url, init]) => {
      expect(url).toBe(`/api/sync/trips/${local.id}/commands`);
      expect(init.method).toBe('POST'); expect(init.body).not.toMatch(/OWNER_ONLY|booking|document/);
      const { command } = JSON.parse(init.body);
      expect(command).toMatchObject({ tripId, expectedMembershipVersion: local.core.trip.membershipVersion });
      return [command.kind, command.expectedEntityVersion];
    });
    expect(commands).toEqual([['upsertPrivateNote', 0], ['upsertPrivateChecklistItem', 0], ['deletePrivateNote', 1], ['deletePrivateChecklistItem', 2]]);
    expect(readSyncRevisions()[local.id]).toBe(9);
  });

  it('signals authentication failures but not role denials', async () => {
    const window = new EventTarget(); const expired = vi.fn();
    window.addEventListener('morrow:session-invalid', expired); vi.stubGlobal('window', window);
    for (const [status, code] of [[401, 'SESSION_EXPIRED'], [403, 'CSRF_INVALID'], [403, 'NOT_AUTHORIZED']] as const) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ error: { code } }, { status })));
      await expect(deleteSyncTrip('d', 1, 't')).rejects.toMatchObject({ code, status });
    }
    expect(expired).toHaveBeenCalledTimes(2);
  });
});
