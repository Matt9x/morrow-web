import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSampleTrip } from '@morrow/web-core';
import { pushSyncTrip, pushSyncTripAfterApply, readSyncRevisions, sameSharedPlan, sendSyncCommand, pullSyncConversation } from './sync.ts';

afterEach(() => vi.unstubAllGlobals());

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
