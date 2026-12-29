import { afterEach, describe, expect, it, vi } from 'vitest';
import { estimateRoute, NetworkError, searchPlaces } from './index.ts';
import type { PlaceCandidate } from '@morrow/web-core';

const key = 'test-key-that-must-not-appear-in-errors';
const place: PlaceCandidate & { citycode?: string } = {
  id: 'poi-1', name: '测试地点', coordinate: { latitude: 23.1, longitude: 113.2, crs: 'GCJ-02' },
  citycode: '0571',
  address: null, adcode: '440100', provenance: 'AMAP', retrievedAt: '2026-12-12T00:00:00.000Z',
  expiresAt: '2026-12-13T00:00:00.000Z', applicableDate: null, estimated: false,
};

function response(body: unknown, ok = true): Response {
  return { ok, status: ok ? 200 : 503, json: async () => body } as Response;
}

afterEach(() => vi.unstubAllGlobals());

describe('direct AMap web provider', () => {
  it('validates place results and retains unknown coordinate fields and provenance', async () => {
    let requested: URL | undefined;
    let init: RequestInit | undefined;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
      requested = new URL(String(input));
      init = options;
      return response({ status: '1', pois: [
        { id: '1', name: '公园', location: '113.2,23.1', address: '', adcode: '440100', citycode: '0571' },
        { id: '2', name: '无坐标地点', location: 'invalid' },
        { id: '', name: '忽略无标识结果', location: '113,23' },
      ] });
    }));

    const results = await searchPlaces(key, '广州', '公园', new AbortController().signal);
    expect(requested?.origin).toBe('https://restapi.amap.com');
    expect(requested?.pathname).toBe('/v3/place/text');
    expect(requested?.searchParams.get('key')).toBe(key);
    expect(init).toMatchObject({ redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer', credentials: 'omit' });
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ id: '1', coordinate: { latitude: 23.1, longitude: 113.2, crs: 'GCJ-02' }, address: null, citycode: '0571', provenance: 'AMAP', applicableDate: null, estimated: false });
    expect(results[0]?.retrievedAt).toBeTruthy();
    expect(results[0]?.expiresAt).toBeTruthy();
    expect(results[1]?.coordinate).toBeNull();
  });

  it('uses v5 city codes, time format and cost fields; preserves fractional fares', async () => {
    let requested: URL | undefined;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requested = new URL(String(input));
      return response({ status: '1', route: { transits: [{ distance: '2100', duration: '999', cost: { duration: '780', transit_fee: '2.35' }, segments: [
        { walking: { distance: '200', duration: '180' } },
        { bus: { buslines: [{ name: '测试公交', distance: '1900', duration: '600' }] } },
        {},
      ] }] } });
    }));

    const route = await estimateRoute(key, place, { ...place, id: 'poi-2', citycode: '0571' }, 'transit', '2026-12-15', '09:54', '杭州', new AbortController().signal);
    expect(requested?.pathname).toBe('/v5/direction/transit/integrated');
    expect(requested?.searchParams.get('city1')).toBe('0571');
    expect(requested?.searchParams.get('city2')).toBe('0571');
    expect(requested?.searchParams.get('time')).toBe('9-54');
    expect(requested?.searchParams.get('show_fields')).toBe('cost');
    expect(route).toMatchObject({
      mode: 'transit', departureTime: '09:54', distanceMeters: 2100, durationMinutes: 13,
      walkingMeters: 200, transfers: 0, fareMinor: 235, provenance: 'AMAP',
      applicableDate: '2026-12-15', estimated: false,
      segments: [{ mode: 'walk', distanceMeters: 200, durationMinutes: 3 }, { mode: 'bus', name: '测试公交', distanceMeters: 1900, durationMinutes: 10 }, { mode: 'unknown', distanceMeters: null, durationMinutes: null }],
    });
    expect(route.retrievedAt).toBeTruthy();
    expect(route.expiresAt).toBeTruthy();
  });

  it('resolves a missing citycode via regeo and fails with a dedicated error when resolution fails (never substitutes adcode)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === '/v3/geocode/regeo') return response({ status: '1', regeocode: { addressComponent: { citycode: '0571' } } });
      return response({ status: '1', route: { transits: [{ distance: '1000', duration: '600', segments: [] }] } });
    });
    vi.stubGlobal('fetch', fetchMock);
    const route = await estimateRoute(key, { ...place, citycode: undefined }, { ...place, id: 'poi-2' }, 'transit', '2026-12-15', undefined, '杭州', new AbortController().signal);
    expect(route.mode).toBe('transit');
    const transitUrl = fetchMock.mock.calls.map(call => new URL(String(call[0]))).find(url => url.pathname.includes('transit'))!;
    expect(transitUrl.searchParams.get('city1')).toBe('0571');

    const failingFetch = vi.fn(async (_input: RequestInfo | URL) => response({ status: '1', regeocode: { addressComponent: {} } }));
    vi.stubGlobal('fetch', failingFetch);
    await expect(estimateRoute(key, { ...place, citycode: undefined, adcode: null }, { ...place, id: 'poi-2' }, 'transit', '2026-12-15', undefined, '杭州', new AbortController().signal))
      .rejects.toThrow('地点缺少高德公交城市代码，请重新搜索地点。');
    for (const call of failingFetch.mock.calls) expect(String(call[0])).not.toContain('transit');
  });

  it('estimates driving routes while retaining unrecognized segment modes as unknown', async () => {
    let requested: URL | undefined;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requested = new URL(String(input));
      return response({ status: '1', route: { paths: [{ duration: '601', steps: [{ instruction: '沿路行驶', distance: '300' }] }] } });
    }));

    const route = await estimateRoute(key, place, { ...place, id: 'poi-2' }, 'drive', '2026-12-15', undefined, '广州', new AbortController().signal);
    expect(requested?.pathname).toBe('/v5/direction/driving');
    expect(route).toMatchObject({ mode: 'drive', distanceMeters: null, durationMinutes: 11, walkingMeters: null, transfers: 0, fareMinor: null, segments: [{ mode: 'unknown', name: '沿路行驶', distanceMeters: 300 }] });
  });

  it('surfaces a sanitized network/CORS error without exposing the key', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError(`Failed to fetch ${key}`); }));
    await expect(searchPlaces(key, '广州', '公园', new AbortController().signal)).rejects.toMatchObject({ name: 'NetworkError' });
    await expect(searchPlaces(key, '广州', '公园', new AbortController().signal)).rejects.not.toThrow(key);
  });

  it('keeps API error responses separate from fetch-level network failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ status: '0', info: `INVALID_USER_KEY: ${key}` })));
    await expect(searchPlaces(key, '广州', '公园', new AbortController().signal)).rejects.toThrow('高德地图暂时无法提供结果。');
    await expect(searchPlaces(key, '广州', '公园', new AbortController().signal)).rejects.not.toThrow(key);
    expect(NetworkError).toBeDefined();
  });

  it('distinguishes sanitized key and quota failures using infocode', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ status: '0', infocode: '10001', info: `bad key ${key}` })));
    await expect(searchPlaces(key, '杭州', '西湖', new AbortController().signal)).rejects.toThrow('高德地图 Key 配置无效或未获当前服务授权。');
    await expect(searchPlaces(key, '杭州', '西湖', new AbortController().signal)).rejects.not.toThrow(key);
    vi.stubGlobal('fetch', vi.fn(async () => response({ status: '0', infocode: '10003', info: `quota ${key}` })));
    await expect(searchPlaces(key, '杭州', '西湖', new AbortController().signal)).rejects.toThrow('高德地图请求额度或频率受限，请检查配额后重试。');
    await expect(searchPlaces(key, '杭州', '西湖', new AbortController().signal)).rejects.not.toThrow(key);
  });
});
