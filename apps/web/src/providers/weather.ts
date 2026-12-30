import type { WeatherForecast, WeatherSummary } from '@morrow/amap';
import { fetchWeather } from './amap/index';

export const WEATHER_CACHE_TTL_MS = 30 * 60 * 1000;
export const WEATHER_CACHE_MAX_ENTRIES = 50;
const RAIN_WORDS = /雨|雪|雷|冰雹/;

export type WeatherChannel = 'direct' | 'gateway';

export type WeatherFetchOptions = {
  /** Configured direct AMap Web key (browser direct channel). */
  directKey?: string | null;
  /** True only when gateway session is ready and live/quota/map flags are all enabled. */
  gatewayReady?: boolean;
  /** Optional CSRF token attached to gateway GET when available. */
  csrfToken?: string;
  /** Static demo build: must never issue network requests. */
  staticDemo?: boolean;
  /** Caller-detected offline state: must never issue network requests. */
  offline?: boolean;
  /** Optional caller hint; shared cached city lookups use an internal 15s timeout so one consumer's abort never poisons others. */
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /** Optional direct weather implementation override for deterministic tests. */
  fetchDirectWeather?: (key: string, city: string, signal: AbortSignal) => Promise<WeatherSummary>;
  now?: () => number;
};

export type WeatherFetchResult =
  | { status: 'ok'; channel: WeatherChannel; sourceLabel: string; summary: WeatherSummary; fetchedAt: string; reportTime: string | null }
  | { status: 'offline'; code: 'STATIC_DEMO' | 'OFFLINE' | 'NO_MAP_CHANNEL'; reason: string }
  | { status: 'unavailable'; code: 'INVALID_CITY' | 'UPSTREAM_UNAVAILABLE' | 'GATEWAY_UNAVAILABLE' | 'ABORTED'; reason: string };

type AlignedDayCommon = {
  date: string; channel: WeatherChannel; sourceLabel: string; fetchedAt: string; reportTime: string | null;
  dayWeather: string; nightWeather: string; weatherText: string;
  dayTemp: number | null; nightTemp: number | null; tempRangeText: string | null; windText: string | null;
  rainExpected: boolean;
};
export type WeatherDayView =
  | (AlignedDayCommon & { kind: 'rain' })
  | (AlignedDayCommon & { kind: 'fair' })
  | {
      kind: 'out-of-window'; date: string; channel: WeatherChannel; sourceLabel: string; fetchedAt: string; reportTime: string | null;
      availableDates: string[];
    }
  | { kind: 'unavailable'; code: string; reason: string }
  | { kind: 'offline'; code: 'STATIC_DEMO' | 'OFFLINE' | 'NO_MAP_CHANNEL'; reason: string };

type CacheEntry = { expiresAt: number; value: Promise<WeatherFetchResult> };
const cityWeatherCache = new Map<string, CacheEntry>();

export function clearWeatherCache(): void {
  cityWeatherCache.clear();
}

/** Per-day rain determination using the same precipitation vocabulary as @morrow/amap getWeather. */
export function forecastRainExpected(forecast: Pick<WeatherForecast, 'dayWeather' | 'nightWeather'>): boolean {
  return RAIN_WORDS.test(forecast.dayWeather) || RAIN_WORDS.test(forecast.nightWeather);
}

