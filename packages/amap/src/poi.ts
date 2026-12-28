import { PlaceCandidateSchema, type IndoorOutdoor, type PlaceCandidate } from '@morrow/web-core';
import { AmapError, classifyAmapFailure } from './errors.ts';
import { placeTtlMs, requestAmap, type AmapClientConfig } from './client.ts';

type AmapRecord = Record<string, unknown>;

function record(value: unknown): AmapRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as AmapRecord : null;
}
function text(value: unknown, limit = 300): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : null;
}
function numberOrNull(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}
function coordinate(value: unknown): PlaceCandidate['coordinate'] {
  if (typeof value !== 'string') return null;
  const parts = value.split(',');
  if (parts.length !== 2 || !parts.every(part => part.trim())) return null;
  const longitude = Number(parts[0]); const latitude = Number(parts[1]);
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) return null;
  return { latitude, longitude, crs: 'GCJ-02' };
}

export function classifyIndoorOutdoor(category: string | null, typecode: string | null, name: string): IndoorOutdoor {
  const label = `${name} ${category ?? ''}`;
  if (/茶室|咖啡|餐厅|饭店|火锅|餐饮|小吃|室内|展馆|博物馆|美术馆|展览馆|剧院|影院|影城|商场|购物中心|书店|图书馆|文化馆|室内游乐/.test(label) ||
      /^(05|06|1401|141)/.test(typecode ?? '')) return 'indoor';
  if (/公园|广场|山|湖|森林|湿地|户外|徒步|露营|自然风景|风景名胜/.test(label) || /^(11|110)/.test(typecode ?? '')) return 'outdoor';
  if (/古镇|老街|街区|主题乐园|动物园|乐园/.test(label)) return 'mixed';
  return 'unknown';
}

function parsePoi(value: unknown, city: string, now: number, distanceOverride?: number | null): PlaceCandidate | null {
  const poi = record(value);
  const id = text(poi?.id, 120);
  const name = text(poi?.name, 200);
  if (!id || !name) return null;
  const biz = record(poi?.biz_ext) ?? {};
  const category = text(poi?.type, 300);
  const typecode = text(poi?.typecode, 30);
  const citycodeRaw = text(poi?.citycode, 12);
  const citycode = citycodeRaw && /^\d{2,6}$/.test(citycodeRaw) ? citycodeRaw : undefined;
  const openingHoursText = text(biz.opentime, 500) ?? text(biz.opentime2, 500) ?? text(poi?.opentime, 500) ?? text(poi?.open_time, 500);
  const costYuan = numberOrNull(biz.cost);
  const averageCostMinor = costYuan === null ? null : Math.round(costYuan * 100);
  const dist = distanceOverride !== undefined ? distanceOverride : numberOrNull(poi?.distance);
  const candidate: PlaceCandidate = {
    id, name,
    coordinate: coordinate(poi?.location),
    address: text(poi?.address, 500),
    adcode: text(poi?.adcode, 20),
    ...(citycode ? { citycode } : {}),
    city: text(poi?.cityname, 100) ?? (city || null),
    category,
    typecode,
    ...(openingHoursText ? { openingHoursText } : {}),
    ...(averageCostMinor !== null ? { averageCostMinor } : {}),
    indoorOutdoor: classifyIndoorOutdoor(category, typecode, name),
    ...(dist !== null && dist !== undefined ? { distanceMeters: Math.round(dist) } : {}),
    provenance: 'AMAP',
    retrievedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + placeTtlMs()).toISOString(),
    applicableDate: null,
    estimated: false,
  };
  const parsed = PlaceCandidateSchema.safeParse(candidate);
  return parsed.success ? parsed.data as PlaceCandidate : null;
}

export type TextSearchOptions = {
  city: string; query: string; signal: AbortSignal;
  types?: string; cityLimit?: boolean; offset?: number; extensions?: 'base' | 'all';
};

export async function searchPlacesText(client: AmapClientConfig, options: TextSearchOptions): Promise<PlaceCandidate[]> {
  const city = options.city.trim(); const query = options.query.trim();
  if (!city || city.length > 100 || !query || query.length > 200) throw new AmapError('INVALID_INPUT');
  const body = await requestAmap(client, '/v3/place/text', {
    city, keywords: query, offset: Math.min(25, Math.max(1, options.offset ?? 10)), page: 1,
    extensions: options.extensions ?? 'all', citylimit: options.cityLimit ? 'true' : undefined,
    types: options.types,
  }, options.signal);
  if (!Array.isArray(body.pois)) throw new AmapError('MAP_BAD_RESPONSE');
  const now = client.now?.() ?? Date.now();
  return body.pois.slice(0, Math.min(10, options.offset ?? 10)).flatMap(poi => {
    const parsed = parsePoi(poi, city, now);
    return parsed ? [parsed] : [];
  });
}

