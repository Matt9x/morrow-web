import type Fastify from 'fastify';
import {
  AmapError, estimateRoutes as amapEstimateRoutes, getPlaceDetail as amapGetPlaceDetail, getWeather as amapGetWeather,
  resolveCityCode as amapResolveCityCode, searchPlacesAround as amapSearchAround, searchPlacesText as amapSearchText,
  type AmapClientConfig, type RouteMode,
} from '@morrow/amap';
import { publicTripDocument, TripDocumentSchema, type PlaceCandidate, type TripDocument } from '@morrow/web-core';
import { prewarmDocumentFacts } from '@morrow/planner-engine';
import { departureTimeSchema, factKey, queryKey, transitDeparture } from '../route-query.ts';
import { placeTtlMs, routeTtlMs, weatherTtlMs, SESSION_COOKIE, type ApiConfig, type Dependencies } from '../config.ts';
import { boundedSet, digest, errorReply, parseCookies, disconnectSignal, withTimeout, type Session } from '../security.ts';
import { errorCodeOf, logError, redactSecrets } from '../errors.ts';

function sleepMs(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason ?? new Error('ABORTED')); return; }
    const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    timer.unref?.();
    const onAbort = () => { clearTimeout(timer); reject(signal.reason ?? new Error('ABORTED')); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function createMapTransports(opts: { cfg: ApiConfig; config: ApiConfig; deps: Dependencies; now: () => number; live: boolean }) {
  const { cfg, config, deps, now, live } = opts;

  const mapFetch = deps.mapFetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));

  // Cross-request QPS pacing (monotonic clock, independent of injectable business clock `now`).
  const explicitQps = config.mapQps ?? (process.env.AMAP_QPS ? Number(process.env.AMAP_QPS) : undefined);
  const qps = explicitQps !== undefined && Number.isFinite(explicitQps) && explicitQps > 0 ? explicitQps : (cfg.mapQps ?? 3);
  const minHttpIntervalMs = explicitQps !== undefined ? 1000 / qps : deps.mapFetch ? 0 : 1000 / qps;
  let rateChain: Promise<void> = Promise.resolve();
  let nextHttpStart = 0;
  const beforeMapHttpRequest = (signal: AbortSignal): Promise<void> => {
    if (minHttpIntervalMs <= 0) return Promise.resolve();
    const scheduled = rateChain.then(async () => {
      const current = performance.now();
      const wait = Math.max(0, nextHttpStart - current);
      if (wait > 0) await sleepMs(wait, signal);
      nextHttpStart = Math.max(nextHttpStart, performance.now()) + minHttpIntervalMs;
    });
    rateChain = scheduled.catch(() => undefined);
    return scheduled;
  };

  const amapClient = (): AmapClientConfig => ({
    key: cfg.amapWebKey ?? '', securityCode: cfg.amapSecurityCode, fetchImpl: mapFetch, now,
    maxRetries: 2, beforeRequest: beforeMapHttpRequest,
  });
  function ensureMapReady() {
    if (!live || !cfg.amapWebKey) throw new AmapError('MAP_UNAVAILABLE');
  }

  const defaultSearch = (city: string, query: string, signal: AbortSignal) => {
    ensureMapReady();
    return amapSearchText(amapClient(), { city, query, signal, extensions: 'all' });
  };
  const defaultNearby = (city: string, center: PlaceCandidate, radiusMeters: number, query: string, signal: AbortSignal) => {
    ensureMapReady();
    if (!center.coordinate) throw new AmapError('PLACE_COORDINATE_UNKNOWN');
    return amapSearchAround(amapClient(), { city, longitude: center.coordinate.longitude, latitude: center.coordinate.latitude, radiusMeters, query, signal });
  };
  const defaultWeather = (city: string, signal: AbortSignal) => {
    ensureMapReady();
    return amapGetWeather(amapClient(), city, signal);
  };
  const defaultDetail = (place: PlaceCandidate, signal: AbortSignal) => {
    ensureMapReady();
    return amapGetPlaceDetail(amapClient(), place.id, signal, place);
  };
  const defaultRoutes = async (session: Session, from: PlaceCandidate, to: PlaceCandidate, mode: RouteMode, date: string, signal: AbortSignal, time?: string) => {
    ensureMapReady();
    const client = amapClient();
    return amapEstimateRoutes(client, from, to, {
      mode, date, departureTime: time, signal, maxAlternatives: 3,
      resolveCityCode: async (place, sig) => {
        const code = await amapResolveCityCode(client, place, sig);
        const known = session.places.get(place.id);
        if (known) known.citycode = code;
        place.citycode = code;
        return code;
      },
    });
  };

  const placesTransport = deps.searchPlaces ?? defaultSearch;
  const nearbyTransport = deps.searchNearby ?? defaultNearby;
  const estimateRouteCall = (session: Session, from: PlaceCandidate, to: PlaceCandidate, mode: RouteMode, date: string, signal: AbortSignal, time?: string) =>
    deps.estimateRoutes ? deps.estimateRoutes(from, to, mode, date, signal, time) : defaultRoutes(session, from, to, mode, date, signal, time);
  const weatherTransport = deps.getWeather ?? defaultWeather;
  const detailTransport = deps.getPlaceDetails ?? defaultDetail;

  return { mapFetch, placesTransport, nearbyTransport, weatherTransport, detailTransport, estimateRouteCall };
}