/** Align a 4-day WeatherSummary to one exact trip date (day.date), never borrowing another day's weather. */
export function alignForecastToDate(result: WeatherFetchResult, date: string): WeatherDayView {
  if (result.status === 'offline') return { kind: 'offline', code: result.code, reason: result.reason };
  if (result.status === 'unavailable') return { kind: 'unavailable', code: result.code, reason: result.reason };

  const { summary, channel, sourceLabel, fetchedAt, reportTime } = result;
  const forecast = summary.forecasts.find(f => f.date === date);
  if (!forecast) {
    return {
      kind: 'out-of-window', date, channel, sourceLabel, fetchedAt, reportTime,
      availableDates: summary.forecasts.map(f => f.date).filter(Boolean).sort(),
    };
  }
  const rainExpected = forecastRainExpected(forecast);
  const dayWeather = forecast.dayWeather.trim();
  const nightWeather = forecast.nightWeather.trim();
  const weatherText = dayWeather && nightWeather && nightWeather !== dayWeather
    ? `白天${dayWeather} / 夜间${nightWeather}`
    : dayWeather || nightWeather || '天气描述待报';
  const hasDay = typeof forecast.dayTemp === 'number' && Number.isFinite(forecast.dayTemp);
  const hasNight = typeof forecast.nightTemp === 'number' && Number.isFinite(forecast.nightTemp);
  const tempRangeText = hasDay && hasNight
    ? `最低 ${forecast.nightTemp}°C · 最高 ${forecast.dayTemp}°C`
    : hasDay ? `${forecast.dayTemp}°C` : hasNight ? `夜间 ${forecast.nightTemp}°C` : null;
  const wind = forecast.dayWind.trim();
  const power = forecast.dayPower.trim();
  const windText = wind ? `${wind}${power ? ` ${power.includes('级') ? power : power + '级'}` : ''}` : null;
  const common = {
    date, channel, sourceLabel, fetchedAt, reportTime, dayWeather, nightWeather, weatherText,
    dayTemp: forecast.dayTemp, nightTemp: forecast.nightTemp, tempRangeText, windText, rainExpected,
  };
  return rainExpected ? { ...common, kind: 'rain' as const } : { ...common, kind: 'fair' as const };
}

function isWeatherSummaryLike(value: unknown): value is WeatherSummary {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<WeatherSummary>;
  return typeof v.city === 'string' && typeof v.retrievedAt === 'string' && Array.isArray(v.forecasts)
    && v.forecasts.every(f => f && typeof f.date === 'string' && typeof f.dayWeather === 'string');
}

function safeReasonFromError(error: unknown, secrets: Array<string | undefined>, fallback: string): string {
  const raw = error instanceof Error ? error.message : '';
  let text = raw.trim();
  for (const secret of secrets) if (secret) text = text.split(secret).join('[redacted]');
  return text && text.length <= 120 ? text : fallback;
}

async function queryViaGateway(city: string, options: WeatherFetchOptions, signal: AbortSignal): Promise<WeatherFetchResult> {
  const fetcher = options.fetchImpl ?? globalThis.fetch;
  const sourceLabel = '高德天气预报（本机网关）';
  try {
    const response = await fetcher(`/api/weather?city=${encodeURIComponent(city)}`, {
      method: 'GET',
      credentials: 'same-origin',
      redirect: 'error',
      signal,
      headers: {
        accept: 'application/json',
        ...(options.csrfToken ? { 'X-CSRF-Token': options.csrfToken } : {}),
      },
    });
    const data = await response.json().catch(() => null) as { available?: unknown; weather?: unknown; reason?: unknown; code?: unknown } | null;
    if (!response.ok || !data || data.available !== true || !isWeatherSummaryLike(data.weather)) {
      const reason = typeof data?.reason === 'string' && data.reason
        ? data.reason
        : !response.ok ? `本机网关天气接口返回 HTTP ${response.status}。` : '本机网关未返回可用天气数据。';
      return { status: 'unavailable', code: 'GATEWAY_UNAVAILABLE', reason };
    }
    return {
      status: 'ok', channel: 'gateway', sourceLabel, summary: data.weather,
      fetchedAt: data.weather.retrievedAt, reportTime: data.weather.reportTime ?? null,
    };
  } catch (error) {
    if (signal.aborted) {
      return { status: 'unavailable', code: 'ABORTED', reason: '天气查询超时，未获取实测天气。' };
    }
    return { status: 'unavailable', code: 'GATEWAY_UNAVAILABLE', reason: safeReasonFromError(error, [options.csrfToken], '本机网关天气查询失败，请稍后重试或手动改程。') };
  }
}

