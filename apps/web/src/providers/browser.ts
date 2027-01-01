import { publicTripDocument, type PlanProposal, type PlaceCandidate, type RouteFact, type TripDocument, type ValidationResult } from '@morrow/web-core';
import { createAmapPacer, type AmapClientConfig, type WeatherSummary } from '@morrow/amap';
import { TOOL_LABELS } from './gateway';
import { hasMap, hasModel, type Connections } from '../connections/config';
import { ConnectionIssue, diagnoseNetwork, modelFailure } from '../connections/diagnostics';
import {
  amapOrigin, estimateRoutesAmap, fetchWeather, getPlaceDetails, NetworkError, searchNearbyPlaces, searchPlaces,
} from './amap';
import type { Clarification, ConversationMessage } from '@morrow/planner-engine';

const completionURL = (config: Connections) => config.baseURL.replace(/\/+$/, '') + '/chat/completions';

async function modelFetch(config: Connections, init: RequestInit, signal: AbortSignal) {
  let response: Response;
  try {
    response = await fetch(completionURL(config), { ...init, signal, redirect: 'error', credentials: 'omit',
      referrerPolicy: 'no-referrer', cache: 'no-store' });
  } catch {
    signal.throwIfAborted();
    throw new NetworkError();
  }
  if (!response.ok) throw modelFailure(response.status);
  return response;
}

// A test is an explicit user action. No itinerary or stored booking information is needed.
export async function testConnections(config: Connections, cancel: AbortSignal) {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(20000)]);
  const check = async (service: '模型' | '高德', endpoint: string, run: () => Promise<unknown>) => {
    try {
      signal.throwIfAborted();
      await run();
      return service + '连接成功';
    } catch (cause) {
      if (signal.aborted) throw cause;
      if (cause instanceof NetworkError) return diagnoseNetwork(service, endpoint, signal);
      if (cause instanceof ConnectionIssue) return cause;
      return new ConnectionIssue('protocol', service + '响应异常，请检查接口格式。');
    }
  };
  const checks = [];
  if (hasMap(config)) checks.push(check('高德', amapOrigin, () => searchPlaces(config.amapKey, '杭州', '西湖', signal)));
  if (hasModel(config)) checks.push(check('模型', completionURL(config), async () => {
    const response = await modelFetch(config, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.apiKey },
      body: JSON.stringify({ model: config.model, messages: [{ role: 'user', content: 'Reply OK' }], max_tokens: 4 }),
    }, signal);
    const data = await response.json().catch(() => null);
    if (!data?.choices?.[0]?.message) throw new ConnectionIssue('protocol', '模型没有返回有效回复，请检查接口格式。');
  }));
  if (!checks.length) throw new ConnectionIssue('protocol', '请至少配置一项有效连接。');
  try {
    const results = await Promise.all(checks);
    signal.throwIfAborted();
    const issue = results.find(result => result instanceof ConnectionIssue);
    const summary = results.map(result => typeof result === 'string' ? result : result.message).join('　');
    if (issue) throw new ConnectionIssue(issue.code, summary);
    return summary;
  } catch (error) {
    if (cancel.aborted) throw new ConnectionIssue('cancelled', '已取消连接测试。');
    if (signal.aborted) throw new ConnectionIssue('endpoint', '连接测试超时，端点不可达，请检查网络和服务状态。');
    throw error;
  }
}

export type BrowserPlanResult = {
  proposal: PlanProposal; validation: ValidationResult; alternatives: Array<{ proposal: PlanProposal; validation: ValidationResult }>;
  reply: string; clarifications: Clarification[]; usage?: unknown; trace?: unknown[];
  statusEvents: Array<{ status: string; message: string; at: string }>;
};

export type BrowserPlanOptions = {
  history?: ConversationMessage[];
  onClarification?: (item: { question: string; choices: string[]; multi: boolean }) => void;
};

