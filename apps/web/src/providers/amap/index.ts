import {
  AMAP_ORIGIN, AmapError, NetworkError, estimateRoutes, getPlaceDetail, getWeather, searchPlacesAround, searchPlacesText,
  type AmapClientConfig, type RouteMode, type WeatherSummary,
} from '@morrow/amap';
import type { PlaceCandidate, RouteFact } from '@morrow/web-core';
import { ConnectionIssue } from '../../connections/diagnostics';

export { NetworkError };
export const amapOrigin = AMAP_ORIGIN;

type MapAccess = string | Pick<AmapClientConfig, 'key' | 'fetchImpl'>;

function client(access: MapAccess): AmapClientConfig {
  const { key, fetchImpl } = typeof access === 'string' ? { key: access, fetchImpl: undefined } : access;
  if (typeof key !== 'string' || !key.trim()) throw new Error('高德地图服务未配置。');
  return { key: key.trim(), maxRetries: 2, fetchImpl };
}

function mapError(error: unknown): unknown {
  if (error instanceof NetworkError) return error;
  if (!(error instanceof AmapError)) return error;
  if (error.code === 'MAP_NETWORK') return new NetworkError();
  if (error.code === 'MAP_AUTH_FAILED') return new ConnectionIssue('auth', '高德地图 Key 配置无效或未获当前服务授权。');
  if (error.code === 'MAP_QUOTA_EXCEEDED' || error.code === 'MAP_RATE_LIMITED')
    return new ConnectionIssue('quota', '高德地图请求额度或频率受限，请检查配额后重试。');
  if (error.code === 'MAP_UPSTREAM' || error.code === 'MAP_BAD_RESPONSE')
    return new ConnectionIssue('endpoint', '高德地图暂时无法提供结果。');
  return new Error(error.message);
}

export async function searchPlaces(key: MapAccess, city: string, query: string, signal: AbortSignal): Promise<PlaceCandidate[]> {
  try { return await searchPlacesText(client(key), { city, query, signal, extensions: 'all' }); }
  catch (error) { throw mapError(error); }
}

export async function searchNearbyPlaces(
  key: MapAccess, city: string, center: PlaceCandidate, radiusMeters: number, query: string, signal: AbortSignal,
): Promise<PlaceCandidate[]> {
  if (!center.coordinate) throw new Error('周边检索的中心点缺少坐标。');
  try {
    return await searchPlacesAround(client(key), {
      city, longitude: center.coordinate.longitude, latitude: center.coordinate.latitude, radiusMeters, query, signal,
    });
  } catch (error) { throw mapError(error); }
}

export async function getPlaceDetails(key: MapAccess, place: PlaceCandidate, signal: AbortSignal): Promise<PlaceCandidate> {
  try { return await getPlaceDetail(client(key), place.id, signal, place); }
  catch (error) { throw mapError(error); }
}

export async function fetchWeather(key: MapAccess, city: string, signal: AbortSignal): Promise<WeatherSummary> {
  try { return await getWeather(client(key), city, signal); }
  catch (error) { throw mapError(error); }
}

export async function estimateRoutesAmap(
  key: MapAccess, from: PlaceCandidate, to: PlaceCandidate, mode: RouteMode, date: string,
  departureTime: string | undefined, _city: string, signal: AbortSignal,
): Promise<RouteFact[]> {
  try { return await estimateRoutes(client(key), from, to, { mode, date, departureTime, signal, maxAlternatives: 3 }); }
  catch (error) { throw mapError(error); }
}

export async function estimateRoute(
  key: MapAccess, from: PlaceCandidate, to: PlaceCandidate, mode: RouteMode, date: string,
  departureTime: string | undefined, city: string, signal: AbortSignal,
): Promise<RouteFact> {
  const routes = await estimateRoutesAmap(key, from, to, mode, date, departureTime, city, signal);
  if (!routes[0]) throw new Error('高德地图没有返回可用路线。');
  return routes[0];
}
