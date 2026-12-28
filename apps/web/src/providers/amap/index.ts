import type { PlaceCandidate, RouteFact } from '@morrow/web-core';
import { ConnectionIssue } from '../../connections/diagnostics';

const API = 'https://restapi.amap.com';
export { API as amapOrigin };
const PLACE_TTL_MS = 24 * 60 * 60 * 1000;
const ROUTE_TTL_MS = 30 * 60 * 1000;
const DEPARTURE_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A fetch-level failure, including browser CORS rejection. The message is safe to show to users. */
export class NetworkError extends Error {
  constructor() {
    super('网络连接失败，请检查网络或浏览器跨域（CORS）设置。');
    this.name = 'NetworkError';
  }
}

type RouteMode = 'walk' | 'transit' | 'drive';
type AmapRecord = Record<string, unknown>;

function record(value: unknown): AmapRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as AmapRecord : null;
}

function text(value: unknown, limit = 300): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : null;
}

function numeric(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const result = Number(value);
  return Number.isFinite(result) && result >= 0 ? Math.round(result) : null;
}

function decimal(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const result = Number(value);
  return Number.isFinite(result) && result >= 0 ? result : null;
}

function coordinate(value: unknown): PlaceCandidate['coordinate'] {
  if (typeof value !== 'string') return null;
  const parts = value.split(',');
  if (parts.length !== 2 || !parts.every((part) => part.trim())) return null;
  const longitude = Number(parts[0]);
  const latitude = Number(parts[1]);
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) return null;
  return { latitude, longitude, crs: 'GCJ-02' };
}

function validateKey(key: string): void {
  if (typeof key !== 'string' || !key.trim()) throw new Error('高德地图服务未配置。');
}

function validateResponse(data: unknown): AmapRecord {
  const body = record(data);
  if (!body) throw new Error('高德地图返回了无法读取的数据。');
  if (body.status !== '1') {
    const infoCode = String(body.infocode ?? '');
    if (['10001', '10002', '10005', '10006', '10008', '10009', '10010', '10011', '10012', '10013', '10014', '10015', '10016'].includes(infoCode)) {
      throw new ConnectionIssue('auth', '高德地图 Key 配置无效或未获当前服务授权。');
    }
    if (['10003', '10004', '10017', '10020'].includes(infoCode)) {
      throw new ConnectionIssue('quota', '高德地图请求额度或频率受限，请检查配额后重试。');
    }
    throw new Error('高德地图暂时无法提供结果。');
  }
  return body;
}

async function request(url: URL, signal: AbortSignal): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, { method: 'GET', signal, headers: { accept: 'application/json' }, mode: 'cors', credentials: 'omit',
      redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer' });
  } catch {
    if (signal.aborted) throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError');
    throw new NetworkError();
  }
  if (response.status === 401 || response.status === 403) throw new ConnectionIssue('auth', '高德地图密钥无效或未获当前服务授权。');
  if (!response.ok) throw new ConnectionIssue('endpoint', '高德地图暂时无法提供结果。');
  try {
    return await response.json() as unknown;
  } catch {
    throw new Error('高德地图返回了无法读取的数据。');
  }
}

function addKey(url: URL, key: string): URL {
  url.searchParams.set('key', key.trim());
  return url;
}

export async function searchPlaces(key: string, city: string, query: string, signal: AbortSignal): Promise<PlaceCandidate[]> {
  validateKey(key);
  const cleanCity = city.trim();
  const cleanQuery = query.trim();
  if (!cleanCity || cleanCity.length > 100 || !cleanQuery || cleanQuery.length > 200) throw new Error('请提供城市和简短的地点名称。');

  const url = addKey(new URL('/v3/place/text', API), key);
  url.searchParams.set('city', cleanCity);
  url.searchParams.set('keywords', cleanQuery);
  url.searchParams.set('offset', '10');
  url.searchParams.set('page', '1');
  url.searchParams.set('extensions', 'base');
  const body = validateResponse(await request(url, signal));
  if (!Array.isArray(body.pois)) throw new Error('高德地图返回了无法读取的数据。');

  const now = Date.now();
  const retrievedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + PLACE_TTL_MS).toISOString();
  return body.pois.slice(0, 10).flatMap((value): PlaceCandidate[] => {
    const poi = record(value);
    const id = text(poi?.id, 120);
    const name = text(poi?.name, 200);
    if (!id || !name) return [];
    return [{
      id,
      name,
      coordinate: coordinate(poi?.location),
      address: text(poi?.address, 500),
      adcode: text(poi?.adcode, 20),
      ...(/^\d{2,6}$/.test(text(poi?.citycode, 12) ?? '') ? { citycode: text(poi?.citycode, 12)! } : {}),
      provenance: 'AMAP',
      retrievedAt,
      expiresAt,
      applicableDate: null,
      estimated: false,
    }];
  });
}

