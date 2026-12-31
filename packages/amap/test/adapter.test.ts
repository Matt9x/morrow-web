import { describe, expect, it, vi } from 'vitest';
import {
  amapV5Time, AmapError, derivePlaceFacts, estimateRoutes, getPlaceDetail, getWeather, parseOpeningWindow,
  resolveCityCode, searchPlacesAround, searchPlacesText, type AmapClientConfig,
} from '../src/index.ts';
import type { PlaceCandidate } from '@morrow/web-core';

const KEY = 'super-secret-amap-key';
const base = { provenance: 'AMAP' as const, retrievedAt: '2026-12-01T00:00:00.000Z', expiresAt: '2026-12-02T00:00:00.000Z', applicableDate: null, estimated: false };
const from: PlaceCandidate = { ...base, id: 'a', name: '甲', coordinate: { latitude: 30.2, longitude: 120.1, crs: 'GCJ-02' }, address: null, adcode: '330106', citycode: '0571' };
const to: PlaceCandidate = { ...base, id: 'b', name: '乙', coordinate: { latitude: 30.3, longitude: 120.2, crs: 'GCJ-02' }, address: null, adcode: '330108', citycode: '0571' };

function client(fetchImpl: typeof fetch, extra: Partial<AmapClientConfig> = {}): AmapClientConfig {
  return { key: KEY, fetchImpl, maxRetries: 2, retryBaseDelayMs: 1, now: () => Date.parse('2026-12-01T00:00:00Z'), ...extra };
}

