import { describe, expect, it, vi } from 'vitest';
import type { PlaceCandidate, RouteFact } from '@morrow/web-core';
import { createOnlineMapAdapter } from '../providers/online-map';
import {
  buildDiscoveryAgentPrompt, discoveryDraftRequest, measureDoorToDoor, snapshotWithMeasuredTravel, upsertCustomSnapshot,
} from './live';
import { assess, listed, newDraft, samples, type Draft, type Snapshot } from './decisions';

const poi = (id: string, name: string, hasCoord = true): PlaceCandidate => ({
  id, name, coordinate: hasCoord ? { longitude: 120.6, latitude: 31.3, crs: 'GCJ-02' } : null, address: null, adcode: null,
  provenance: 'AMAP', retrievedAt: '2026-12-29T10:00:00.000Z', expiresAt: '2026-12-29T12:00:00.000Z', applicableDate: null, estimated: false,
});

const routeFact = (minutes: number | null, overrides: Partial<RouteFact> = {}): RouteFact => ({
  fromPlaceId: 'a', toPlaceId: 'b', mode: 'transit', distanceMeters: 80000, durationMinutes: minutes, walkingMeters: 200, transfers: 0,
  fareMinor: 3000, provenance: 'AMAP', retrievedAt: '2026-12-29T10:00:00.000Z', expiresAt: '2026-12-29T12:00:00.000Z', applicableDate: '2026-11-21', estimated: false,
  ...overrides,
});

