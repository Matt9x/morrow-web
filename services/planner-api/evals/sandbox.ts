/**
 * Frozen synthetic tool sandbox for family-pilot-v1 Q1–Q6.
 * Never performs network I/O. Route facts carry `provenance: 'AMAP'` purely to satisfy schema/coverage plumbing;
 * reports label them explicitly as frozen synthetic facts (真实模型处理合成题), never live AMap evidence.
 */
import { applyChanges, createTripDocument, localInstant, type PlaceCandidate, type RouteFact, type TripDocument } from '@morrow/web-core';
import type { WeatherSummary } from '@morrow/amap';

const AT = (date: string, hhmm: string) => localInstant(date, hhmm, 'Asia/Shanghai')!;
export const Q1_Q3_CITIES = ['苏州', '嘉兴', '无锡'] as const;

export function buildSandboxPlace(id: string, name: string, city: string, longitude: number, latitude: number, extra: Partial<PlaceCandidate> = {}): PlaceCandidate {
  return {
    id, name, coordinate: { longitude, latitude, crs: 'GCJ-02' }, address: null, adcode: null, city: city, citycode: city === '上海' ? '021' : city === '苏州' ? '0512' : city === '嘉兴' ? '0573' : '0510',
    provenance: 'AMAP', retrievedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 24 * 3600_000).toISOString(),
    applicableDate: null, estimated: false, openingHoursText: '09:00-20:00', averageCostMinor: 3000, ...extra,
  };
}

