import type { RouteMode, WeatherSummary } from '@morrow/amap';
import type { PlaceCandidate, RouteFact } from '@morrow/web-core';
import { DEFAULT_MODEL_ID, type PlannerInput, type PlannerResult, type PlannerStream } from '@morrow/planner-engine';

export const SESSION_COOKIE = 'morrow_session';
export const sessionTtlMs = 12 * 60 * 60 * 1000;
export const placeTtlMs = 24 * 60 * 60 * 1000;
export const routeTtlMs = 30 * 60 * 1000;
export const weatherTtlMs = 30 * 60 * 1000;
export const maxBodyBytes = 512 * 1024;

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

export type Dependencies = {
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
  // Never inherit a credential when just the endpoint (or the converse) is overridden.
  // Only a legacy key may opt into its historical host without an explicit URL.
  const model = overrides.modelBaseUrl !== undefined || overrides.modelApiKey !== undefined
    ? overrides
    : env.MORROW_MODEL_BASE_URL || env.MORROW_MODEL_API_KEY
      ? { modelBaseUrl: env.MORROW_MODEL_BASE_URL, modelApiKey: env.MORROW_MODEL_API_KEY }
      : { modelBaseUrl: env.AGNES_BASE_URL || (env.AGNES_API_KEY ? 'https://apihub.agnes-ai.com/v1' : undefined), modelApiKey: env.AGNES_API_KEY };
  const numberOr = (raw: string | undefined, fallback: number) => {
    if (raw === undefined || raw === '') return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    liveEnabled: env.LIVE_ENABLED === 'true',
    quotaConfirmed: env.EXISTING_QUOTA_CONFIRMED === 'true',
    modelApiKey: model.modelApiKey,
    modelBaseUrl: model.modelBaseUrl,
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
    modelId: overrides.modelId?.trim() || env.MORROW_MODEL_ID?.trim() || DEFAULT_MODEL_ID,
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

export function allLiveConfigured(cfg: ApiConfig) { return cfg.liveEnabled === true && cfg.quotaConfirmed === true; }
