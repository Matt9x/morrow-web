import type { PlaceCandidate, RouteFact, TripDocument } from '@morrow/web-core';
import { hasMap, hasModel, type Connections } from '../connections/config';
import { estimateRoute, NetworkError, searchPlaces } from './amap';

const completionURL = (config: Connections) => config.baseURL.replace(/\/+$/, '') + '/chat/completions';
const modelFailure = (status: number) => new Error(status === 401 || status === 403 ? '模型鉴权失败，请检查 API Key 与模型权限。'
  : status === 429 ? '模型请求受限，请检查额度或稍后再试。'
  : status === 404 ? '找不到模型，请检查 Base URL 与 Model。'
  : `模型请求失败（HTTP ${status}），请检查模型与接口兼容性。`);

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
  try {
    const results: string[] = [];
    if (hasMap(config)) {
      await searchPlaces(config.amapKey, '杭州', '西湖', signal);
      results.push('高德');
    }
    if (hasModel(config)) {
      const response = await modelFetch(config, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.apiKey },
        body: JSON.stringify({ model: config.model, messages: [{ role: 'user', content: 'Reply OK' }], max_tokens: 4 }),
      }, signal);
      const data = await response.json().catch(() => null);
      if (!data?.choices?.[0]?.message) throw new Error('模型没有返回有效回复，请检查接口格式。');
      results.push('模型');
    }
    return results.join('、') + '连接成功';
  } catch (error) {
    if (signal.aborted) throw new Error('连接测试超时或已取消。');
    if (error instanceof NetworkError) throw new Error(error.message + ' 可改用已配置的本机网关。');
    throw error;
  }
}

export async function planInBrowser(config: Connections, doc: TripDocument, prompt: string, cancel: AbortSignal,
  onText: (text: string) => void, onStatus: (message: string) => void) {
  const { runPlanner } = await import('../../../../services/planner-api/src/planner-engine.ts');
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
  for (const day of doc.core.days) {
    const { anchor, endAnchor, legs } = doc.dayDetails[day.id];
    for (const p of [anchor, endAnchor]) if (p?.provenance === 'AMAP') places.set(p.id, p);
    for (const leg of legs) if (leg.provenance === 'AMAP') routes.set(factKey(leg), leg);
  }
  for (const visit of doc.core.visits) {
    const p = doc.placeDetails[visit.placeId];
    if (p?.provenance === 'AMAP') places.set(p.id, p);
  }
  let mapCalls = 0;
  let failure: Error | undefined;
  async function lookup<T>(request: () => Promise<T>): Promise<T> {
    if (++mapCalls > 20) throw new Error('REQUEST_CAP');
    try { return await request(); }
    catch (error) { failure = error as Error; throw error; }
  }
  try {
    const result = await runPlanner({
      document: doc, mode: doc.core.visits.length ? 'adjust' : 'generate', places, routes, signal,
      prompt: prompt + (hasMap(config) ? '' : '\n没有地图连接，只调整已有活动，不编造新地点。'),
      onStatus: (_, message) => onStatus(message),
      searchPlaces: async (city, query) => hasMap(config) ? lookup(() => searchPlaces(config.amapKey, city, query, signal)) : [],
      estimateRoutes: async (from, to, mode, date, _, time) => hasMap(config)
        ? [await lookup(() => estimateRoute(config.amapKey, from, to, mode, date, time, doc.request.city, signal))] : [],
    }, { apiKey: config.apiKey, baseURL: config.baseURL, modelId: config.model,
      fetch: async (_, init) => {
        try { return await modelFetch(config, init ?? {}, signal); }
        catch (error) { failure = error as Error; throw error; }
      },
    }, factKey, {
      onText,
      onTool: name => onStatus(name === 'search_places' ? '正在查询地点' : name === 'get_route' ? '正在核对交通时段' : '正在校验提案'),
    });
    if (failure) throw failure;
    return result.proposal;
  } catch {
    if (signal.aborted) throw new Error('模型请求超时或已取消。');
    throw failure ?? new Error('模型未返回完整提案，请检查流式输出与工具调用支持。');
  }
}
