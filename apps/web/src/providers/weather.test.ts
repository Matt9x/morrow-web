import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WeatherSummary } from '@morrow/amap';
import {
  alignForecastToDate, clearWeatherCache, fetchCityWeather, forecastRainExpected, WEATHER_CACHE_MAX_ENTRIES, WEATHER_CACHE_TTL_MS,
} from './weather';

const summaryFixture: WeatherSummary = {
  city: '杭州', adcode: '330100', reportTime: '2026-12-31 08:00', retrievedAt: '2026-12-31T00:05:00.000Z',
  forecasts: [
    { date: '2026-12-31', dayWeather: '晴', nightWeather: '多云', dayTemp: 18, nightTemp: 8, dayWind: '东风', nightWind: '北风', dayPower: '2', nightPower: '2' },
    { date: '2027-01-01', dayWeather: '小雨', nightWeather: '中雨', dayTemp: 13, nightTemp: 9, dayWind: '东风', nightWind: '东风', dayPower: '3', nightPower: '3' },
    { date: '2027-01-02', dayWeather: '阴', nightWeather: '阴', dayTemp: 14, nightTemp: 10, dayWind: '', nightWind: '', dayPower: '', nightPower: '' },
    { date: '2027-01-03', dayWeather: '晴', nightWeather: '晴', dayTemp: 16, nightTemp: 6, dayWind: '南风', nightWind: '南风', dayPower: '2', nightPower: '2' },
  ],
  live: { weather: '晴', temperature: 14, windDirection: '东', windPower: '2', humidity: '60%' },
  rainExpected: true, // summary-wide: has rain on Jan 1, but Dec 31 and Jan 2 are NOT rainy!
};

beforeEach(() => clearWeatherCache());
afterEach(() => {
  clearWeatherCache();
  vi.unstubAllGlobals();
});

describe('weather client: channel routing and zero-network guards', () => {
  it('staticDemo and offline and unconfigured channel never call fetch or direct fetchWeather', async () => {
    const fetchSpy = vi.fn();
    const directSpy = vi.fn(async () => summaryFixture);
    vi.stubGlobal('fetch', fetchSpy);

    const demo = await fetchCityWeather('杭州', { staticDemo: true, directKey: 'k', gatewayReady: true, fetchDirectWeather: directSpy });
    expect(demo).toMatchObject({ status: 'offline', code: 'STATIC_DEMO' });

    const offline = await fetchCityWeather('杭州', { offline: true, directKey: 'k', gatewayReady: true, fetchDirectWeather: directSpy });
    expect(offline).toMatchObject({ status: 'offline', code: 'OFFLINE' });

    const noChannel = await fetchCityWeather('杭州', { fetchDirectWeather: directSpy });
    expect(noChannel).toMatchObject({ status: 'offline', code: 'NO_MAP_CHANNEL' });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(directSpy).not.toHaveBeenCalled();
  });

  it('calls real fetchWeather default path for direct AMap requests and parses real AMap weatherInfo payloads', async () => {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      urls.push(u);
      if (u.includes('/v3/config/district')) return Response.json({ status: '1', districts: [{ adcode: '330100', name: '杭州市' }] });
      if (u.includes('extensions=all')) {
        return Response.json({
          status: '1',
          forecasts: [{
            city: '杭州市', adcode: '330100', reporttime: '2026-12-31 08:00',
            casts: summaryFixture.forecasts.map(f => ({
              date: f.date, dayweather: f.dayWeather, nightweather: f.nightWeather,
              daytemp: String(f.dayTemp), nighttemp: String(f.nightTemp), daywind: f.dayWind, nightwind: f.nightWind,
              daypower: f.dayPower, nightpower: f.nightPower,
            })),
          }],
        });
      }
      return Response.json({ status: '1', lives: [{ city: '杭州市', weather: '晴', temperature: '14', winddirection: '东', windpower: '2', humidity: '60%', reporttime: '2026-12-31 08:00' }] });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchCityWeather('杭州', { directKey: 'user-amap-key' });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error('expected ok');
    expect(result.channel).toBe('direct');
    expect(result.sourceLabel).toContain('浏览器直连');
    expect(result.fetchedAt).toBeTruthy();
    expect(urls.some(u => u.startsWith('https://restapi.amap.com/') && u.includes('key=user-amap-key'))).toBe(true);
    const aligned = alignForecastToDate(result, '2026-12-31');
    expect(aligned.kind).toBe('fair');
    expect(aligned.kind === 'fair' && aligned.dayTemp).toBe(18);
  });

  it('uses gateway GET /api/weather when no direct key and gateway ready, passing cookie credentials and CSRF header', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      return Response.json({ available: true, weather: summaryFixture });
    }) as unknown as typeof fetch;

    const result = await fetchCityWeather('苏州 工业园', {
      gatewayReady: true, csrfToken: 'csrf-token-1', fetchImpl,
    });
    expect(result.status).toBe('ok');
    if (result.status !== 'ok') throw new Error('expected ok');
    expect(result.channel).toBe('gateway');
    expect(result.sourceLabel).toContain('本机网关');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`/api/weather?city=${encodeURIComponent('苏州 工业园')}`);
    expect(calls[0]!.init?.method).toBe('GET');
    expect(calls[0]!.init?.credentials).toBe('same-origin');
    expect((calls[0]!.init?.headers as Record<string, string>)['X-CSRF-Token']).toBe('csrf-token-1');
  });

  it('handles gateway { available: false } (HTTP 200), HTTP errors and direct failure fallback without throwing or logging console errors', async () => {
    const errorSpy = vi.spyOn(console, 'error');
    const gwUnavailable = vi.fn(async () => Response.json({ available: false, reason: '本机网关未配置高德 Web 服务 Key（AMAP_WEB_KEY）。' })) as unknown as typeof fetch;
    const r1 = await fetchCityWeather('杭州', { gatewayReady: true, fetchImpl: gwUnavailable });
    expect(r1).toMatchObject({ status: 'unavailable', code: 'GATEWAY_UNAVAILABLE' });
    if (r1.status === 'unavailable') expect(r1.reason).toContain('AMAP_WEB_KEY');

    const gw500 = vi.fn(async () => Response.json({ error: { code: 'UPSTREAM' } }, { status: 500 })) as unknown as typeof fetch;
    const r2 = await fetchCityWeather('杭州', { gatewayReady: true, fetchImpl: gw500 });
    expect(r2.status).toBe('unavailable');

    // Direct fails + gateway ready -> falls back to gateway successfully.
    const directFail = vi.fn(async () => { throw new Error('network down with secret-key'); });
    const gwOk = vi.fn(async () => Response.json({ available: true, weather: summaryFixture })) as unknown as typeof fetch;
    const r3 = await fetchCityWeather('杭州', { directKey: 'secret-key', gatewayReady: true, fetchDirectWeather: directFail, fetchImpl: gwOk });
    expect(r3.status).toBe('ok');
    expect(r3.status === 'ok' && r3.channel).toBe('gateway');

    // Direct fails without gateway -> unavailable with redacted secret and zero console.error.
    const directOnlyFail = await fetchCityWeather('南京', { directKey: 'secret-key', fetchDirectWeather: directFail, fetchImpl: gwUnavailable });
    expect(directOnlyFail.status).toBe('unavailable');
    expect(JSON.stringify(directOnlyFail)).not.toContain('secret-key');
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});