export async function planInBrowser(config: Connections, doc: TripDocument, prompt: string, cancel: AbortSignal,
  onText: (text: string) => void, onStatus: (message: string) => void, options: BrowserPlanOptions = {}): Promise<BrowserPlanResult> {
  const { runPlanner, prewarmDocumentFacts, createSemaphore, transitDeparture } = await import('@morrow/planner-engine');
  const document = publicTripDocument(doc);
  const mode = document.core.visits.length ? 'adjust' : 'generate';
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(mode === 'generate' ? 180_000 : 90_000)]);
  signal.throwIfAborted();
  const places = new Map<string, PlaceCandidate>();
  const routes = new Map<string, RouteFact>();
  const routeIds = new Map<string, string>();
  const factKey = (route: RouteFact) => {
    const key = JSON.stringify(route);
    if (!routeIds.has(key)) routeIds.set(key, 'route_' + (routeIds.size + 1));
    return routeIds.get(key)!;
  };
  // Same cold-start prewarm helper as the server gateway.
  prewarmDocumentFacts(document, places, routes, factKey);
  const statusEvents: BrowserPlanResult['statusEvents'] = [];
  const mapEnabled = hasMap(config);
  // Limit actual HTTP attempts (including retries, geocoding and weather fan-out), not only top-level tools.
  const httpSlots = createSemaphore(3);
  const pace = createAmapPacer(3);
  const mapClient: AmapClientConfig = {
    key: config.amapKey,
    fetchImpl: (input, init) => {
      const requestSignal = init?.signal ?? signal;
      return httpSlots.run(requestSignal, async () => {
        await pace(requestSignal);
        requestSignal.throwIfAborted();
        return fetch(input, init);
      });
    },
  };
  // One run (including repair) lasts < 3 minutes, shorter than any map TTL. Don't retain data across credentials/trips.
  const cache = new Map<string, Promise<unknown>>();
  const mapCap = mode === 'generate' ? 100 : 40;
  let mapCalls = 0;
  let failure: Error | undefined;
  async function lookup<T>(params: readonly unknown[], request: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    const key = JSON.stringify(params);
    const cached = cache.get(key);
    if (cached) return cached as Promise<T>;
    if (++mapCalls > mapCap) { failure = new Error('REQUEST_CAP'); throw failure; }
    const pending = request();
    cache.set(key, pending);
    try { const value = await pending; failure = undefined; return value; }
    catch (error) { cache.delete(key); failure = error as Error; throw error; }
  }
  try {
    const result = await runPlanner({
      document, mode, places, routes, signal, hasMapProvider: mapEnabled,
      history: options.history,
      prompt: prompt + (mapEnabled ? '' : '\n没有地图连接，只调整已有活动，不编造新地点。'),
      onStatus: (status, message) => {
        statusEvents.push({ status, message, at: new Date().toISOString() });
        onStatus(message);
      },
      onEvent: event => { if (event.type === 'clarification') options.onClarification?.(event); },
      searchPlaces: async (city, query) => mapEnabled
        ? lookup(['places', city.trim(), query.trim()], () => searchPlaces(mapClient, city.trim(), query.trim(), signal)) : [],
      searchNearby: async (city, center, radius, query) => mapEnabled
        ? lookup(['nearby', city, center.id, center.coordinate, radius, query], () => searchNearbyPlaces(mapClient, city, center, radius, query, signal)) : [],
      estimateRoutes: async (from, to, routeMode, date, _, time) => {
        if (!mapEnabled) return [];
        const departure = transitDeparture(routeMode, time);
        return lookup(['route', from.id, from.coordinate, to.id, to.coordinate, routeMode, date, departure],
          () => estimateRoutesAmap(mapClient, from, to, routeMode, date, departure, document.request.city, signal));
      },
      getPlaceDetails: async (place) => mapEnabled
        ? lookup(['detail', place.id], () => getPlaceDetails(mapClient, place, signal)) : place,
      getWeather: async (city): Promise<WeatherSummary> => {
        if (!mapEnabled) throw new Error('WEATHER_UNAVAILABLE');
        return lookup(['weather', city.trim()], () => fetchWeather(mapClient, city.trim(), signal));
      },
    }, { apiKey: config.apiKey, baseURL: config.baseURL, modelId: config.model, maxRetries: 2,
      fetch: async (input, init) => {
        // Return raw Response objects (including 429/5xx) so AI SDK maxRetries retries HTTP status codes
        // with backoff; only transport-level failures throw here. Successful attempts clear stale `failure`.
        try {
          const headers = new Headers(input instanceof Request ? input.headers : undefined);
          new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
          if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
          headers.set('Authorization', 'Bearer ' + config.apiKey);
          const response = await fetch(input, {
            ...init, method: init?.method ?? 'POST', headers,
            signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
            redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
          });
          failure = undefined;
          return response;
        } catch (error) {
          if (signal.aborted) throw error;
          const networkFailure = new NetworkError();
          failure = networkFailure;
          throw networkFailure;
        }
      },
    }, factKey, {
      onText,
      onTool: (name, phase) => { if (phase !== 'result' && Object.hasOwn(TOOL_LABELS, name)) onStatus(TOOL_LABELS[name]!); },
    });
    if (failure && !result.proposal.changes.length && !result.clarifications.length) throw failure;
    return { proposal: result.proposal, validation: result.validation, alternatives: result.alternatives,
      reply: result.reply, clarifications: result.clarifications, usage: result.usage,
      trace: Array.isArray(result.trace) ? result.trace : [], statusEvents };
  } catch (error) {
    if (signal.aborted) throw new Error('模型请求超时或已取消。');
    // `failure` is cleared on every successful model/map call, so it is only the latest unresolved failure
    // (e.g. NetworkError needed for CORS diagnosis), never a stale error after a successful retry.
    const cause = failure ?? error;
    if (cause instanceof ConnectionIssue || cause instanceof Error) throw cause;
    throw new Error('模型未返回完整提案，请检查流式输出与工具调用支持。');
  }
}