export type MapTransports = ReturnType<typeof createMapTransports>;

  function mapErrorResponse(reply: any, error: unknown, fallbackCode = 'MAP_UPSTREAM') {
    const code = errorCodeOf(error);
    if (code === 'deadline') return errorReply(reply, 504, 'MAP_TIMEOUT', 'Map request timed out.');
    if (code === 'MAP_SESSION_LIMIT' || code === 'MAP_RATE_LIMIT') return errorReply(reply, 429, code, 'Map request limit reached for this session.');
    if (code === 'MAP_RATE_LIMITED') return errorReply(reply, 429, code, '高德地图请求频率受限，请稍后重试。');
    if (code === 'MAP_QUOTA_EXCEEDED') return errorReply(reply, 429, code, '高德地图配额已用尽，请检查配额。');
    if (code === 'MAP_AUTH_FAILED') return errorReply(reply, 503, code, '高德地图 Key 无效或未授权当前服务。');
    if (code === 'MAP_UNAVAILABLE') return errorReply(reply, 503, code, 'Map service is not configured for live use.');
    if (code === 'CITY_CODE_UNKNOWN') return errorReply(reply, 409, 'ROUTE_CITY_CODE_UNKNOWN', 'Transit city code is not available from the map result.');
    if (code === 'PLACE_COORDINATE_UNKNOWN') return errorReply(reply, 400, 'PLACE_DATA_INCOMPLETE', 'Place coordinates are unavailable.');
    return errorReply(reply, 503, fallbackCode, fallbackCode === 'MAP_UPSTREAM' ? 'Map search is temporarily unavailable.' : 'Route estimate is temporarily unavailable.');
  }

type MapProxyRoutesOptions = {
  cfg: ApiConfig; live: boolean; mapConfigured: boolean; secrets: Array<string | undefined>; now: () => number;
  authorize: (req: any, reply: any, requireCsrf?: boolean) => { id: string; session: Session } | null;
  loadSessionById: (id: string) => Session | undefined;
  persistSession: (session: Session) => void;
  withMapSlot: <T>(session: Session, signal: AbortSignal, action: () => Promise<T>) => Promise<T>;
  mapTransports: MapTransports;
};

