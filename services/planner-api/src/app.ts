import Fastify from 'fastify';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { isIP } from 'node:net';
import {
  AmapError, estimateRoutes as amapEstimateRoutes, getPlaceDetail as amapGetPlaceDetail, getWeather as amapGetWeather,
  resolveCityCode as amapResolveCityCode, searchPlacesAround as amapSearchAround, searchPlacesText as amapSearchText,
  type AmapClientConfig, type RouteMode, type WeatherSummary,
} from '@morrow/amap';
import { evaluateCommand, type ManualCommand, type StoredOperation } from '@morrow/domain';
import { STAGE_ORDER, StreamValidator, stageRank, type ChoicesCard, type PlanCard, type PlanningStage, type SourceItem, type StreamEvent } from '@morrow/protocol';
import {
  applyChanges, publicTripDocument, TripDocumentSchema, type PlaceCandidate, type PlanProposal, type RouteFact,
  type TripDocument, type ValidationResult,
} from '@morrow/web-core';
import { z } from 'zod';
import { departureTimeSchema, factKey, queryKey, transitDeparture } from './route-query.ts';
import { createSemaphore } from './route-utils.ts';
import type { StoredTrip } from './storage.ts';
import { runAgnesPlanner, type PlannerInput, type PlannerResult, type PlannerStream } from './planner.ts';
import { prewarmDocumentFacts, type Clarification, type ConversationMessage } from './planner-engine.ts';
import { PlannerStorage } from './storage.ts';
import { canEdit, domainContext, mergePrivateFields, projectForActor } from './sync-projection.ts';
export { canEdit, domainContext, mergePrivateFields, projectForActor } from './sync-projection.ts';
import { classifyPlannerError, errorCodeOf, logError, redactSecrets } from './errors.ts';

const MODEL_ID = 'agnes-3.0-flash';
const SESSION_COOKIE = 'morrow_session';
const sessionTtlMs = 12 * 60 * 60 * 1000;
const placeTtlMs = 24 * 60 * 60 * 1000;
const routeTtlMs = 30 * 60 * 1000;
const maxBodyBytes = 512 * 1024;

type Session = {
  id: string; csrf: string; ownerScope: string; actorId: string; createdAt: number; expiresAt: number;
  places: Map<string, PlaceCandidate>; routes: Map<string, RouteFact>; cache: Map<string, { expires: number; value: unknown }>;
  proxyWindowAt: number; proxyRequests: number; mapCalls: number;
};
export type ApiConfig = {
  liveEnabled?: boolean; quotaConfirmed?: boolean; modelApiKey?: string; modelId?: string; amapWebKey?: string;
  amapJsKey?: string; amapSecurityCode?: string; instanceCode?: string; allowedHosts?: string[];
  allowLan?: boolean; production?: boolean; staticRoot?: string; modelBaseUrl?: string; port?: number; host?: string;
  mapSessionLimit?: number; mapQps?: number; modelMaxRetries?: number; logger?: boolean; logLevel?: string;
  storagePath?: string | null; traceDir?: string; sseHeartbeatMs?: number;
  sessionAttemptLimit?: number; sessionAttemptWindowMs?: number;
  modelInputPricePerMillion?: number; modelOutputPricePerMillion?: number; modelCostCurrency?: string;
  /** Set only inside single-container reverse/port-forward setups (e.g. docker compose 127.0.0.1 mapping). */
  trustContainerProxy?: boolean;
};
export type RunEvent = StreamEvent;

type RunOutcome = 'proposal_ready' | 'needs_input' | 'conflict' | 'incomplete' | 'cancelled';

type Dependencies = {
  searchPlaces?: (city: string, query: string, signal: AbortSignal) => Promise<PlaceCandidate[]>;
  searchNearby?: (city: string, center: PlaceCandidate, radiusMeters: number, query: string, signal: AbortSignal) => Promise<PlaceCandidate[]>;
  estimateRoutes?: (from: PlaceCandidate, to: PlaceCandidate, mode: RouteMode, date: string, signal: AbortSignal, departureTime?: string) => Promise<RouteFact[]>;
  getWeather?: (city: string, signal: AbortSignal) => Promise<WeatherSummary>;
  getPlaceDetails?: (place: PlaceCandidate, signal: AbortSignal) => Promise<PlaceCandidate>;
  runPlanner?: (input: PlannerInput, stream?: PlannerStream) => Promise<PlannerResult | { proposal: unknown; validation: unknown; usage?: unknown }>;
  mapFetch?: typeof fetch;
  now?: () => number;
};

export function loadConfig(overrides: ApiConfig = {}, env: NodeJS.ProcessEnv = process.env): ApiConfig {
  // Keep endpoint and key together: switching providers must never forward the previous provider's credential.
  const genericModel = Boolean(env.MORROW_MODEL_BASE_URL || env.MORROW_MODEL_API_KEY);
  const numberOr = (raw: string | undefined, fallback: number) => {
    if (raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  };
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
    trustContainerProxy: env.TRUST_CONTAINER_PROXY === 'true',
    production: env.NODE_ENV === 'production',
    port: Number(env.PORT ?? 4174),
    host: env.HOST ?? (env.ALLOW_LAN === 'true' ? '0.0.0.0' : '127.0.0.1'),
    mapSessionLimit: parseMapSessionLimit(env.MAP_SESSION_LIMIT),
    mapQps: numberOr(env.AMAP_QPS, 3),
    modelMaxRetries: numberOr(env.MODEL_MAX_RETRIES, 2),
    logger: env.LOG_LEVEL !== 'silent',
    logLevel: env.LOG_LEVEL || 'warn',
    storagePath: env.MORROW_DB_PATH ?? null,
    traceDir: env.MORROW_TRACE_DIR,
    sseHeartbeatMs: numberOr(env.SSE_HEARTBEAT_MS, 15000),
    sessionAttemptLimit: numberOr(env.SESSION_ATTEMPT_LIMIT, 8),
    sessionAttemptWindowMs: numberOr(env.SESSION_ATTEMPT_WINDOW_MS, 600_000),
    modelInputPricePerMillion: env.MODEL_INPUT_PRICE_PER_MILLION ? numberOr(env.MODEL_INPUT_PRICE_PER_MILLION, 0) : undefined,
    modelOutputPricePerMillion: env.MODEL_OUTPUT_PRICE_PER_MILLION ? numberOr(env.MODEL_OUTPUT_PRICE_PER_MILLION, 0) : undefined,
    modelCostCurrency: env.MODEL_COST_CURRENCY,
    ...overrides,
  };
}
function parseMapSessionLimit(value?: string) {
  if (value === undefined || value === '') return 200;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= 10_000 ? parsed : 200;
}

export function runMapRequestCap(mode: 'generate' | 'adjust'): number {
  return mode === 'adjust' ? 40 : 100;
}