describe('Discovery live AMap door-to-door progressive enhancement (anti-hallucination)', () => {
  it('measures only AMap transit duration and stamps source as 高德实测 + 查询时间', async () => {
    const adapter = {
      searchPlaces: vi.fn(async (city: string) => [poi(city + '-id', city === '上海' ? '上海站' : city + '站')]),
      searchNearby: vi.fn(async () => []),
      estimateRoute: vi.fn(async () => routeFact(92)),
    };
    const result = await measureDoorToDoor({ originCity: '上海', targetCity: '苏州', date: '2026-11-21' }, adapter, new AbortController().signal);
    expect(result.minutes).toBe(92);
    expect(result.source).toContain('高德实测');
    expect(result.source).toContain('查询时间');
    expect(result.source).toContain('上海站');
    expect(adapter.estimateRoute).toHaveBeenCalledTimes(1);
  });

  it('never fills travel from missing coordinates, null durations, non-AMAP provenance or estimated routes', async () => {
    const noCoordAdapter = {
      searchPlaces: vi.fn(async () => [poi('x', '无坐标点', false)]), searchNearby: vi.fn(async () => []),
      estimateRoute: vi.fn(async () => routeFact(60)),
    };
    await expect(measureDoorToDoor({ originCity: '上海', targetCity: '常州', date: '2026-11-21' }, noCoordAdapter, new AbortController().signal)).rejects.toThrow('坐标');
    expect(noCoordAdapter.estimateRoute).not.toHaveBeenCalled();

    for (const bad of [routeFact(null), routeFact(50, { provenance: 'USER' }), routeFact(50, { estimated: true }), routeFact(0)]) {
      const adapter = {
        searchPlaces: vi.fn(async (c: string) => [poi('h', c + '站')]), searchNearby: vi.fn(async () => []),
        estimateRoute: vi.fn(async () => bad),
      };
      await expect(measureDoorToDoor({ originCity: '上海', targetCity: '常州', date: '2026-11-21' }, adapter, new AbortController().signal)).rejects.toThrow();
    }
  });

  it('snapshotWithMeasuredTravel updates ONLY travel/source/capturedAt; sample numbers become null instead of promoted facts', () => {
    const d = newDraft();
    const sampleSuzhou = samples[0]!; // 苏州 sample with simulated cost 2100, walk 3500
    const measured = {
      minutes: 88, source: '高德实测（上海站 → 苏州站）· 查询时间 2026/12/29 10:00', capturedAt: '2026-12-29T10:00:00.000Z',
      from: poi('a', '上海站'), to: poi('b', '苏州站'), route: routeFact(88),
    };
    const upgraded = snapshotWithMeasuredTravel(sampleSuzhou, d, measured);
    expect(upgraded.travel).toBe(88);
    expect(upgraded.kind).toBe('entered');
    expect(upgraded.source).toContain('高德实测');
    // Teaching snapshot simulated cost/walk/returnAt must NOT be passed off as verified or user-entered facts:
    expect(upgraded.cost).toBeNull();
    expect(upgraded.walk).toBeNull();
    expect(upgraded.returnAt).toBeNull();
    const assessed = assess(d, upgraded);
    expect(assessed.status).toBe('unknown'); // 待核实, never fake 'possible'

    // User-entered candidate keeps its own explicitly entered cost/walk/returnAt untouched.
    const entered = { ...upgraded, id: 'user-1', cost: 1950, walk: 2100, returnAt: '19:40', source: '用户手填来源' };
    const remeasured = snapshotWithMeasuredTravel(entered, d, measured);
    expect(remeasured.cost).toBe(1950);
    expect(remeasured.walk).toBe(2100);
    expect(remeasured.returnAt).toBe('19:40');
    expect(remeasured.travel).toBe(88);

    const nextDraft = upsertCustomSnapshot(d, remeasured);
    expect(nextDraft.custom).toHaveLength(1);
    const updatedAgain = upsertCustomSnapshot(nextDraft, { ...remeasured, travel: 90 });
    expect(updatedAgain.custom).toHaveLength(1);
    expect(updatedAgain.custom[0]!.travel).toBe(90);
  });

  it('builds structured Discovery Agent handoff prompt without fabricating unknowns', () => {
    const d: Draft = { ...newDraft(), budget: 2400, travelCap: 120, walkCap: 4000 };
    const prompt = buildDiscoveryAgentPrompt(d, samples.slice(0, 3));
    expect(prompt).toContain('上海');
    expect(prompt).toContain('苏州');
    expect(prompt).toContain('2400');
    expect(prompt).toContain('DRAFT');
    expect(prompt).toContain('绝不编造');
    const seed = discoveryDraftRequest(d, samples.slice(0, 2));
    expect(seed.city).toBe('苏州');
    expect(seed.dayCount).toBe(2);
    expect(seed.totalBudgetMinor).toBe(240000);
  });

  it('gateway proxy adapter + measureDoorToDoor integration works through mocked /_AMapService fetches', async () => {
    // End-to-end through real createOnlineMapAdapter HTTP parsing (no real network — injected fetchImpl).
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/v3/place/text')) {
        const city = new URL(url, 'http://127.0.0.1:4174').searchParams.get('city') ?? '城市';
        return Response.json({ status: '1', info: 'OK', infocode: '10000', pois: [{ id: city === '上海' ? 'sh' : 'sz', name: city + '站', location: city === '上海' ? '121.45,31.24' : '120.61,31.31', citycode: city === '上海' ? '021' : '0512', type: '交通设施服务;火车站', adcode: '310000' }] });
      }
      if (url.includes('/v5/direction/transit/integrated')) {
        return Response.json({ status: '1', info: 'OK', infocode: '10000', route: { transits: [{ cost: { duration: '5520', transit_fee: '39' }, distance: '85000', segments: [] }] } });
      }
      return Response.json({ status: '1', regeocode: { addressComponent: { citycode: '021' } } });
    }) as typeof fetch;
    const adapter = createOnlineMapAdapter({ mode: 'gateway' }, { fetchImpl, origin: 'http://127.0.0.1:4174' });
    const measured = await measureDoorToDoor({ originCity: '上海', targetCity: '苏州', date: '2026-11-21' }, adapter, new AbortController().signal);
    expect(measured.minutes).toBe(92);
    expect(measured.source).toContain('高德实测');
  });
});