describe('weather client: 30-minute cache and 4-day exact date alignment', () => {
  it('caches successful city lookups for 30 minutes, deduplicates and expires after TTL', async () => {
    let now = 1_700_000_000_000;
    const directSpy = vi.fn(async () => summaryFixture);
    const opts = { directKey: 'k-cache', fetchDirectWeather: directSpy, now: () => now };

    const [a, b] = await Promise.all([fetchCityWeather('杭州', opts), fetchCityWeather('杭州', opts)]);
    expect(a.status).toBe('ok');
    expect(b.status).toBe('ok');
    expect(directSpy).toHaveBeenCalledTimes(1);

    now += WEATHER_CACHE_TTL_MS - 1000;
    await fetchCityWeather('杭州', opts);
    expect(directSpy).toHaveBeenCalledTimes(1);

    now += 2000;
    await fetchCityWeather('杭州', opts);
    expect(directSpy).toHaveBeenCalledTimes(2);

    // Failures are not cached so retry can succeed.
    clearWeatherCache();
    let fail = true;
    const flaky = vi.fn(async () => { if (fail) throw new Error('down'); return summaryFixture; });
    const r1 = await fetchCityWeather('宁波', { directKey: 'k-cache', fetchDirectWeather: flaky });
    expect(r1.status).toBe('unavailable');
    fail = false;
    const r2 = await fetchCityWeather('宁波', { directKey: 'k-cache', fetchDirectWeather: flaky });
    expect(r2.status).toBe('ok');
  });

  it('one caller aborting its own signal never cancels a shared in-flight cached city lookup for other callers', async () => {
    const controller = new AbortController();
    const directSpy = vi.fn(async () => {
      await new Promise(r => setTimeout(r, 20));
      return summaryFixture;
    });
    const p1 = fetchCityWeather('杭州', { directKey: 'k-shared', fetchDirectWeather: directSpy, signal: controller.signal });
    const p2 = fetchCityWeather('杭州', { directKey: 'k-shared', fetchDirectWeather: directSpy });
    controller.abort();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe('ok');
    expect(r2.status).toBe('ok');
    expect(directSpy).toHaveBeenCalledTimes(1);
  });

  it('uses key-free cache keys separated by gateway-fallback mode and enforces bounded LRU capacity', async () => {
    const spyA = vi.fn(async () => summaryFixture);
    // Same city and same channel mode but different key string -> cache key contains no raw key fragment (hits same entry).
    await fetchCityWeather('杭州', { directKey: 'secret-key-111111', fetchDirectWeather: spyA });
    await fetchCityWeather('杭州', { directKey: 'another-key-999999', fetchDirectWeather: spyA });
    expect(spyA).toHaveBeenCalledTimes(1);

    // Enabling gateway fallback changes cache mode -> fetches under distinct cache entry rather than colliding.
    await fetchCityWeather('杭州', { directKey: 'secret-key-111111', gatewayReady: true, fetchDirectWeather: spyA });
    expect(spyA).toHaveBeenCalledTimes(2);

    // Bounded LRU: exceeding capacity evicts the least recently used city.
    clearWeatherCache();
    const citySpy = vi.fn(async () => summaryFixture);
    for (let i = 0; i < WEATHER_CACHE_MAX_ENTRIES; i++) {
      await fetchCityWeather(`城市${i}`, { directKey: 'k-lru', fetchDirectWeather: citySpy });
    }
    expect(citySpy).toHaveBeenCalledTimes(WEATHER_CACHE_MAX_ENTRIES);
    // Touch first city (recency refresh), then add one extra city to overflow by 1.
    await fetchCityWeather('城市0', { directKey: 'k-lru', fetchDirectWeather: citySpy });
    expect(citySpy).toHaveBeenCalledTimes(WEATHER_CACHE_MAX_ENTRIES); // hit
    await fetchCityWeather('溢出城市', { directKey: 'k-lru', fetchDirectWeather: citySpy });
    expect(citySpy).toHaveBeenCalledTimes(WEATHER_CACHE_MAX_ENTRIES + 1);
    // Most recently touched '城市0' stays cached; second-oldest '城市1' was evicted -> refetches.
    await fetchCityWeather('城市0', { directKey: 'k-lru', fetchDirectWeather: citySpy });
    expect(citySpy).toHaveBeenCalledTimes(WEATHER_CACHE_MAX_ENTRIES + 1);
    await fetchCityWeather('城市1', { directKey: 'k-lru', fetchDirectWeather: citySpy });
    expect(citySpy).toHaveBeenCalledTimes(WEATHER_CACHE_MAX_ENTRIES + 2);
  });

  it('aligns strictly by day.date: rain only on matching rainy day despite summary.rainExpected=true', () => {
    const result = {
      status: 'ok' as const, channel: 'direct' as const, sourceLabel: '高德天气预报（浏览器直连）',
      summary: summaryFixture, fetchedAt: summaryFixture.retrievedAt, reportTime: summaryFixture.reportTime,
    };
    expect(result.summary.rainExpected).toBe(true);

    const dec31 = alignForecastToDate(result, '2026-12-31');
    expect(dec31.kind).toBe('fair'); // NOT rain even though summary.rainExpected is true!
    if (dec31.kind === 'fair') {
      expect(dec31.rainExpected).toBe(false);
      expect(dec31.dayTemp).toBe(18);
      expect(dec31.nightTemp).toBe(8);
      expect(dec31.tempRangeText).toBe('最低 8°C · 最高 18°C');
      expect(dec31.fetchedAt).toBe('2026-12-31T00:05:00.000Z');
      expect(dec31.sourceLabel).toContain('高德');
    }

    const jan1 = alignForecastToDate(result, '2027-01-01');
    expect(jan1.kind).toBe('rain');
    if (jan1.kind === 'rain') {
      expect(jan1.rainExpected).toBe(true);
      expect(jan1.weatherText).toBe('白天小雨 / 夜间中雨');
      expect(jan1.tempRangeText).toBe('最低 9°C · 最高 13°C');
    }

    // Out of 4-day window -> out-of-window with availableDates, never borrowed temps.
    const outside = alignForecastToDate(result, '2027-01-10');
    expect(outside.kind).toBe('out-of-window');
    if (outside.kind === 'out-of-window') {
      expect(outside.availableDates).toEqual(['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
      expect('dayTemp' in outside).toBe(false);
      expect('forecast' in outside).toBe(false);
    }

    // Unavailable/offline pass-through never fabricates.
    expect(alignForecastToDate({ status: 'offline', code: 'OFFLINE', reason: '离线' }, '2026-12-31').kind).toBe('offline');
    expect(alignForecastToDate({ status: 'unavailable', code: 'UPSTREAM_UNAVAILABLE', reason: '上游失败' }, '2026-12-31').kind).toBe('unavailable');

    expect(forecastRainExpected({ dayWeather: '雷阵雨', nightWeather: '多云' })).toBe(true);
    expect(forecastRainExpected({ dayWeather: '晴', nightWeather: '晴间多云' })).toBe(false);
  });
});
