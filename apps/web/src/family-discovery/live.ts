import type { PlaceCandidate, RouteFact, TripRequest } from '@morrow/web-core';
import type { OnlineMapAdapter } from '../providers/online-map';
import { walkLimit, type Draft, type Snapshot } from './decisions.ts';

export type MeasuredDoorToDoor = {
  minutes: number;
  source: string;
  capturedAt: string;
  from: PlaceCandidate;
  to: PlaceCandidate;
  route: RouteFact;
};

export function validDateString(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date);
}

export function formatMeasuredSource(fromName: string, toName: string, retrievedAtIso: string): string {
  const time = Date.parse(retrievedAtIso);
  const label = Number.isFinite(time)
    ? new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(time))
    : '时间未知';
  return `高德实测（${fromName} → ${toName}）· 查询时间 ${label} · 枢纽站间公共交通参考`;
}

/** Pick the first search result that has real coordinates. */
export function pickHubPlace(candidates: PlaceCandidate[]): PlaceCandidate | null {
  return candidates.find(item => item && item.coordinate && Number.isFinite(item.coordinate.longitude) && Number.isFinite(item.coordinate.latitude)) ?? null;
}

async function resolveCityHub(city: string, adapter: OnlineMapAdapter, signal: AbortSignal): Promise<PlaceCandidate> {
  const clean = city.trim();
  for (const query of [`${clean}站`, clean]) {
    const found = pickHubPlace(await adapter.searchPlaces(clean, query, signal));
    if (found) return found;
  }
  throw new Error(`未能在高德找到“${clean}”的带坐标地点，门到门保持待核。`);
}

/**
 * Measure single-leg door-to-door transit reference between origin city and candidate city hubs.
 * ONLY returns measured AMap transit duration: cost, daily walk and return-home time are never inferred here.
 */
export async function measureDoorToDoor(
  input: { originCity: string; targetCity: string; date: string; departureTime?: string },
  adapter: OnlineMapAdapter, signal: AbortSignal,
): Promise<MeasuredDoorToDoor> {
  const originCity = input.originCity.trim();
  const targetCity = input.targetCity.trim();
  if (!originCity || !targetCity) throw new Error('请先填写出发城市与候选城市，再实测门到门。');
  if (!validDateString(input.date)) throw new Error('请填写有效的出发日期（YYYY-MM-DD），再实测门到门。');
  signal.throwIfAborted();

  const from = await resolveCityHub(originCity, adapter, signal);
  signal.throwIfAborted();
  const to = await resolveCityHub(targetCity, adapter, signal);
  signal.throwIfAborted();

  const route = await adapter.estimateRoute(from, to, 'transit', input.date, input.departureTime ?? '09:00', originCity, signal);
  if (!route || route.provenance !== 'AMAP' || route.estimated || route.durationMinutes === null || !Number.isFinite(route.durationMinutes) || route.durationMinutes <= 0) {
    throw new Error('高德未返回可核实的公共交通耗时，门到门保持原值或待核。');
  }
  const minutes = Math.round(route.durationMinutes);
  const retrievedAt = route.retrievedAt && Number.isFinite(Date.parse(route.retrievedAt)) ? route.retrievedAt : new Date().toISOString();
  return {
    minutes, from, to, route, capturedAt: retrievedAt,
    source: formatMeasuredSource(from.name, to.name, retrievedAt),
  };
}

/**
 * Apply a measured AMap travel duration to a candidate snapshot (anti-hallucination by construction):
 * - Preserves user's own `entered` cost/walk/returnAt values; never modifies them.
 * - Upgrading a teaching `sample` snapshot to live measurement sets cost/walk/returnAt to null (待核实)
 *   so simulated snapshot numbers are never passed off as verified/user-entered facts.
 * - Keeps activity/tags descriptive fields, marks kind 'entered' and stamps source + capturedAt.
 */
export function snapshotWithMeasuredTravel(
  base: Snapshot, context: Pick<Draft, 'origin' | 'date' | 'days' | 'people'>, measured: MeasuredDoorToDoor,
): Snapshot {
  const preserveUserNumbers = base.kind === 'entered';
  return {
    ...base,
    id: base.kind === 'entered' ? base.id : `amap-${base.city}-${context.date}`,
    kind: 'entered',
    origin: context.origin.trim(), date: context.date, days: context.days, people: context.people,
    travel: measured.minutes,
    source: measured.source,
    capturedAt: measured.capturedAt,
    cost: preserveUserNumbers ? base.cost : null,
    walk: preserveUserNumbers ? base.walk : null,
    returnAt: preserveUserNumbers ? base.returnAt : null,
  };
}