describe('shared AMap adapter', () => {
  it('formats v5 transit time as H-MM and requests show_fields=cost on walk, transit and drive', async () => {
    expect(amapV5Time('09:00')).toBe('9-00');
    expect(amapV5Time('09:05')).toBe('9-05');
    expect(amapV5Time('23:59')).toBe('23-59');
    const urls: URL[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input)); urls.push(url);
      return Response.json({ status: '1', route: {
        transits: [{ distance: '3000', duration: '9999', cost: { duration: '1500', transit_fee: '3.2' }, segments: [{ walking: { distance: '100', duration: '60' } }] }],
        paths: [{ distance: '2000', duration: '1800', cost: { duration: '900', tolls: '5' }, steps: [{ instruction: '路段', distance: '2000', duration: '900' }] }],
      } });
    }) as unknown as typeof fetch;

    const transit = await estimateRoutes(client(fetchMock), from, to, { mode: 'transit', date: '2026-12-10', departureTime: '09:05', signal: new AbortController().signal });
    expect(transit[0]).toMatchObject({ mode: 'transit', departureTime: '09:05', durationMinutes: 25, fareMinor: 320 });
    expect(urls[0]!.searchParams.get('time')).toBe('9-05');
    expect(urls[0]!.searchParams.get('show_fields')).toBe('cost');

    const walk = await estimateRoutes(client(fetchMock), from, to, { mode: 'walk', date: '2026-12-10', signal: new AbortController().signal });
    expect(urls[1]!.pathname).toBe('/v5/direction/walking');
    expect(urls[1]!.searchParams.get('show_fields')).toBe('cost');
    expect(walk[0]!.durationMinutes).toBe(15); // path.cost.duration preferred over path.duration=1800

    const drive = await estimateRoutes(client(fetchMock), from, to, { mode: 'drive', date: '2026-12-10', signal: new AbortController().signal });
    expect(urls[2]!.pathname).toBe('/v5/direction/driving');
    // Tolls stay in tollsMinor (per vehicle), never in fareMinor (would be treated as total fare).
    expect(drive[0]).toMatchObject({ mode: 'drive', durationMinutes: 15, fareMinor: null, tollsMinor: 500, transfers: 0 });
  });

  it('retains citycode and extended POI metadata (hours, average cost, indoor/outdoor) and supports around search', async () => {
    const poi = {
      id: 'p1', name: '室内美术展馆', location: '120.1,30.2', address: 'A路', adcode: '330106', citycode: '0571',
      type: '科教文化服务;美术馆;美术馆', typecode: '140100', biz_ext: { cost: '38.50', opentime: '09:00-17:30（周一闭馆）' },
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      expect(url.searchParams.get('extensions')).toBe('all');
      return Response.json({ status: '1', pois: [poi] });
    }) as unknown as typeof fetch;
    const [textPlace] = await searchPlacesText(client(fetchMock), { city: '杭州', query: '展馆', signal: new AbortController().signal });
    expect(textPlace).toMatchObject({ citycode: '0571', averageCostMinor: 3850, openingHoursText: expect.stringContaining('09:00'), indoorOutdoor: 'indoor' });
    const facts = derivePlaceFacts(textPlace!);
    expect(facts).toMatchObject({ costMinor: 3850, openingWindow: { start: '09:00', end: '17:30' } });
    expect(facts.assumptions.join(' ')).toContain('闭馆');
    expect(parseOpeningWindow('全天开放')).toBeNull();

    const [around] = await searchPlacesAround(client(fetchMock), { city: '杭州', longitude: 120.1, latitude: 30.2, radiusMeters: 1500, query: '展馆', signal: new AbortController().signal });
    expect(around).toBeTruthy();
  });

  it('resolves missing citycode via regeo or district and retries QPS rate limits without leaking keys', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input)); calls++;
      if (url.pathname === '/v3/geocode/regeo') return Response.json({ status: '1', regeocode: { addressComponent: { citycode: '0571' } } });
      if (url.pathname === '/v5/direction/transit/integrated') {
        if (calls < 3) return Response.json({ status: '0', infocode: '10044', info: `QPS exceeded key=${KEY}` });
        return Response.json({ status: '1', route: { transits: [{ distance: '1000', duration: '600', segments: [] }] } });
      }
      return Response.json({ status: '0', infocode: '10001', info: KEY });
    }) as unknown as typeof fetch;
    const beforeRequest = vi.fn(async () => undefined);
    const legacy = { ...from, citycode: undefined };
    const routes = await estimateRoutes(client(fetchMock, { beforeRequest }), legacy, to, { mode: 'transit', date: '2026-12-10', departureTime: '15:50', signal: new AbortController().signal });
    expect(routes).toHaveLength(1);
    expect(legacy.citycode).toBeUndefined(); // resolver returns string without mutating caller; callers may persist it
    expect(beforeRequest.mock.calls.length).toBe(3); // regeo + one rate-limited attempt + one successful retry

    await expect(searchPlacesText(client(fetchMock, { maxRetries: 3 }), { city: '杭州', query: 'x', signal: new AbortController().signal })).rejects.toMatchObject({
      code: 'MAP_AUTH_FAILED', message: expect.not.stringContaining(KEY),
    });
  });

  it('does not invent cost, opening hours or venue-internal walk when POI metadata lacks them', () => {
    const bare: PlaceCandidate = { ...base, id: 'x', name: '无名茶馆', coordinate: null, address: null, adcode: null };
    const facts = derivePlaceFacts(bare);
    expect(facts.costMinor).toBeNull();
    expect(facts.openingWindow).toBeNull();
    expect(facts.internalWalkMeters).toBeNull();
    expect(facts.estimatedInternalWalkMeters).toBeGreaterThan(0);
    expect(facts.assumptions.join(' ')).toContain('null');
    // Even with category metadata, AMap walk estimate never populates verified internalWalkMeters.
    const categorized = derivePlaceFacts({ ...bare, category: '餐饮服务;茶艺馆', typecode: '050100' });
    expect(categorized.internalWalkMeters).toBeNull();
  });

  it('fetches POI detail and weather by resolved adcode combining all-forecast and base-live responses', async () => {
    const weatherParams: Array<{ city: string | null; extensions: string | null }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === '/v3/place/detail') return Response.json({ status: '1', pois: [{ id: 'a', name: '新名字展馆', type: '科教文化服务', typecode: '140100', location: '120.1,30.2', citycode: '0571', biz_ext: { cost: '20' } }] });
      if (url.pathname === '/v3/config/district') return Response.json({ status: '1', districts: [{ adcode: '330100', name: '杭州市' }] });
      if (url.pathname === '/v3/weather/weatherInfo') {
        weatherParams.push({ city: url.searchParams.get('city'), extensions: url.searchParams.get('extensions') });
        if (url.searchParams.get('extensions') === 'all') {
          // extensions=all only returns forecasts (no lives).
          return Response.json({ status: '1', forecasts: [{ city: '杭州', adcode: '330100', reporttime: '2026-12-01 08:00', casts: [{ date: '2026-12-10', dayweather: '中雨', nightweather: '小雨', daytemp: '18', nighttemp: '12', daywind: '东北风', nightwind: '东北风', daypower: '3', nightpower: '3' }] }] });
        }
        return Response.json({ status: '1', lives: [{ city: '杭州', adcode: '330100', weather: '晴', temperature: '20', winddirection: '东', windpower: '2', humidity: '60%', reporttime: '2026-12-01 09:00' }] });
      }
      return Response.json({ status: '0', info: 'unexpected' });
    }) as unknown as typeof fetch;
    const detail = await getPlaceDetail(client(fetchMock), 'a', new AbortController().signal, from);
    expect(detail).toMatchObject({ name: '新名字展馆', citycode: '0571', averageCostMinor: 2000 });
    const weather = await getWeather(client(fetchMock), '杭州', new AbortController().signal);
    expect(weather).toMatchObject({ adcode: '330100', rainExpected: true, forecasts: [{ date: '2026-12-10', dayWeather: '中雨' }], live: { weather: '晴' } });
    expect(weatherParams).toHaveLength(2);
    for (const param of weatherParams) expect(param.city).toBe('330100'); // never Chinese city name

    weatherParams.length = 0;
    await getWeather(client(fetchMock), '330106', new AbortController().signal);
    expect(weatherParams.map(p => p.city)).toEqual(['330106', '330106']); // adcode passed directly, district lookup skipped
    expect(AmapError).toBeDefined();
    void resolveCityCode;
  });

  it('preserves negative winter temperatures in forecasts and live weather', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === '/v3/config/district') return Response.json({ status: '1', districts: [{ adcode: '230100', name: '哈尔滨市' }] });
      if (url.pathname === '/v3/weather/weatherInfo') {
        if (url.searchParams.get('extensions') === 'all') {
          return Response.json({ status: '1', forecasts: [{ city: '哈尔滨', adcode: '230100', casts: [
            { date: '2026-12-10', dayweather: '晴', nightweather: '多云', daytemp: '-3', nighttemp: '-8' },
            { date: '2026-12-11', dayweather: '小雪', nightweather: '晴', daytemp: '-12.5', nighttemp: '-20' },
          ] }] });
        }
        return Response.json({ status: '1', lives: [{ city: '哈尔滨', adcode: '230100', weather: '晴', temperature: '-5', winddirection: '北', windpower: '3', humidity: '40%' }] });
      }
      return Response.json({ status: '0', info: 'unexpected' });
    }) as unknown as typeof fetch;
    const weather = await getWeather(client(fetchMock), '哈尔滨', new AbortController().signal);
    expect(weather.forecasts[0]).toMatchObject({ dayTemp: -3, nightTemp: -8 });
    expect(weather.forecasts[1]).toMatchObject({ dayTemp: -12.5, nightTemp: -20 });
    expect(weather.live?.temperature).toBe(-5);
  });

  it('propagates auth, quota, network and abort errors from weather adcode resolution instead of INVALID_INPUT', async () => {
    const authFetch = vi.fn(async () => Response.json({ status: '0', infocode: '10001', info: `auth key=${KEY}` })) as unknown as typeof fetch;
    await expect(getWeather(client(authFetch, { maxRetries: 0 }), '杭州', new AbortController().signal))
      .rejects.toMatchObject({ code: 'MAP_AUTH_FAILED' });

    const quotaFetch = vi.fn(async () => Response.json({ status: '0', infocode: '10003', info: 'quota' })) as unknown as typeof fetch;
    await expect(getWeather(client(quotaFetch, { maxRetries: 0 }), '杭州', new AbortController().signal))
      .rejects.toMatchObject({ code: 'MAP_QUOTA_EXCEEDED' });

    const networkFetch = vi.fn(async () => { throw new TypeError('offline'); }) as unknown as typeof fetch;
    await expect(getWeather(client(networkFetch, { maxRetries: 0 }), '杭州', new AbortController().signal))
      .rejects.toMatchObject({ code: 'MAP_NETWORK' });

    const controller = new AbortController();
    controller.abort(new Error('user-cancelled'));
    await expect(getWeather(client(authFetch), '杭州', controller.signal)).rejects.toThrow('user-cancelled');

    // A genuine no-result lookup still reports INVALID_INPUT after both lookups come back empty.
    const emptyFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === '/v3/config/district') return Response.json({ status: '1', districts: [] });
      if (url.pathname === '/v3/place/text') return Response.json({ status: '1', pois: [] });
      return Response.json({ status: '0', info: 'unexpected' });
    }) as unknown as typeof fetch;
    await expect(getWeather(client(emptyFetch), '不存在的地方', new AbortController().signal))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });

    // A parameter-style district failure may still fall back to place/text.
    const fallbackFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname === '/v3/config/district') return Response.json({ status: '0', infocode: '20003', info: 'invalid params' });
      if (url.pathname === '/v3/place/text') return Response.json({ status: '1', pois: [{ adcode: '330100', cityname: '杭州市' }] });
      if (url.pathname === '/v3/weather/weatherInfo') {
        return Response.json({ status: '1', forecasts: [{ city: '杭州', adcode: '330100', casts: [{ date: '2026-12-10', dayweather: '晴', nightweather: '晴', daytemp: '5', nighttemp: '1' }] }] });
      }
      return Response.json({ status: '0', info: 'unexpected' });
    }) as unknown as typeof fetch;
    const fallbackWeather = await getWeather(client(fallbackFetch), '杭州', new AbortController().signal);
    expect(fallbackWeather.adcode).toBe('330100');
  });
});
