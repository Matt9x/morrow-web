import { RouteFactSchema, type PlaceCandidate, type RouteFact } from '@morrow/web-core';
import { AmapError } from './errors.ts';
import { requestAmap, type AmapClientConfig } from './client.ts';
import { resolveCityCode } from './poi.ts';

export type RouteMode = 'walk' | 'transit' | 'drive';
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
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed) : null;
}
function decimal(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}
function secondsToMinutes(value: unknown): number | null {
  const seconds = numeric(value);
  return seconds === null ? null : Math.ceil(seconds / 60);
}
function sumComplete(values: unknown[], convert: (value: unknown) => number | null = numeric): number | null {
  if (!values.length) return null;
  const parsed = values.map(convert);
  if (parsed.some(value => value === null)) return null;
  return parsed.reduce<number>((sum, value) => sum + value!, 0);
}
function segment(name: unknown, mode: NonNullable<RouteFact['segments']>[number]['mode'], distance: unknown, duration: unknown) {
  return { mode, name: text(name, 300) ?? '未识别交通分段', distanceMeters: numeric(distance), durationMinutes: secondsToMinutes(duration) };
}
function transitSegments(rawSegments: AmapRecord[]): NonNullable<RouteFact['segments']> {
  const result: NonNullable<RouteFact['segments']> = [];
  for (const item of rawSegments) {
    const walking = record(item.walking) ?? record(item.walk);
    if (walking) {
      const steps = Array.isArray(walking.steps) ? walking.steps.map(record).filter((step): step is AmapRecord => Boolean(step)) : [];
      result.push(segment('步行接驳', 'walk', steps.length ? sumComplete(steps.map(step => step.distance)) : walking.distance,
        steps.length ? sumComplete(steps.map(step => step.duration)) : walking.duration));
    }
    const bus = record(item.bus);
    if (bus) {
      const entries = Array.isArray(bus.buslines)
        ? bus.buslines.map(record).filter((entry): entry is AmapRecord => Boolean(entry))
        : Array.isArray(bus.steps) ? bus.steps.flatMap(step => {
          const current = record(step);
          if (!current) return [];
          if (Array.isArray(current.buslines)) return current.buslines.map(record).filter((entry): entry is AmapRecord => Boolean(entry));
          return [current];
        }) : [];
      const name = entries.map(entry => text(entry.name, 150)).filter(Boolean).join(' / ') || text(entries[0]?.instruction ?? bus.name, 300);
      result.push(segment(name ?? '公交线路', 'bus', entries.length ? sumComplete(entries.map(entry => entry.distance)) : bus.distance,
        entries.length ? sumComplete(entries.map(entry => entry.duration)) : bus.duration));
    }
    const railway = record(item.railway);
    if (railway) {
      const railwayType = text(railway.type, 20) ?? '';
      const railwayMode = /^20(1[0-8])$/.test(railwayType) ? 'unknown' : 'subway';
      const entries = Array.isArray(railway.steps) ? railway.steps.map(record).filter((entry): entry is AmapRecord => Boolean(entry)) : [railway];
      const name = entries.map(entry => text(entry.name, 150)).filter(Boolean).join(' / ') || text(entries[0]?.instruction ?? railway.name, 300);
      result.push(segment(name ?? '轨道交通', railwayMode, entries.length ? sumComplete(entries.map(entry => entry.distance)) : railway.distance,
        entries.length ? sumComplete(entries.map(entry => entry.duration ?? entry.time)) : railway.duration ?? railway.time));
    }
    if (!walking && !bus && !railway) result.push(segment('未识别交通分段', 'unknown', null, null));
  }
  return result;
}

function fareMinor(path: AmapRecord, segments: AmapRecord[], mode: RouteMode): number | null {
  if (mode === 'transit') {
    const fares = segments.map(item => decimal(record(item.cost)?.transit_fee)).filter((value): value is number => value !== null);
    const rawFare = fares.length ? fares.reduce((sum, fare) => sum + fare, 0)
      : decimal(record(path.cost)?.transit_fee ?? record(path.cost)?.cost);
    return rawFare === null ? null : Math.round(rawFare * 100);
  }
  // Driving route facts only carry tolls (per vehicle), never the full taxi/fuel fare.
  // Never expose tolls as `fareMinor`, or validatePlan would mistake partial cost for known fare.
  return null;
}

function tollsMinor(path: AmapRecord, mode: RouteMode): number | null | undefined {
  if (mode !== 'drive') return undefined;
  const tolls = decimal(record(path.cost)?.tolls);
  return tolls === null ? null : Math.round(tolls * 100);
}

function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year!, month! - 1, day!));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month! - 1 && parsed.getUTCDate() === day;
}

/** Convert canonical HH:MM to AMap v5's required H-MM format (no leading zero on hour, hyphen separator). */
export function amapV5Time(departureTime?: string): string {
  const [hour, minute] = (departureTime ?? '09:00').split(':');
  return `${Number(hour)}-${minute}`;
}