/**
 * Insert or replace a candidate in Draft.custom by the exact (city, origin, date, days, people) identity key.
 * CandidateForm manual saves and AMap measurement overrides share this helper so same-city entries for other
 * dates or party sizes are never accidentally deleted.
 */
export function upsertCustomSnapshot(draft: Draft, snapshot: Snapshot): Draft {
  const keyCity = snapshot.city.trim();
  const keyOrigin = snapshot.origin.trim();
  const custom = draft.custom.filter(item => !(
    item.city.trim() === keyCity && item.origin.trim() === keyOrigin &&
    item.date === snapshot.date && item.days === snapshot.days && item.people === snapshot.people
  ));
  return { ...draft, custom: [...custom, snapshot] };
}

/** Create a fresh TripRequest shell to carry Discovery comparison into the main workbench chat (never gated on snapshot completeness). */
export function discoveryDraftRequest(d: Draft, candidates: readonly Snapshot[]): TripRequest {
  const city = candidates[0]?.city || d.custom[0]?.city || d.origin.trim() || '待定城市';
  return {
    city, startDate: validDateString(d.date) ? d.date : new Date().toISOString().slice(0, 10), dayCount: Math.min(7, Math.max(1, d.days || 2)),
    people: Math.min(100, Math.max(1, d.people || 1)), hotel: null, hotelCostMinor: null,
    totalBudgetMinor: d.budget === null ? null : Math.round(d.budget * 100),
    dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: walkLimit(d), maxTransfers: null,
    mustVisit: [], preferences: d.members.filter(m => m.wish !== '都可以').map(m => m.wish),
    naturalLanguage: `全家对比候选目的地：${candidates.map(c => c.city).join('、') || city}（待 Agent 比较后确定具体城市与行程）。`,
  };
}

/** Structured family constraints + candidate facts handed to the online Agent for deeper comparison & itinerary planning. */
export function buildDiscoveryAgentPrompt(d: Draft, candidates: readonly Snapshot[]): string {
  const lines = [
    '请作为向野旅行规划 Agent，基于以下全家约束对比候选目的地城市，并为首选可行城市排一份具体可执行的行程草案。',
    `【全家约束】出发城市：${d.origin.trim() || '待确认'}；出发日期：${d.date}；天数：${d.days} 天；同行人数：${d.people} 人。`,
    `全团预算上限：${d.budget === null ? '未设置' : `${d.budget} 元`}；单程门到门上限：${d.travelCap === null ? '未设置' : `${d.travelCap} 分钟`}；单日总步行上限：${walkLimit(d) === null ? '未设置' : `${walkLimit(d)} 米`}；最后一天最晚到家：${d.returnBy || '未指定'}。`,
    `同行人期待：${d.members.map(m => `${m.name || '同行人'}（期待：${m.wish}${m.walkCap !== null ? `，个人单日步行≤${m.walkCap}米` : ''}）`).join('；') || '未填写'}。${d.focus ? `当前共同优先体验：${d.focus}。` : ''}`,
    '【候选城市与已知资料（来源与数值按原样保留，未知不得当成0或可行）】',
    ...candidates.map((c, i) =>
      `${i + 1}. ${c.city}：代表活动「${c.activity}」；单程门到门 ${c.travel === null ? '待核' : c.travel + ' 分钟'}；全团费用 ${c.cost === null ? '待核（未知）' : `用户/资料录入 ${c.cost} 元（需独立核实）`}；单日步行 ${c.walk === null ? '待核（未知）' : `${c.walk} 米`}；资料来源：${c.source}。`),
    '【硬性要求】',
    '- 请使用高德/周边/路线工具核实门到门交通与具体场馆信息，比较哪些候选能守住门到门、预算、步行与到家底线；不可行的候选要给出量化原因。',
    '- 全团总费用、场馆开放时间、场馆内部步行未核实前一律保持未知（DRAFT 待核），绝不编造数字冒认已核；不要放宽任何底线约束。',
  ];
  return lines.join('\n');
}
