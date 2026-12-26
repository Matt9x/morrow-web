import Fastify from 'fastify';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { isIP } from 'node:net';
import { TripDocumentSchema, type PlaceCandidate, type RouteFact, type TripDocument } from '@morrow/web-core';
import { z } from 'zod';
import { departureTimeSchema, factKey, queryKey, transitDeparture } from './route-query.ts';
import { runAgnesPlanner, type PlannerInput } from './planner.ts';

const MODEL_ID = 'agnes-3.0-flash';
const SESSION_COOKIE = 'morrow_session';
const sessionTtlMs = 12 * 60 * 60 * 1000;
const placeTtlMs = 24 * 60 * 60 * 1000;
const routeTtlMs = 30 * 60 * 1000;
const maxBodyBytes = 256 * 1024;
const amapCityCodeByCandidate = new WeakMap<object, string>();
const factSchema = z.object({ provenance: z.enum(['AMAP', 'USER', 'SYNTHETIC']), retrievedAt: z.string().nullable(), expiresAt: z.string().nullable(), applicableDate: z.string().nullable(), estimated: z.boolean() });
const PlaceCandidateSchema = z.object({ id: z.string().min(1), name: z.string().min(1), coordinate: z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), crs: z.literal('GCJ-02') }).nullable(), address: z.string().nullable(), adcode: z.string().nullable(), ...factSchema.shape }).strict();
const RouteSegmentSchema = z.object({ mode: z.enum(['walk', 'bus', 'subway', 'unknown']), name: z.string(), distanceMeters: z.number().int().nonnegative().nullable(), durationMinutes: z.number().int().nonnegative().nullable() }).strict();
const RouteFactSchema = z.object({ departureTime: departureTimeSchema.optional(), fromPlaceId: z.string().min(1), toPlaceId: z.string().min(1), mode: z.enum(['walk', 'transit', 'drive', 'unknown']), distanceMeters: z.number().int().nonnegative().nullable(), durationMinutes: z.number().int().nonnegative().nullable(), walkingMeters: z.number().int().nonnegative().nullable(), transfers: z.number().int().nonnegative().nullable(), fareMinor: z.number().int().safe().nonnegative().nullable(), segments: z.array(RouteSegmentSchema).optional(), ...factSchema.shape }).strict();

type Session = { csrf: string; createdAt: number; places: Map<string, PlaceCandidate>; routes: Map<string, RouteFact>; cache: Map<string, { expires: number; value: unknown }>; proxyWindowAt: number; proxyRequests: number; mapCalls: number };
type ApiConfig = {
  liveEnabled?: boolean; quotaConfirmed?: boolean; modelApiKey?: string; modelId?: string; amapWebKey?: string;
  amapJsKey?: string; amapSecurityCode?: string; instanceCode?: string; allowedHosts?: string[];
  allowLan?: boolean; production?: boolean; staticRoot?: string; modelBaseUrl?: string; port?: number; host?: string; mapSessionLimit?: number;
};
export type RunEvent = { type: 'started' | 'status' | 'proposal' | 'validation' | 'usage' | 'error' | 'done'; runId: string; message?: string; proposal?: unknown; validation?: unknown; usage?: unknown; status?: string };
type Dependencies = {
  searchPlaces?: (city: string, query: string, signal: AbortSignal) => Promise<PlaceCandidate[]>;
  estimateRoutes?: PlannerInput['estimateRoutes'];
  runPlanner?: (input: PlannerInput) => Promise<{ proposal: unknown; validation: unknown; usage?: unknown }>;
  mapFetch?: typeof fetch;
  now?: () => number;
};

export function loadConfig(overrides: ApiConfig = {}, env: NodeJS.ProcessEnv = process.env): ApiConfig {
  // Keep endpoint and key together: switching providers must never forward the previous provider's credential.
  const genericModel = Boolean(env.MORROW_MODEL_BASE_URL || env.MORROW_MODEL_API_KEY);
  return {
    liveEnabled: env.LIVE_ENABLED === 'true',
    quotaConfirmed: env.EXISTING_QUOTA_CONFIRMED === 'true',
    modelApiKey: genericModel ? env.MORROW_MODEL_API_KEY : env.AGNES_API_KEY,
    modelId: env.MORROW_MODEL_ID || MODEL_ID,
    modelBaseUrl: genericModel ? env.MORROW_MODEL_BASE_URL : env.AGNES_BASE_URL || 'https://apihub.agnes-ai.com/v1',
    amapWebKey: env.AMAP_WEB_KEY,
    amapJsKey: env.AMAP_JS_KEY,
    amapSecurityCode: env.AMAP_SECURITY_CODE,
    instanceCode: env.INSTANCE_CODE,
    allowedHosts: env.ALLOWED_HOSTS?.split(',').map((s) => s.trim()).filter(Boolean),
    allowLan: env.ALLOW_LAN === 'true',
    production: env.NODE_ENV === 'production',
    port: Number(env.PORT ?? 4174),
    host: env.HOST ?? (env.ALLOW_LAN === 'true' ? '0.0.0.0' : '127.0.0.1'),
    mapSessionLimit: parseMapSessionLimit(env.MAP_SESSION_LIMIT),
    ...overrides,
  };
}
function parseMapSessionLimit(value?: string) {
  if (value === undefined || value === '') return 200;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 10_000 ? parsed : 200;
}