function secondsToMinutes(value: unknown): number | null {
  const seconds = numeric(value);
  return seconds === null ? null : Math.ceil(seconds / 60);
}

function sumComplete(values: unknown[], convert: (value: unknown) => number | null = numeric): number | null {
  if (!values.length) return null;
  const parsed = values.map(convert);
  if (parsed.some((value) => value === null)) return null;
  return parsed.reduce<number>((sum, value) => sum + value!, 0);
}

function segment(name: unknown, mode: NonNullable<RouteFact['segments']>[number]['mode'], distance: unknown, duration: unknown) {
  return {
    mode,
    name: text(name, 300) ?? '未识别交通分段',
    distanceMeters: numeric(distance),
    durationMinutes: secondsToMinutes(duration),
  };
}

function transitSegments(rawSegments: unknown[]): NonNullable<RouteFact['segments']> {
  const result: NonNullable<RouteFact['segments']> = [];
  for (const value of rawSegments) {
    const item = record(value);
    if (!item) continue;

    const walking = record(item.walking) ?? record(item.walk);
    if (walking) {
      const steps = Array.isArray(walking.steps) ? walking.steps.map(record).filter((step): step is AmapRecord => Boolean(step)) : [];
      result.push(segment('步行接驳', 'walk', steps.length ? sumComplete(steps.map((step) => step.distance)) : walking.distance,
        steps.length ? sumComplete(steps.map((step) => step.duration), numeric) : walking.duration));
    }

    const bus = record(item.bus);
    if (bus) {
      const entries = Array.isArray(bus.buslines)
        ? bus.buslines.map(record).filter((entry): entry is AmapRecord => Boolean(entry))
        : Array.isArray(bus.steps) ? bus.steps.flatMap((step) => {
          const current = record(step);
          if (!current) return [];
          if (Array.isArray(current.buslines)) return current.buslines.map(record).filter((entry): entry is AmapRecord => Boolean(entry));
          return [current];
        }) : [];
      const name = entries.map((entry) => text(entry.name, 150)).filter(Boolean).join(' / ') || text(entries[0]?.instruction ?? bus.name, 300);
      result.push(segment(name ?? '公交线路', 'bus', entries.length ? sumComplete(entries.map((entry) => entry.distance)) : bus.distance,
        entries.length ? sumComplete(entries.map((entry) => entry.duration), numeric) : bus.duration));
    }

    const railway = record(item.railway);
    if (railway) {
      const railwayType = text(railway.type, 20) ?? '';
      const railwayMode = /^20(1[0-8])$/.test(railwayType) ? 'unknown' : 'subway';
      const entries = Array.isArray(railway.steps) ? railway.steps.map(record).filter((entry): entry is AmapRecord => Boolean(entry)) : [railway];
      const name = entries.map((entry) => text(entry.name, 150)).filter(Boolean).join(' / ') || text(entries[0]?.instruction ?? railway.name, 300);
      result.push(segment(name ?? '轨道交通', railwayMode, entries.length ? sumComplete(entries.map((entry) => entry.distance)) : railway.distance,
        entries.length ? sumComplete(entries.map((entry) => entry.duration ?? entry.time), numeric) : railway.duration ?? railway.time));
    }

    if (!walking && !bus && !railway) result.push(segment('未识别交通分段', 'unknown', null, null));
  }
  return result;
}

function fareMinor(path: AmapRecord, segments: AmapRecord[], mode: RouteMode): number | null {
  if (mode !== 'transit') return null;
  const fares = segments.map((item) => decimal(record(item.cost)?.transit_fee)).filter((value): value is number => value !== null);
  const rawFare = fares.length ? fares.reduce((sum, fare) => sum + fare, 0)
    : decimal(record(path.cost)?.transit_fee ?? record(path.cost)?.cost);
  return rawFare === null ? null : Math.round(rawFare * 100);
}