async function queryCityWeatherUncached(city: string, options: WeatherFetchOptions, signal: AbortSignal): Promise<WeatherFetchResult> {
  const directKey = options.directKey?.trim() || '';
  if (directKey) {
    try {
      const fetchDirect = options.fetchDirectWeather ?? fetchWeather;
      const summary = await fetchDirect(directKey, city, signal);
      if (!isWeatherSummaryLike(summary)) throw new Error('高德天气返回格式无效。');
      return {
        status: 'ok', channel: 'direct', sourceLabel: '高德天气预报（浏览器直连）', summary,
        fetchedAt: summary.retrievedAt, reportTime: summary.reportTime ?? null,
      };
    } catch {
      if (signal.aborted) return { status: 'unavailable', code: 'ABORTED', reason: '天气查询超时，未获取实测天气。' };
      // If direct key fails and gateway is ready, fall back to gateway before giving up.
      if (options.gatewayReady) return queryViaGateway(city, options, signal);
      return { status: 'unavailable', code: 'UPSTREAM_UNAVAILABLE', reason: '高德天气直连未成功（请检查 Key 授权或网络），未编造天气。' };
    }
  }
  if (options.gatewayReady) return queryViaGateway(city, options, signal);
  return { status: 'offline', code: 'NO_MAP_CHANNEL', reason: '未配置高德地图 Key，且本机网关未启用在线地图。' };
}

/**
 * Dual-channel weather lookup for a city (4-day forecast summary).
 * Channel order: staticDemo/offline guard → direct AMap key (with optional gateway fallback) → ready gateway → offline.
 * Never issues network requests for staticDemo / offline / unconfigured channels, and caches only successful city lookups for 30 minutes.
 */
export function fetchCityWeather(cityInput: string, options: WeatherFetchOptions = {}): Promise<WeatherFetchResult> {
  const city = cityInput.trim();
  if (options.staticDemo) return Promise.resolve({ status: 'offline', code: 'STATIC_DEMO', reason: '静态示例模式不请求在线天气，可手动体验下雨改程。' });
  if (options.offline) return Promise.resolve({ status: 'offline', code: 'OFFLINE', reason: '当前离线，未请求在线天气。' });
  if (!city || city.length > 100) return Promise.resolve({ status: 'unavailable', code: 'INVALID_CITY', reason: '缺少有效的城市名称，未查询天气。' });

  const directKey = options.directKey?.trim() || '';
  // Cache keys carry only channel kind + whether gateway fallback is enabled (never raw key fragments).
  const channelKey = directKey ? `direct:${options.gatewayReady ? 'with-gw' : 'no-gw'}:${city}` : options.gatewayReady ? `gateway:${city}` : '';
  const nowMs = options.now?.() ?? Date.now();
  if (channelKey) {
    const cached = cityWeatherCache.get(channelKey);
    if (cached && cached.expiresAt > nowMs) {
      // LRU touch: refresh recency order on hit.
      cityWeatherCache.delete(channelKey);
      cityWeatherCache.set(channelKey, cached);
      return cached.value;
    }
    cityWeatherCache.delete(channelKey);
  }

  // Shared city request uses an internal timeout rather than an individual component's AbortSignal:
  // an unmounting consumer must never cancel a lookup shared via cache with other mounted consumers.
  // Callers that unmount ignore the settled result via their own effect cleanup flags.
  const signal = AbortSignal.timeout(15_000);
  const sharedOptions: WeatherFetchOptions = { ...options, signal: undefined };
  const tracked: Promise<WeatherFetchResult> = queryCityWeatherUncached(city, sharedOptions, signal).then(result => {
    if (result.status !== 'ok' && channelKey && cityWeatherCache.get(channelKey)?.value === tracked) cityWeatherCache.delete(channelKey);
    return result;
  }, error => {
    if (channelKey && cityWeatherCache.get(channelKey)?.value === tracked) cityWeatherCache.delete(channelKey);
    throw error;
  });
  if (channelKey) {
    cityWeatherCache.set(channelKey, { expiresAt: nowMs + WEATHER_CACHE_TTL_MS, value: tracked });
    while (cityWeatherCache.size > WEATHER_CACHE_MAX_ENTRIES) {
      const oldestKey = cityWeatherCache.keys().next().value;
      if (oldestKey === undefined) break;
      cityWeatherCache.delete(oldestKey);
    }
  }
  return tracked;
}