describe('Discovery unknown city measurement and unified dedupe (Medium 5)', () => {
  it('unknown 常州 / masked 嘉兴 can measure door-to-door, recompute status honestly and stamp hub-to-hub public transit source', async () => {
    const adapter = {
      searchPlaces: vi.fn(async (city: string, query: string) => city === '上海' ? [poi('sh-hub', '上海站')] : [poi(`hub-${city}-${query}`, `${city}站`)]),
      searchNearby: vi.fn(async () => []),
      estimateRoute: vi.fn(async (_from: PlaceCandidate, to: PlaceCandidate) => routeFact(to.name === '常州站' ? 72 : 48)),
    };
    const signal = new AbortController().signal;

    // 1) User-entered 常州 snapshot with cost/walk already entered but travel null -> initially unknown, becomes possible after measured travel.
    const baseDraft = newDraft();
    const changzhouEntered: Snapshot = {
      kind: 'entered', id: 'user-cz', city: '常州', origin: '上海', date: baseDraft.date, days: baseDraft.days, people: baseDraft.people,
      activity: '室内展馆半日', source: '手工核对票价与班次', capturedAt: '2026-12-29T09:00:00.000Z', tags: ['室内'],
      travel: null, cost: 1800, walk: 2600, returnAt: null,
    };
    const draftWithCz: Draft = { ...baseDraft, custom: [changzhouEntered] };
    const beforeCz = listed(draftWithCz).find(c => c.city === '常州')!;
    expect(assess(draftWithCz, beforeCz).status).toBe('unknown');
    expect(assess(draftWithCz, beforeCz).missing).toContain('门到门待核实');

    const czMeasured = await measureDoorToDoor({ originCity: baseDraft.origin, targetCity: '常州', date: baseDraft.date }, adapter, signal);
    expect(czMeasured.source).toContain('高德实测');
    expect(czMeasured.source).toContain('查询时间');
    expect(czMeasured.source).toContain('枢纽站间公共交通参考');
    const czUpdated = snapshotWithMeasuredTravel(beforeCz, draftWithCz, czMeasured);
    const nextDraftCz = upsertCustomSnapshot(draftWithCz, czUpdated);
    const afterCz = listed(nextDraftCz).find(c => c.city === '常州')!;
    expect(afterCz.travel).toBe(72);
    expect(afterCz.cost).toBe(1800); // user-entered cost/walk preserved
    expect(afterCz.walk).toBe(2600);
    expect(assess(nextDraftCz, afterCz).status).toBe('possible'); // status recomputed after measurement
    expect(assess(nextDraftCz, afterCz).missing).not.toContain('门到门待核实');

    // 2) Masked Jiaxing (travel === null teaching snapshot) and built-in unknown 常州 (travel === null) -> travel filled from AMap while cost/walk become null (never fabricated from simulated sample).
    const maskedJx: Draft = { ...baseDraft, scope: 'three', maskJiaxing: true };
    const jxBefore = listed(maskedJx).find(c => c.city === '嘉兴')!;
    expect(jxBefore.travel).toBeNull();
    expect(assess(maskedJx, jxBefore).status).toBe('unknown');

    const jxMeasured = await measureDoorToDoor({ originCity: maskedJx.origin, targetCity: '嘉兴', date: maskedJx.date }, adapter, signal);
    const jxDraftAfter = upsertCustomSnapshot(maskedJx, snapshotWithMeasuredTravel(jxBefore, maskedJx, jxMeasured));
    const jxAfter = listed(jxDraftAfter).find(c => c.city === '嘉兴')!;
    expect(jxAfter.travel).toBe(48);
    expect(jxAfter.kind).toBe('entered');
    expect(jxAfter.cost).toBeNull(); // simulated sample cost/walk never promoted to verified facts
    expect(jxAfter.walk).toBeNull();
    expect(assess(jxDraftAfter, jxAfter).missing).not.toContain('门到门待核实'); // travel unknown resolved, cost/walk remain honestly unknown
  });

  it('upsertCustomSnapshot dedupes only by (city, origin, date, days, people) so same-city other-date/party records survive', () => {
    const d = newDraft();
    const mk = (id: string, date: string, days: number, people: number, travel: number): Snapshot => ({
      kind: 'entered', id, city: '苏州', origin: '上海', date, days, people, activity: '园林', source: '手工',
      capturedAt: '2026-12-29T10:00:00.000Z', tags: [], travel, cost: 1000, walk: 2000, returnAt: null,
    });
    const first = mk('s1', '2026-11-21', 2, 3, 90);
    const otherDate = mk('s2', '2026-12-01', 3, 4, 120);
    const initial: Draft = { ...d, custom: [first, otherDate] };

    const next = upsertCustomSnapshot(initial, { ...first, id: 's1-replaced', travel: 75 });
    expect(next.custom).toHaveLength(2);
    expect(next.custom.find(c => c.id === 's1-replaced')?.travel).toBe(75);
    expect(next.custom.find(c => c.id === 's1')).toBeUndefined();
    expect(next.custom.find(c => c.id === 's2')).toEqual(otherDate); // other date/days/people record untouched
  });
});