function routeFromPath(pathValue: unknown, from: PlaceCandidate, to: PlaceCandidate, mode: RouteMode, date: string, departureTime?: string): RouteFact {
  const path = record(pathValue);
  if (!path) throw new Error('高德地图返回了无法读取的数据。');
  const rawSegments = Array.isArray(path.segments) ? path.segments.map(record).filter((item): item is AmapRecord => Boolean(item)) : [];
  let segments: NonNullable<RouteFact['segments']> | undefined;
  let walkingMeters: number | null;
  let transfers: number | null;

  if (mode === 'walk') {
    const steps = Array.isArray(path.steps) ? path.steps.map(record).filter((item): item is AmapRecord => Boolean(item)) : [];
    segments = steps.map((step) => segment(step.instruction ?? step.road ?? '步行', 'walk', step.distance, step.duration));
    walkingMeters = numeric(path.distance);
    transfers = 0;
  } else if (mode === 'transit') {
    segments = transitSegments(rawSegments);
    walkingMeters = segments.some((item) => item.mode === 'walk')
      ? sumComplete(segments.filter((item) => item.mode === 'walk').map((item) => item.distanceMeters)) : null;
    const transitCount = rawSegments.reduce((count, item) => count + Number(Boolean(item.bus)) + Number(Boolean(item.railway)), 0);
    transfers = transitCount ? Math.max(0, transitCount - 1) : null;
  } else {
    const steps = Array.isArray(path.steps) ? path.steps.map(record).filter((item): item is AmapRecord => Boolean(item)) : [];
    segments = steps.map((step) => segment(step.instruction ?? step.road ?? '未识别驾驶路段', 'unknown', step.distance, step.duration));
    walkingMeters = null;
    transfers = 0;
  }

  const now = Date.now();
  const route: RouteFact = {
    fromPlaceId: from.id,
    toPlaceId: to.id,
    ...(mode === 'transit' ? { departureTime: departureTime ?? '09:00' } : {}),
    mode,
    distanceMeters: numeric(path.distance),
    durationMinutes: secondsToMinutes(record(path.cost)?.duration) ?? secondsToMinutes(path.duration),
    walkingMeters,
    transfers,
    fareMinor: fareMinor(path, rawSegments, mode),
    segments,
    provenance: 'AMAP',
    retrievedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ROUTE_TTL_MS).toISOString(),
    applicableDate: date,
    estimated: false,
  };
  return route;
}

function validDate(value: string): boolean {
  if (!CALENDAR_DATE.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year!, month! - 1, day!));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month! - 1 && parsed.getUTCDate() === day;
}

export async function estimateRoute(
  key: string,
  from: PlaceCandidate,
  to: PlaceCandidate,
  mode: RouteMode,
  date: string,
  departureTime: string | undefined,
  _city: string,
  signal: AbortSignal,
): Promise<RouteFact> {
  validateKey(key);
  if (!['walk', 'transit', 'drive'].includes(mode) || !validDate(date)) throw new Error('路线日期或交通方式无效。');
  if (mode === 'transit' && departureTime !== undefined && !DEPARTURE_TIME.test(departureTime)) throw new Error('请使用 HH:MM 格式的出发时间。');
  if (!from?.coordinate || !to?.coordinate) throw new Error('地点坐标未知，请重新搜索地点。');

  const endpoint = mode === 'walk' ? '/v5/direction/walking' : mode === 'drive' ? '/v5/direction/driving' : '/v5/direction/transit/integrated';
  const url = addKey(new URL(endpoint, API), key);
  url.searchParams.set('origin', `${from.coordinate.longitude},${from.coordinate.latitude}`);
  url.searchParams.set('destination', `${to.coordinate.longitude},${to.coordinate.latitude}`);
  if (mode === 'transit') {
    const fromCityCode = from.citycode?.trim();
    const toCityCode = to.citycode?.trim();
    if (!fromCityCode || !toCityCode) throw new Error('地点缺少高德公交城市代码，请重新搜索地点。');
    url.searchParams.set('city1', fromCityCode);
    url.searchParams.set('city2', toCityCode);
    url.searchParams.set('date', date);
    const [hour, minute] = (departureTime ?? '09:00').split(':');
    url.searchParams.set('time', `${Number(hour)}-${minute}`);

  }

  url.searchParams.set('show_fields', 'cost');
  const body = validateResponse(await request(url, signal));
  const routeBody = record(body.route);
  const candidates = mode === 'transit' ? routeBody?.transits : routeBody?.paths;
  if (!Array.isArray(candidates) || !candidates.length) throw new Error('高德地图没有返回可用路线。');
  return routeFromPath(candidates[0], from, to, mode, date, departureTime);
}