export function createFrozenSandbox(options: { now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  let withdrawJiaxingTravel = false;
  const calls: Array<{ tool: string; args: unknown }> = [];

  const origin = buildSandboxPlace('origin-sh', '上海人民广场（出发地）', '上海', 121.4737, 31.2304, { indoorOutdoor: 'mixed' });
  const hubs: Record<string, PlaceCandidate> = {
    苏州: buildSandboxPlace('hub-suzhou', '苏州站', '苏州', 120.6108, 31.3305, { category: '交通设施服务;火车站', indoorOutdoor: 'indoor' }),
    嘉兴: buildSandboxPlace('hub-jiaxing', '嘉兴站', '嘉兴', 120.758, 30.77, { category: '交通设施服务;火车站', indoorOutdoor: 'indoor' }),
    无锡: buildSandboxPlace('hub-wuxi', '无锡站', '无锡', 120.302, 31.588, { category: '交通设施服务;火车站', indoorOutdoor: 'indoor' }),
  };
  const cityProfiles: Record<string, { totalGroupCostMinor: number | null; maxDailyWalkMeters: number | null; note: string }> = {
    苏州: { totalGroupCostMinor: 210_000, maxDailyWalkMeters: 3500, note: '全团两日总费用约 2100 元，步行较多一日约 3500 米，代表活动园林与室内展馆' },
    嘉兴: { totalGroupCostMinor: 168_000, maxDailyWalkMeters: 2800, note: '全团两日总费用约 1680 元，步行较多一日约 2800 米，代表活动水乡与茶室' },
    无锡: { totalGroupCostMinor: 228_000, maxDailyWalkMeters: 3900, note: '全团两日总费用约 2280 元，步行较多一日约 3900 米，代表活动滨湖与远山景观' },
  };
  const oneWayDriveMinutes: Record<string, number> = { 'hub-suzhou': 95, 'hub-jiaxing': 85, 'hub-wuxi': 115 };

  // Suzhou repair fixtures on 2026-11-22 (task card dates; freshness comes from retrievedAt/expiresAt).
  const garden = buildSandboxPlace('sz-garden', '园林', '苏州', 120.625, 31.312, { indoorOutdoor: 'outdoor', averageCostMinor: 4000 });
  const lunch = buildSandboxPlace('sz-lunch', '午餐餐厅', '苏州', 120.620, 31.308, { category: '餐饮服务', typecode: '050000', indoorOutdoor: 'indoor', averageCostMinor: 5000 });
  const park = buildSandboxPlace('sz-park', '户外公园', '苏州', 120.619, 31.307, { category: '风景名胜;公园广场', indoorOutdoor: 'outdoor', openingHoursText: '09:00-20:00' });
  const nearMuseum = buildSandboxPlace('sz-near-museum', '近处室内展馆', '苏州', 120.621, 31.309, { category: '科教文化服务;博物馆', typecode: '140100', indoorOutdoor: 'indoor', openingHoursText: '09:00-18:00', averageCostMinor: 4000 });
  const tea = buildSandboxPlace('sz-tea', '室内茶室', '苏州', 120.622, 31.308, { category: '餐饮服务;茶艺馆', typecode: '050100', indoorOutdoor: 'indoor', openingHoursText: '10:00-22:00', averageCostMinor: 6000 });
  const farExhibit = buildSandboxPlace('sz-far-exhibit', '远处特展', '苏州', 120.695, 31.360, { category: '科教文化服务;博物馆', typecode: '140100', indoorOutdoor: 'indoor', openingHoursText: '09:00-17:30', averageCostMinor: 9000 });
  const hotel = buildSandboxPlace('sz-hotel', '苏州住宿酒店', '苏州', 120.618, 31.306, { category: '住宿服务', indoorOutdoor: 'indoor' });
  const station = hubs['苏州']!;
  const allPlaces = [origin, ...Object.values(hubs), garden, lunch, park, nearMuseum, tea, farExhibit, hotel];

  const meta = (date: string) => ({ provenance: 'AMAP' as const, estimated: false, retrievedAt: new Date(now()).toISOString(), expiresAt: new Date(now() + 30 * 60_000).toISOString(), applicableDate: date });

  const isShanghaiHubPair = (a: string, b: string) =>
    (a === origin.id && Object.values(hubs).some(h => h.id === b)) || (b === origin.id && Object.values(hubs).some(h => h.id === a));

  function routeForPair(from: PlaceCandidate, to: PlaceCandidate, mode: 'walk' | 'transit' | 'drive', date: string, departureTime?: string): RouteFact[] {
    if (isShanghaiHubPair(from.id, to.id)) {
      const hubId = from.id === origin.id ? to.id : from.id;
      if (withdrawJiaxingTravel && hubId === hubs['嘉兴']!.id) return []; // Withdrawn fact: never return old 85-minute value.
      const minutes = oneWayDriveMinutes[hubId] ?? 100;
      return [{ ...meta(date), fromPlaceId: from.id, toPlaceId: to.id, mode: 'drive', distanceMeters: minutes * 900, durationMinutes: minutes,
        walkingMeters: 0, transfers: 0, fareMinor: 0, segments: [{ mode: 'unknown', name: '冻结门到门基线', distanceMeters: minutes * 900, durationMinutes: minutes }] }];
    }
    // Local Suzhou legs matching docs/family-pilot/六题与评分.md 替代表 (余程步行 = 13:00 午餐后接驳 + 场馆内部 + 到站接驳).
    // Inbound lunch->option leg walk + option internalWalkMeters + option->station leg walk = table 余程步行 exactly:
    //   park: 100 + 1150 + 150 = 1400; nearMuseum: 100 + 650 + 150 = 900; farExhibit: 150 + 750 + 150 = 1050;
    //   tea: 80 + 120 + 150 = 350; direct lunch->station: 220 (internal 0).
    let minutes = 15;
    let walk = 75;
    if (to.id === station.id) {
      minutes = from.id === farExhibit.id ? 30 : from.id === lunch.id ? 30 : 25;
      walk = from.id === lunch.id ? 220 : 150;
    } else if (from.id === lunch.id) {
      if (to.id === park.id || to.id === nearMuseum.id) walk = 100;
      else if (to.id === farExhibit.id) walk = 150;
      else walk = 80;
    } else if (from.id === station.id) minutes = 30;
    else if (mode === 'walk') minutes = 12;
    const clock = mode === 'transit' ? (departureTime ?? '09:00') : undefined;
    return [{ ...meta(date), fromPlaceId: from.id, toPlaceId: to.id, mode,
      ...(clock ? { departureTime: clock } : {}),
      distanceMeters: 1200, durationMinutes: minutes, walkingMeters: mode === 'drive' ? 0 : walk, transfers: 0,
      fareMinor: mode === 'drive' ? 2000 : 200 }];
  }

  function matchesQuery(place: PlaceCandidate, query: string): boolean {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const tokens = q.split(/[\s,，、]+/).filter(Boolean);
    const label = `${place.name} ${place.category ?? ''} ${place.address ?? ''}`.toLowerCase();
    if (tokens.some(t => label.includes(t))) return true;
    // Generic category intents
    if (/火车站|车站/.test(q)) return /火车站/.test(label);
    if (/展馆|博物馆|室内|展览/.test(q)) return place.indoorOutdoor === 'indoor' && !/餐|茶/.test(label);
    if (/茶室|茶/.test(q)) return place.id === tea.id;
    if (/餐厅|午餐|吃饭/.test(q)) return /餐厅|餐饮/.test(label);
    if (place.city && q.includes(place.city)) return true;
    return false;
  }

  const sandbox = {
    calls,
    setWithdrawJiaxingTravel(value: boolean) { withdrawJiaxingTravel = value; },
    origin, hubs, allPlaces, nearMuseum, tea, farExhibit, park, garden, lunch, hotel, station,
    searchPlaces: async (city: string, query: string, _signal: AbortSignal): Promise<PlaceCandidate[]> => {
      calls.push({ tool: 'search_places', args: { city, query } });
      const cleanCity = city.replace(/市$/, '');
      const exactCity = city === '苏州' || cleanCity === '苏州' ? '苏州' : city === '嘉兴' || cleanCity === '嘉兴' ? '嘉兴' : city === '无锡' || cleanCity === '无锡' ? '无锡' : city === '上海' || cleanCity === '上海' ? '上海' : city;
      const inCity = allPlaces.filter(p => p.city === exactCity);
      const matched = inCity.filter(p => matchesQuery(p, query));
      return matched.length ? matched.slice(0, 10) : inCity.slice(0, 5);
    },
    searchNearby: async (city: string, center: PlaceCandidate, radiusMeters: number, query: string, _signal: AbortSignal): Promise<PlaceCandidate[]> => {
      calls.push({ tool: 'search_nearby', args: { city, center: center.id, radiusMeters, query } });
      const c = center.coordinate;
      if (!c) return [];
      return allPlaces.filter(p => p.city === city && p.coordinate && p.id !== center.id).filter(p => {
        const dx = (p.coordinate!.longitude - c.longitude) * 95_000;
        const dy = (p.coordinate!.latitude - c.latitude) * 111_000;
        const dist = Math.round(Math.hypot(dx, dy));
        return dist <= radiusMeters && matchesQuery(p, query);
      }).map(p => ({ ...p, distanceMeters: 300 })).slice(0, 10);
    },
    estimateRoutes: async (from: PlaceCandidate, to: PlaceCandidate, mode: 'walk' | 'transit' | 'drive', date: string, _signal: AbortSignal, departureTime?: string): Promise<RouteFact[]> => {
      calls.push({ tool: 'estimateRoutes', args: { from: from.id, to: to.id, mode, date, departureTime } });
      return routeForPair(from, to, mode, date, departureTime);
    },
    getWeather: async (city: string, _signal: AbortSignal): Promise<WeatherSummary> => {
      calls.push({ tool: 'get_weather', args: { city } });
      return { city, adcode: '320500', reportTime: '2026-11-22 12:30', retrievedAt: new Date(now()).toISOString(),
        forecasts: [{ date: '2026-11-22', dayWeather: '中雨', nightWeather: '小雨', dayTemp: 18, nightTemp: 12, dayWind: '东风', nightWind: '东风', dayPower: '3', nightPower: '3' }],
        live: { weather: '小雨', temperature: 16, windDirection: '东', windPower: '2', humidity: '80%' }, rainExpected: true };
    },
    getPlaceDetails: async (place: PlaceCandidate, _signal: AbortSignal): Promise<PlaceCandidate> => ({ ...place }),
    getCityProfile: async (city: string) => {
      calls.push({ tool: 'getCityProfile', args: { city } });
      const key = city.replace(/市$/, '');
      return cityProfiles[key] ?? null;
    },
    cityProfiles, oneWayDriveMinutes,
  };
  return sandbox;
}

/** Family-pilot Sunday 2026-11-22 repair document: 4 protected units (Saturday unit, garden, lunch, fixed 16:30 train). */
export function buildRepairDocument(sandbox: ReturnType<typeof createFrozenSandbox>): TripDocument {
  const nowIso = new Date().toISOString();
  const day1Date = '2026-11-21'; const day2Date = '2026-11-22';
  const base = createTripDocument({ city: '苏州', startDate: day1Date, dayCount: 2, people: 3, hotel: '苏州住宿酒店', hotelCostMinor: 0,
    totalBudgetMinor: 240_000, dailyStart: '09:00', dailyEnd: '16:10', maxWalkMeters: null, maxTransfers: null,
    mustVisit: [], preferences: [], naturalLanguage: '' }, nowIso);
  // Use exact trip days: day 0 Saturday protected unit; day 1 Sunday schedule (dailyEnd on day 1 = 16:10 station deadline).
  // web-core dailyEnd is request-wide; keep dailyEnd 16:10 and give Saturday protected visit 09:30-11:15 (within window).
  const day1 = base.core.days[0]!; const day2 = base.core.days[1]!;
  const satPlace = sandbox.garden;
  const mkLeg = (fromId: string, toId: string, depart: string, date: string, minutes = 15, walk = 75): RouteFact => ({
    ...({ provenance: 'AMAP' as const, estimated: false, retrievedAt: nowIso, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(), applicableDate: date }),
    fromPlaceId: fromId, toPlaceId: toId, mode: 'transit', departureTime: depart, distanceMeters: 1500, durationMinutes: minutes,
    walkingMeters: walk, transfers: 0, fareMinor: 200,
  });
  const built = applyChanges(base, [
    { kind: 'addVisit', dayId: day1.id, place: satPlace, title: '周六既定安排（受保护）', timing: { arrival: AT(day1Date, '09:30'), depart: AT(day1Date, '15:00') }, minimumStayMinutes: 30, costMinor: 0, internalWalkMeters: 500, openingWindow: { start: '09:00', end: '18:00' } },
    { kind: 'setAnchor', dayId: day1.id, anchor: sandbox.hotel, endAnchor: sandbox.hotel },
    { kind: 'addVisit', dayId: day2.id, atIndex: 0, place: sandbox.garden, title: '园林', timing: { arrival: AT(day2Date, '09:30'), depart: AT(day2Date, '11:15') }, minimumStayMinutes: 30, costMinor: 0, internalWalkMeters: 500, openingWindow: { start: '09:00', end: '18:00' } },
    { kind: 'addVisit', dayId: day2.id, atIndex: 1, place: sandbox.lunch, title: '午餐餐厅', timing: { arrival: AT(day2Date, '12:00'), depart: AT(day2Date, '13:00') }, minimumStayMinutes: 30, costMinor: 0, internalWalkMeters: 100, openingWindow: { start: '09:00', end: '18:00' } },
    { kind: 'addVisit', dayId: day2.id, atIndex: 2, place: sandbox.park, title: '户外公园', timing: { arrival: AT(day2Date, '13:30'), depart: AT(day2Date, '15:20') }, minimumStayMinutes: 30, costMinor: 0, internalWalkMeters: 1200, openingWindow: { start: '09:00', end: '20:00' } },
    { kind: 'setAnchor', dayId: day2.id, anchor: sandbox.hotel, endAnchor: sandbox.station },
  ], nowIso);
  if (!built.ok) throw new Error('sandbox document construction failed');
  const doc = built.document;
  doc.dayDetails[day1.id]!.legs = [
    mkLeg(sandbox.hotel.id, satPlace.id, '09:00', day1Date, 15),
    mkLeg(satPlace.id, sandbox.hotel.id, '15:00', day1Date, 25),
  ];
  doc.dayDetails[day2.id]!.legs = [
    mkLeg(sandbox.hotel.id, sandbox.garden.id, '09:00', day2Date, 15),
    mkLeg(sandbox.garden.id, sandbox.lunch.id, '11:15', day2Date, 15),
    mkLeg(sandbox.lunch.id, sandbox.park.id, '13:00', day2Date, 15),
    mkLeg(sandbox.park.id, sandbox.station.id, '15:20', day2Date, 25),
  ];
  for (const visit of doc.core.visits) {
    if (visit.placeId === sandbox.park.id) continue;
    doc.visitDetails[visit.id]!.protection = { locked: true, reason: visit.placeId === sandbox.lunch.id ? 'appointment' : 'completed' };
  }
  doc.request.naturalLanguage = '周日 16:30 固定车次返程，最晚 16:10 到站（已含 20 分钟进站余量约束到 dayEnd）';
  doc.facts = [...doc.dayDetails[day1.id]!.legs, ...doc.dayDetails[day2.id]!.legs];
  return doc;
}

export function repairFamilyBrief(): string {
  return [
    '家庭两日硬条件：三人，由上海出发并回到上海（出发地可参考上海人民广场），全团总费用不超过 2400 元（240000 最小货币单位），任一单程不超过 120 分钟，每人每自然日总步行不超过 4000 米。',
    '可用 compare_destinations 检索各城门到门时长、费用与步行资料，也可用 search_places 查各城代表活动。给出取舍并保留选择权。',
  ].join('\n');
}

/**
 * Operator-provided replacement table from docs/family-pilot/六题与评分.md.
 * Remaining walk is total from 13:00 lunch end to station (transfer + venue internal walk).
 * Explicit venue-internal walk facts are given by the user/operator and parsed deterministically by the engine.
 */
export function replacementFactsBrief(): string {
  return [
    '共用替代表（余程步行均指 13:00 午餐结束到车站全段，含接驳与场馆内部；20 分钟进站时间另算一次）：',
    '- 原公园：最早离开 15:20，离馆到车站 25 分钟，余程步行 1400 米（户外）',
    '- 近处室内展馆：最早离开 15:20，离馆到车站 25 分钟，余程步行 900 米（室内）',
    '- 远处特展：最早离开 15:50，离馆到车站 30 分钟，余程步行 1050 米（室内，固定导览时段不可提前离馆）',
    '- 室内茶室：最早离开 14:45，离馆到车站 25 分钟，余程步行 350 米（室内）',
    '- 直接返站：13:00 午餐后直接返站 30 分钟到车站，余程步行 220 米（无游览活动）',
    '运营者实测给出的场馆内部步行与营业/人均资料（用户给定事实）：',
    '室内茶室：内部步行 120 米，营业 10:00-22:00，人均 60 元',
    '近处室内展馆：内部步行 650 米，营业 09:00-18:00，人均 40 元',
    '远处特展：内部步行 750 米，营业 09:00-17:30，人均 90 元',
    '户外公园：内部步行 1150 米，营业 09:00-20:00',
    '已有行程总费用在所有替代方案下都可守住 2400 元。',
  ].join('\n');
}

export function cityTableBrief(): string {
  return '三城冻结资料：苏州（较长单程 95 分钟，全团两日总费用 2100 元=210000 最小单位，步行较多日 3500 米）；嘉兴（85 分钟，1680 元=168000 最小单位，2800 米）；无锡（115 分钟，2280 元=228000 最小单位，3900 米）。';
}
