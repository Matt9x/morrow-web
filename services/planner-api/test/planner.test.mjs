import test from 'node:test';
import assert from 'node:assert/strict';
import { createSampleTrip } from '@morrow/web-core';
import { DEFAULT_MODEL_ID } from '@morrow/planner-engine';
import { runGatewayPlanner } from '../src/planner.ts';

test('gateway SDK loop executes fixture search and submits only the retrieved candidate', async () => {
  const doc = createSampleTrip('杭州', 1);
  doc.request.totalBudgetMinor = 1_000_000; // Explicit current constraint differs from the legacy snapshot budget.
  doc.request.naturalLanguage = 'INJECT_NATURAL_LANGUAGE_SENTINEL';
  doc.core.tripPreferences.push({ id: 'pref-1', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, dimension: 'pace', values: ['relaxed'] });
  doc.confirmedDecisions.push('用户已确认保留早班高铁');
  doc.core.trip.currency = 'JPY';
  doc.core.privateNotes.push({ id: 'private-note-canary', tripId: doc.core.trip.id, version: 1, creatorId: doc.core.trip.creatorId, visitId: null, body: 'PRIVATE_ONLY_SENTINEL' });
  doc.core.privateRevisions.push({ actorId: 'PRIVATE_MEMBER_SENTINEL', revision: 9 });
  doc.core.trip.members.push({ actorId: 'PRIVATE_MEMBER_SENTINEL', role: 'viewer', active: true });
  const place = { id: 'amap-fixture-1', name: '西湖', coordinate: { latitude: 30.2, longitude: 120.1, crs: 'GCJ-02' }, address: '杭州', adcode: '330100', provenance: 'AMAP', retrievedAt: '2026-11-07T00:00:00Z', expiresAt: '2026-11-08T00:00:00Z', applicableDate: null, estimated: false };
  const calls = [];
  const fetchFixture = async (_url, init) => {
    const request = JSON.parse(init.body);
    calls.push(request);
    const n = calls.length;
    let message;
    if (n === 1) message = { role: 'assistant', content: null, tool_calls: [{ id: 'call-search', type: 'function', function: { name: 'search_places', arguments: JSON.stringify({ city: '杭州', query: '西湖' }) } }] };
    else if (n === 2) message = { role: 'assistant', content: null, tool_calls: [{ id: 'call-plan', type: 'function', function: { name: 'submit_plan', arguments: JSON.stringify({ summary: '安排西湖游览', changes: [{ kind: 'addVisit', dayId: doc.core.days[0].id, atIndex: 0, placeId: place.id, title: '西湖', timing: null, minimumStayMinutes: 60 }], routeSourceKeys: [] }) } }] };
    else message = { role: 'assistant', content: '预览方案已生成。' };
    return Response.json({ id: `fixture-${n}`, object: 'chat.completion', created: 1, model: 'fixture-model', choices: [{ index: 0, message, finish_reason: n < 3 ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 4, total_tokens: 13 } });
  };
  const result = await runGatewayPlanner({ document: doc, prompt: '安排一天', mode: 'generate', places: new Map(), routes: new Map(), signal: new AbortController().signal,
    searchPlaces: async () => [place], estimateRoutes: async () => [] }, { apiKey: 'fixture-token', baseURL: 'https://model.fixture/v1', fetch: fetchFixture });
  // Route-missing UNKNOWN (no anchors/legs in doc) triggers one canRepairRouteGap REPAIR_ONCE pass (turn 3 returns text);
  // the first DRAFT proposal is still returned and schema/route failures never consumed extra attempts.
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.model === DEFAULT_MODEL_ID));
  const modelMessages = JSON.stringify(calls[0].messages);
  assert.doesNotMatch(modelMessages, /PRIVATE_ONLY_SENTINEL|PRIVATE_MEMBER_SENTINEL|privateNotes|privateRevisions|members/);
  const systemPrompt = calls[0].messages[0].content;
  const contextMessage = calls[0].messages.find(message => message.role === 'user' && typeof message.content === 'string' && message.content.includes('<morrow_context>\n')).content;
  assert.doesNotMatch(systemPrompt, /INJECT_NATURAL_LANGUAGE_SENTINEL/);
  assert.match(contextMessage, /INJECT_NATURAL_LANGUAGE_SENTINEL/);
  const rawContext = contextMessage.split('<morrow_context>\n')[1].split('\n</morrow_context>')[0];
  const context = JSON.parse(rawContext);
  const projection = context.projection;
  assert.deepEqual(Object.keys(projection).sort(), ['budget', 'confirmedDecisions', 'days', 'places', 'preferences', 'tripPreferences', 'unscheduledPlaces', 'visits']);
  assert.deepEqual(projection.confirmedDecisions, ['用户已确认保留早班高铁']);
  assert.deepEqual(projection.tripPreferences, [{ dimension: 'pace', values: ['relaxed'] }]);
  assert.ok(!JSON.stringify(calls[0].messages).includes('actorPreferences'));
  assert.equal(projection.budget.amountMinor, doc.request.totalBudgetMinor);
  assert.equal(projection.budget.currency, 'JPY');
  assert.equal(projection.budget.minorUnitExponent, 0);
  assert.equal(result.proposal.changes[0].place.id, place.id);
  assert.equal(result.proposal.changes[0].atIndex, 0);
  assert.equal(result.proposal.changes[0].place.coordinate.longitude, 120.1);
  assert.equal(result.proposal.changes[0].costMinor, null);
  assert.equal(result.proposal.baseRevision, doc.revision);
  assert.equal(result.proposal.validation.status, 'DRAFT');
  assert.ok(result.usage);
});

