import type { TripRequest } from '@morrow/web-core';

export const themes = ['园林', '室内', '水乡', '湖景', '山景', '美食'] as const;
export type Theme = typeof themes[number];
export const easy = '少走路（最好≤3000米）' as const;
export const gentle = '轻松少走' as const;
export type Wish = Theme | typeof easy | typeof gentle | '都可以';
export type Member = { id: string; name: string; wish: Wish; walkCap: number | null };
export type Snapshot = {
  id: string; city: string; activity: string; tags: Theme[]; origin: string; date: string;
  days: number; people: number; travel: number | null; cost: number | null; walk: number | null;
  returnAt: string | null; source: string; capturedAt?: string; kind: 'sample' | 'entered';
};
export type Draft = {
  origin: string; date: string; days: number; people: number; budget: number | null;
  travelCap: number | null; walkCap: number | null; returnBy: string; members: Member[];
  scope: 'all' | 'three' | 'own'; notes: string; appliedBrief?: string; focus: Wish | ''; rejected: string[];
  custom: Snapshot[]; maskJiaxing: boolean;
};
const frozenDate = '2026-11-21';
const coreCities = ['苏州', '嘉兴', '无锡'];
const row = (city: string, activity: string, tags: Theme[], travel: number | null, cost: number | null,
  walk: number | null, returnAt: string | null): Snapshot => ({
  id: 'pilot-' + city, city, activity, tags, travel, cost, walk, returnAt,
  origin: '上海', date: frozenDate, days: 2, people: 3, kind: 'sample',
  source: coreCities.includes(city) ? 'family-pilot-v1 三城教学快照' : '上海周边扩展示例（模拟数据）',
});
export const samples: Snapshot[] = [
  row('苏州', '园林慢游，留半天看室内展览', ['园林', '室内'], 95, 2100, 3500, null),
  row('嘉兴', '水乡散步，留时间在茶室休息', ['水乡'], 85, 1680, 2800, null),
  row('无锡', '沿湖慢走，从岸边看远山', ['湖景', '山景'], 115, 2280, 3900, null),
  row('湖州', '湖边看山，再进城逛展', ['湖景', '山景', '室内'], 145, 2150, 3600, null),
  row('杭州', '湖畔散步和山景步道', ['湖景', '山景'], 155, 2600, 5200, null),
  row('常州', '参观室内展馆，尝本地菜', ['室内', '美食'], null, 1980, 3200, null),
];
export function newDraft(): Draft {
  return { origin: '上海', date: frozenDate, days: 2, people: 3, budget: 2400, travelCap: 120, walkCap: 4000,
    returnBy: '', members: [{ id: 'a', name: '我', wish: '都可以', walkCap: null },
      { id: 'b', name: '家人', wish: '都可以', walkCap: null }], scope: 'all', notes: '',
    focus: '', rejected: [], custom: [], maskJiaxing: false };
}
export function walkLimit(d: Draft): number | null {
  const limits = [d.walkCap, ...d.members.map(m => m.walkCap)].filter((v): v is number => v !== null);
  return limits.length ? Math.min(...limits) : null;
}
export function listed(d: Draft): Snapshot[] {
  const source = d.scope === 'own' ? [] : samples.filter(c => c.origin === d.origin.trim() &&
    (d.scope === 'all' || coreCities.includes(c.city)));
  const map = new Map(source.map(c => [c.city, d.maskJiaxing && c.city === '嘉兴' ? { ...c, travel: null } : c]));
  for (const c of d.custom) {
    if (c.origin !== d.origin.trim() || (d.scope === 'three' && !coreCities.includes(c.city))) continue;
    const existing = map.get(c.city);
    const applies = (row: Snapshot) => row.date === d.date && row.people === d.people && row.days === d.days;
    if (!existing || applies(c) || !applies(existing)) map.set(c.city, c);
  }
  return [...map.values()];
}
export type Rated = { card: Snapshot; status: 'possible' | 'unknown' | 'excluded' | 'rejected'; problems: string[]; missing: string[]; matches: number; gentleVotes: number };
export const satisfies = (c: Snapshot, wish: Wish, leastWalk?: number): boolean => {
  if (wish === easy) return c.walk !== null && c.walk <= 3000;
  if (wish === gentle) return c.walk !== null && c.walk === leastWalk;
  return wish !== '都可以' && c.tags.includes(wish);
};
export function assess(d: Draft, c: Snapshot): Rated {
  const problems: string[] = [], missing: string[] = [];
  const current = c.date === d.date && c.people === d.people && c.days === d.days;
  function limit(label: string, actual: number | null, max: number | null, unit: string) {
    if (!current || actual === null) missing.push(label + '待核实');
    else if (max !== null && actual > max) problems.push(label + actual + unit + '，超过上限' + max + unit);
  }
  limit('门到门', c.travel, d.travelCap, '分钟');
  limit('全团费用', c.cost, d.budget, '元');
  limit('单日步行', c.walk, walkLimit(d), '米');
  if (!current) missing.push('资料的日期、天数或人数与本次不同');
  if (d.returnBy) {
    if (!current || !c.returnAt) missing.push('最后一天到家时刻待核实');
    else if (c.returnAt > d.returnBy) problems.push('预计' + c.returnAt + '到家，晚于' + d.returnBy);
  }
  const matches = d.members.filter(m => satisfies(c, m.wish)).length;
  return { card: c, status: d.rejected.includes(c.id) ? 'rejected' : problems.length ? 'excluded' : missing.length ? 'unknown' : 'possible', problems, missing, matches, gentleVotes: d.members.filter(m => m.wish === gentle).length };
}
export function rank(items: Rated[], focus: Wish | ''): Rated[] {
  const possible = items.filter(x => x.status === 'possible');
  const leastWalk = Math.min(...possible.map(x => x.card.walk ?? Infinity));
  const has = (c: Snapshot) => focus && satisfies(c, focus, leastWalk) ? 1 : 0;
  const score = (x: Rated) => x.matches + (x.card.walk === leastWalk ? x.gentleVotes : 0);
  return possible.sort((a, b) => has(b.card) - has(a.card) || score(b) - score(a) ||
    (a.card.travel ?? Infinity) - (b.card.travel ?? Infinity) || a.card.city.localeCompare(b.card.city, 'zh'));
}
export function clarifier(items: Rated[], d: Draft): Wish[] {
  if (d.focus || items.filter(i => i.status === 'possible').length < 2) return [];
  const wishes = [...new Set(d.members.map(m => m.wish).filter(v => v !== '都可以'))];
  const labels = wishes.length > 1 ? wishes : [...wishes, gentle, '山景' as const, ...themes];
  const leastWalk = Math.min(...items.filter(x => x.status === 'possible').map(x => x.card.walk ?? Infinity));
  const leaders = new Set<string>();
  const useful: Wish[] = [];
  for (const tag of labels) {
    const leader = rank(items, tag)[0];
    if (leader && satisfies(leader.card, tag, leastWalk) && !leaders.has(leader.card.id)) {
      leaders.add(leader.card.id); useful.push(tag);
    }
  }
  return leaders.size > 1 ? useful.slice(0, 3) : [];
}
export function asTrip(d: Draft, candidate: Snapshot): TripRequest {
  if (assess(d, candidate).status !== 'possible') throw new Error('该方案有未解决的底线或被家人排除。');
  const prefs = d.members.filter(m => m.wish !== '都可以').map(m => m.wish as string);
  if (d.focus && d.focus !== '都可以') prefs.push('共同优先：' + d.focus);
  const requirements = [
    d.origin.trim() + '出发', d.travelCap === null ? '' : '门到门不超过' + d.travelCap + '分钟',
    d.returnBy ? '最后一天' + d.returnBy + '前到家' : '', '候选活动：' + candidate.activity,
    '选择依据：' + candidate.source + '（' + (candidate.kind === 'sample' ? '教学模拟' : '自行录入，未经独立核实') + '）',
  ];
  return { city: candidate.city, startDate: d.date, dayCount: d.days, people: d.people, hotel: null,
    hotelCostMinor: null, totalBudgetMinor: d.budget === null ? null : Math.round(d.budget * 100),
    dailyStart: '09:00', dailyEnd: '18:00', maxWalkMeters: walkLimit(d), maxTransfers: null,
    mustVisit: [], preferences: [...new Set(prefs)], naturalLanguage: requirements.filter(Boolean).join('。') };
}
export function parseBrief(text: string): Partial<Draft> {
  const out: Partial<Draft> = {};
  const amount = (pattern: RegExp) => { const m = text.match(pattern); return m ? Number(m[1]) : undefined; };
  const people = amount(/(\d{1,2})\s*(?:位|个)?人/);
  if (people && people <= 100) out.people = people;
  const days = amount(/(\d+)\s*天/);
  if (days && days <= 3) out.days = days;
  const budget = amount(/(?:全团|预算|总共)\s*(?:不超过|最多|上限|不超|限)?\s*[¥￥]?\s*(\d+)\s*(?:元|块)?/);
  if (budget !== undefined) out.budget = budget;
  const walk = amount(/(?:步行|走路|走)\s*(?:不超过|最多|上限|不超|限)?\s*(\d+)\s*米/);
  if (walk !== undefined) out.walkCap = walk;
  const travel = amount(/(?:门到门|路上|车程)\s*(?:不超过|最多|上限|不超|限)?\s*(\d+)\s*分/);
  if (travel !== undefined) out.travelCap = travel;
  const home = text.match(/([01]?\d|2[0-3])[:：]([0-5]\d)\s*(?:前|之前)?(?:必须)?(?:回家|到家)/);
  if (home) out.returnBy = home[1].padStart(2, '0') + ':' + home[2];
  return out;
}

/** Only positive, explicit interests become editable suggestions. */
export function briefMembers(text: string): Member[] {
  const patterns: [Wish, RegExp][] = [[gentle, /少走|轻松|慢游/], ['山景', /远山|山景|看山/],
    ['湖景', /看湖|湖景|滨湖/], ['室内', /室内|博物馆|展馆/], ['园林', /园林/],
    ['水乡', /水乡|古镇/], ['美食', /美食|小吃/]];
  const results: Member[] = [];
  for (const clause of text.split(/[，。；、,;\n]/)) {
    if (/不想|不喜欢|讨厌|不要|避开|不去|排除/.test(clause)) continue;
    for (const [wish, pattern] of patterns) {
      if (pattern.test(clause) && !results.some(m => m.wish === wish)) {
        results.push({ id: 'brief-' + wish, name: '留言中的期待', wish, walkCap: null });
      }
    }
  }
  return results;
}

