import {
  AmapError, estimateRoutes, isAmapError, searchPlacesAround, searchPlacesText, type RouteMode,
} from '@morrow/amap';
import type { PlaceCandidate, RouteFact } from '@morrow/web-core';

export type OnlineMapConfig =
  | { mode: 'direct'; directKey: string }
  | { mode: 'gateway' };

export type OnlineMapAdapter = {
  searchPlaces(city: string, query: string, signal: AbortSignal): Promise<PlaceCandidate[]>;
  searchNearby(center: PlaceCandidate, radiusMeters: number, query: string, city: string, signal: AbortSignal): Promise<PlaceCandidate[]>;
  estimateRoute(from: PlaceCandidate, to: PlaceCandidate, mode: RouteMode, date: string, departureTime: string | undefined, city: string, signal: AbortSignal): Promise<RouteFact>;
};

export type OnlineMapDeps = {
  fetchImpl?: typeof fetch;
  now?: () => number;
  origin?: string;
  /** Optional overrides used by deterministic tests; production defaults remain 15s/20s and base retry 300ms. */
  timeoutMs?: number;
  retryBaseDelayMs?: number;
};

/** Same-origin fetch wrapper for backend `/_AMapService` allowlisted proxy: strips dummy key params, sends session cookie. */
export function createGatewayProxyFetch(baseFetch: typeof fetch, origin: string): typeof fetch {
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const parsed = new URL(rawUrl, origin);
    const amapPath = parsed.pathname.replace(/^\/_AMapService/, '');
    const params = new URLSearchParams();
    for (const [key, value] of parsed.searchParams.entries()) {
      if (key === 'key' || key === 'jscode' || key === 'callback') continue;
      params.append(key, value);
    }
    const target = `/_AMapService${amapPath}${params.size ? `?${params.toString()}` : ''}`;
    return baseFetch(target, {
      method: 'GET',
      ...(init?.signal ? { signal: init.signal } : {}),
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      redirect: 'error',
    });
  };
  return wrapped as typeof fetch;
}

function friendlyMapError(error: unknown, callerSignal: AbortSignal, internalTimedOut: boolean): Error {
  if (callerSignal.aborted) return (callerSignal.reason instanceof Error ? callerSignal.reason : new Error('ABORTED'));
  if (internalTimedOut || (error instanceof Error && error.name === 'TimeoutError')) {
    return new Error('高德地图查询超时，请稍后重试。');
  }
  const code = isAmapError(error) ? error.code : (error as { code?: string } | null)?.code;
  switch (code) {
    case 'MAP_UNAVAILABLE': return new Error('本机高德服务未启用或未配置（需要高德 Web Key；网关还需 LIVE_ENABLED=true）。');
    case 'MAP_RATE_LIMITED':
    case 'MAP_QUOTA_EXCEEDED': return new Error('高德地图请求频率或配额受限，请稍后重试。');
    case 'MAP_AUTH_FAILED': return new Error('高德地图 Key 无效或未获当前服务授权，请检查高德配置。');
    case 'MAP_NETWORK': return new Error('高德地图网络连接失败或浏览器跨域受限，可改用本机网关后重试。');
    case 'MAP_NO_ROUTE': return new Error('高德地图没有返回可用的公共交通路线，保持待核。');
    case 'CITY_CODE_UNKNOWN': return new Error('未能解析起终点城市代码，暂时无法核算公共交通耗时。');
    case 'PLACE_COORDINATE_UNKNOWN': return new Error('起终点缺少可用坐标，无法实测路线。');
    default: return new Error('高德地图查询暂未成功，原有数值与待核状态保持不变。');
  }
}

/** Build an online map adapter that reuses @morrow/amap search/route/retry logic and adds outer timeout + AbortSignal cancel. */
export function createOnlineMapAdapter(config: OnlineMapConfig, deps: OnlineMapDeps = {}): OnlineMapAdapter {
  const origin = deps.origin ?? globalThis.location?.origin ?? 'http://127.0.0.1:4174';
  const baseFetch = deps.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  const retryBaseDelayMs = deps.retryBaseDelayMs ?? 300;
  const client = config.mode === 'direct'
    ? { key: config.directKey.trim(), maxRetries: 2, retryBaseDelayMs, fetchImpl: baseFetch, ...(deps.now ? { now: deps.now } : {}) }
    : { key: 'gateway-proxy', baseUrl: `${origin}/_AMapService`, maxRetries: 2, retryBaseDelayMs, fetchImpl: createGatewayProxyFetch(baseFetch, origin), ...(deps.now ? { now: deps.now } : {}) };

  async function withDeadline<T>(callerSignal: AbortSignal, defaultTimeoutMs: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    callerSignal.throwIfAborted();
    const timeoutMs = Math.max(10, deps.timeoutMs ?? defaultTimeoutMs);
    const combined = AbortSignal.any([callerSignal, AbortSignal.timeout(timeoutMs)]);
    try {
      return await run(combined);
    } catch (error) {
      if (callerSignal.aborted) throw callerSignal.reason ?? error;
      const timedOut = combined.aborted || (error instanceof AmapError && error.httpStatus === 504);
      throw friendlyMapError(error, callerSignal, timedOut);
    }
  }

  return {
    searchPlaces: (city, query, signal) => withDeadline(signal, 15000, combined =>
      searchPlacesText(client, { city: city.trim(), query: query.trim(), signal: combined, extensions: 'all' })),
    searchNearby: (center, radiusMeters, query, city, signal) => withDeadline(signal, 15000, combined =>
      searchPlacesAround(client, {
        ...(city.trim() ? { city: city.trim() } : {}), longitude: center.coordinate!.longitude, latitude: center.coordinate!.latitude,
        radiusMeters, query, signal: combined,
      })),
    estimateRoute: (from, to, mode, date, departureTime, _city, signal) => withDeadline(signal, 20000, async combined => {
      const routes = await estimateRoutes(client, from, to, { mode, date, departureTime, signal: combined, maxAlternatives: 1 });
      const first = routes[0];
      if (!first) throw new AmapError('MAP_NO_ROUTE');
      return first;
    }),
  };
}
