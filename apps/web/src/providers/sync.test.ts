import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSampleTrip } from '@morrow/web-core';
import { pushSyncTrip, sendSyncCommand, pullSyncConversation } from './sync.ts';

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
});
