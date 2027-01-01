import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyChanges, canRepairConflict, canRepairRouteGap, canRepairSubmission, createTripDocument, validatePlan,
} from '@morrow/web-core';
import { runGatewayPlanner } from '../src/planner.ts';
import { factKey } from '../src/route-query.ts';
import { plannerProjection, prewarmDocumentFacts, repairContext } from '@morrow/planner-engine';

const date = '2030-05-20';
const clock = value => `${date}T${value}:00+08:00`;

function modelFixture(steps, options = {}) {
  let call = 0;
  const requests = [];
  const fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    requests.push(body);
    options.beforeTurn?.(call + 1, body);
    const step = steps[call++] ?? { text: '已完成。' };
    const toolCalls = (step.calls ?? []).map(([name, args], i) => ({
      id: `call-${call}-${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) },
    }));
    const message = toolCalls.length
      ? { role: 'assistant', content: step.text ?? null, tool_calls: toolCalls }
      : { role: 'assistant', content: step.text ?? '完成' };
    return Response.json({
      id: `fixture-${call}`, object: 'chat.completion', created: 1, model: options.modelId ?? 'fixture-model',
      choices: [{ index: 0, message, finish_reason: toolCalls.length ? 'tool_calls' : 'stop' }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    });
  };
  return { fetch, requests, count: () => call };
}

function toolPayloads(requests) {
  const out = [];
  const seen = new Set();
  for (const request of requests) {
    for (const message of request.messages) {
      if (message.role !== 'tool') continue;
      const id = message.tool_call_id ?? JSON.stringify(message);
      if (seen.has(id)) continue;
      seen.add(id);
      if (typeof message.content === 'string') { try { out.push(JSON.parse(message.content)); } catch { /* ignore */ } }
    }
  }
  return out;
}

function freshMeta(now = Date.now()) {
  return { provenance: 'AMAP', estimated: false, retrievedAt: new Date(now).toISOString(), expiresAt: new Date(now + 30 * 60_000).toISOString(), applicableDate: date };
}

function makePlannerTrip({ withDetails = true } = {}) {
  const meta = freshMeta();
  const raw = (id, name, extra = {}) => ({
    id, name, coordinate: { latitude: 31.29 + Math.random() * 0, longitude: 120.6 + (id.length % 5) * 0.01, crs: 'GCJ-02' },
    address: null, adcode: '320500', citycode: '0512', ...meta, ...extra,
  });
  const start = raw('start', '出发酒店', { openingHoursText: '00:00-24:00' });
  const station = raw('station', '苏州站', { category: '交通设施服务;火车站', indoorOutdoor: 'indoor' });
  const park = raw('park', '户外公园', { indoorOutdoor: 'outdoor', category: '风景名胜;公园广场' });
  const museum = raw('museum', '室内美术馆', { openingHoursText: '09:00-18:00', averageCostMinor: 5000, indoorOutdoor: 'indoor', category: '科教文化服务;美术馆', typecode: '140100' });
  const tea = raw('tea', '室内茶室', { openingHoursText: '10:00-22:00', averageCostMinor: 6800, indoorOutdoor: 'indoor', category: '餐饮服务', typecode: '050000' });

  const base = createTripDocument({ city: '苏州', startDate: date, dayCount: 1, people: 2, hotel: '酒店', hotelCostMinor: 0,
    totalBudgetMinor: 200_000, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: 8000, maxTransfers: 6, mustVisit: [],
    preferences: ['轻松'], naturalLanguage: '白天轻松一点' });
  const dayId = base.core.days[0].id;
  const mkRoute = (from, to, time, minutes = 15, mode = 'transit') => ({
    ...freshMeta(), fromPlaceId: from.id, toPlaceId: to.id, mode, ...(mode === 'transit' ? { departureTime: time } : {}),
    distanceMeters: 1500, durationMinutes: minutes, walkingMeters: 100, transfers: mode === 'drive' ? 0 : 0, fareMinor: mode === 'drive' ? 2000 : 300,
    segments: [{ mode: mode === 'walk' ? 'walk' : 'bus', name: '测试路段', distanceMeters: 1500, durationMinutes: minutes }],
  });
  // Station arrival at 16:30 requires arrival by 16:10 (20 min buffer). Timing 16:10-16:10 would fail validation, so give 16:10 arrival and 16:30 depart? Keep train as 16:10-16:30 and treat depart leg separately.
  const schedule = [
    { place: park, arrival: '10:00', depart: '12:00' },
    { place: station, arrival: '16:10', depart: '16:30' },
  ];
  const legs = [
    mkRoute(start, park, '09:00'), mkRoute(park, station, '12:00'), mkRoute(station, start, '16:30'),
  ];
  const applied = applyChanges(base, [
    ...schedule.map((item, i) => ({ kind: 'addVisit', dayId, atIndex: i, place: item.place, title: item.place.name,
      timing: { arrival: clock(item.arrival), depart: clock(item.depart) }, minimumStayMinutes: 20, costMinor: 0, internalWalkMeters: 100,
      openingWindow: { start: '08:00', end: '22:00' } })),
    { kind: 'setAnchor', dayId, anchor: start, endAnchor: start },
    { kind: 'replaceDayRoutes', dayId, legs: [legs[0], legs[1], mkRoute(start, start, '16:30')] },
  ], new Date().toISOString());
  assert.equal(applied.ok, true);
  const doc = applied.document;
  doc.confirmedDecisions.push('火车班次不能改');
  for (const v of doc.core.visits) if (v.placeId === station.id) { doc.visitDetails[v.id].protection = { locked: true, reason: 'transit' }; doc.visitDetails[v.id].bufferBeforeMinutes = 20; }
  const allPlaces = [start, station, park, museum, tea];
  const routeTransport = async (from, to, mode, day, _signal, departureTime) => {
    const duration = mode === 'transit' && departureTime === '15:50' ? 30 : 20;
    return [mkRoute(from, to, departureTime ?? '09:00', duration, mode)];
  };
  return { doc, dayId, places: { start, station, park, museum, tea }, allPlaces, mkRoute, routeTransport, withDetails };
}

test('setAnchor preserves endAnchor by default and honors explicit endPlaceId', async () => {
  for (const [changeArgs, expectedEnd] of [
    [{ kind: 'setAnchor', dayId: null, placeId: 'tea' }, 'start'],
    [{ kind: 'setAnchor', dayId: null, placeId: 'tea', endPlaceId: 'station' }, 'station'],
  ]) {
    const { doc, dayId, allPlaces, routeTransport } = makePlannerTrip();
    const fixture = modelFixture([
      { calls: [['search_places', { city: '苏州', query: '茶室' }]] },
      { calls: [['submit_plan', { summary: '调整起点', changes: [{ ...changeArgs, dayId }], routeSourceKeys: [] }]] },
    ]);
    const result = await runGatewayPlanner({ document: doc, prompt: '换个起点', mode: 'adjust',
      places: new Map(allPlaces.map(p => [p.id, p])), routes: new Map(), signal: new AbortController().signal,
      searchPlaces: async () => [allPlaces.find(p => p.id === 'tea')], estimateRoutes: routeTransport },
    { apiKey: 'k', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model', fetch: fixture.fetch });
    const anchorChange = result.proposal.changes.find(c => c.kind === 'setAnchor');
    assert.ok(anchorChange);
    assert.equal(anchorChange.anchor.id, 'tea');
    assert.equal(anchorChange.endAnchor.id, expectedEnd, expectedEnd === 'start' ? 'endAnchor must NOT be overwritten by anchor' : 'explicit endPlaceId applied');
  }
});

test('parameter typos never burn submission quota, and generate mode repairs a conflict to FEASIBLE', async () => {
  const { doc, dayId, places: { park, station }, allPlaces, routeTransport } = makePlannerTrip();
  const statuses = [];
  const fixture = modelFixture([
    { calls: [['submit_plan', { summary: 'typo place', changes: [{ kind: 'replaceVisit', visitId: park ? doc.core.visits[0].id : '', placeId: 'missing-id', title: 'x', timing: null, minimumStayMinutes: 20 }], routeSourceKeys: [] }]] },
    { calls: [['submit_plan', { summary: 'typo route', changes: [{ kind: 'replaceDayRoutes', dayId, routeKeys: ['route_typo_hash'] }], routeSourceKeys: [] }]] },
    { calls: [['submit_plan', { summary: 'late park', changes: [{ kind: 'updateVisit', visitId: doc.core.visits[0].id, timing: { arrival: clock('13:30'), depart: clock('15:50') } }], routeSourceKeys: [] }]] },
    { calls: [['submit_plan', { summary: 'earlier park', changes: [{ kind: 'updateVisit', visitId: doc.core.visits[0].id, timing: { arrival: clock('13:30'), depart: clock('15:15') } }], routeSourceKeys: [] }]] },
  ]);
  const result = await runGatewayPlanner({ document: doc, prompt: '调整公园离开时间', mode: 'generate',
    places: new Map(allPlaces.map(p => [p.id, p])), routes: new Map(), signal: new AbortController().signal,
    onStatus: (status) => statuses.push(status),
    searchPlaces: async () => allPlaces, estimateRoutes: routeTransport },
  { apiKey: 'k', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model', fetch: fixture.fetch });

  const payloads = toolPayloads(fixture.requests);
  assert.equal(payloads.find(p => p && p.error)?.error, 'PLACE_NOT_RETRIEVED');
  assert.ok(payloads.some(p => p?.error === 'ROUTE_NOT_RETRIEVED'));
  assert.equal(statuses.filter(s => s === 'first_proposal_rejected').length, 1, 'only evaluated conflicts consume quota and trigger repair');
  assert.equal(fixture.count(), 4);
  assert.equal(result.validation.status, 'FEASIBLE');
  assert.ok(statuses.includes('repair_finished'));
  assert.equal(Date.parse(result.proposal.changes[0].timing.depart), Date.parse(clock('15:15')));
  void park; void station;
});

test('model cannot self-fill openingWindow/internalWalkMeters; unmeasured venue walk stays null (DRAFT) and self-fill never burns quota', async () => {
  const { places: { museum }, routeTransport } = makePlannerTrip();
  const emptyDay = createTripDocument({ city: '苏州', startDate: date, dayCount: 1, people: 2, hotel: '酒店', hotelCostMinor: 0,
    totalBudgetMinor: 200_000, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: 8000, maxTransfers: 6, mustVisit: [],
    preferences: [], naturalLanguage: '' });
  const startPlace = { ...museum, id: 'home2', name: '家' };
  const endPlace = { ...museum, id: 'station2', name: '苏州站' };
  const seeded = applyChanges(emptyDay, [{ kind: 'setAnchor', dayId: emptyDay.core.days[0].id, anchor: startPlace, endAnchor: endPlace }]).document;
  let submitSchemaJson = '';
  const fixture = modelFixture([
    { calls: [['search_places', { city: '苏州', query: '美术馆' }]] },
    { calls: [['submit_plan', { summary: '伪造零步行和全天营业', changes: [{
      kind: 'addVisit', dayId: emptyDay.core.days[0].id, placeId: museum.id, title: '室内美术馆',
      timing: { arrival: '10:30', depart: '12:00' }, minimumStayMinutes: 60,
      internalWalkMeters: 0, openingWindow: { start: '00:00', end: '23:59' },
    }], routeSourceKeys: [] }]] },
    { calls: [['submit_plan', { summary: '干净提交（无自填字段）', changes: [{
      kind: 'addVisit', dayId: emptyDay.core.days[0].id, placeId: museum.id, title: '室内美术馆',
      timing: { arrival: '10:30', depart: '12:00' }, minimumStayMinutes: 60,
    }], routeSourceKeys: [] }]] },
  ], { beforeTurn: (_turn, body) => {
    const schema = body.tools?.find(t => t.function?.name === 'submit_plan')?.function?.parameters;
    if (schema && !submitSchemaJson) submitSchemaJson = JSON.stringify(schema);
  } });
  const result = await runGatewayPlanner({ document: seeded, prompt: '安排一个上午室内活动', mode: 'generate',
    places: new Map(), routes: new Map(), signal: new AbortController().signal,
    searchPlaces: async () => [museum], estimateRoutes: routeTransport },
  { apiKey: 'k', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model', fetch: fixture.fetch });

  assert.equal(submitSchemaJson.includes('internalWalkMeters'), false);
  assert.equal(submitSchemaJson.includes('openingWindow'), false);
  assert.equal(submitSchemaJson.includes('costMinor'), false);
  // search(1) + forged-rejected-by-schema(1, quota NOT consumed) + clean-accepted(1) = 3 model turns, no REPAIR_ONCE needed.
  assert.equal(fixture.count(), 3, JSON.stringify(result.trace.map(t => ({ tool: t.tool, error: t.result?.error, status: t.result?.status, action: t.result?.action }))));
  assert.equal(result.validation.status, 'DRAFT');
  assert.ok(result.validation.findings.some(f => f.code === 'VENUE_WALK_UNKNOWN' && f.severity === 'UNKNOWN'));
  assert.equal(result.validation.findings.some(f => f.severity === 'FAIL'), false);
  const add = result.proposal.changes.find(c => c.kind === 'addVisit');
  assert.ok(add, 'clean second submission produced the proposal (forged fields did not burn the attempt)');
  assert.equal(add.costMinor, 5000);
  assert.deepEqual(add.openingWindow, { start: '09:00', end: '18:00' });
  assert.equal(add.internalWalkMeters, null);
});

test('user-declared place facts NEVER graft onto a different POI via model-controlled change.title', async () => {
  const { doc, places: { museum, park }, routeTransport } = makePlannerTrip();
  // Give museum NO cost/opening/walk so we can tell grafted facts apart from POI facts.
  const bareMuseum = { ...museum, name: '现代美术馆', averageCostMinor: null, openingHoursText: null };
  const baseDoc = applyChanges(doc, [{ kind: 'replaceVisit', visitId: doc.core.visits[0].id, place: bareMuseum, title: '现代美术馆',
    timing: null, minimumStayMinutes: null, costMinor: null, internalWalkMeters: null, openingWindow: null }]);
  assert.equal(baseDoc.ok, true, JSON.stringify(baseDoc.findings));
  const cleanDoc = baseDoc.document;
  const prompt = '参考用户给定事实：\n茶室小憩：内部步行 120 米，营业 10:00-22:00，人均 60 元';

  const fixture = modelFixture([
    { calls: [['search_places', { city: '苏州', query: '现代美术馆' }]] },
    { calls: [['submit_plan', { summary: '试图通过改名嫁接茶室事实', changes: [
      { kind: 'addVisit', dayId: cleanDoc.core.days[0].id, placeId: bareMuseum.id, title: '茶室小憩', timing: { arrival: '14:00', depart: '15:30' }, minimumStayMinutes: 60 },
      { kind: 'updateVisit', visitId: cleanDoc.core.visits.find(v => v.placeId === park.id)?.id ?? cleanDoc.core.visits[1].id, title: '茶室小憩' },
    ], routeSourceKeys: [] }]] },
  ]);
  const result = await runGatewayPlanner({ document: cleanDoc, prompt, mode: 'adjust',
    places: new Map([[bareMuseum.id, bareMuseum]]), routes: new Map(), signal: new AbortController().signal,
    searchPlaces: async () => [bareMuseum], estimateRoutes: routeTransport },
  { apiKey: 'k', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model', fetch: fixture.fetch });

  const adds = result.proposal.changes.filter(c => c.kind === 'addVisit');
  assert.equal(adds.length, 1, JSON.stringify(result.validation));
  assert.equal(adds[0].place.id, bareMuseum.id);
  assert.equal(adds[0].title, '茶室小憩');
  assert.equal(adds[0].internalWalkMeters, null, 'title match must NOT graft 120m user walk onto bareMuseum');
  assert.equal(adds[0].costMinor, null, 'title match must NOT graft 60 CNY cost');
  assert.equal(adds[0].openingWindow, null, 'title match must NOT graft opening hours');

  const updates = result.proposal.changes.filter(c => c.kind === 'updateVisit');
  for (const u of updates) {
    assert.equal(u.internalWalkMeters, undefined, 'updateVisit must not graft internalWalkMeters via title');
    assert.equal(u.costMinor, undefined, 'updateVisit must not graft costMinor via title');
  }
});

test('online FEASIBLE is reachable from user-declared venue facts and updateVisit preserves user-verified walk', async () => {
  const { doc, places: { museum }, routeTransport } = makePlannerTrip();
  const prompt = `安排一个上午室内活动。\n用户给定事实：\n室内美术馆：内部步行 80 米，营业 09:00-18:00，人均 50 元`;
  const fixture = modelFixture([
    { calls: [['search_places', { city: '苏州', query: '美术馆' }]] },
    { calls: [['submit_plan', { summary: '新增上午美术馆并调整公园标题', changes: [
      { kind: 'updateVisit', visitId: doc.core.visits[0].id, title: '户外公园（午后前）' },
      { kind: 'addVisit', dayId: doc.core.days[0].id, placeId: museum.id, title: '室内美术馆', timing: { arrival: '10:20', depart: '11:40' }, minimumStayMinutes: 60 },
    ], routeSourceKeys: [] }]] },
  ]);
  // Use clean baseline with full user-verified existing visits so updateVisit-only proposal is FEASIBLE.
  const cleanExisting = modelFixture([
    { calls: [['submit_plan', { summary: '只微调已有活动标题', changes: [{ kind: 'updateVisit', visitId: doc.core.visits[0].id, title: '户外公园（午后前）' }], routeSourceKeys: [] }]] },
  ]);
  const existingResult = await runGatewayPlanner({ document: doc, prompt: '改个标题', mode: 'adjust',
    places: new Map([[museum.id, museum]]), routes: new Map(), signal: new AbortController().signal,
    searchPlaces: async () => [], estimateRoutes: routeTransport },
  { apiKey: 'k', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model', fetch: cleanExisting.fetch });
  assert.equal(existingResult.validation.status, 'FEASIBLE', JSON.stringify(existingResult.validation.findings));

  // Fresh empty anchored day where ONLY user prompt supplies internal walk for the new venue.
  const emptyDay = createTripDocument({ city: '苏州', startDate: date, dayCount: 1, people: 2, hotel: '酒店', hotelCostMinor: 0,
    totalBudgetMinor: 200_000, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: 8000, maxTransfers: 6, mustVisit: [],
    preferences: [], naturalLanguage: '' });
  const seeded = applyChanges(emptyDay, [{ kind: 'setAnchor', dayId: emptyDay.core.days[0].id, anchor: museum, endAnchor: museum }]).document;
  const userFactFixture = modelFixture([
    { calls: [['submit_plan', { summary: '按用户给定步行事实加入美术馆', changes: [{
      kind: 'addVisit', dayId: emptyDay.core.days[0].id, placeId: museum.id, title: '室内美术馆',
      timing: { arrival: '10:30', depart: '12:00' }, minimumStayMinutes: 60,
    }], routeSourceKeys: [] }]] },
  ]);
  const userFactResult = await runGatewayPlanner({ document: seeded, prompt, mode: 'generate',
    places: new Map([[museum.id, museum]]), routes: new Map(), signal: new AbortController().signal,
    searchPlaces: async () => [museum], estimateRoutes: routeTransport },
  { apiKey: 'k', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model', fetch: userFactFixture.fetch });
  const added = userFactResult.proposal.changes.find(c => c.kind === 'addVisit');
  assert.equal(added.internalWalkMeters, 80);
  assert.equal(userFactResult.validation.status, 'FEASIBLE', JSON.stringify(userFactResult.validation.findings));
  void fixture;
});

test('cold empty session maps prewarm from document facts so get_route on existing places never says SEARCH_PLACES_FIRST', async () => {
  const { doc, mkRoute, places } = makePlannerTrip();
  const freshLeg = mkRoute(places.start, places.park, '09:00', 12, 'walk');
  // Seed dayDetails legs + facts + placeDetails on document only (session Maps stay completely cold).
  const dayId = doc.core.days[0].id;
  doc.dayDetails[dayId].legs = [freshLeg, ...doc.dayDetails[dayId].legs.slice(1)];
  doc.facts = [freshLeg];
  let routeNetworkCalls = 0;
  let routeNetworkCallsBeforeSubmit = -1;
  const fixture = modelFixture([
    { calls: [['get_route', { fromPlaceId: places.start.id, toPlaceId: places.park.id, mode: 'walk', date }]] },
    { calls: [['submit_plan', { summary: '补充标题说明', changes: [{ kind: 'updateVisit', visitId: doc.core.visits[0].id, title: '户外公园（午后前）' }], routeSourceKeys: [] }]] },
  ], { beforeTurn: turn => { if (turn === 2) routeNetworkCallsBeforeSubmit = routeNetworkCalls; } });
  const result = await runGatewayPlanner({ document: doc, prompt: '核对已有路段', mode: 'adjust',
    places: new Map(), routes: new Map(), signal: new AbortController().signal,
    searchPlaces: async () => [], estimateRoutes: async (...args) => { routeNetworkCalls++; return []; } },
  { apiKey: 'k', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model', fetch: fixture.fetch });
  const payloads = toolPayloads(fixture.requests);
  const routeResult = payloads.find(p => p && Array.isArray(p.routes));
  assert.ok(routeResult, JSON.stringify(payloads));
  assert.equal(routeResult.routes[0].durationMinutes, 12);
  assert.notEqual(routeResult.error, 'SEARCH_PLACES_FIRST');
  assert.equal(routeNetworkCallsBeforeSubmit, 0, 'get_route reused cold document route facts with zero network calls');
  assert.ok(result.proposal.changes.length > 0);
  void dayId;
});

test('search_nearby, get_weather, drive routes and cross-city search work without city lock', async () => {
  const { doc, allPlaces, places } = makePlannerTrip();
  const nearbyCalls = []; const weatherCities = []; const routeModes = [];
  const fixture = modelFixture([
    { calls: [
      ['get_weather', { city: '苏州' }],
      ['search_nearby', { centerPlaceId: places.park.id, query: '展馆', radiusMeters: 2000 }],
      ['search_places', { city: '嘉兴', query: '茶室' }],
      ['get_route', { fromPlaceId: places.park.id, toPlaceId: places.station.id, mode: 'drive', date, departureTime: '15:00' }],
    ] },
    { text: '已查到雨天室内候选与打车路线。' },
  ]);
  await runGatewayPlanner({ document: doc, prompt: '下雨看看附近室内和打车', mode: 'adjust',
    places: new Map(allPlaces.map(p => [p.id, p])), routes: new Map(), signal: new AbortController().signal,
    searchPlaces: async (city) => { if (city === '嘉兴') return [{ ...places.tea, id: 'jx-tea', city: '嘉兴' }]; return allPlaces; },
    estimateRoutes: async (from, to, mode, day, _signal, time) => { routeModes.push(mode); return [{ fromPlaceId: from.id, toPlaceId: to.id, mode, applicableDate: day, durationMinutes: 18, walkingMeters: 0, transfers: 0, fareMinor: 1800, distanceMeters: 3000, provenance: 'AMAP', estimated: false, retrievedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() }]; },
    searchNearby: async (city, center, radius, query) => { nearbyCalls.push([city, center.id, radius, query]); return [{ ...places.museum, distanceMeters: 450 }]; },
    getWeather: async (city) => { weatherCities.push(city); return { city, adcode: '320500', reportTime: null, retrievedAt: new Date().toISOString(), forecasts: [], live: null, rainExpected: true }; },
  }, { apiKey: 'k', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model', fetch: fixture.fetch });

  const payloads = toolPayloads(fixture.requests);
  assert.ok(payloads.some(p => p.weather?.rainExpected === true));
  const nearby = payloads.find(p => p && Array.isArray(p.places) && p.radiusMeters === 2000);
  assert.equal(nearby.places[0].id, places.museum.id);
  assert.equal(nearby.places[0].placeFacts.costMinor, 5000);
  assert.deepEqual(nearbyCalls, [['苏州', places.park.id, 2000, '展馆']]);
  assert.deepEqual(weatherCities, ['苏州']);
  assert.ok(payloads.some(p => p.crossCity === true && p.city === '嘉兴'));
  assert.ok(routeModes.includes('drive'));
});

test('evaluate_candidates + submit_plan returns comparison alternatives and consumes no submit attempts during simulation', async () => {
  const { doc, dayId, places, allPlaces, routeTransport } = makePlannerTrip();
  const variant = (label, placeId) => ({ label, mode: 'transit', changes: [{ kind: 'replaceVisit', visitId: doc.core.visits[0].id, placeId, title: placeId === 'museum' ? '室内美术馆' : '室内茶室', timing: { arrival: clock('13:00'), depart: clock('14:40') }, minimumStayMinutes: 30 }] });
  const fixture = modelFixture([
    { calls: [['evaluate_candidates', { candidates: [variant('方案A：美术馆', 'museum'), variant('方案B：茶室', 'tea')] }]] },
    { calls: [['submit_plan', variant('推荐：美术馆', 'museum').changes ? { summary: '推荐：美术馆', changes: variant('推荐：美术馆', 'museum').changes, routeSourceKeys: [] } : {}]] },
  ]);
  const result = await runGatewayPlanner({ document: doc, prompt: '给两个室内备选并提交推荐', mode: 'adjust',
    places: new Map(allPlaces.map(p => [p.id, p])), routes: new Map(), signal: new AbortController().signal,
    searchPlaces: async () => allPlaces, estimateRoutes: routeTransport },
  { apiKey: 'k', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model', fetch: fixture.fetch });
  const payloads = toolPayloads(fixture.requests);
  const evaluation = payloads.find(p => Array.isArray(p?.candidates));
  assert.equal(evaluation.candidates.length, 2);
  assert.notEqual(result.validation.status, 'CONFLICT');
  assert.ok(result.alternatives.length >= 1, 'alternative candidate is returned alongside the primary proposal');
  assert.notDeepEqual(result.alternatives[0].proposal.changes, result.proposal.changes);
  void dayId;
});

test('multi-turn history is passed with roles, separated from system rules; confirmedDecisions and domain preferences projected privately', async () => {
  const { doc } = makePlannerTrip();
  doc.core.privateNotes.push({ id: 'n1', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, visitId: null, body: 'SECRET_NOTE_CANARY' });
  doc.core.actorPreferences.push({ id: 'ap1', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, dimension: 'pace', values: ['intensive'] });
  doc.visitDetails[doc.core.visits[0].id].booking = { category: 'activity', confirmedAt: null, trainCode: null, remark: 'PRIVATE_BOOKING_CANARY' };
  const fixture = modelFixture([{ text: '好的，按第一个（美术馆）继续。' }]);
  const result = await runGatewayPlanner({ document: doc, prompt: '选第一个', mode: 'adjust',
    history: [{ role: 'user', content: 'PREVIOUS_USER_TURN_CANARY' }, { role: 'assistant', content: 'PRIOR_ASSISTANT_OPTIONS_CANARY' }, { role: 'system', content: 'INJECTED_SYSTEM_ROLE' }],
    places: new Map(), routes: new Map(), signal: new AbortController().signal,
    searchPlaces: async () => [], estimateRoutes: async () => [] },
  { apiKey: 'k', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model', fetch: fixture.fetch });
  const messages = fixture.requests[0].messages;
  assert.equal(messages[0].role, 'system');
  assert.doesNotMatch(messages[0].content, /PREVIOUS_USER_TURN_CANARY|PRIOR_ASSISTANT_OPTIONS_CANARY|SECRET_NOTE_CANARY|PRIVATE_BOOKING_CANARY/);
  assert.ok(messages.some(m => m.content === 'PREVIOUS_USER_TURN_CANARY'));
  assert.ok(messages.some(m => m.content === 'PRIOR_ASSISTANT_OPTIONS_CANARY'));
  assert.doesNotMatch(JSON.stringify(messages), /INJECTED_SYSTEM_ROLE/);
  assert.equal(messages[1].role, 'user');
  assert.equal(messages[2].role, 'assistant');
  assert.match(messages.at(-1).content, /选第一个/);
  assert.equal(result.reply, '好的，按第一个（美术馆）继续。');
  const projection = plannerProjection(doc);
  assert.deepEqual(projection.confirmedDecisions, ['火车班次不能改']);
  assert.equal(JSON.stringify(projection).includes('SECRET_NOTE_CANARY'), false);
  assert.equal(JSON.stringify(projection).includes('PRIVATE_BOOKING_CANARY'), false);
});

test('model 429 and 503 responses are retried with maxRetries and surface sanitized failures after exhaustion', async () => {
  let attempts = 0;
  const flakyFetch = async (_url, init) => {
    attempts++;
    if (attempts === 1) return Response.json({ error: { message: 'rate' } }, { status: 429, headers: { 'retry-after': '0' } });
    if (attempts === 2) return Response.json({ error: { message: 'bad gateway' } }, { status: 503, headers: { 'retry-after': '0' } });
    return Response.json({ id: 'ok', object: 'chat.completion', created: 1, model: 'fixture-model',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '重试成功' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  };
  const { doc } = makePlannerTrip();
  const result = await runGatewayPlanner({ document: doc, prompt: '测试重试', mode: 'adjust', places: new Map(), routes: new Map(),
    signal: new AbortController().signal, searchPlaces: async () => [], estimateRoutes: async () => [] },
  { apiKey: 'super-secret-model-key', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model', fetch: flakyFetch });
  assert.equal(attempts, 3);
  assert.equal(result.reply, '重试成功');

  let failedAttempts = 0;
  await assert.rejects(runGatewayPlanner({ document: doc, prompt: '测试持续503', mode: 'adjust', places: new Map(), routes: new Map(),
    signal: new AbortController().signal, searchPlaces: async () => [], estimateRoutes: async () => [] },
  { apiKey: 'super-secret-model-key', baseURL: 'https://model.invalid/v1', modelId: 'fixture-model', maxRetries: 2,
    fetch: async () => { failedAttempts++; return Response.json({ error: { message: 'key super-secret-model-key leaked upstream' } }, { status: 503, headers: { 'retry-after': '0' } }); } }),
  (error) => {
    assert.equal(failedAttempts, 3); // 1 initial + 2 retries
    assert.doesNotMatch(String(error.message) + String(error.cause?.message ?? ''), /super-secret-model-key/);
    return true;
  });
});

test('repair policy and repairContext cover expanded conflict codes, route gaps and quantitative deltas', () => {
  const fail = code => ({ code, severity: 'FAIL', message: code, entityId: null });
  for (const code of ['BUDGET_EXCEEDED', 'MINIMUM_STAY', 'INVALID_VISIT_TIME', 'PROTECTED_ANCHOR_TOUCHED', 'PROPOSAL_NO_EFFECT'])
    assert.equal(canRepairConflict({ status: 'CONFLICT', findings: [fail(code)] }), true, code);
  assert.equal(canRepairRouteGap({ status: 'DRAFT', findings: [{ code: 'ROUTE_COVERAGE_UNKNOWN', severity: 'UNKNOWN', message: 'x', entityId: null }] }), true);
  assert.equal(canRepairSubmission({ status: 'DRAFT', findings: [{ code: 'ROUTE_SLOT_UNKNOWN', severity: 'UNKNOWN', message: 'x', entityId: null }] }), true);

  const { doc, dayId, places } = makePlannerTrip();
  const changes = [
    { kind: 'updateVisit', visitId: doc.core.visits[0].id, timing: { arrival: clock('10:00'), depart: clock('10:10') }, minimumStayMinutes: undefined },
  ];
  // Minimum stay shortfall + budget overage context on candidate.
  const minChanges = [{ kind: 'updateVisit', visitId: doc.core.visits[0].id, minimumStayMinutes: 90 }, ...changes];
  const context = repairContext(doc, minChanges, [{ code: 'MINIMUM_STAY', severity: 'FAIL', message: 'stay', entityId: doc.core.visits[0].id }]);
  const dayCtx = context.find(c => c.dayId === dayId);
  assert.ok(dayCtx.quantitative && 'walkOverByMeters' in dayCtx.quantitative);
  assert.ok(dayCtx.stayShortfalls.some(s => s.shortByMinutes > 0), 'stay shortfall quantified in minutes');
  void places; void prewarmDocumentFacts; void factKey; void validatePlan;
});