export function routeFromPath(pathValue: unknown, from: PlaceCandidate, to: PlaceCandidate, mode: RouteMode, date: string, departureTime?: string, now = Date.now()): RouteFact | null {
  const path = record(pathValue);
  if (!path) return null;
  const rawSegments = Array.isArray(path.segments) ? path.segments.map(record).filter((item): item is AmapRecord => Boolean(item)) : [];
  let segments: NonNullable<RouteFact['segments']>;
  let walkingMeters: number | null;
  let transfers: number | null;
  if (mode === 'walk') {
    const steps = Array.isArray(path.steps) ? path.steps.map(record).filter((item): item is AmapRecord => Boolean(item)) : [];
    segments = steps.map(step => segment(step.instruction ?? step.road ?? '步行', 'walk', step.distance, step.duration));
    walkingMeters = numeric(path.distance); transfers = 0;
  } else if (mode === 'transit') {
    segments = transitSegments(rawSegments);
    walkingMeters = segments.some(item => item.mode === 'walk') ? sumComplete(segments.filter(item => item.mode === 'walk').map(item => item.distanceMeters)) : null;
    const transitCount = rawSegments.reduce((count, item) => count + Number(Boolean(item.bus)) + Number(Boolean(item.railway)), 0);
    transfers = transitCount ? Math.max(0, transitCount - 1) : null;
  } else {
    const steps = Array.isArray(path.steps) ? path.steps.map(record).filter((item): item is AmapRecord => Boolean(item)) : [];
    segments = steps.map(step => segment(step.instruction ?? step.road ?? '未识别驾驶路段', 'unknown', step.distance, step.duration));
    walkingMeters = null; transfers = 0;
  }
  const route: RouteFact = {
    fromPlaceId: from.id, toPlaceId: to.id,
    ...(mode === 'transit' ? { departureTime: departureTime ?? '09:00' } : {}),
    mode, distanceMeters: numeric(path.distance),
    durationMinutes: secondsToMinutes(record(path.cost)?.duration) ?? secondsToMinutes(path.duration),
    walkingMeters, transfers, fareMinor: fareMinor(path, rawSegments, mode),
    ...(mode === 'drive' ? { tollsMinor: tollsMinor(path, mode) } : {}),
    segments,
    provenance: 'AMAP', retrievedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 30 * 60 * 1000).toISOString(), applicableDate: date, estimated: false,
  };
  const parsed = RouteFactSchema.safeParse(route);
  return parsed.success ? parsed.data as RouteFact : null;
}

export type EstimateRoutesOptions = {
  mode: RouteMode; date: string; departureTime?: string; signal: AbortSignal;
  resolveCityCode?: (place: PlaceCandidate, signal: AbortSignal) => Promise<string>;
  maxAlternatives?: number;
};

/** Shared AMap v5 route estimator used by both the browser adapter and planner-api. Returns up to 3 alternatives. */
export async function estimateRoutes(
  client: AmapClientConfig,
  from: PlaceCandidate,
  to: PlaceCandidate,
  options: EstimateRoutesOptions,
): Promise<RouteFact[]> {
  const { mode, date, signal } = options;
  if (!['walk', 'transit', 'drive'].includes(mode) || !validDate(date)) throw new AmapError('INVALID_INPUT');
  if (mode === 'transit' && options.departureTime !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(options.departureTime)) throw new AmapError('INVALID_INPUT');
  if (!from?.coordinate || !to?.coordinate) throw new AmapError('PLACE_COORDINATE_UNKNOWN');

  const endpoint = mode === 'walk' ? '/v5/direction/walking' : mode === 'drive' ? '/v5/direction/driving' : '/v5/direction/transit/integrated';
  const params: Record<string, string | undefined> = {
    origin: `${from.coordinate.longitude},${from.coordinate.latitude}`,
    destination: `${to.coordinate.longitude},${to.coordinate.latitude}`,
    show_fields: 'cost',
  };
  if (mode === 'transit') {
    const resolver = options.resolveCityCode ?? ((place: PlaceCandidate, sig: AbortSignal) => resolveCityCode(client, place, sig));
    let fromCode: string; let toCode: string;
    try { fromCode = await resolver(from, signal); toCode = await resolver(to, signal); }
    catch (error) { if (error instanceof AmapError && error.code !== 'CITY_CODE_UNKNOWN') throw error; throw new AmapError('CITY_CODE_UNKNOWN'); }
    if (!fromCode || !toCode) throw new AmapError('CITY_CODE_UNKNOWN');
    params.city1 = fromCode; params.city2 = toCode; params.date = date; params.time = amapV5Time(options.departureTime);
  }
  const body = await requestAmap(client, endpoint, params, signal);
  const routeBody = record(body.route);
  const candidates = mode === 'transit' ? routeBody?.transits : routeBody?.paths;
  if (!Array.isArray(candidates) || !candidates.length) return [];
  const now = client.now?.() ?? Date.now();
  const limit = Math.min(3, Math.max(1, options.maxAlternatives ?? 3));
  return candidates.slice(0, limit).flatMap(path => {
    const parsed = routeFromPath(path, from, to, mode, date, options.departureTime, now);
    return parsed ? [parsed] : [];
  });
}