export async function searchPlacesAround(
  client: AmapClientConfig,
  options: { city?: string; longitude: number; latitude: number; radiusMeters: number; query?: string; types?: string; signal: AbortSignal },
): Promise<PlaceCandidate[]> {
  if (!Number.isFinite(options.longitude) || !Number.isFinite(options.latitude) ||
      !Number.isFinite(options.radiusMeters) || options.radiusMeters < 50 || options.radiusMeters > 50_000) throw new AmapError('INVALID_INPUT');
  const body = await requestAmap(client, '/v3/place/around', {
    location: `${options.longitude},${options.latitude}`, radius: Math.round(options.radiusMeters),
    keywords: options.query?.trim() || undefined, types: options.types, city: options.city?.trim() || undefined,
    offset: 10, page: 1, extensions: 'all', sortrule: 'distance',
  }, options.signal);
  if (!Array.isArray(body.pois)) throw new AmapError('MAP_BAD_RESPONSE');
  const now = client.now?.() ?? Date.now();
  return body.pois.slice(0, 10).flatMap(poi => {
    const parsed = parsePoi(poi, options.city?.trim() ?? '', now);
    return parsed ? [parsed] : [];
  });
}

export async function getPlaceDetail(client: AmapClientConfig, id: string, signal: AbortSignal, fallback?: PlaceCandidate): Promise<PlaceCandidate> {
  const cleanId = id.trim();
  if (!cleanId || cleanId.length > 120) throw new AmapError('INVALID_INPUT');
  const body = await requestAmap(client, '/v3/place/detail', { id: cleanId, extensions: 'all' }, signal);
  if (!Array.isArray(body.pois)) throw new AmapError('MAP_BAD_RESPONSE');
  const now = client.now?.() ?? Date.now();
  const parsed = parsePoi(body.pois[0], fallback?.city ?? '', now);
  if (!parsed) {
    if (fallback) return fallback;
    throw new AmapError('MAP_UPSTREAM');
  }
  return { ...fallback, ...parsed, citycode: parsed.citycode ?? fallback?.citycode };
}

/** Resolve a 4-digit AMap citycode from coordinates (regeo) or adcode (district), never from adcode string substitution. */
export async function resolveCityCode(client: AmapClientConfig, place: PlaceCandidate, signal: AbortSignal): Promise<string> {
  if (place.citycode && /^\d{2,6}$/.test(place.citycode)) return place.citycode;
  if (place.coordinate) {
    const body = await requestAmap(client, '/v3/geocode/regeo', {
      location: `${place.coordinate.longitude},${place.coordinate.latitude}`, extensions: 'base', radius: 1000,
    }, signal);
    const regeo = record(body.regeocode);
    const component = record(regeo?.addressComponent);
    const raw = Array.isArray(component?.citycode) ? component?.citycode[0] : component?.citycode;
    const code = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
    if (/^\d{2,6}$/.test(code)) return code;
  }
  if (place.adcode) {
    const body = await requestAmap(client, '/v3/config/district', { keywords: place.adcode, subdistrict: 0 }, signal);
    const districts = Array.isArray(body.districts) ? body.districts : [];
    const raw = record(districts[0])?.citycode;
    const code = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
    if (/^\d{2,6}$/.test(code)) return code;
  }
  throw new AmapError('CITY_CODE_UNKNOWN');
}

export type WeatherForecast = {
  date: string; dayWeather: string; nightWeather: string; dayTemp: number | null; nightTemp: number | null;
  dayWind: string; nightWind: string; dayPower: string; nightPower: string;
};
export type WeatherSummary = {
  city: string; adcode: string | null; reportTime: string | null; retrievedAt: string;
  forecasts: WeatherForecast[];
  live: { weather: string; temperature: number | null; windDirection: string; windPower: string; humidity: string | null } | null;
  rainExpected: boolean;
};