export function registerMapProxyRoutes(app: ReturnType<typeof Fastify>, opts: MapProxyRoutesOptions): void {
  const { cfg, live, mapConfigured, secrets, now, authorize, loadSessionById, persistSession, withMapSlot } = opts;
  const { mapFetch, placesTransport, estimateRouteCall, weatherTransport } = opts.mapTransports;

  async function cachedMapCall<T>(session: Session, cacheKey: string, ttlMs: number, signal: AbortSignal, fn: (callSignal: AbortSignal) => Promise<T>): Promise<T> {
    const cached = session.cache.get(cacheKey);
    if (cached && cached.expires > now()) return cached.value as T;
    const value = await withTimeout(12, signal, (timeoutSignal) => withMapSlot(session, timeoutSignal, () => fn(timeoutSignal)));
    boundedSet(session.cache, cacheKey, { expires: now() + ttlMs, value }, 300);
    return value;
  }

  app.post('/api/places/search', async (req: any, reply: any) => {
    const auth = authorize(req, reply); if (!auth) return;
    const body = req.body;
    if (typeof body?.city !== 'string' || !body.city.trim() || body.city.length > 100 || typeof body.query !== 'string' || !body.query.trim() || body.query.length > 200)
      return errorReply(reply, 400, 'INVALID_SEARCH', 'Provide a city and a short search phrase.');
    if (!live || !mapConfigured) return errorReply(reply, 503, 'MAP_UNAVAILABLE', 'Map search is not configured for live use.');
    try {
      const cacheKey = `places\u0000${body.city.trim()}\u0000${body.query.trim()}`;
      const places = await cachedMapCall(auth.session, cacheKey, placeTtlMs, disconnectSignal(req, reply),
        signal => placesTransport(body.city.trim(), body.query.trim(), signal));
      for (const place of places.slice(0, 10)) boundedSet(auth.session.places, place.id, place, 500);
      persistSession(auth.session);
      return { places: places.slice(0, 10) };
    } catch (error) {
      req.log.warn({ err: logError(error, secrets) }, 'place search failed');
      return mapErrorResponse(reply, error);
    }
  });

  // Read-only GET weather lookup: session cookie auth, shared QPS pacing + withMapSlot cap, 30-minute session cache.
  app.get('/api/weather', async (req: any, reply: any) => {
    reply.header('cache-control', 'no-store');
    const auth = authorize(req, reply, false); if (!auth) return;
    const rawCity = (req.query as { city?: unknown } | undefined)?.city;
    const city = typeof rawCity === 'string' ? rawCity.trim() : '';
    if (!city || city.length > 100) return errorReply(reply, 400, 'INVALID_WEATHER_CITY', 'Provide a city name between 1 and 100 characters.');
    if (!live || !mapConfigured || !cfg.amapWebKey) {
      return {
        available: false,
        code: !live ? 'LIVE_DISABLED' : 'AMAP_KEY_MISSING',
        reason: !live ? '本机网关未启用在线地图调用（需开启 LIVE_ENABLED 并确认额度）。' : '本机网关未配置高德 Web 服务 Key（AMAP_WEB_KEY）。',
      };
    }
    try {
      const cacheKey = `weather\u0000${city}`;
      const weather = await cachedMapCall(auth.session, cacheKey, weatherTtlMs, disconnectSignal(req, reply),
        signal => weatherTransport(city, signal));
      return { available: true, weather };
    } catch (error) {
      req.log.warn({ err: logError(error, secrets) }, 'weather query failed');
      const code = errorCodeOf(error);
      const reason = code === 'MAP_SESSION_LIMIT'
        ? '本会话地图查询次数已达上限，天气未刷新。'
        : code === 'MAP_RATE_LIMIT' || code === 'MAP_RATE_LIMITED'
          ? '天气查询触发频率限制，请稍后再试或现场手动改程。'
          : code === 'INVALID_INPUT'
            ? '未能识别该城市的高德行政区代码，未获取天气。'
            : '天气服务暂不可用，未获取到实测天气。';
      return { available: false, code: typeof code === 'string' && code ? code : 'WEATHER_UNAVAILABLE', reason };
    }
  });

  app.post('/api/routes/estimate', async (req: any, reply: any) => {
    const auth = authorize(req, reply); if (!auth) return;
    const body = req.body;
    if (body?.departureTime !== undefined && !departureTimeSchema.safeParse(body.departureTime).success) return errorReply(reply, 400, 'INVALID_ROUTE_REQUEST', 'Use a local departure time in HH:MM format.');
    if (!['walk', 'transit', 'drive'].includes(body?.mode) || typeof body?.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) return errorReply(reply, 400, 'INVALID_ROUTE_REQUEST', 'Provide a route mode and travel date.');
    if (body?.document !== undefined) {
      const parsedDoc = TripDocumentSchema.safeParse(body.document);
      if (!parsedDoc.success) return errorReply(reply, 400, 'INVALID_DOCUMENT', 'The itinerary document is invalid.');
      prewarmDocumentFacts(publicTripDocument(parsedDoc.data as TripDocument), auth.session.places, auth.session.routes, factKey);
    }
    const from = auth.session.places.get(body?.from?.id); const to = auth.session.places.get(body?.to?.id);
    if (!from || !to) return errorReply(reply, 400, 'UNKNOWN_PLACE', 'Select places from the current search results or pass the itinerary document for cold-start prewarm.');
    if (!from.coordinate || !to.coordinate) return errorReply(reply, 400, 'PLACE_DATA_INCOMPLETE', 'Places need coordinates before estimating routes.');
    if (!live || !mapConfigured) return errorReply(reply, 503, 'MAP_UNAVAILABLE', 'Route estimates are not configured for live use.');
    const time = transitDeparture(body.mode, body.departureTime);
    const cacheKey = queryKey(from.id, to.id, body.mode, body.date, time);
    try {
      const routes = await cachedMapCall(auth.session, cacheKey, routeTtlMs, disconnectSignal(req, reply),
        signal => estimateRouteCall(auth.session, from, to, body.mode, body.date, signal, time));
      const sanitized = routes.slice(0, 3);
      for (const route of sanitized) boundedSet(auth.session.routes, factKey(route), route, 500);
      persistSession(auth.session);
      return { routes: sanitized };
    } catch (error) {
      req.log.warn({ err: logError(error, secrets) }, 'route estimate failed');
      return mapErrorResponse(reply, error, 'ROUTE_UNAVAILABLE');
    }
  });

  // Same-origin proxy for only the AMap endpoints used by the browser. Incoming key/code overrides are ignored.
  app.route({ method: 'GET', url: '/_AMapService/*', handler: async (req: any, reply: any) => {
    if (!live || !cfg.amapWebKey) return errorReply(reply, 503, 'MAP_UNAVAILABLE', 'Map service is not enabled.');
    const sid = parseCookies(String(req.headers.cookie ?? ''))[SESSION_COOKIE]; const session = sid ? loadSessionById(digest(sid)) : undefined;
    if (!session || session.expiresAt < now()) return errorReply(reply, 401, 'SESSION_REQUIRED', 'Open a local session first.');
    const path = String(req.params['*'] ?? '').replace(/^\/+/, '');
    const allowed = new Set(['v3/place/text', 'v3/place/around', 'v3/place/detail', 'v3/geocode/geo', 'v3/geocode/regeo',
      'v3/config/district', 'v3/weather/weatherInfo', 'v5/direction/walking', 'v5/direction/transit/integrated', 'v5/direction/driving']);
    if (!allowed.has(path)) return errorReply(reply, 404, 'MAP_PATH_NOT_ALLOWED', 'This map path is not available.');
    try {
      const url = new URL(`https://restapi.amap.com/${path}`);
      const incoming = new URLSearchParams(req.raw.url?.split('?')[1] ?? '');
      for (const [key, value] of incoming) if (key !== 'key' && key !== 'jscode' && key !== 'callback') url.searchParams.append(key, value);
      url.searchParams.set('key', cfg.amapWebKey);
      if (cfg.amapSecurityCode) url.searchParams.set('jscode', cfg.amapSecurityCode);
      const response = await withMapSlot(session, AbortSignal.timeout(10000), async () => {
        if (now() - session.proxyWindowAt >= 60_000) { session.proxyWindowAt = now(); session.proxyRequests = 0; }
        if (++session.proxyRequests > 60) throw new Error('MAP_RATE_LIMIT');
        return await mapFetch(url, { signal: AbortSignal.timeout(10000), headers: { accept: 'application/json' } });
      });
      const body = redactSecrets(await response.text(), secrets);
      reply.code(response.status).type(response.headers.get('content-type') ?? 'application/json');
      return reply.send(body);
    } catch (error) {
      return mapErrorResponse(reply, error);
    }
  } });
}