function digest(value: string): string { return createHash('sha256').update(value).digest('hex'); }
function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(digest(a), 'hex'); const right = Buffer.from(digest(b), 'hex');
  return timingSafeEqual(left, right);
}
function errorReply(reply: any, status: number, code: string, message: string) {
  return reply.code(status).type('application/json').send({ error: { code, message } });
}
function boundedSet<T>(map: Map<string, T>, key: string, value: T, max: number) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value!);
}
function sessionCookie(value: string, production: boolean) {
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.floor(sessionTtlMs / 1000)}${production ? '; Secure' : ''}`;
}
function parseCookies(header = ''): Record<string, string> {
  const result: Record<string, string> = {};
  for (const part of header.split(';')) { const i = part.indexOf('='); if (i > 0) { const value = part.slice(i + 1).trim(); try { result[part.slice(0, i).trim()] = decodeURIComponent(value); } catch { result[part.slice(0, i).trim()] = ''; } } }
  return result;
}
function isLocalHost(host: string) {
  const value = host.toLowerCase().replace(/:\d+$/, '');
  return value === 'localhost' || value === '127.0.0.1' || value === '[::1]';
}
function isPrivateLanHost(host: string) {
  const hostname = host.toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (isLocalHost(hostname)) return true;
  if (isIP(hostname) === 4) {
    const octets = hostname.split('.').map(Number);
    return octets[0] === 10 || octets[0] === 127 || (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) || (octets[0] === 192 && octets[1] === 168) || (octets[0] === 169 && octets[1] === 254);
  }
  return hostname === '::1' || hostname.startsWith('fe80:') || hostname.startsWith('fc') || hostname.startsWith('fd');
}
function defaultHostAllowed(host: string, cfg: ApiConfig) {
  if (cfg.allowedHosts?.length) return cfg.allowedHosts.some((item) => item.toLowerCase() === host.toLowerCase());
  return isLocalHost(host) || (cfg.allowLan === true && isPrivateLanHost(host));
}
function requestOriginAllowed(req: any) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (!['http:', 'https:'].includes(parsed.protocol)) return false;
    return parsed.host.toLowerCase() === String(req.headers.host ?? '').toLowerCase();
  } catch { return false; }
}
function allLiveConfigured(cfg: ApiConfig) { return cfg.liveEnabled === true && cfg.quotaConfirmed === true; }

async function amapFetch(url: URL, cfg: ApiConfig, signal: AbortSignal, fetchImpl: typeof fetch = fetch) {
  if (!cfg.amapWebKey || !allLiveConfigured(cfg)) throw new Error('MAP_UNAVAILABLE');
  url.searchParams.set('key', cfg.amapWebKey);
  if (cfg.amapSecurityCode) url.searchParams.set('jscode', cfg.amapSecurityCode);
  const response = await fetchImpl(url, { signal, headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error('MAP_UPSTREAM');
  return await response.json() as Record<string, any>;
}
async function defaultSearchPlaces(city: string, query: string, signal: AbortSignal, cfg: ApiConfig, now: number, fetchImpl: typeof fetch): Promise<PlaceCandidate[]> {
  const url = new URL('https://restapi.amap.com/v3/place/text');
  url.searchParams.set('city', city); url.searchParams.set('keywords', query); url.searchParams.set('offset', '10'); url.searchParams.set('page', '1'); url.searchParams.set('extensions', 'base');
  const data = await amapFetch(url, cfg, signal, fetchImpl);
  if (data.status !== '1' || !Array.isArray(data.pois)) throw new Error('MAP_UPSTREAM');
  const retrievedAt = new Date(now).toISOString(); const expiresAt = new Date(now + placeTtlMs).toISOString();
  return data.pois.slice(0, 10).flatMap((poi: any) => {
    if (typeof poi.id !== 'string' || typeof poi.name !== 'string') return [];
    const [longitude, latitude] = typeof poi.location === 'string' ? poi.location.split(',').map(Number) : [];
    const candidate = { id: poi.id, name: poi.name, coordinate: Number.isFinite(latitude) && Number.isFinite(longitude) ? { latitude, longitude, crs: 'GCJ-02' as const } : null,
      address: typeof poi.address === 'string' ? poi.address : null, adcode: typeof poi.adcode === 'string' ? poi.adcode : null,
      provenance: 'AMAP' as const, retrievedAt, expiresAt, applicableDate: null, estimated: false };
    const parsed = PlaceCandidateSchema.safeParse(candidate);
    if (!parsed.success) return [];
    if (typeof poi.citycode === 'string' && poi.citycode) amapCityCodeByCandidate.set(parsed.data, poi.citycode);
    return [parsed.data];
  });
}
function coord(place: PlaceCandidate) {
  if (!place.coordinate) throw new Error('PLACE_COORDINATE_UNKNOWN');
  return `${place.coordinate.longitude},${place.coordinate.latitude}`;
}
async function defaultEstimateRoutes(from: PlaceCandidate, to: PlaceCandidate, mode: 'walk' | 'transit', date: string, signal: AbortSignal, cfg: ApiConfig, now: number, fetchImpl: typeof fetch, departureTime?: string): Promise<RouteFact[]> {
  const endpoint = mode === 'walk' ? 'https://restapi.amap.com/v5/direction/walking' : 'https://restapi.amap.com/v5/direction/transit/integrated';
  const url = new URL(endpoint); url.searchParams.set('origin', coord(from)); url.searchParams.set('destination', coord(to));
  if (mode === 'transit') {
    const city1 = amapCityCodeByCandidate.get(from); const city2 = amapCityCodeByCandidate.get(to);
    if (!city1 || !city2) throw new Error('CITY_CODE_UNKNOWN');
    url.searchParams.set('city1', city1); url.searchParams.set('city2', city2); url.searchParams.set('date', date); url.searchParams.set('time', transitDeparture(mode, departureTime)!); url.searchParams.set('show_fields', 'cost,polyline');
  }
  const data = await amapFetch(url, cfg, signal, fetchImpl);
  if (data.status !== '1') throw new Error('MAP_UPSTREAM');
  const paths: any[] = mode === 'walk' ? (data.route?.paths ?? []) : (data.route?.transits ?? []);
  const retrievedAt = new Date(now).toISOString(); const expiresAt = new Date(now + routeTtlMs).toISOString();
  return paths.slice(0, 3).flatMap((path: any) => {
    const rawSegments = Array.isArray(path.segments) ? path.segments : [];
    const normalizedSegments: NonNullable<RouteFact['segments']> = mode === 'walk'
      ? (Array.isArray(path.steps) ? path.steps.map((step: any) => ({ mode: 'walk' as const, name: String(step.instruction ?? step.road ?? '步行'), distanceMeters: toInteger(step.distance), durationMinutes: secondsToMinutes(step.duration) })) : [])
      : rawSegments.flatMap((segment: any) => {
        const output: NonNullable<RouteFact['segments']> = [];
        const walking = segment.walking ?? segment.walk;
        const walkingSteps = Array.isArray(walking?.steps) ? walking.steps : [];
        if (walking) output.push({ mode: 'walk', name: '步行接驳',
          distanceMeters: walkingSteps.length ? sumInteger(walkingSteps.map((step: any) => step.distance)) : toInteger(walking.distance),
          durationMinutes: walkingSteps.length ? sumMinutes(walkingSteps.map((step: any) => step.duration)) : secondsToMinutes(walking.duration) });
        const bus = segment.bus;
        const busEntries: any[] = Array.isArray(bus?.buslines) ? bus.buslines : Array.isArray(bus?.steps) ? bus.steps.flatMap((step: any) => Array.isArray(step.buslines) ? step.buslines : [step]) : [];
        if (bus) output.push({ mode: 'bus', name: busEntries.map((line) => line.name).filter((name) => typeof name === 'string' && name).join(' / ') || String(busEntries[0]?.instruction ?? bus.name ?? '公交线路'),
          distanceMeters: busEntries.length ? sumInteger(busEntries.map((line) => line.distance)) : toInteger(bus.distance),
          durationMinutes: busEntries.length ? sumMinutes(busEntries.map((line) => line.duration)) : secondsToMinutes(bus.duration) });
        const railway = segment.railway;
        if (railway) {
          const railwayType = String(railway.type ?? '');
          const railwayMode = /^20(1[0-8])$/.test(railwayType) ? 'unknown' : 'subway';
          const railEntries = Array.isArray(railway.steps) ? railway.steps : [railway];
          output.push({ mode: railwayMode, name: railEntries.map((line: any) => line.name).filter((name: unknown) => typeof name === 'string' && name).join(' / ') || String(railEntries[0]?.instruction ?? railway.name ?? '轨道交通'),
            distanceMeters: railEntries.length ? sumInteger(railEntries.map((line: any) => line.distance)) : toInteger(railway.distance),
            durationMinutes: railEntries.length ? sumMinutes(railEntries.map((line: any) => line.duration ?? line.time)) : secondsToMinutes(railway.duration ?? railway.time) });
        }
        if (!output.length) output.push({ mode: 'unknown', name: '未识别交通分段', distanceMeters: null, durationMinutes: null });
        return output;
      });
    const transitCount = rawSegments.reduce((count: number, segment: any) => count + Number(Boolean(segment.bus)) + Number(Boolean(segment.railway)), 0);
    const walkingMeters = normalizedSegments.reduce((sum, segment) => sum + (segment.mode === 'walk' ? segment.distanceMeters ?? 0 : 0), 0);
    const transfers = mode === 'transit' ? Math.max(0, transitCount - 1) : 0;
    const segmentFare = rawSegments.reduce((sum: number, segment: any) => sum + Number(segment.cost?.transit_fee ?? 0), 0);
    const fare = Number.isFinite(segmentFare) && segmentFare > 0 ? segmentFare : Number(path.cost?.transit_fee ?? path.cost?.cost ?? NaN);
    const route = { fromPlaceId: from.id, toPlaceId: to.id, mode, departureTime: transitDeparture(mode, departureTime), distanceMeters: toInteger(path.distance),
      durationMinutes: secondsToMinutes(path.duration),
      walkingMeters: mode === 'walk' ? toInteger(path.distance) ?? 0 : walkingMeters,
      transfers, fareMinor: Number.isFinite(fare) && fare >= 0 ? Math.round(fare * 100) : null,
      segments: normalizedSegments,
      provenance: 'AMAP' as const, retrievedAt, expiresAt, applicableDate: date, estimated: false };
    const parsed = RouteFactSchema.safeParse(route); return parsed.success ? [parsed.data] : [];
  });
}
function toInteger(value: unknown): number | null { const number = Number(value); return Number.isFinite(number) && number >= 0 ? Math.round(number) : null; }
function secondsToMinutes(value: unknown): number | null { const seconds = toInteger(value); return seconds === null ? null : Math.ceil(seconds / 60); }
function sumInteger(values: unknown[]): number | null { const parsed = values.map(toInteger).filter((value): value is number => value !== null); return parsed.length ? parsed.reduce((sum, value) => sum + value, 0) : null; }
function sumMinutes(values: unknown[]): number | null { const seconds = sumInteger(values); return seconds === null ? null : Math.ceil(seconds / 60); }

export async function createApp(config: ApiConfig = {}, deps: Dependencies = {}) {
  const cfg = loadConfig(config);
  const now = deps.now ?? Date.now;
  const app = Fastify({ logger: false, bodyLimit: maxBodyBytes, trustProxy: false });
  const sessions = new Map<string, Session>();
  const runs = new Map<string, { owner: string; controller: AbortController }>();
  const mapPool: { inFlight: number; waiters: Array<() => void> } = { inFlight: 0, waiters: [] };
  const mapFetch = deps.mapFetch ?? fetch;
  const placesTransport = deps.searchPlaces ?? ((city: string, query: string, signal: AbortSignal) => defaultSearchPlaces(city, query, signal, cfg, now(), mapFetch));
  const routesTransport = deps.estimateRoutes ?? ((from: PlaceCandidate, to: PlaceCandidate, mode: 'walk' | 'transit', date: string, signal: AbortSignal, departureTime?: string) => defaultEstimateRoutes(from, to, mode, date, signal, cfg, now(), mapFetch, departureTime));
  const modelConfigured = Boolean(cfg.modelApiKey && cfg.modelBaseUrl);
  const mapConfigured = Boolean(cfg.amapWebKey);
  const live = allLiveConfigured(cfg);
  const mapLimit = Number.isSafeInteger(cfg.mapSessionLimit) && cfg.mapSessionLimit! > 0 ? cfg.mapSessionLimit! : 200;

  async function withMapSlot<T>(session: Session, signal: AbortSignal, action: () => Promise<T>): Promise<T> {
    while (mapPool.inFlight >= 3) {
      if (signal.aborted) throw signal.reason ?? new Error('ABORTED');
      await new Promise<void>((resolve, reject) => {
        const wake = () => { signal.removeEventListener('abort', abort); resolve(); };
        const abort = () => { const index = mapPool.waiters.indexOf(wake); if (index >= 0) mapPool.waiters.splice(index, 1); reject(signal.reason ?? new Error('ABORTED')); };
        mapPool.waiters.push(wake);
        signal.addEventListener('abort', abort, { once: true });
      });
    }
    if (signal.aborted) throw signal.reason ?? new Error('ABORTED');
    mapPool.inFlight++;
    try {
      if (session.mapCalls >= mapLimit) throw new Error('MAP_SESSION_LIMIT');
      session.mapCalls++;
      return await action();
    } finally { mapPool.inFlight--; mapPool.waiters.shift()?.(); }
  }

  app.addHook('onRequest', async (req, reply) => {
    const host = String(req.headers.host ?? '');
    if (!defaultHostAllowed(host, cfg)) return errorReply(reply, 403, 'HOST_NOT_ALLOWED', 'This host is not allowed.');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!requestOriginAllowed(req)) return errorReply(reply, 403, 'ORIGIN_NOT_ALLOWED', 'Request origin is not allowed.');
      if (req.url.startsWith('/api/') && req.headers['content-type']?.split(';')[0].trim() !== 'application/json' && !req.url.startsWith('/api/plan-runs/'))
        return errorReply(reply, 415, 'JSON_REQUIRED', 'Send a JSON request.');
    }
  });

  app.get('/api/health', async () => {
    const reasons = [];
    if (!cfg.liveEnabled) reasons.push('LIVE_DISABLED');
    if (!cfg.quotaConfirmed) reasons.push('QUOTA_UNCONFIRMED');
    if (!modelConfigured) reasons.push('MODEL_KEY_MISSING');
    if (cfg.modelApiKey && !cfg.modelBaseUrl) reasons.push('MODEL_ENDPOINT_MISSING');
    if (!mapConfigured) reasons.push('AMAP_KEY_MISSING');
    return { ready: reasons.length === 0, serverAvailable: true, modelConfigured, mapConfigured, liveEnabled: cfg.liveEnabled === true, quotaConfirmed: cfg.quotaConfirmed === true, model: cfg.modelId, reasons };
  });
  app.get('/api/client-config', async () => ({ amapJsKey: live ? cfg.amapJsKey ?? null : null, amapServiceHost: '/_AMapService' }));
  app.post('/api/session', async (req: any, reply) => {
    const host = String(req.headers.host ?? '');
    if (!isLocalHost(host) && (!cfg.allowLan || !cfg.instanceCode || typeof req.body?.code !== 'string' || !safeEqual(req.body.code, cfg.instanceCode)))
      return errorReply(reply, 401, 'SESSION_CODE_INVALID', 'The session code is invalid.');
    if (sessions.size > 500) {
      const cutoff = now() - sessionTtlMs;
      for (const [id, session] of sessions) if (session.createdAt < cutoff) sessions.delete(id);
      if (sessions.size > 500) return errorReply(reply, 503, 'SESSION_CAPACITY', 'Session capacity is temporarily full.');
    }
    const sid = randomBytes(32).toString('base64url'); const csrf = randomBytes(32).toString('base64url');
    sessions.set(digest(sid), { csrf, createdAt: now(), places: new Map(), routes: new Map(), cache: new Map(), proxyWindowAt: now(), proxyRequests: 0, mapCalls: 0 });
    reply.header('set-cookie', sessionCookie(sid, cfg.production === true));
    reply.header('cache-control', 'no-store');
    return { csrfToken: csrf };
  });

  function authorize(req: any, reply: any): { id: string; session: Session } | null {
    const raw = parseCookies(String(req.headers.cookie ?? ''))[SESSION_COOKIE];
    if (!raw) { errorReply(reply, 401, 'SESSION_REQUIRED', 'Open a local session first.'); return null; }
    const id = digest(raw); const session = sessions.get(id);
    if (!session || session.createdAt + sessionTtlMs < now()) { sessions.delete(id); errorReply(reply, 401, 'SESSION_EXPIRED', 'The session expired.'); return null; }
    const token = String(req.headers['x-csrf-token'] ?? '');
    if (!token || !safeEqual(token, session.csrf)) { errorReply(reply, 403, 'CSRF_INVALID', 'Refresh the session token and retry.'); return null; }
    return { id, session };
  }
  async function withTimeout<T>(seconds: number, requestSignal: AbortSignal, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const abort = () => controller.abort(requestSignal.reason);
    if (requestSignal.aborted) controller.abort(requestSignal.reason);
    requestSignal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error('deadline')), seconds * 1000);
    try {
      controller.signal.throwIfAborted();
      return await new Promise<T>((resolve, reject) => {
        const cancelled = () => reject(controller.signal.reason);
        controller.signal.addEventListener('abort', cancelled, { once: true });
        Promise.resolve().then(() => action(controller.signal)).then(resolve, reject)
          .finally(() => controller.signal.removeEventListener('abort', cancelled));
      });
    } finally { clearTimeout(timer); requestSignal.removeEventListener('abort', abort); }
  }
  function disconnectSignal(req: any, reply: any) {
    const controller = new AbortController();
    req.raw.once('aborted', () => controller.abort(new Error('client-disconnected')));
    reply.raw.once('close', () => { if (!reply.raw.writableEnded) controller.abort(new Error('client-disconnected')); });
    return controller.signal;
  }
  app.post('/api/places/search', async (req: any, reply) => {
    const auth = authorize(req, reply); if (!auth) return;
    const body = req.body;
    if (typeof body?.city !== 'string' || !body.city.trim() || body.city.length > 100 || typeof body.query !== 'string' || !body.query.trim() || body.query.length > 200)
      return errorReply(reply, 400, 'INVALID_SEARCH', 'Provide a city and a short search phrase.');
    if (!live || !mapConfigured) return errorReply(reply, 503, 'MAP_UNAVAILABLE', 'Map search is not configured for live use.');
    try {
      const cacheKey = `places\u0000${body.city.trim()}\u0000${body.query.trim()}`;
      const cached = auth.session.cache.get(cacheKey);
      const places = cached && cached.expires > now() ? cached.value as PlaceCandidate[] : await withTimeout(12, disconnectSignal(req, reply), (signal) => withMapSlot(auth.session, signal, () => placesTransport(body.city.trim(), body.query.trim(), signal)));
      for (const place of places.slice(0, 10)) boundedSet(auth.session.places, place.id, place, 500);
      boundedSet(auth.session.cache, cacheKey, { expires: now() + placeTtlMs, value: places.slice(0, 10) }, 200);
      return { places: places.slice(0, 10) };
    } catch (error) {
      if (error instanceof Error && error.message === 'MAP_SESSION_LIMIT') return errorReply(reply, 429, 'MAP_SESSION_LIMIT', 'Map request limit reached for this session.');
      return errorReply(reply, 503, error instanceof Error && error.message === 'PLACE_COORDINATE_UNKNOWN' ? 'PLACE_DATA_INCOMPLETE' : 'MAP_UPSTREAM', 'Map search is temporarily unavailable.');
    }
  });
  app.post('/api/routes/estimate', async (req: any, reply) => {
    const auth = authorize(req, reply); if (!auth) return;
    const body = req.body;
    if (body?.departureTime !== undefined && !departureTimeSchema.safeParse(body.departureTime).success) return errorReply(reply, 400, 'INVALID_ROUTE_REQUEST', 'Use a local departure time in HH:MM format.');
    if (!['walk', 'transit'].includes(body?.mode) || typeof body?.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)) return errorReply(reply, 400, 'INVALID_ROUTE_REQUEST', 'Provide a route mode and travel date.');
    const from = auth.session.places.get(body?.from?.id); const to = auth.session.places.get(body?.to?.id);
    if (!from || !to) return errorReply(reply, 400, 'UNKNOWN_PLACE', 'Select places from the current search results.');
    if ((from.expiresAt && Date.parse(from.expiresAt) <= now()) || (to.expiresAt && Date.parse(to.expiresAt) <= now())) return errorReply(reply, 409, 'PLACE_FACT_EXPIRED', 'Search for these places again before estimating a route.');
    if (!live || !mapConfigured) return errorReply(reply, 503, 'MAP_UNAVAILABLE', 'Route estimates are not configured for live use.');
    const time = transitDeparture(body.mode, body.departureTime);
    const cacheKey = queryKey(from.id, to.id, body.mode, body.date, time); const cached = auth.session.cache.get(cacheKey);
    if (cached && cached.expires > now()) return { routes: cached.value };
    try {
      const routes = await withTimeout(12, disconnectSignal(req, reply), (signal) => withMapSlot(auth.session, signal, () => routesTransport(from, to, body.mode, body.date, signal, time)));
      const sanitized = routes.slice(0, 3);
      for (const route of sanitized) boundedSet(auth.session.routes, factKey(route), route, 500);
      boundedSet(auth.session.cache, cacheKey, { expires: now() + routeTtlMs, value: sanitized }, 200);
      return { routes: sanitized };
    } catch (error) {
      if (error instanceof Error && error.message === 'MAP_SESSION_LIMIT') return errorReply(reply, 429, 'MAP_SESSION_LIMIT', 'Map request limit reached for this session.');
      return errorReply(reply, 503, error instanceof Error && error.message === 'CITY_CODE_UNKNOWN' ? 'ROUTE_CITY_CODE_UNKNOWN' : 'ROUTE_UNAVAILABLE', error instanceof Error && error.message === 'CITY_CODE_UNKNOWN' ? 'Transit city code is not available from the map result.' : 'Route estimate is temporarily unavailable.');
    }
  });

  app.post('/api/plan-runs', async (req: any, reply) => {
    const auth = authorize(req, reply); if (!auth) return;
    const body = req.body;
    const parsedDoc = TripDocumentSchema.safeParse(body?.document);
    if (!parsedDoc.success || typeof body?.prompt !== 'string' || body.prompt.length > 8000 || !['generate', 'adjust'].includes(body?.mode)) return errorReply(reply, 400, 'INVALID_PLAN_REQUEST', 'The planning request is invalid.');
    if (!live || !cfg.modelApiKey || !cfg.modelBaseUrl || !modelConfigured || !cfg.amapWebKey || !mapConfigured) return errorReply(reply, 503, 'MODEL_UNAVAILABLE', 'Live planning is not enabled.');

    if ([...runs.values()].filter((run) => run.owner === auth.id).length >= 1) return errorReply(reply, 429, 'RUN_LIMIT', 'This session already has an active planning run.');
    const runId = randomBytes(16).toString('hex'); const controller = new AbortController();
    runs.set(runId, { owner: auth.id, controller });
    req.raw.once('aborted', () => controller.abort(new Error('client-disconnected')));
    reply.hijack();
    reply.raw.once('close', () => { if (!reply.raw.writableEnded) controller.abort(new Error('client-disconnected')); });
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    const send = (event: RunEvent) => reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
    send({ type: 'started', runId });
    try {
      send({ type: 'status', runId, status: 'gathering_facts' });
      const timeout = body.mode === 'adjust' ? 90 : 180;
      const runPlanner = deps.runPlanner ?? ((input: PlannerInput) => runAgnesPlanner(input, { apiKey: cfg.modelApiKey!, baseURL: cfg.modelBaseUrl!, modelId: cfg.modelId }));
      let mapRequests = 0; let inFlight = 0; const waiters: (() => void)[] = [];
      const limited = async <T>(operation: () => Promise<T>): Promise<T> => {
        if (inFlight >= 3) await new Promise<void>((resolve) => waiters.push(resolve));
        inFlight++;
        try { return await operation(); } finally { inFlight--; waiters.shift()?.(); }
      };
      const cap = body.mode === 'adjust' ? 20 : 60;
      const count = () => { mapRequests++; if (mapRequests > cap) throw new Error('REQUEST_CAP'); };
      const result = await withTimeout(timeout, controller.signal, (signal) => runPlanner({ document: parsedDoc.data as TripDocument, prompt: body.prompt, mode: body.mode, places: auth.session.places, routes: auth.session.routes, signal,
        onStatus: (status, message) => { if (!signal.aborted) send({ type: 'status', runId, status, message }); },
        searchPlaces: async (city, query, nestedSignal) => {
          const cacheKey = `places\u0000${city}\u0000${query}`; const cached = auth.session.cache.get(cacheKey);
          if (cached && cached.expires > now()) return cached.value as PlaceCandidate[];
          count(); const places = await limited(() => withMapSlot(auth.session, nestedSignal, () => placesTransport(city, query, nestedSignal)));
          for (const place of places.slice(0, 10)) boundedSet(auth.session.places, place.id, place, 500);
          const bounded = places.slice(0, 10); boundedSet(auth.session.cache, cacheKey, { expires: now() + placeTtlMs, value: bounded }, 200); return bounded;
        },
        estimateRoutes: async (from, to, mode, date, nestedSignal, departureTime) => {
          const time = transitDeparture(mode, departureTime);
          const cacheKey = queryKey(from.id, to.id, mode, date, time); const cached = auth.session.cache.get(cacheKey);
          if (cached && cached.expires > now()) return cached.value as RouteFact[];
          count(); const routes = await limited(() => withMapSlot(auth.session, nestedSignal, () => routesTransport(from, to, mode, date, nestedSignal, time)));
          const bounded = routes.slice(0, 3);
          for (const route of bounded) boundedSet(auth.session.routes, factKey(route), route, 500);
          boundedSet(auth.session.cache, cacheKey, { expires: now() + routeTtlMs, value: bounded }, 200); return bounded;
        } }));
      if (!controller.signal.aborted) {
        const proposal = result.proposal as { changes?: unknown[] } | null | undefined;
        const changes = Array.isArray(proposal?.changes) ? proposal.changes : [];
        const validation = result.validation as { status?: string; findings?: Array<{ code?: string; message?: string }> } | null | undefined;
        if (changes.length && validation?.status !== 'CONFLICT') {
          send({ type: 'proposal', runId, proposal: result.proposal });
          send({ type: 'validation', runId, validation: result.validation });
        } else {
          const findings = Array.isArray(validation?.findings) ? validation.findings : [];
          const needsInput = findings.some((finding) => finding.code === 'USER_CHOICE_REQUIRED');
          const status = validation?.status === 'CONFLICT' ? 'conflict' : needsInput ? 'needs_input' : 'incomplete';
          const relevant = findings.map((finding) => finding.message).filter((message): message is string => Boolean(message));
          const message = relevant.join('；') || (needsInput ? '需要你先确认后再继续。' : '暂时没有可预览的有效变更，请补充信息后重试。');
          send({ type: 'validation', runId, validation: result.validation });
          send({ type: 'status', runId, status, message: status === 'conflict' ? message + '。可以保留原行程，或选择另一个活动再比较。' : message });
          if (result.usage) send({ type: 'usage', runId, usage: result.usage });
          send({ type: 'done', runId, status });
          return;
        }
        if (result.usage) send({ type: 'usage', runId, usage: result.usage });
        send({ type: 'done', runId, status: 'proposal_ready' });
      }
    } catch (error) {
      if (!controller.signal.aborted) send({ type: 'error', runId, message: 'Planning failed safely.', status: error instanceof Error && error.message === 'deadline' ? 'TIMEOUT' : 'PLANNER_ERROR' });
    } finally {
      if (!reply.raw.destroyed) reply.raw.end();
      runs.delete(runId);
    }
  });
  app.delete('/api/plan-runs/:id', async (req: any, reply) => {
    const auth = authorize(req, reply); if (!auth) return;
    const run = runs.get(req.params.id);
    if (!run || run.owner !== auth.id) return errorReply(reply, 404, 'RUN_NOT_FOUND', 'This run is not available.');
    run.controller.abort(new Error('user-cancelled'));
    return reply.code(204).send();
  });

  // Same-origin proxy for only the AMap JS SDK endpoints used by the browser. Incoming key/code overrides are ignored.
  app.route({ method: 'GET', url: '/_AMapService/*', handler: async (req: any, reply) => {
    if (!live || !cfg.amapWebKey) return errorReply(reply, 503, 'MAP_UNAVAILABLE', 'Map service is not enabled.');
    const sid = parseCookies(String(req.headers.cookie ?? ''))[SESSION_COOKIE]; const session = sid ? sessions.get(digest(sid)) : undefined;
    if (!session || session.createdAt + sessionTtlMs < now()) return errorReply(reply, 401, 'SESSION_REQUIRED', 'Open a local session first.');
    const path = String(req.params['*'] ?? '').replace(/^\/+/, '');
    const allowed = new Set(['v3/place/text', 'v3/geocode/geo', 'v5/direction/walking', 'v5/direction/transit/integrated']);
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
      reply.code(response.status).type(response.headers.get('content-type') ?? 'application/json');
      return reply.send(await response.text());
    } catch (error) {
      if (error instanceof Error && error.message === 'MAP_SESSION_LIMIT') return errorReply(reply, 429, 'MAP_SESSION_LIMIT', 'Map request limit reached for this session.');
      if (error instanceof Error && error.message === 'MAP_RATE_LIMIT') return errorReply(reply, 429, 'MAP_RATE_LIMIT', 'Map request rate limit reached for this session.');
      return errorReply(reply, 503, 'MAP_UPSTREAM', 'Map service is temporarily unavailable.');
    }
  } });

  if (cfg.production) {
    const root = resolve(cfg.staticRoot ?? resolve(process.cwd(), 'apps/web/dist'));
    app.get('/*', async (req: any, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/_AMapService/')) return errorReply(reply, 404, 'NOT_FOUND', 'Not found.');
      const requested = req.url === '/' ? '/index.html' : decodeURIComponent(req.url.split('?')[0]);
      const target = resolve(root, `.${requested}`);
      if (!target.startsWith(`${root}${sep}`) && target !== resolve(root, 'index.html')) return errorReply(reply, 404, 'NOT_FOUND', 'Not found.');
      try {
        const info = await stat(target);
        const file = info.isFile() ? target : resolve(root, 'index.html');
        const bytes = await readFile(file);
        const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.glb': 'model/gltf-binary', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff' };
        return reply.type(types[extname(file)] ?? 'application/octet-stream').send(bytes);
      } catch { return errorReply(reply, 404, 'NOT_FOUND', 'Not found.'); }
    });
  }
  return app;
}

export async function startServer() {
  const config = loadConfig();
  if (config.allowLan && !config.instanceCode) throw new Error('LAN mode requires INSTANCE_CODE.');
  const app = await createApp(config);
  const port = config.port ?? 4174;
  const host = config.host ?? (config.allowLan ? '0.0.0.0' : '127.0.0.1');
  await app.listen({ port, host });
}
