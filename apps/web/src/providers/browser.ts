import type { PlanProposal, PlaceCandidate, RouteFact, TripDocument, ValidationResult } from '@morrow/web-core';
import type { WeatherSummary } from '@morrow/amap';
import { hasMap, hasModel, type Connections } from '../connections/config';
import { ConnectionIssue, diagnoseNetwork, modelFailure } from '../connections/diagnostics';
import {
  amapOrigin, estimateRoutesAmap, fetchWeather, getPlaceDetails, NetworkError, searchNearbyPlaces, searchPlaces,
} from './amap';
import type { Clarification, ConversationMessage } from '../../../../services/planner-api/src/planner-engine.ts';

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
};

export type BrowserPlanOptions = {
  history?: ConversationMessage[];
  onClarification?: (item: { question: string; choices: string[]; multi: boolean }) => void;
};

export async function planInBrowser(config: Connections, doc: TripDocument, prompt: string, cancel: AbortSignal,
  onText: (text: string) => void, onStatus: (message: string) => void, options: BrowserPlanOptions = {}): Promise<BrowserPlanResult> {
  const { runPlanner, prewarmDocumentFacts } = await import('../../../../services/planner-api/src/planner-engine.ts');
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(90000)]);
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
  prewarmDocumentFacts(doc, places, routes, factKey);
  let mapCalls = 0;
  let failure: Error | undefined;
  const mapCap = doc.core.visits.length ? 40 : 80;
  async function lookup<T>(request: () => Promise<T>): Promise<T> {
    if (++mapCalls > mapCap) { failure = new Error('REQUEST_CAP'); throw failure; }
    try { const value = await request(); failure = undefined; return value; }
    catch (error) { failure = error as Error; throw error; }
  }
  try {
    const result = await runPlanner({
      document: doc, mode: doc.core.visits.length ? 'adjust' : 'generate', places, routes, signal,
      hasMapProvider: hasMap(config),
      history: options.history,
      prompt: prompt + (hasMap(config) ? '' : '\n没有地图连接，只调整已有活动，不编造新地点。'),
      onStatus: (_, message) => onStatus(message),
      onEvent: event => { if (event.type === 'clarification') options.onClarification?.(event); },
      searchPlaces: async (city, query) => hasMap(config) ? lookup(() => searchPlaces(config.amapKey, city, query, signal)) : [],
      searchNearby: async (city, center, radius, query) => hasMap(config)
        ? lookup(() => searchNearbyPlaces(config.amapKey, city, center, radius, query, signal)) : [],
      estimateRoutes: async (from, to, mode, date, _, time) => hasMap(config)
        ? lookup(() => estimateRoutesAmap(config.amapKey, from, to, mode, date, time, doc.request.city, signal)) : [],
      getPlaceDetails: async (place) => hasMap(config) ? lookup(() => getPlaceDetails(config.amapKey, place, signal)) : place,
      getWeather: async (city): Promise<WeatherSummary> => {
        if (!hasMap(config)) throw new Error('WEATHER_UNAVAILABLE');
        return lookup(() => fetchWeather(config.amapKey, city, signal));
      },
    }, { apiKey: config.apiKey, baseURL: config.baseURL, modelId: config.model, maxRetries: 2,
      fetch: async (input, init) => {
        // Return raw Response objects (including 429/5xx) so AI SDK maxRetries retries HTTP status codes
        // with backoff; only transport-level failures throw here. Successful attempts clear stale `failure`.
        try {
          const response = await fetch(typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url, {
            ...(init ?? {}), method: init?.method ?? 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.apiKey },
            signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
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
      onTool: (name, phase) => { if (phase !== 'result') onStatus(name === 'search_places' ? '正在查询地点' : name === 'search_nearby' ? '正在查询周边' : name === 'get_route' ? '正在核对交通时段' : '正在校验提案'); },
    });
    if (failure && !result.proposal.changes.length && !result.clarifications.length) throw failure;
    return { proposal: result.proposal, validation: result.validation, alternatives: result.alternatives,
      reply: result.reply, clarifications: result.clarifications, usage: result.usage,
      trace: Array.isArray(result.trace) ? result.trace : [] };
  } catch (error) {
    if (signal.aborted) throw new Error('模型请求超时或已取消。');
    // `failure` is cleared on every successful model/map call, so it is only the latest unresolved failure
    // (e.g. NetworkError needed for CORS diagnosis), never a stale error after a successful retry.
    const cause = failure ?? error;
    if (cause instanceof ConnectionIssue || cause instanceof Error) throw cause;
    throw new Error('模型未返回完整提案，请检查流式输出与工具调用支持。');
  }
}