export async function getWeather(client: AmapClientConfig, city: string, signal: AbortSignal): Promise<WeatherSummary> {
  const cleanCity = city.trim();
  if (!cleanCity || cleanCity.length > 100) throw new AmapError('INVALID_INPUT');
  const body = await requestAmap(client, '/v3/weather/weatherInfo', { city: cleanCity, extensions: 'all' }, signal);
  const now = client.now?.() ?? Date.now();
  const retrievedAt = new Date(now).toISOString();
  const rawForecasts = Array.isArray(body.forecasts) ? body.forecasts : [];
  const forecasts: WeatherForecast[] = [];
  for (const raw of rawForecasts) {
    const entry = record(raw);
    for (const item of Array.isArray(entry?.casts) ? entry!.casts : []) {
      const cast = record(item);
      if (!cast) continue;
      forecasts.push({
        date: String(cast.date ?? ''), dayWeather: String(cast.dayweather ?? ''), nightWeather: String(cast.nightweather ?? ''),
        dayTemp: numberOrNull(cast.daytemp), nightTemp: numberOrNull(cast.nighttemp),
        dayWind: String(cast.daywind ?? ''), nightWind: String(cast.nightwind ?? ''),
        dayPower: String(cast.daypower ?? ''), nightPower: String(cast.nightpower ?? ''),
      });
    }
  }
  const liveList = Array.isArray(body.lives) ? body.lives : [];
  const liveRaw = record(liveList[0]);
  const live = liveRaw ? {
    weather: String(liveRaw.weather ?? ''), temperature: numberOrNull(liveRaw.temperature),
    windDirection: String(liveRaw.winddirection ?? ''), windPower: String(liveRaw.windpower ?? ''),
    humidity: text(liveRaw.humidity, 20),
  } : null;
  const rainWords = /雨|雪|雷|冰雹/;
  const rainExpected = forecasts.some(f => rainWords.test(f.dayWeather) || rainWords.test(f.nightWeather)) || Boolean(live && rainWords.test(live.weather));
  if (!forecasts.length && !live) {
    const failure = classifyAmapFailure(body);
    throw failure.code === 'MAP_UPSTREAM' ? new AmapError('MAP_BAD_RESPONSE') : failure;
  }
  return { city: cleanCity, adcode: text((record(rawForecasts[0]) ?? liveRaw)?.adcode, 20), reportTime: text((record(rawForecasts[0]) ?? liveRaw)?.reporttime, 60), retrievedAt, forecasts: forecasts.slice(0, 8), live, rainExpected };
}

export function parseOpeningWindow(hoursText?: string | null): { start: string; end: string } | null {
  if (!hoursText) return null;
  const match = hoursText.match(/([01]?\d|2[0-3]):([0-5]\d)\s*(?:-|–|—|~|～|至)\s*([01]?\d|2[0-3]):([0-5]\d)/);
  if (!match) return null;
  const start = `${match[1]!.padStart(2, '0')}:${match[2]}`;
  const end = `${match[3]!.padStart(2, '0')}:${match[4]}`;
  return start < end ? { start, end } : null;
}

export type DerivedPlaceFacts = {
  costMinor: number | null;
  openingWindow: { start: string; end: string } | null;
  internalWalkMeters: number;
  internalWalkEstimated: true;
  indoorOutdoor: IndoorOutdoor;
  openingHoursText: string | null;
  assumptions: string[];
};

/** Deterministic projection from retrieved AMap POI fields. Cost and opening hours are never invented. */
export function derivePlaceFacts(place: PlaceCandidate): DerivedPlaceFacts {
  const category = place.category ?? '';
  const typecode = place.typecode ?? '';
  const label = `${place.name} ${category}`;
  let internalWalkMeters = 800;
  if (/^(05)|餐|茶室|咖啡|小吃/.test(typecode) || /茶室|咖啡|餐厅|饭店/.test(label)) internalWalkMeters = 200;
  else if (/博物馆|展览馆|美术馆|商场|购物中心/.test(label) || /^(14|06)/.test(typecode)) internalWalkMeters = 800;
  else if (/车站|火车站|机场|航站楼/.test(label) || /^15/.test(typecode)) internalWalkMeters = 400;
  else if (/公园|景区|风景名胜|古镇|乐园/.test(label) || /^(11|10)/.test(typecode)) internalWalkMeters = 1500;
  const openingWindow = parseOpeningWindow(place.openingHoursText);
  const assumptions: string[] = [`场馆内部步行约 ${internalWalkMeters} 米（按 POI 类别估算，未经实地测量）`];
  if (place.averageCostMinor == null) assumptions.push('人均/门票费用未从高德取得，预算项保持待核');
  if (!openingWindow) assumptions.push('高德未返回可解析的每日营业时段；仅可填写用户明确提供的时段');
  else if (place.openingHoursText && /闭馆|休息|节假日/.test(place.openingHoursText)) assumptions.push(`营业说明含特殊闭馆日，请核对出行日：${place.openingHoursText.slice(0, 120)}`);
  return {
    costMinor: place.averageCostMinor ?? null,
    openingWindow,
    internalWalkMeters,
    internalWalkEstimated: true,
    indoorOutdoor: place.indoorOutdoor ?? classifyIndoorOutdoor(place.category ?? null, place.typecode ?? null, place.name),
    openingHoursText: place.openingHoursText ?? null,
    assumptions,
  };
}

export function haversineMeters(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }): number {
  const rad = (deg: number) => deg * Math.PI / 180;
  const dLat = rad(b.latitude - a.latitude); const dLon = rad(b.longitude - a.longitude);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2;
  return Math.round(6_371_000 * 2 * Math.asin(Math.min(1, Math.sqrt(s))));
}
