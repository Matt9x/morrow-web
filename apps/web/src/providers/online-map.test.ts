import { describe, expect, it, vi } from 'vitest';
import { createOnlineMapAdapter } from './online-map';
import type { PlaceCandidate } from '@morrow/web-core';

const hub = (id: string, name: string, lng: number, lat: number, citycode = '021'): PlaceCandidate => ({
  id, name, coordinate: { longitude: lng, latitude: lat, crs: 'GCJ-02' }, address: null, adcode: '310000',
  citycode, provenance: 'AMAP', retrievedAt: '2026-12-29T00:00:00.000Z', expiresAt: '2026-12-29T23:59:00.000Z',
  applicableDate: null, estimated: false,
});

const transitBody = (seconds: number, walkMeters: number) => ({
  status: '1', info: 'OK', infocode: '10000',
  route: {
    origin: '121.4,31.2', destination: '120.6,31.3',
    transits: [{
      cost: { duration: String(seconds), transit_fee: '35' }, distance: '90000', walking_distance: String(walkMeters),
      segments: [{ walking: { distance: String(walkMeters), duration: '600', steps: [{ instruction: '步行', distance: String(walkMeters), duration: '600' }] },
        bus: { buslines: [{ name: '地铁1号线', distance: '89000', duration: String(seconds - 600) }] } }],
    }],
  },
});

const poiBody = (pois: Array<{ id: string; name: string; location: string; type?: string }>) => ({
  status: '1', info: 'OK', infocode: '10000',
  pois: pois.map(p => ({ id: p.id, name: p.name, location: p.location, type: p.type ?? '科教文化服务;博物馆', citycode: '0512', cityname: '苏州', adcode: '320500', address: '测试路1号' })),
});

describe('online map adapter (direct AMap and gateway proxy reuse)', () => {
  it('direct mode calls AMap v3/v5 endpoints via injected fetch and parses real RouteFacts', async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      urls.push(url);
      if (url.includes('/v3/place/text')) return Response.json(poiBody([{ id: 'p-hz', name: '杭州站', location: '120.21,30.25' }]));
      if (url.includes('/v5/direction/transit/integrated')) return Response.json(transitBody(5400, 420));
      return Response.json({ status: '1', regeocode: { addressComponent: { citycode: '021' } } });
    }) as typeof fetch;
    const adapter = createOnlineMapAdapter({ mode: 'direct', directKey: 'direct-user-key' }, { fetchImpl, origin: 'http://127.0.0.1:4174' });
    const from = hub('A', '上海站', 121.45, 31.24);
    const places = await adapter.searchPlaces('苏州', '苏州站', new AbortController().signal);
    expect(places[0]!.name).toBe('杭州站');
    expect(places[0]!.coordinate).toEqual({ longitude: 120.21, latitude: 30.25, crs: 'GCJ-02' });
    const route = await adapter.estimateRoute(from, places[0]!, 'transit', '2026-12-25', '09:00', '上海', new AbortController().signal);
    expect(route.provenance).toBe('AMAP');
    expect(route.estimated).toBe(false);
    expect(route.durationMinutes).toBe(90);
    expect(route.walkingMeters).toBe(420);
    expect(urls.some(u => u.startsWith('https://restapi.amap.com/v5/direction/transit/integrated'))).toBe(true);
  });

  it('gateway mode routes ALL calls through same-origin /_AMapService proxy without dummy key params and with session cookie', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      const s = String(input);
      if (s.includes('/v3/place/around')) {
        return Response.json(poiBody([
          { id: 'm1', name: '城市博物馆', location: '120.61,31.29', type: '科教文化服务;博物馆' },
          { id: 'pk', name: '大公园', location: '120.62,31.29', type: '风景名胜;公园广场' },
        ]));
      }
      if (s.includes('/v5/direction/transit/integrated')) return Response.json(transitBody(1800, 300));
      return Response.json({ status: '1', regeocode: { addressComponent: { citycode: '0512' } } });
    }) as typeof fetch;
    const adapter = createOnlineMapAdapter({ mode: 'gateway' }, { fetchImpl, origin: 'http://127.0.0.1:4174' });
    const center = hub('c1', '目标站', 120.6, 31.3, '0512');
    const results = await adapter.searchNearby(center, 1500, '室内', '苏州', new AbortController().signal);
    expect(results.map(r => r.indoorOutdoor)).toEqual(['indoor', 'outdoor']);

    const from = hub('f1', '前一站', 120.58, 31.28, '0512');
    const leg = await adapter.estimateRoute(from, results[0]!, 'transit', '2026-12-25', '13:00', '苏州', new AbortController().signal);
    expect(leg.durationMinutes).toBe(30);

    for (const call of calls) {
      expect(call.url.startsWith('/_AMapService/')).toBe(true);
      expect(call.url).not.toContain('restapi.amap.com');
      expect(call.url).not.toContain('key=');
      expect(call.url).not.toContain('jscode=');
      expect(call.init?.credentials).toBe('same-origin');
    }
  });

  it('handles timeouts, rate-limit errors and user cancellation without hanging or leaking raw URLs', async () => {
    // Never-resolving upstream aborted by our timeout signal.
    const hangingFetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason ?? new Error('ABORTED')), { once: true });
    })) as typeof fetch;
    const timeoutAdapter = createOnlineMapAdapter({ mode: 'gateway' }, { fetchImpl: hangingFetch, timeoutMs: 30, retryBaseDelayMs: 1, origin: 'http://127.0.0.1:4174' });
    await expect(timeoutAdapter.searchPlaces('上海', '上海站', new AbortController().signal)).rejects.toThrow('超时');

    // A proxy timeout is still a timeout even if the browser's own deadline hasn't elapsed.
    const upstreamTimeout = createOnlineMapAdapter({ mode: 'gateway' }, {
      fetchImpl: async () => new Response(null, { status: 504 }), retryBaseDelayMs: 1,
    });
    await expect(upstreamTimeout.searchPlaces('上海', '上海站', new AbortController().signal)).rejects.toThrow('超时');

    // HTTP 429 from gateway proxy -> friendly rate limit message after bounded retries.
    const limitedFetch = vi.fn(async () => new Response(JSON.stringify({ error: { code: 'MAP_RATE_LIMIT' } }), { status: 429, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;
    const limitedAdapter = createOnlineMapAdapter({ mode: 'gateway' }, { fetchImpl: limitedFetch, retryBaseDelayMs: 1, timeoutMs: 2000, origin: 'http://127.0.0.1:4174' });
    await expect(limitedAdapter.searchPlaces('上海', '上海站', new AbortController().signal)).rejects.toThrow('频率或配额受限');

    // Explicit user cancellation propagates promptly (does not masquerade as timeout text).
    const userAbort = new AbortController();
    setTimeout(() => userAbort.abort(new Error('user-cancelled')), 10);
    await expect(timeoutAdapter.searchPlaces('上海', '上海站', userAbort.signal)).rejects.toThrow('user-cancelled');
  });
});