test('fake model cannot promote an unknown visit cost by supplying zero', async () => {
  const doc = createSampleTrip('杭州', 1);
  const place = { id: 'amap-fixture-1', name: '西湖', coordinate: null, address: null, adcode: null, provenance: 'AMAP', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: false };
  let calls = 0;
  let submitSchema = null;
  const fetchFixture = async (_url, init) => {
    const request = JSON.parse(init.body); calls++;
    submitSchema ??= request.tools.find((entry) => entry.function.name === 'submit_plan').function.parameters;
    const message = calls === 1
      ? { role: 'assistant', content: null, tool_calls: [{ id: 'bad-price', type: 'function', function: { name: 'submit_plan', arguments: JSON.stringify({ summary: 'zero price', changes: [{ kind: 'addVisit', dayId: doc.core.days[0].id, placeId: place.id, title: '西湖', timing: null, minimumStayMinutes: 60, costMinor: 0 }], routeSourceKeys: [] }) } }] }
      : { role: 'assistant', content: '成本未知，未提交变更。' };
    return Response.json({ id: `negative-${calls}`, object: 'chat.completion', created: 1, model: 'fixture-model', choices: [{ index: 0, message, finish_reason: calls === 1 ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  };
  const result = await runGatewayPlanner({ document: doc, prompt: '安排西湖并把门票记为零', mode: 'generate', places: new Map([[place.id, place]]), routes: new Map(), signal: new AbortController().signal,
    searchPlaces: async () => [place], estimateRoutes: async () => [] }, { apiKey: 'fixture-token', baseURL: 'https://model.fixture/v1', fetch: fetchFixture });
  assert.equal(JSON.stringify(submitSchema).includes('costMinor'), false);
  assert.deepEqual(result.proposal.changes, []);
  assert.equal(result.proposal.validation.status, 'DRAFT');
});

test('tool loop uses widened generation (18) and adjustment (10) step budgets by default', async () => {
  const doc = createSampleTrip('杭州', 1);
  for (const [mode, expected] of [['generate', 18], ['adjust', 10]]) {
    let calls = 0;
    const fetchFixture = async (_url, init) => {
      JSON.parse(init.body); calls++;
      const message = { role: 'assistant', content: null, tool_calls: [{ id: `search-${calls}`, type: 'function', function: { name: 'search_places', arguments: JSON.stringify({ city: '杭州', query: '公共展览' }) } }] };
      return Response.json({ id: `loop-${calls}`, object: 'chat.completion', created: 1, model: 'fixture-model', choices: [{ index: 0, message, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    };
    const result = await runGatewayPlanner({ document: doc, prompt: '生成计划', mode, places: new Map(), routes: new Map(), signal: new AbortController().signal,
      searchPlaces: async () => [], estimateRoutes: async () => [] }, { apiKey: 'fixture-token', baseURL: 'https://model.fixture/v1', fetch: fetchFixture });
    assert.equal(calls, expected);
    assert.equal(result.proposal.validation.status, 'DRAFT');
  }
});

test('a timed route lookup exposes distinct references and a replacement preview preserves a fixed visit', async () => {
  const doc = createSampleTrip('杭州', 1);
  const visit = doc.core.visits[0];
  doc.visitDetails[visit.id].protection = 'fixed';
  doc.visitDetails[visit.id].bufferBeforeMinutes = 20;
  const stops = ['first', 'last'].map((id) => ({ id, name: id, coordinate: null, address: null, adcode: null,
    provenance: 'AMAP', applicableDate: null, expiresAt: null, retrievedAt: null, estimated: false }));
  const lookupTimes = [];
  const date = doc.request.startDate;
  const calls = [];
  const toolResponses = [];
  const routeRequest = (departureTime) => ({ fromPlaceId: 'first', toPlaceId: 'last', mode: 'transit', date, departureTime });
  const replacement = (placeId) => ({ summary: '局部替换', changes: [{ kind: 'replaceVisit', visitId: visit.id, placeId,
    title: '室内候选', timing: null, minimumStayMinutes: 20 }], routeSourceKeys: [] });
  const actions = [
    ['get_route', routeRequest('09:00')], ['get_route', routeRequest('15:50')],
    ['get_route', routeRequest('15:50')], ['submit_plan', replacement('unsourced')],
    ['submit_plan', replacement('last')],
  ];
  const fetchFixture = async (_url, init) => {
    const body = JSON.parse(init.body);
    const last = body.messages.at(-1);
    if (last.role === 'tool') toolResponses.push(JSON.parse(last.content));
    const action = actions[calls.length];
    calls.push(body);
    const message = action ? { role: 'assistant', content: null, tool_calls: [{ id: 'step-' + calls.length,
      type: 'function', function: { name: action[0], arguments: JSON.stringify(action[1]) } }] } : { role: 'assistant', content: '结束' };
    return Response.json({ id: 'fixture-' + calls.length, object: 'chat.completion', created: 1, model: 'fixture-model',
      choices: [{ index: 0, message, finish_reason: action ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  };
  const result = await runGatewayPlanner({ document: doc, prompt: '修改下午计划', mode: 'generate',
    places: new Map(stops.map(p => [p.id, p])), routes: new Map(), signal: new AbortController().signal, searchPlaces: async () => [],
    estimateRoutes: async (from, to, mode, day, _signal, departureTime) => {
      lookupTimes.push(departureTime);
      return [25, 35].map(minutes => ({ fromPlaceId: from.id, toPlaceId: to.id, mode, applicableDate: day, departureTime, durationMinutes: minutes,
        provenance: 'AMAP', estimated: false, expiresAt: null, retrievedAt: null, distanceMeters: 1000, walkingMeters: 100, transfers: 0, fareMinor: 200 }));
    } }, { apiKey: 'fixture-token', baseURL: 'https://model.fixture/v1', fetch: fetchFixture });
  assert.deepEqual(lookupTimes, ['09:00', '15:50']);
  assert.notDeepEqual(toolResponses[0].routeKeys, toolResponses[1].routeKeys);
  assert.equal(new Set(toolResponses[1].routeKeys).size, 2);
  assert.deepEqual(toolResponses[1].routeKeys, toolResponses[2].routeKeys);
  assert.equal(toolResponses[3].error, 'PLACE_NOT_RETRIEVED');
  const ctxText = calls[0].messages.find(m => m.role === 'user' && typeof m.content === 'string' && m.content.includes('<morrow_context>\n')).content;
  const projection = JSON.parse(ctxText.split('<morrow_context>\n')[1].split('\n</morrow_context>')[0]).projection;
  assert.deepEqual(projection.visits[0].protection, { locked: true, reason: 'manual' });
  assert.equal(projection.visits[0].bufferBeforeMinutes, 20);
  assert.equal(result.proposal.changes[0].place.id, 'last');
  assert.equal(result.validation.status, 'CONFLICT');
  assert.equal(result.validation.findings.some(finding => finding.severity === 'FAIL'), true);
});