function digest(value: string): string { return createHash('sha256').update(value).digest('hex'); }
function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(digest(a), 'hex'); const right = Buffer.from(digest(b), 'hex');
  return timingSafeEqual(left, right);
}
function errorReply(reply: any, status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  const requestId = String(reply.request?.id ?? '');
  return reply.code(status).type('application/json').send({ error: { code, message, ...(requestId ? { requestId } : {}) }, ...extra });
}
function boundedSet<K, V>(map: Map<K, V>, key: K, value: V, max: number) {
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
function isLoopbackAddress(address: string): boolean {
  const clean = address.replace(/^::ffff:/, '');
  return clean === '127.0.0.1' || clean === '::1';
}
function isPrivateAddress(address: string): boolean {
  const clean = address.replace(/^::ffff:/, '').toLowerCase();
  if (isIP(clean) === 4) {
    const octets = clean.split('.').map(Number);
    return octets[0] === 10 || (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) ||
      (octets[0] === 192 && octets[1] === 168) || (octets[0] === 169 && octets[1] === 254);
  }
  return isIP(clean) === 6 && (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd'));
}
const defaultSessionActorId = (ownerScope: string) => `actor_${digest(ownerScope).slice(0, 20)}`;
const ACTOR_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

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

function toTokenUsage(raw: any): { promptTokens: number; completionTokens: number; totalTokens?: number } | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const prompt = Number(raw.inputTokens ?? raw.promptTokens);
  const completion = Number(raw.outputTokens ?? raw.completionTokens);
  if (!Number.isFinite(prompt) && !Number.isFinite(completion)) return undefined;
  const total = Number(raw.totalTokens);
  return { promptTokens: Number.isFinite(prompt) ? prompt : 0, completionTokens: Number.isFinite(completion) ? completion : 0,
    ...(Number.isFinite(total) ? { totalTokens: total } : { totalTokens: (Number.isFinite(prompt) ? prompt : 0) + (Number.isFinite(completion) ? completion : 0) }) };
}

function toProtocolValidation(validation: ValidationResult | undefined) {
  const status = validation?.status === 'FEASIBLE' ? 'SATISFIED' as const : validation?.status === 'CONFLICT' ? 'VIOLATED' as const : 'UNKNOWN' as const;
  return { status, findings: (validation?.findings ?? []).map(finding => ({
    code: finding.code, status: finding.severity === 'FAIL' ? 'VIOLATED' as const : 'UNKNOWN' as const,
    ...(finding.entityId ? { placeId: finding.entityId } : {}),
  })) };
}

function buildPlanCard(baseDoc: TripDocument, proposal: PlanProposal, nowIso: string): PlanCard {
  const applied = proposal.changes.length ? applyChanges(baseDoc, proposal.changes, nowIso) : null;
  const doc = applied?.ok ? applied.document : baseDoc;
  return {
    kind: 'plan', proposalId: proposal.id,
    summary: (proposal.summary ?? '').slice(0, 160), validationStatus: proposal.validation?.status ?? 'DRAFT',
    days: doc.core.days.map(day => ({
      dayId: day.id, date: day.date,
      visits: day.visitIds.map(visitId => doc.core.visits.find(v => v.id === visitId)).filter((v): v is NonNullable<typeof v> => Boolean(v))
        .map(v => ({ visitId: v.id, placeId: v.placeId, title: v.title, arrival: v.timing?.arrival ?? null, depart: v.timing?.depart ?? null })),
    })),
  };
}

const conversationMessageSchema = z.object({ role: z.enum(['user', 'assistant']), content: z.string().min(1).max(4000) }).strict();

export async function createApp(config: ApiConfig = {}, deps: Dependencies = {}) {
  const cfg = loadConfig(config);
  const now = deps.now ?? Date.now;
  const secrets = [cfg.modelApiKey, cfg.amapWebKey, cfg.amapSecurityCode, cfg.instanceCode];
  const loggerOptions = cfg.logger === false ? false as const : {
    level: cfg.logLevel ?? 'warn',
    redact: { paths: ['req.headers.authorization', 'req.headers.cookie', 'req.headers.x-csrf-token', 'req.headers["set-cookie"]'], censor: '[redacted]' },
  };
  const app = Fastify({ logger: loggerOptions, bodyLimit: maxBodyBytes, trustProxy: false, requestIdHeader: 'x-request-id' });
  const sessions = new Map<string, Session>();
  const runs = new Map<string, { owner: string; controller: AbortController }>();
  const mapSemaphore = createSemaphore(3);
  const dirtySessions = new Set<Session>();
  let sessionFlushTimer: ReturnType<typeof setTimeout> | null = null;
  const loginFailures = new Map<string, { count: number; windowStart: number }>();
  const mapFetch = deps.mapFetch ?? ((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init));
  const storage = new PlannerStorage(cfg.storagePath ?? ':memory:');
  let closing = false;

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

  const modelConfigured = Boolean(cfg.modelApiKey && cfg.modelBaseUrl);
  const mapConfigured = Boolean(cfg.amapWebKey);
  const live = allLiveConfigured(cfg);
  const mapLimit = Number.isSafeInteger(cfg.mapSessionLimit) && cfg.mapSessionLimit! > 0 ? cfg.mapSessionLimit! : 200;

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

  function persistSession(session: Session) {
    dirtySessions.delete(session);
    try {
      storage.saveSession({
        id: session.id, csrf: session.csrf, ownerScope: session.ownerScope, actorId: session.actorId,
        createdAt: session.createdAt, expiresAt: session.expiresAt,
        places: [...session.places.values()].slice(-500), routes: [...session.routes.values()].slice(-500), mapCalls: session.mapCalls,
      });
    } catch (error) { app.log.warn({ err: logError(error, secrets) }, 'failed to persist session'); }
  }
  function flushDirtySessions() {
    if (!dirtySessions.size) return;
    for (const session of [...dirtySessions]) persistSession(session);
  }
  function scheduleSessionPersist(session: Session) {
    dirtySessions.add(session);
    if (!sessionFlushTimer) {
      sessionFlushTimer = setTimeout(() => { sessionFlushTimer = null; flushDirtySessions(); }, 500);
      sessionFlushTimer.unref?.();
    }
  }

  async function withMapSlot<T>(session: Session, signal: AbortSignal, action: () => Promise<T>): Promise<T> {
    return mapSemaphore.run(signal, async () => {
      try {
        if (session.mapCalls >= mapLimit) throw new Error('MAP_SESSION_LIMIT');
        session.mapCalls++;
        return await action();
      } finally {
        // Debounced batch write instead of rewriting the whole SQLite session after every upstream request.
        scheduleSessionPersist(session);
      }
    });
  }

  app.addHook('onRequest', async (req, reply) => {
    const host = String(req.headers.host ?? '');
    if (!defaultHostAllowed(host, cfg)) return errorReply(reply, 403, 'HOST_NOT_ALLOWED', 'This host is not allowed.');
    reply.header('x-request-id', String(req.id));
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!requestOriginAllowed(req)) return errorReply(reply, 403, 'ORIGIN_NOT_ALLOWED', 'Request origin is not allowed.');
      if (req.url.startsWith('/api/') && req.headers['content-type']?.split(';')[0].trim() !== 'application/json' && !req.url.startsWith('/api/plan-runs/'))
        return errorReply(reply, 415, 'JSON_REQUIRED', 'Send a JSON request.');
    }
  });
  app.addHook('onResponse', async (req, reply) => {
    const elapsed = reply.elapsedTime;
    if (elapsed > 1500) req.log.warn({ method: req.method, path: req.url.split('?')[0], statusCode: reply.statusCode, durationMs: Math.round(elapsed) }, 'slow HTTP request');
  });

  app.addHook('preClose', async () => {
    closing = true;
    for (const run of runs.values()) run.controller.abort(new Error('server-shutdown'));
    if (sessionFlushTimer) { clearTimeout(sessionFlushTimer); sessionFlushTimer = null; }
    flushDirtySessions();
  });
  app.addHook('onClose', async () => {
    if (sessionFlushTimer) { clearTimeout(sessionFlushTimer); sessionFlushTimer = null; }
    flushDirtySessions();
    runs.clear();
    storage.close();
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

  // Idempotent, read-only session probe: lets returning LAN browsers reuse their HttpOnly cookie on page reload
  // without sending an empty POST that fails code validation, returns 401 and increments loginFailures toward a 429 lockout.
  app.get('/api/session', async (req: any, reply) => {
    const host = String(req.headers.host ?? '');
    const remoteIp = String(req.ip ?? '');
    const bridgeTrustedLocal = cfg.trustContainerProxy === true && cfg.allowLan !== true && isPrivateAddress(remoteIp);
    const localRequest = isLocalHost(host) && (isLoopbackAddress(remoteIp) || bridgeTrustedLocal);
    reply.header('cache-control', 'no-store');
    const raw = parseCookies(String(req.headers.cookie ?? ''))[SESSION_COOKIE];
    if (raw) {
      const id = digest(raw);
      const session = loadSessionById(id);
      if (session && session.expiresAt >= now()) {
        return { authenticated: true, csrfToken: session.csrf, actorId: session.actorId, localRequest };
      }
      sessions.delete(id);
      storage.deleteSession(id);
    }
    return { authenticated: false, requiresCode: !localRequest, localRequest };
  });

  app.post('/api/session', async (req: any, reply) => {
    const ip = String(req.ip ?? 'unknown');
    const host = String(req.headers.host ?? '');
    const cookies = parseCookies(String(req.headers.cookie ?? ''));
    const suppliedCode = typeof req.body?.code === 'string' && req.body.code ? req.body.code : undefined;
    const validSharedCode = Boolean(suppliedCode && cfg.instanceCode && safeEqual(suppliedCode, cfg.instanceCode));
    if (req.body?.actorId !== undefined && (typeof req.body.actorId !== 'string' || !ACTOR_ID_PATTERN.test(req.body.actorId))) {
      return errorReply(reply, 400, 'INVALID_ACTOR_ID', 'actorId must be 1-80 alphanumeric, dash or underscore characters.');
    }
    const requestedActorId = typeof req.body?.actorId === 'string' ? req.body.actorId : undefined;
    const remoteIp = String(req.ip ?? '');
    // Bridge-gateway peer IP (e.g. 172.17.0.1) counts as local ONLY when explicitly enabled by compose
    // (TRUST_CONTAINER_PROXY=true) AND the server is not exposed in LAN mode (ALLOW_LAN=false) AND Host is loopback.
    const bridgeTrustedLocal = cfg.trustContainerProxy === true && cfg.allowLan !== true && isPrivateAddress(remoteIp);
    const localRequest = isLocalHost(host) && (isLoopbackAddress(remoteIp) || bridgeTrustedLocal);
    const limit = Math.max(2, Math.floor(cfg.sessionAttemptLimit ?? 8));
    const windowMs = cfg.sessionAttemptWindowMs ?? 600_000;
    const bucket = loginFailures.get(ip);
    if (bucket && now() - bucket.windowStart >= windowMs) loginFailures.delete(ip);

    if (!localRequest) {
      const current = loginFailures.get(ip);
      if (current && current.count >= limit && now() - current.windowStart < windowMs) {
        reply.header('retry-after', Math.ceil((windowMs - (now() - current.windowStart)) / 1000));
        return errorReply(reply, 429, 'SESSION_CODE_RATE_LIMIT', 'Too many invalid access code attempts. Try again later.');
      }
      if (!cfg.allowLan || !cfg.instanceCode || !validSharedCode) {
        const entry = loginFailures.get(ip) ?? { count: 0, windowStart: now() };
        entry.count++;
        boundedSet(loginFailures, ip, entry, 10_000);
        req.log.warn({ ip, failures: entry.count }, 'invalid session access code');
        if (entry.count >= limit) {
          reply.header('retry-after', Math.ceil(windowMs / 1000));
          return errorReply(reply, 429, 'SESSION_CODE_RATE_LIMIT', 'Too many invalid access code attempts. Try again later.');
        }
        return errorReply(reply, 401, 'SESSION_CODE_INVALID', 'The session code is invalid.');
      }
    }
    loginFailures.delete(ip);
    if (sessions.size > 500) {
      for (const [id, session] of sessions) if (session.expiresAt < now()) { sessions.delete(id); storage.deleteSession(id); }
      if (sessions.size > 500) return errorReply(reply, 503, 'SESSION_CAPACITY', 'Session capacity is temporarily full.');
    }
    const sid = randomBytes(32).toString('base64url'); const csrf = randomBytes(32).toString('base64url');
    // Encode a stable browser-owner secret alongside the random session id in ONE cookie value so existing
    // single-cookie clients keep working while re-authenticated sessions retain the same sync scope.
    const priorOwner = cookies[SESSION_COOKIE]?.split('.')[1];
    const ownerPart = priorOwner && /^[A-Za-z0-9_-]{40,64}$/.test(priorOwner) ? priorOwner : randomBytes(32).toString('base64url');
    const rawCookieValue = `${sid}.${ownerPart}`;
    const ownerScope = cfg.instanceCode ? `instance:${digest(cfg.instanceCode)}` : `owner:${digest(ownerPart)}`;
    const id = digest(rawCookieValue); const timestamp = now();
    const session: Session = {
      id, csrf, ownerScope, actorId: requestedActorId ?? defaultSessionActorId(ownerScope), createdAt: timestamp, expiresAt: timestamp + sessionTtlMs,
      places: new Map(), routes: new Map(), cache: new Map(), proxyWindowAt: timestamp, proxyRequests: 0, mapCalls: 0,
    };
    sessions.set(id, session);
    persistSession(session);
    reply.header('set-cookie', sessionCookie(rawCookieValue, cfg.production === true));
    reply.header('cache-control', 'no-store');
    return { csrfToken: csrf, actorId: session.actorId };
  });

  function loadSessionById(id: string): Session | undefined {
    const cached = sessions.get(id);
    if (cached) return cached;
    const stored = storage.loadSession(id);
    if (!stored || stored.expiresAt < now()) { if (stored) storage.deleteSession(id); return undefined; }
    const session: Session = {
      id: stored.id, csrf: stored.csrf, ownerScope: stored.ownerScope, actorId: stored.actorId,
      createdAt: stored.createdAt, expiresAt: stored.expiresAt,
      places: new Map(stored.places.map(p => [p.id, p])), routes: new Map(stored.routes.map(r => [factKey(r), r])),
      cache: new Map(), proxyWindowAt: now(), proxyRequests: 0, mapCalls: stored.mapCalls,
    };
    sessions.set(id, session);
    return session;
  }

  function authorize(req: any, reply: any, requireCsrf = true): { id: string; session: Session } | null {
    const raw = parseCookies(String(req.headers.cookie ?? ''))[SESSION_COOKIE];
    if (!raw) { errorReply(reply, 401, 'SESSION_REQUIRED', 'Open a local session first.'); return null; }
    const id = digest(raw); const session = loadSessionById(id);
    if (!session || session.expiresAt < now()) { sessions.delete(id); storage.deleteSession(id); errorReply(reply, 401, 'SESSION_EXPIRED', 'The session expired.'); return null; }
    if (requireCsrf) {
      const token = String(req.headers['x-csrf-token'] ?? '');
      if (!token || !safeEqual(token, session.csrf)) { errorReply(reply, 403, 'CSRF_INVALID', 'Refresh the session token and retry.'); return null; }
    }
    return { id, session };
  }

  async function withTimeout<T>(seconds: number, requestSignal: AbortSignal, action: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const abort = () => controller.abort(requestSignal.reason);
    if (requestSignal.aborted) controller.abort(requestSignal.reason);
    requestSignal.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(new Error('deadline')), seconds * 1000);
    timer.unref?.();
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

  async function cachedMapCall<T>(session: Session, cacheKey: string, ttlMs: number, signal: AbortSignal, fn: (callSignal: AbortSignal) => Promise<T>): Promise<T> {
    const cached = session.cache.get(cacheKey);
    if (cached && cached.expires > now()) return cached.value as T;
    const value = await withTimeout(12, signal, (timeoutSignal) => withMapSlot(session, timeoutSignal, () => fn(timeoutSignal)));
    boundedSet(session.cache, cacheKey, { expires: now() + ttlMs, value }, 300);
    return value;
  }

  app.post('/api/places/search', async (req: any, reply) => {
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

  app.post('/api/routes/estimate', async (req: any, reply) => {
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

  const planBodySchema = z.object({
    document: z.unknown(),
    prompt: z.string().min(1).max(8000),
    mode: z.enum(['generate', 'adjust']),
    conversationId: z.string().min(1).max(120).regex(/^[A-Za-z0-9_-]+$/).optional(),
    history: z.array(conversationMessageSchema).max(20).optional(),
  });

  app.post('/api/plan-runs', async (req: any, reply) => {
    const auth = authorize(req, reply); if (!auth) return;
    const parsedBody = planBodySchema.safeParse(req.body);
    const parsedDoc = parsedBody.success ? TripDocumentSchema.safeParse(parsedBody.data.document) : null;
    if (!parsedBody.success || !parsedDoc?.success) return errorReply(reply, 400, 'INVALID_PLAN_REQUEST', 'The planning request is invalid.');
    const { prompt, mode } = parsedBody.data;
    if (!live || !cfg.modelApiKey || !cfg.modelBaseUrl || !modelConfigured || !cfg.amapWebKey || !mapConfigured) return errorReply(reply, 503, 'MODEL_UNAVAILABLE', 'Live planning is not enabled.');

    if ([...runs.values()].filter((run) => run.owner === auth.id).length >= 1) return errorReply(reply, 429, 'RUN_LIMIT', 'This session already has an active planning run.');

    // P0 cold-start prewarm from document.placeDetails / dayDetails / facts / core places.
    prewarmDocumentFacts(parsedDoc.data as TripDocument, auth.session.places, auth.session.routes, factKey);
    persistSession(auth.session);

    const conversationId = parsedBody.data.conversationId ?? parsedDoc.data.id;
    const storedConversation = storage.getConversation(auth.session.ownerScope, conversationId);
    const effectiveHistory: ConversationMessage[] = parsedBody.data.history?.length
      ? parsedBody.data.history.slice(-16)
      : (storedConversation?.messages ?? []).slice(-16);

    const runId = randomBytes(16).toString('hex'); const controller = new AbortController();
    runs.set(runId, { owner: auth.id, controller });
    req.raw.once('aborted', () => controller.abort(new Error('client-disconnected')));
    reply.hijack();
    reply.raw.once('close', () => { if (!reply.raw.writableEnded) controller.abort(new Error('client-disconnected')); });
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive', 'x-accel-buffering': 'no',
    });

    const validator = new StreamValidator();
    let terminalSent = false;
    let cardIndex = 0;
    let currentStageRank = -1;
    const emittedClarifications = new Set<string>();
    const startedAtMs = Date.now();
    const startedAt = new Date(startedAtMs).toISOString();
    const statusEvents: Array<{ status: string; message: string; at: string }> = [];
    const progressTools: Array<{ name: string; phase: string; at: string; ok?: boolean }> = [];
    let outcome: RunOutcome = 'incomplete';
    let finalErrorCode: string | null = null;
    let lastUsageRaw: unknown;

    // Liveness for normal progress events; socketOpen for terminal frames (cancel/shutdown must still terminate stream).
    const socketOpen = () => !reply.raw.destroyed && !reply.raw.writableEnded && !terminalSent;
    const canWrite = () => !closing && !controller.signal.aborted && socketOpen();
    const emit = (event: StreamEvent) => {
      if (!canWrite()) return;
      validator.accept(event);
      reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
      if (event.type === 'done' || event.type === 'error') terminalSent = true;
    };
    const emitTerminal = (event: StreamEvent, allowAfterAbort = false): boolean => {
      if (event.type !== 'done' && event.type !== 'error') throw new Error('emitTerminal requires a terminal event');
      if (!(allowAfterAbort ? socketOpen() : canWrite())) return false;
      try {
        validator.accept(event);
        reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
        terminalSent = true;
        validator.finish();
        return true;
      } catch (err) {
        req.log.warn({ runId, err: logError(err, secrets) }, 'failed to finalize SSE stream');
        return false;
      }
    };
    const emitStage = (stage: PlanningStage, extra: { status?: string; message?: string } = {}) => {
      const rank = stageRank(stage);
      if (rank < currentStageRank) return;
      currentStageRank = rank;
      emit({ type: 'stage', stage, at: new Date().toISOString(), runId,
        ...(extra.status ? { status: extra.status } : {}), ...(extra.message ? { message: extra.message } : {}) });
    };
    const emitCard = (card: ChoicesCard | PlanCard, payload?: unknown) => {
      emit({ type: 'card', index: cardIndex++, card, runId, ...(payload !== undefined ? { payload } : {}) });
    };
    const emitClarification = (item: { question: string; choices: string[]; multi?: boolean }) => {
      const key = `${item.question}\u0000${item.choices.join('\u0000')}`;
      if (emittedClarifications.has(key)) return;
      emittedClarifications.add(key);
      const card: ChoicesCard = { kind: 'choices', prompt: item.question, options: item.choices.slice(0, 6), multi: item.multi ?? false };
      emitCard(card, { multi: item.multi ?? false });
    };

    const heartbeatMs = Math.max(1000, cfg.sseHeartbeatMs ?? 15_000);
    const heartbeat = setInterval(() => {
      if (canWrite()) reply.raw.write(`: ping ${Date.now()}\n\n`);
    }, heartbeatMs);
    heartbeat.unref?.();

    const persistTrace = (usageRaw?: unknown) => {
      const tokens = toTokenUsage(usageRaw);
      let estimatedCost: Record<string, unknown> | undefined;
      if (tokens && cfg.modelInputPricePerMillion !== undefined && cfg.modelOutputPricePerMillion !== undefined) {
        estimatedCost = {
          amount: (tokens.promptTokens * cfg.modelInputPricePerMillion + tokens.completionTokens * cfg.modelOutputPricePerMillion) / 1_000_000,
          ...(cfg.modelCostCurrency ? { currency: cfg.modelCostCurrency } : {}),
        };
      }
      const trace = {
        runId, tripId: parsedDoc.data.id, revision: parsedDoc.data.revision, model: cfg.modelId, mode,
        startedAt, durationMs: Date.now() - startedAtMs, outcome, errorCode: finalErrorCode,
        prompt, historyMessages: effectiveHistory.length,
        statusEvents, toolProgress: progressTools, tokenUsage: tokens ?? null, estimatedCost: estimatedCost ?? null,
        ...(lastTraceResult ? { toolCalls: lastTraceResult.trace ?? [] } : {}),
      };
      try { storage.saveAgentRun({ runId, ownerScope: auth.session.ownerScope, tripId: parsedDoc.data.id, startedAt, durationMs: Date.now() - startedAtMs, outcome: finalErrorCode ? `error:${finalErrorCode}` : outcome, trace }); }
      catch (error) { req.log.warn({ err: logError(error, secrets) }, 'failed to persist agent trace'); }
      if (cfg.traceDir) {
        void (async () => {
          try {
            await mkdir(cfg.traceDir!, { recursive: true });
            await writeFile(resolve(cfg.traceDir!, `${runId}.json`), JSON.stringify(trace, null, 2), { encoding: 'utf8', mode: 0o600 });
          } catch (error) { req.log.warn({ err: logError(error, secrets) }, 'failed to write trace file'); }
        })();
      }
    };
    let lastTraceResult: { trace?: unknown } | undefined;

    try {
      emitStage('understanding', { status: 'understanding' });
      emitStage('retrieving', { status: 'gathering_facts', message: '正在核对行程与地图事实' });

      const timeout = mode === 'adjust' ? 90 : 180;
      const runPlannerFn = deps.runPlanner ?? ((input: PlannerInput, stream?: PlannerStream) =>
        runAgnesPlanner(input, { apiKey: cfg.modelApiKey!, baseURL: cfg.modelBaseUrl!, modelId: cfg.modelId, maxRetries: cfg.modelMaxRetries ?? 2 }, stream));
      let mapRequests = 0;
      const cap = runMapRequestCap(mode);
      const count = () => { mapRequests++; if (mapRequests > cap) throw new Error('REQUEST_CAP'); };

      const plannerInput: PlannerInput = {
        document: parsedDoc.data as TripDocument, prompt, mode, places: auth.session.places, routes: auth.session.routes, signal: controller.signal,
        history: effectiveHistory,
        onStatus: (status, message) => {
          statusEvents.push({ status, message, at: new Date().toISOString() });
          if (!canWrite()) return;
          const stage = STAGE_ORDER[Math.max(0, currentStageRank)] ?? 'understanding';
          emitStage(stage, { status, message });
        },
        onEvent: (event) => {
          if (event.type === 'clarification') emitClarification(event);
        },
        searchPlaces: async (city, query, nestedSignal) => {
          const cacheKey = `places\u0000${city.trim()}\u0000${query.trim()}`;
          const cached = auth.session.cache.get(cacheKey);
          if (cached && cached.expires > now()) return cached.value as PlaceCandidate[];
          count();
          const places = await limitedMapRun(() => withMapSlot(auth.session, nestedSignal, () => placesTransport(city.trim(), query.trim(), nestedSignal)));
          const bounded = places.slice(0, 10);
          for (const place of bounded) boundedSet(auth.session.places, place.id, place, 500);
          boundedSet(auth.session.cache, cacheKey, { expires: now() + placeTtlMs, value: bounded }, 200);
          return bounded;
        },
        searchNearby: async (city, center, radiusMeters, query, nestedSignal) => {
          const cacheKey = `nearby\u0000${city}\u0000${center.id}\u0000${radiusMeters}\u0000${query}`;
          const cached = auth.session.cache.get(cacheKey);
          if (cached && cached.expires > now()) return cached.value as PlaceCandidate[];
          count();
          const places = await limitedMapRun(() => withMapSlot(auth.session, nestedSignal, () => nearbyTransport(city, center, radiusMeters, query, nestedSignal)));
          const bounded = places.slice(0, 10);
          for (const place of bounded) boundedSet(auth.session.places, place.id, place, 500);
          boundedSet(auth.session.cache, cacheKey, { expires: now() + placeTtlMs, value: bounded }, 200);
          return bounded;
        },
        getWeather: async (city, nestedSignal) => {
          const cacheKey = `weather\u0000${city}`;
          const cached = auth.session.cache.get(cacheKey);
          if (cached && cached.expires > now()) return cached.value as WeatherSummary;
          count();
          const weather = await limitedMapRun(() => withMapSlot(auth.session, nestedSignal, () => weatherTransport(city, nestedSignal)));
          boundedSet(auth.session.cache, cacheKey, { expires: now() + routeTtlMs, value: weather }, 100);
          return weather;
        },
        getPlaceDetails: async (place, nestedSignal) => {
          const cacheKey = `detail\u0000${place.id}`;
          const cached = auth.session.cache.get(cacheKey);
          if (cached && cached.expires > now()) return cached.value as PlaceCandidate;
          count();
          const fresh = await limitedMapRun(() => withMapSlot(auth.session, nestedSignal, () => detailTransport(place, nestedSignal)));
          boundedSet(auth.session.places, fresh.id, fresh, 500);
          boundedSet(auth.session.cache, cacheKey, { expires: now() + placeTtlMs, value: fresh }, 200);
          return fresh;
        },
        estimateRoutes: async (from, to, mode_, date, nestedSignal, departureTime) => {
          const time = transitDeparture(mode_, departureTime);
          const cacheKey = queryKey(from.id, to.id, mode_, date, time);
          const cached = auth.session.cache.get(cacheKey);
          if (cached && cached.expires > now()) return cached.value as RouteFact[];
          count();
          const routes = await limitedMapRun(() => withMapSlot(auth.session, nestedSignal, () => estimateRouteCall(auth.session, from, to, mode_, date, nestedSignal, time)));
          const bounded = routes.slice(0, 3);
          for (const route of bounded) boundedSet(auth.session.routes, factKey(route), route, 500);
          boundedSet(auth.session.cache, cacheKey, { expires: now() + routeTtlMs, value: bounded }, 200);
          return bounded;
        },
      };

      // Bounded concurrency shared by parallel model tool calls inside a run; queued calls reject promptly on run abort.
      const runMapSemaphore = createSemaphore(3);
      async function limitedMapRun<T>(operation: () => Promise<T>): Promise<T> {
        return runMapSemaphore.run(controller.signal, operation);
      }

      let modelStageMovedToGenerating = false;
      const streamCallbacks: PlannerStream = {
        onText: (text) => {
          if (!canWrite()) return;
          if (!modelStageMovedToGenerating && currentStageRank < stageRank('generating')) {
            modelStageMovedToGenerating = true;
            emitStage('generating', { status: 'generating', message: '正在生成方案' });
          }
          emit({ type: 'token', text, runId });
        },
        onTool: (name, phase = 'start', ok) => {
          progressTools.push({ name, phase, at: new Date().toISOString(), ...(ok !== undefined ? { ok } : {}) });
          if (phase === 'start' && (name === 'submit_plan' || name === 'evaluate_candidates') && currentStageRank < stageRank('validating')) {
            emitStage('validating', { status: 'validating', message: '正在校验候选方案' });
          }
          if (canWrite()) emit({ type: 'tool', name, phase, runId, ...(phase === 'result' ? { ok: ok ?? true } : {}) });
        },
      };

      const result = await withTimeout(timeout, controller.signal, (signal) =>
        runPlannerFn({ ...plannerInput, signal }, streamCallbacks));
      lastTraceResult = result as { trace?: unknown };
      lastUsageRaw = result.usage;
      controller.signal.throwIfAborted();

      const coreProposal = result.proposal as PlanProposal | null | undefined;
      const validation = (result.validation ?? { status: 'DRAFT', findings: [] }) as ValidationResult;
      const rawAlternatives = Array.isArray((result as PlannerResult).alternatives) ? (result as PlannerResult).alternatives : [];
      const rawClarifications: Clarification[] = Array.isArray((result as PlannerResult).clarifications) ? (result as PlannerResult).clarifications : [];

      for (const item of rawClarifications) if (item?.question && Array.isArray(item.choices)) emitClarification(item);

      const candidatePlans: Array<{ proposal: PlanProposal; validation: ValidationResult }> = [];
      if (coreProposal && typeof coreProposal.id === 'string') candidatePlans.push({ proposal: coreProposal, validation: validation ?? coreProposal.validation });
      for (const alt of rawAlternatives) {
        if (alt?.proposal && typeof alt.proposal.id === 'string') candidatePlans.push({ proposal: alt.proposal, validation: alt.validation ?? alt.proposal.validation });
      }
      const seenIds = new Set<string>();
      const seenSignatures = new Set<string>();
      const validPlans = candidatePlans.filter(item => {
        const v = item.validation ?? item.proposal.validation;
        const changes = Array.isArray(item.proposal.changes) ? item.proposal.changes : [];
        const signature = JSON.stringify(changes);
        if (seenIds.has(item.proposal.id) || seenSignatures.has(signature)) return false;
        seenIds.add(item.proposal.id); seenSignatures.add(signature);
        return changes.length > 0 && v?.status !== 'CONFLICT' && !v?.findings?.some(f => f.code === 'USER_CHOICE_REQUIRED');
      });
      const primary = validPlans[0]; const alternatives = validPlans.slice(1, 3);

      if (currentStageRank < stageRank('finalizing')) emitStage('finalizing', { status: 'finalizing' });

      if (primary) {
        const proposalWithValidation = { ...primary.proposal, validation: primary.validation };
        const sourceMap = new Map<string, RouteFact>();
        for (const item of [primary, ...alternatives]) for (const s of item.proposal.sources ?? []) sourceMap.set(factKey(s), s);
        const sourceItems: SourceItem[] = [...sourceMap.values()].slice(0, 50).map(source => ({
          id: factKey(source), kind: source.provenance === 'AMAP' ? 'AMAP_ROUTE' : source.provenance === 'USER' ? 'USER_DECLARED' : 'USER_DECLARED',
          description: `${source.fromPlaceId} → ${source.toPlaceId}（${source.mode}${source.durationMinutes != null ? `，${source.durationMinutes} 分钟` : ''}）`,
          retrievedAt: source.retrievedAt, expiresAt: source.expiresAt,
        }));
        if (sourceItems.length) emit({ type: 'sources', items: sourceItems, runId });
        emitCard(buildPlanCard(parsedDoc.data as TripDocument, proposalWithValidation, new Date().toISOString()),
          { proposal: proposalWithValidation, validation: primary.validation, role: 'primary' });
        emit({ type: 'validation', result: toProtocolValidation(primary.validation), details: primary.validation, runId });
        for (const alt of alternatives) {
          const altWithValidation = { ...alt.proposal, validation: alt.validation };
          emitCard(buildPlanCard(parsedDoc.data as TripDocument, altWithValidation, new Date().toISOString()),
            { proposal: altWithValidation, validation: alt.validation, role: 'alternative' });
        }
        const tokens = toTokenUsage(result.usage);
        if (tokens) emit({ type: 'usage', usage: tokens, runId });
        outcome = 'proposal_ready';
        const summaryMessage = (typeof (result as PlannerResult).reply === 'string' && (result as PlannerResult).reply.trim())
          ? (result as PlannerResult).reply.trim() : proposalWithValidation.summary;
        persistConversationTurn(storage, auth.session.ownerScope, conversationId, prompt, summaryMessage, now());
        emitTerminal({ type: 'done', reason: 'completed', runId, outcome: 'proposal_ready' });
      } else {
        emit({ type: 'validation', result: toProtocolValidation(validation), details: validation, runId });
        const findings = Array.isArray(validation?.findings) ? validation.findings : [];
        const needsInput = rawClarifications.length > 0 || findings.some((finding) => finding.code === 'USER_CHOICE_REQUIRED');
        const nextStatus: RunOutcome = validation?.status === 'CONFLICT' ? 'conflict' : needsInput ? 'needs_input' : 'incomplete';
        const relevant = findings.map((finding) => finding.message).filter((message): message is string => Boolean(message));
        const clarificationText = rawClarifications.map(c => `${c.question}（选项：${c.choices.join('、')}）`).join('；');
        const combined = [...new Set([clarificationText, relevant.join('；')].filter(Boolean))].join('；');
        const message = combined || (needsInput ? '需要你先确认后再继续。' : '暂时没有可预览的有效变更，请补充信息后重试。');
        const doneMessage = nextStatus === 'conflict' && !message.includes('保留原行程') ? `${message}。可以保留原行程，或选择另一个活动再比较。` : message;
        outcome = nextStatus;
        const assistantText = rawClarifications.length
          ? doneMessage + '\n' + rawClarifications.map(c => c.choices.map((choice, i) => `${i + 1}. ${choice}`).join('；')).join('\n')
          : doneMessage;
        persistConversationTurn(storage, auth.session.ownerScope, conversationId, prompt, assistantText, now());
        const tokens = toTokenUsage(result.usage);
        if (tokens) emit({ type: 'usage', usage: tokens, runId });
        emitTerminal({ type: 'done', reason: 'completed', runId, outcome: nextStatus, message: doneMessage });
      }
    } catch (error) {
      const abortReason = controller.signal.reason instanceof Error ? controller.signal.reason.message : '';
      if (abortReason === 'user-cancelled' || abortReason === 'server-shutdown') {
        outcome = 'cancelled';
        // allowAfterAbort: controller.signal.aborted (and closing on shutdown) is true, but socket is still writable.
        emitTerminal({ type: 'done', reason: 'manual', runId, outcome: 'cancelled', message: '已停止本次规划。' }, true);
      } else if (!controller.signal.aborted || abortReason === 'deadline') {
        const classified = classifyPlannerError(error);
        finalErrorCode = classified.errorCode;
        outcome = 'incomplete';
        req.log.warn({ runId, err: logError(error, secrets), errorCode: classified.errorCode }, 'planning run failed');
        persistConversationTurn(storage, auth.session.ownerScope, conversationId, prompt, classified.message, now());
        emitTerminal({ type: 'error', code: classified.stopReason, runId, errorCode: classified.errorCode, message: classified.message });
      }
    } finally {
      clearInterval(heartbeat);
      if (sessionFlushTimer) { clearTimeout(sessionFlushTimer); sessionFlushTimer = null; }
      try { persistSession(auth.session); flushDirtySessions(); } catch { /* best-effort flush */ }
      // Always persist trace (even on cancellation/timeout) for debugging; guard socket-only state.
      try { persistTrace(lastUsageRaw); } catch (error) { req.log.warn({ err: logError(error, secrets) }, 'trace persistence failed'); }
      if (!reply.raw.destroyed && !reply.raw.writableEnded) reply.raw.end();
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

  app.get('/api/plan-runs/:id/trace', async (req: any, reply) => {
    const auth = authorize(req, reply, false); if (!auth) return;
    const stored = storage.getAgentRun(auth.session.ownerScope, String(req.params.id));
    if (!stored) return errorReply(reply, 404, 'TRACE_NOT_FOUND', 'Trace not found.');
    return { runId: stored.runId, durationMs: stored.durationMs, startedAt: stored.startedAt, outcome: stored.outcome, trace: stored.trace };
  });
  app.get('/api/agent-runs', async (req: any, reply) => {
    const auth = authorize(req, reply, false); if (!auth) return;
    return { runs: storage.listAgentRuns(auth.session.ownerScope, 20) };
  });

  // ---------- Cross-device trip & conversation sync (SQLite + domain CAS + private view isolation) ----------

  /**
   * Resolve the caller's domain actor for a stored trip (never stored.actorId):
   * - If session.actorId is an active member, use it directly.
   * - Unbound default-scope sessions (same ownerScope household/browser principal) act as THIS trip's creator
   *   per request WITHOUT mutating or persisting session.actorId, so the same browser can own many trips
   *   (each TripDocument gets its own random creatorId).
   * - Sessions explicitly bound to a non-member identity get null (403), never a silent fallback to creator.
   */
  function resolveCallerActor(stored: StoredTrip, session: Session): string | null {
    const isActiveMember = (id: string) => stored.document.core.trip.members.some(m => m.actorId === id && m.active);
    if (isActiveMember(session.actorId)) return session.actorId;
    if (session.actorId === defaultSessionActorId(session.ownerScope)) return stored.document.core.trip.creatorId;
    return null;
  }

  app.get('/api/sync/trips', async (req: any, reply) => {
    const auth = authorize(req, reply, false); if (!auth) return;
    const documents: TripDocument[] = [];
    for (const stored of storage.listTrips(auth.session.ownerScope)) {
      const actorId = resolveCallerActor(stored, auth.session);
      if (!actorId) continue;
      try { documents.push(projectForActor(stored, actorId)); } catch { /* skip unreadable/non-member */ }
    }
    return { trips: documents };
  });

  app.get('/api/sync/trips/:id', async (req: any, reply) => {
    const auth = authorize(req, reply, false); if (!auth) return;
    const stored = storage.getTrip(auth.session.ownerScope, String(req.params.id));
    if (!stored) return errorReply(reply, 404, 'TRIP_NOT_FOUND', 'Trip not found.');
    const actorId = resolveCallerActor(stored, auth.session);
    if (!actorId) return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Not a member of this trip.');
    try { return { document: projectForActor(stored, actorId), revision: stored.revision, planningVersion: stored.planningVersion }; }
    catch { return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Not a member of this trip.'); }
  });

  app.put('/api/sync/trips/:id', async (req: any, reply) => {
    const auth = authorize(req, reply); if (!auth) return;
    const parsed = TripDocumentSchema.safeParse(req.body?.document);
    if (!parsed.success || parsed.data.id !== req.params.id) return errorReply(reply, 400, 'INVALID_DOCUMENT', 'The trip document is invalid.');
    const expectedRevision = req.body.expectedRevision === undefined || req.body.expectedRevision === null ? null : Number(req.body.expectedRevision);
    if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) return errorReply(reply, 400, 'INVALID_REVISION', 'expectedRevision must be an integer.');
    const expectedPlanningVersion = req.body.expectedPlanningVersion === undefined ? undefined : Number(req.body.expectedPlanningVersion);
    const incoming = parsed.data as TripDocument;
    const existing = storage.getTrip(auth.session.ownerScope, incoming.id);

    let documentToSave = incoming;
    let ledger: StoredOperation[] = [];
    let actorId: string | null;
    if (existing) {
      actorId = resolveCallerActor(existing, auth.session);
      if (!actorId || !canEdit(existing, actorId)) return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Only owners and editors can update a shared trip.');
      if (incoming.core.trip.creatorId !== existing.document.core.trip.creatorId)
        return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Trip creatorId cannot be changed.');
      try { documentToSave = mergePrivateFields(existing.document, incoming, actorId); }
      catch { return errorReply(reply, 400, 'INVALID_DOCUMENT', 'Merged trip document is invalid.'); }
      ledger = existing.ledger;
    } else {
      actorId = resolveCallerActor({ tripId: incoming.id, ownerScope: auth.session.ownerScope, actorId: '', document: incoming, ledger: [], revision: 0, planningVersion: incoming.core.trip.planningVersion, updatedAt: now() }, auth.session);
      if (!actorId) return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Session actor is not the trip creator.');
      const creatorMember = incoming.core.trip.members.find(m => m.actorId === actorId && m.active);
      if (incoming.core.trip.creatorId !== actorId || !creatorMember || creatorMember.role !== 'owner')
        return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Only the creator (an active owner) can initially upload a trip.');
      try { documentToSave = mergePrivateFields(incoming, incoming, actorId); }
      catch { return errorReply(reply, 400, 'INVALID_DOCUMENT', 'Trip document is invalid.'); }
    }
    const nextDoc: TripDocument = { ...documentToSave, updatedAt: new Date(now()).toISOString() };
    const stored = storage.saveTrip({
      tripId: incoming.id, ownerScope: auth.session.ownerScope, actorId: existing?.actorId ?? actorId, document: nextDoc, ledger,
      revision: existing?.revision ?? 0, planningVersion: nextDoc.core.trip.planningVersion, updatedAt: now(),
    }, expectedRevision, expectedPlanningVersion);
    if (!stored.ok) return errorReply(reply, 409, 'STALE_REVISION', 'Trip changed on another device; pull and retry.', { currentRevision: stored.currentRevision });
    return { document: projectForActor(stored.trip, actorId), revision: stored.trip.revision, planningVersion: stored.trip.planningVersion };
  });

  app.post('/api/sync/trips/:id/commands', async (req: any, reply) => {
    const auth = authorize(req, reply); if (!auth) return;
    const stored = storage.getTrip(auth.session.ownerScope, String(req.params.id));
    if (!stored) return errorReply(reply, 404, 'TRIP_NOT_FOUND', 'Trip not found.');
    if (!req.body?.command || typeof req.body.command !== 'object') return errorReply(reply, 400, 'INVALID_COMMAND', 'Provide a domain command.');

    const actorId = resolveCallerActor(stored, auth.session);
    if (!actorId) return errorReply(reply, 403, 'NOT_AUTHORIZED', 'Not a member of this trip.');
    const result = evaluateCommand(stored.document.core, req.body.command as ManualCommand, domainContext(stored.document, stored.ledger, actorId));
    if (result.status === 'REJECTED') {
      const status = result.code === 'NOT_AUTHORIZED' ? 403 : result.code === 'INVALID_INPUT' || result.code === 'CURRENCY_UNKNOWN' ? 400 : 409;
      return errorReply(reply, status, result.code, `Domain command rejected: ${result.code}`, { domainCode: result.code, currentRevision: stored.revision });
    }
    if (result.status === 'REPLAY') {
      return { document: projectForActor(stored, actorId), receipt: result.receipt, replayed: true, revision: stored.revision, planningVersion: stored.planningVersion };
    }
    const dayDetails = { ...stored.document.dayDetails };
    for (const day of result.next.days) if (!dayDetails[day.id]) dayDetails[day.id] = { anchor: null, endAnchor: null, legs: [] };
    const liveVisitIds = new Set(result.next.visits.map(v => v.id));
    const visitDetails = Object.fromEntries(Object.entries(stored.document.visitDetails).filter(([id]) => liveVisitIds.has(id)));
    const nextDoc: TripDocument = {
      ...stored.document, core: result.next, dayDetails, visitDetails, updatedAt: new Date(now()).toISOString(),
    };
    try { TripDocumentSchema.parse(nextDoc); } catch { return errorReply(reply, 409, 'INVALID_COMMAND', 'Command would produce an incompatible trip projection.'); }
    const nextLedger = [...stored.ledger, result.pendingOperation];
    const saved = storage.saveTrip({
      ...stored, document: nextDoc, ledger: nextLedger, planningVersion: result.next.trip.planningVersion, updatedAt: now(),
    }, stored.revision, stored.planningVersion);
    if (!saved.ok) return errorReply(reply, 409, 'CONFLICT', 'Concurrent update; retry with fresh state.', { currentRevision: saved.currentRevision });
    return {
      document: projectForActor(saved.trip, actorId), receipt: result.pendingOperation.receipt, replayed: false,
      revision: saved.trip.revision, planningVersion: saved.trip.planningVersion,
    };
  });

  app.get('/api/sync/conversations/:id', async (req: any, reply) => {
    const auth = authorize(req, reply, false); if (!auth) return;
    const stored = storage.getConversation(auth.session.ownerScope, String(req.params.id));
    return { conversationId: String(req.params.id), version: stored?.version ?? 0, messages: stored?.messages ?? [] };
  });
  app.put('/api/sync/conversations/:id', async (req: any, reply) => {
    const auth = authorize(req, reply); if (!auth) return;
    const parsed = z.array(conversationMessageSchema).max(80).safeParse(req.body?.messages);
    if (!parsed.success) return errorReply(reply, 400, 'INVALID_MESSAGES', 'Invalid conversation messages.');
    const expectedVersion = req.body.expectedVersion === undefined ? undefined : Number(req.body.expectedVersion);
    if (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0)) return errorReply(reply, 400, 'INVALID_VERSION', 'Invalid expectedVersion.');
    const saved = storage.putConversation(auth.session.ownerScope, String(req.params.id), parsed.data, now(), expectedVersion);
    if (!saved) {
      const current = storage.getConversation(auth.session.ownerScope, String(req.params.id));
      return errorReply(reply, 409, 'STALE_CONVERSATION', 'Conversation changed elsewhere.', { currentVersion: current?.version ?? 0 });
    }
    return { conversationId: saved.conversationId, version: saved.version, messages: saved.messages };
  });

  // Same-origin proxy for only the AMap endpoints used by the browser. Incoming key/code overrides are ignored.
  app.route({ method: 'GET', url: '/_AMapService/*', handler: async (req: any, reply) => {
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

  if (cfg.production) {
    const root = resolve(cfg.staticRoot ?? resolve(process.cwd(), 'apps/web/dist'));
    app.get('/*', async (req: any, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/_AMapService/')) return errorReply(reply, 404, 'NOT_FOUND', 'Not found.');
      let requested: string;
      try { requested = req.url === '/' ? '/index.html' : decodeURIComponent(req.url.split('?')[0]); }
      catch { return errorReply(reply, 400, 'BAD_PATH', 'Invalid path.'); }
      const target = resolve(root, `.${requested}`);
      if (!target.startsWith(`${root}${sep}`) && target !== resolve(root, 'index.html')) return errorReply(reply, 404, 'NOT_FOUND', 'Not found.');
      try {
        const info = await stat(target);
        const file = info.isFile() ? target : resolve(root, 'index.html');
        const fileInfo = info.isFile() ? info : await stat(file);
        const etag = `W/"${fileInfo.size.toString(16)}-${Math.trunc(fileInfo.mtimeMs).toString(16)}"`;
        const isHtml = extname(file) === '.html';
        const cacheControl = isHtml ? 'no-cache' : requested.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=86400';
        reply.header('ETag', etag).header('Cache-Control', cacheControl);
        if (req.headers['if-none-match'] && String(req.headers['if-none-match']).split(',').map(s => s.trim()).includes(etag)) {
          return reply.code(304).send();
        }
        const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.glb': 'model/gltf-binary', '.webp': 'image/webp', '.woff2': 'font/woff2', '.woff': 'font/woff' };
        reply.type(types[extname(file)] ?? 'application/octet-stream');
        reply.header('Content-Length', String(fileInfo.size));
        return reply.send(createReadStream(file));
      } catch { return errorReply(reply, 404, 'NOT_FOUND', 'Not found.'); }
    });
  }
  return app;
}

function persistConversationTurn(storage: PlannerStorage, ownerScope: string, conversationId: string, prompt: string, assistantText: string, now: number): void {
  try {
    const existing = storage.getConversation(ownerScope, conversationId);
    const next = [...(existing?.messages ?? [])];
    next.push({ role: 'user', content: prompt.slice(0, 4000) });
    next.push({ role: 'assistant', content: (assistantText || '已完成本轮处理。').slice(0, 4000) });
    const bounded: ConversationMessage[] = next.slice(-40);
    storage.putConversation(ownerScope, conversationId, bounded, now);
  } catch { /* Conversation persistence is best-effort; never block a valid preview. */ }
}

export async function startServer() {
  const config = loadConfig();
  if (config.allowLan && !config.instanceCode) throw new Error('LAN mode requires INSTANCE_CODE.');
  const storagePath = config.storagePath ?? resolve(process.cwd(), '.data/morrow.sqlite');
  const app = await createApp({ ...config, storagePath });
  const port = config.port ?? 4174;
  const host = config.host ?? (config.allowLan ? '0.0.0.0' : '127.0.0.1');
  await app.listen({ port, host });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'graceful shutdown started: aborting active runs');
    const force = setTimeout(() => process.exit(1), 10_000);
    force.unref?.();
    void app.close().then(() => process.exit(0), (error) => {
      app.log.error({ err: error }, 'graceful shutdown failed');
      process.exit(1);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  return app;
}
