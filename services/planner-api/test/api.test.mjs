import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, loadConfig } from '../src/app.ts';
import { createSampleTrip } from '@morrow/web-core';
import { StreamValidator } from '@morrow/protocol';

function sseEvents(body) {
  return body.trim().split(/\r?\n\r?\n/).flatMap(entry => {
    const data = entry.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
    return data ? [JSON.parse(data)] : [];
  });
}

test('health is fail-closed unless live mode, quota, and both keys are present', async () => {
  const app = await createApp({ instanceCode: 'local-code', liveEnabled: false, quotaConfirmed: false, modelApiKey: '', modelBaseUrl: '', amapWebKey: '' });
  const response = await app.inject({ method: 'GET', url: '/api/health' });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), {
    ready: false, serverAvailable: true, modelConfigured: false, mapConfigured: false,
    liveEnabled: false, quotaConfirmed: false, model: 'agnes-3.0-flash',
    reasons: ['LIVE_DISABLED', 'QUOTA_UNCONFIRMED', 'MODEL_KEY_MISSING', 'AMAP_KEY_MISSING']
  });
  await app.close();
});

test('health readiness matrix requires both live gates and configured model and map', async () => {
  const cases = [
    [{ liveEnabled: false, quotaConfirmed: false, modelApiKey: 'k', modelBaseUrl: 'https://model.invalid/v1', amapWebKey: 'm' }, false],
    [{ liveEnabled: true, quotaConfirmed: false, modelApiKey: 'k', modelBaseUrl: 'https://model.invalid/v1', amapWebKey: 'm' }, false],
    [{ liveEnabled: true, quotaConfirmed: true, modelApiKey: '', modelBaseUrl: 'https://model.invalid/v1', amapWebKey: 'm' }, false],
    [{ liveEnabled: true, quotaConfirmed: true, modelApiKey: 'k', modelBaseUrl: 'https://model.invalid/v1', amapWebKey: '' }, false],
    [{ liveEnabled: true, quotaConfirmed: true, modelApiKey: 'k', modelBaseUrl: 'https://model.invalid/v1', amapWebKey: 'm' }, true],
  ];
  for (const [config, ready] of cases) {
    const app = await createApp(config);
    const response = await app.inject({ method: 'GET', url: '/api/health' });
    assert.equal(response.json().ready, ready);
    assert.equal(response.json().serverAvailable, true);
    await app.close();
  }
});

test('health and client config expose only the explicitly public JS key', async () => {
  const app = await createApp({ amapJsKey: 'public-js', amapSecurityCode: 'secret-code', liveEnabled: false, quotaConfirmed: false });
  const disabled = await app.inject({ method: 'GET', url: '/api/client-config' });
  assert.deepEqual(disabled.json(), { amapJsKey: null, amapServiceHost: '/_AMapService' });
  await app.close();
  const enabledApp = await createApp({ amapJsKey: 'public-js', amapSecurityCode: 'secret-code', liveEnabled: true, quotaConfirmed: true });
  const enabled = await enabledApp.inject({ method: 'GET', url: '/api/client-config' });
  assert.deepEqual(enabled.json(), { amapJsKey: 'public-js', amapServiceHost: '/_AMapService' });
  assert.equal(enabled.body.includes('secret-code'), false);
  await enabledApp.close();
});

test('loopback session exchange needs no access code but issues an HttpOnly cookie and CSRF token', async () => {
  const app = await createApp({ instanceCode: 'one-time-code', allowedHosts: ['localhost:3000'] });
  const good = await app.inject({ method: 'POST', url: '/api/session', headers: { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'application/json' }, payload: {} });
  assert.equal(good.statusCode, 200);
  assert.match(good.headers['set-cookie'], /HttpOnly/);
  assert.match(good.headers['set-cookie'], /SameSite=Strict/i);
  assert.equal(typeof good.json().csrfToken, 'string');
  await app.close();
});

test('LAN session exchange requires the configured instance code', async () => {
  const app = await createApp({ instanceCode: 'lan-code', allowLan: true, allowedHosts: ['192.168.1.5:4174'] });
  const headers = { host: '192.168.1.5:4174', origin: 'http://192.168.1.5:4174', 'content-type': 'application/json' };
  const missing = await app.inject({ method: 'POST', url: '/api/session', headers, payload: {} });
  assert.equal(missing.statusCode, 401);
  const success = await app.inject({ method: 'POST', url: '/api/session', headers, payload: { code: 'lan-code' } });
  assert.equal(success.statusCode, 200);
  await app.close();
});

test('configuration uses the official Agnes endpoint, names, and port defaults', () => {
  const cfg = loadConfig({}, {});
  assert.equal(cfg.modelBaseUrl, 'https://apihub.agnes-ai.com/v1');
  assert.equal(cfg.port, 4174);
  assert.equal(cfg.host, '127.0.0.1');
  assert.equal(cfg.liveEnabled, false);
  assert.equal(cfg.quotaConfirmed, false);
  assert.equal(cfg.mapSessionLimit, 200);
  const configured = loadConfig({}, { AGNES_API_KEY: 'fixture-key', AGNES_BASE_URL: 'https://fixture.invalid/v1', PORT: '3200', ALLOW_LAN: 'true', INSTANCE_CODE: 'fixture-code', MAP_SESSION_LIMIT: '4' });
  assert.equal(configured.modelApiKey, 'fixture-key');
  assert.equal(configured.modelBaseUrl, 'https://fixture.invalid/v1');
  assert.equal(configured.port, 3200);
  assert.equal(configured.allowLan, true);
  assert.equal(configured.instanceCode, 'fixture-code');
  assert.equal(configured.mapSessionLimit, 4);
  assert.equal(configured.host, '0.0.0.0');
  const docker = loadConfig({}, { HOST: '0.0.0.0' });
  assert.equal(docker.host, '0.0.0.0');
  assert.equal(docker.allowLan, false);
});

test('session-bound mutations require same origin, JSON, and CSRF token', async () => {
  const app = await createApp({ instanceCode: 'one-time-code' });
  const login = await app.inject({ method: 'POST', url: '/api/session', headers: { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'application/json' }, payload: { code: 'one-time-code' } });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const missing = await app.inject({ method: 'POST', url: '/api/places/search', headers: { host: 'localhost:3000', origin: 'http://localhost:3000', cookie, 'content-type': 'application/json' }, payload: { city: '杭州', query: '西湖' } });
  assert.equal(missing.statusCode, 403);
  const ok = await app.inject({ method: 'POST', url: '/api/places/search', headers: { host: 'localhost:3000', origin: 'http://localhost:3000', cookie, 'x-csrf-token': login.json().csrfToken, 'content-type': 'application/json' }, payload: { city: '杭州', query: '西湖' } });
  assert.equal(ok.statusCode, 503);
  assert.equal(ok.json().error.code, 'MAP_UNAVAILABLE');
  await app.close();
});

test('cross-origin, wildcard CORS, and untrusted Host requests fail closed', async () => {
  const app = await createApp({ instanceCode: 'one-time-code', allowedHosts: ['localhost:3000'] });
  const response = await app.inject({ method: 'POST', url: '/api/session', headers: { host: 'evil.example', origin: 'https://evil.example', 'content-type': 'application/json' }, payload: { code: 'one-time-code' } });
  assert.equal(response.statusCode, 403);
  assert.equal(response.headers['access-control-allow-origin'], undefined);
  await app.close();
});

test('place search returns only provider fixtures and route estimates accept only session-owned candidates', async () => {
  const now = Date.parse('2026-11-07T00:00:00Z');
  const place = { id: 'p-1', name: '西湖', coordinate: { latitude: 30.2, longitude: 120.1, crs: 'GCJ-02' }, address: '杭州', adcode: '330100', provenance: 'AMAP', retrievedAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(), applicableDate: null, estimated: false };
  let routeCalls = 0;
  const app = await createApp({ instanceCode: 'one-time-code', liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-secret', modelApiKey: 'model-secret', modelBaseUrl: 'https://model.invalid/v1' }, {
    now: () => now,
    searchPlaces: async () => [place],
    estimateRoutes: async (from, to, mode, date) => { routeCalls++; return [{ fromPlaceId: from.id, toPlaceId: to.id, mode, distanceMeters: 200, durationMinutes: 10, walkingMeters: 200, transfers: 0, fareMinor: null, segments: [{ mode: 'walk', name: '步行接驳', distanceMeters: 200, durationMinutes: 10 }], provenance: 'AMAP', retrievedAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString(), applicableDate: date, estimated: false }]; },
  });
  const headers = { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'application/json' };
  const login = await app.inject({ method: 'POST', url: '/api/session', headers, payload: { code: 'one-time-code' } });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const secured = { ...headers, cookie, 'x-csrf-token': login.json().csrfToken };
  const found = await app.inject({ method: 'POST', url: '/api/places/search', headers: secured, payload: { city: '杭州', query: '西湖' } });
  assert.equal(found.statusCode, 200);
  assert.deepEqual(found.json().places, [place]);
  const forged = await app.inject({ method: 'POST', url: '/api/routes/estimate', headers: secured, payload: { city: '杭州', from: { ...place, coordinate: { ...place.coordinate, longitude: 99 } }, to: place, mode: 'walk', date: '2027-05-01' } });
  assert.equal(forged.statusCode, 200);
  assert.equal(routeCalls, 1);
  const route = await app.inject({ method: 'POST', url: '/api/routes/estimate', headers: secured, payload: { city: '杭州', from: place, to: place, mode: 'walk', date: '2027-05-01' } });
  assert.equal(route.statusCode, 200);
  assert.equal(route.json().routes[0].provenance, 'AMAP');
  assert.deepEqual(route.json().routes[0].segments, [{ mode: 'walk', name: '步行接驳', distanceMeters: 200, durationMinutes: 10 }]);
  assert.equal(routeCalls, 1);
  await app.close();
});

test('plan run emits canonical protocol PlanCard SSE and never persists the submitted document', async () => {
  const doc = createSampleTrip('杭州', 1);
  doc.revision = 3;
  doc.updatedAt = '2026-11-07T00:00:00Z';
  const validation = { status: 'DRAFT', findings: [] };
  const proposal = { id: 'proposal-1', baseRevision: 3, createdAt: '2026-11-07T00:01:00Z', expiresAt: '2026-11-07T00:16:00Z',
    summary: '已核对的标题', changes: [{ kind: 'updateVisit', visitId: doc.core.visits[0].id, title: '已核对的标题' }], sources: [], validation };
  let prewarmedSize = 0;
  const app = await createApp({ logger: false, instanceCode: 'one-time-code', liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-secret', modelApiKey: 'model-secret', modelBaseUrl: 'https://model.invalid/v1' }, {
    searchPlaces: async () => [{ id: 'p1', name: 'P', coordinate: null, address: null, adcode: null, provenance: 'AMAP', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: false }],
    runPlanner: async (input, stream) => {
      prewarmedSize = input.places.size;
      stream?.onText('正在整理建议。');
      return { proposal, validation, usage: { inputTokens: 1, outputTokens: 1 } };
    },
  });
  const headers = { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'application/json' };
  const login = await app.inject({ method: 'POST', url: '/api/session', headers, payload: { code: 'one-time-code' } });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const secured = { ...headers, cookie, 'x-csrf-token': login.json().csrfToken };
  await app.inject({ method: 'POST', url: '/api/places/search', headers: secured, payload: { city: '杭州', query: 'P' } });
  const response = await app.inject({ method: 'POST', url: '/api/plan-runs', headers: secured, payload: { document: doc, prompt: 'plan', mode: 'generate' } });
  assert.equal(response.statusCode, 200);
  assert.match(response.headers['content-type'], /text\/event-stream/);
  const events = sseEvents(response.body);
  const validator = new StreamValidator();
  for (const event of events) validator.accept(event);
  validator.finish();
  assert.ok(prewarmedSize >= 2, 'session places were prewarmed from the document');
  const planCard = events.find(event => event.type === 'card' && event.card.kind === 'plan');
  assert.equal(planCard.payload.proposal.id, 'proposal-1');
  assert.equal(planCard.payload.proposal.changes.length, 1);
  assert.ok(events.some(event => event.type === 'token' && event.text === '正在整理建议。'));
  assert.deepEqual(events.find(event => event.type === 'usage').usage, { promptTokens: 1, completionTokens: 1, totalTokens: 2 });
  assert.equal(events.find(event => event.type === 'validation').details.status, 'DRAFT');
  assert.deepEqual(events.at(-1), { type: 'done', reason: 'completed', runId: events.at(-1).runId, outcome: 'proposal_ready' });
  assert.equal(doc.revision, 3);
  await app.close();
});

test('empty plan result reports needs_input with a ChoicesCard and canonical validation event', async () => {
  const doc = createSampleTrip('杭州', 1);
  const app = await createApp({ logger: false, liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-secret', modelApiKey: 'model-secret', modelBaseUrl: 'https://model.invalid/v1' }, {
    runPlanner: async () => ({
      proposal: { id: 'proposal-empty', changes: [] },
      validation: { status: 'DRAFT', findings: [{ code: 'USER_CHOICE_REQUIRED', severity: 'UNKNOWN', message: '选择轻松或紧凑节奏。', entityId: doc.id }] },
      clarifications: [{ question: '想要轻松还是紧凑节奏？', choices: ['轻松', '紧凑'], multi: false }],
    }),
  });
  const headers = { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'application/json' };
  const login = await app.inject({ method: 'POST', url: '/api/session', headers, payload: {} });
  const secured = { ...headers, cookie: login.headers['set-cookie'].split(';')[0], 'x-csrf-token': login.json().csrfToken };
  const response = await app.inject({ method: 'POST', url: '/api/plan-runs', headers: secured, payload: { document: doc, prompt: '生成计划', mode: 'generate' } });
  const events = sseEvents(response.body);
  const validator = new StreamValidator();
  for (const event of events) validator.accept(event);
  validator.finish();
  assert.equal(events.some((event) => event.type === 'card' && event.card.kind === 'plan'), false);
  const choices = events.find((event) => event.type === 'card' && event.card.kind === 'choices');
  assert.deepEqual(choices.card, { kind: 'choices', prompt: '想要轻松还是紧凑节奏？', options: ['轻松', '紧凑'], multi: false });
  assert.equal(events.find((event) => event.type === 'validation').details.findings[0].code, 'USER_CHOICE_REQUIRED');
  assert.equal(events.at(-1).type, 'done');
  assert.equal(events.at(-1).outcome, 'needs_input');
  assert.match(events.at(-1).message, /选择轻松或紧凑节奏/);
  await app.close();
});

test('empty incomplete plan reports incomplete without a proposal card', async () => {
  const doc = createSampleTrip('杭州', 1);
  const app = await createApp({ logger: false, liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-secret', modelApiKey: 'model-secret', modelBaseUrl: 'https://model.invalid/v1' }, {
    runPlanner: async () => ({ proposal: { id: 'proposal-missing', changes: [] }, validation: { status: 'DRAFT', findings: [{ code: 'PROPOSAL_MISSING', severity: 'UNKNOWN', message: '尚无可验证的方案。', entityId: doc.id }] } }),
  });
  const headers = { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'application/json' };
  const login = await app.inject({ method: 'POST', url: '/api/session', headers, payload: {} });
  const secured = { ...headers, cookie: login.headers['set-cookie'].split(';')[0], 'x-csrf-token': login.json().csrfToken };
  const response = await app.inject({ method: 'POST', url: '/api/plan-runs', headers: secured, payload: { document: doc, prompt: '生成计划', mode: 'generate' } });
  const events = sseEvents(response.body);
  assert.equal(events.some((event) => event.type === 'card' && event.card.kind === 'plan'), false);
  assert.equal(events.at(-1).outcome, 'incomplete');
  await app.close();
});

test('AMap proxy requires a local session and rejects non-allowlisted paths', async () => {
  const app = await createApp({ instanceCode: 'one-time-code', liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-secret' });
  const headers = { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'application/json' };
  const noSession = await app.inject({ method: 'GET', url: '/_AMapService/admin/metadata' });
  assert.equal(noSession.statusCode, 401);
  const login = await app.inject({ method: 'POST', url: '/api/session', headers, payload: { code: 'one-time-code' } });
  const response = await app.inject({ method: 'GET', url: '/_AMapService/admin/metadata?key=attacker&jscode=attacker', headers: { host: 'localhost:3000', cookie: login.headers['set-cookie'].split(';')[0] } });
  assert.equal(response.statusCode, 404);
  assert.equal(response.body.includes('attacker'), false);
  await app.close();
});

test('AMap transit route fixture normalizes bus and walking segments with aggregate fare and date', async () => {
  const now = Date.parse('2026-11-07T00:00:00Z');
  let requestedUrl;
  let routeCalls = 0;
  const app = await createApp({ liveEnabled: true, quotaConfirmed: true, amapWebKey: 'fixture-key' }, {
    now: () => now,
    mapFetch: async (url) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === '/v3/place/text') return Response.json({ status: '1', pois: [{ id: 'p-1', name: '甲地', location: '120.1,30.2', adcode: '330100', citycode: '0571', address: '' }] });
      requestedUrl = String(url);
      routeCalls++;
      if (parsed.pathname === '/v5/direction/walking') return Response.json({ status: '1', route: { paths: [{ distance: '500', duration: '999', cost: { duration: '420' }, steps: [{ instruction: '步行', distance: '500', duration: '420' }] }] } });
      return Response.json({ status: '1', route: { transits: [{ distance: '1200', duration: '1200', cost: { cost: '2.5' }, segments: [
        { walking: { distance: '100', duration: '120' } },
        { bus: { steps: [{ name: 'K1路', distance: '800', duration: '600' }] }, cost: { transit_fee: '2.5' } },
        { railway: { name: '地铁2号线', distance: '5000', duration: '900' } },
        { walking: { distance: '300', duration: '300' } },
      ] }] } });
    },
  });
  const headers = { host: 'localhost:4174', origin: 'http://localhost:4174', 'content-type': 'application/json' };
  const login = await app.inject({ method: 'POST', url: '/api/session', headers, payload: {} });
  const secured = { ...headers, cookie: login.headers['set-cookie'].split(';')[0], 'x-csrf-token': login.json().csrfToken };
  const found = await app.inject({ method: 'POST', url: '/api/places/search', headers: secured, payload: { city: '杭州', query: '甲地' } });
  const place = found.json().places[0];
  const response = await app.inject({ method: 'POST', url: '/api/routes/estimate', headers: secured, payload: { from: place, to: place, mode: 'transit', date: '2027-05-01' } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().routes[0].segments, [
    { mode: 'walk', name: '步行接驳', distanceMeters: 100, durationMinutes: 2 },
    { mode: 'bus', name: 'K1路', distanceMeters: 800, durationMinutes: 10 },
    { mode: 'subway', name: '地铁2号线', distanceMeters: 5000, durationMinutes: 15 },
    { mode: 'walk', name: '步行接驳', distanceMeters: 300, durationMinutes: 5 },
  ]);
  assert.equal(response.json().routes[0].walkingMeters, 400);
  assert.equal(response.json().routes[0].transfers, 1);
  assert.equal(response.json().routes[0].fareMinor, 250);
  assert.equal(response.json().routes[0].applicableDate, '2027-05-01');
  assert.equal(place.citycode, '0571');
  assert.match(requestedUrl, /date=2027-05-01/);
  assert.equal(new URL(requestedUrl).searchParams.get('time'), '9-00');
  assert.equal(new URL(requestedUrl).searchParams.get('show_fields'), 'cost');
  assert.match(requestedUrl, /city1=0571/);
  assert.equal(response.json().routes[0].departureTime, '09:00');
  const timedRequest = (departureTime) => app.inject({ method: 'POST', url: '/api/routes/estimate', headers: secured,
    payload: { from: place, to: place, mode: 'transit', date: '2027-05-01', departureTime } });
  const afternoon = await timedRequest('15:50');
  assert.equal(afternoon.json().routes[0].departureTime, '15:50');
  assert.equal(new URL(requestedUrl).searchParams.get('time'), '15-50');
  const walk = await app.inject({ method: 'POST', url: '/api/routes/estimate', headers: secured, payload: { from: place, to: place, mode: 'walk', date: '2027-05-01' } });
  assert.equal(walk.json().routes[0].durationMinutes, 7); // cost.duration 420s preferred over path.duration 999s
  assert.equal(new URL(requestedUrl).searchParams.get('show_fields'), 'cost');
  assert.equal(routeCalls, 3);
  assert.equal((await timedRequest('09:00')).json().routes[0].departureTime, '09:00');
  assert.equal((await timedRequest('15:50')).json().routes[0].departureTime, '15:50');
  assert.equal((await timedRequest('24:02')).statusCode, 400);
  assert.equal(routeCalls, 3); // two distinct transit clocks + one uncached walk; cached repeats above cost zero
  await app.close();
});

test('one session map-call ledger covers search, route estimates, and the JS proxy', async () => {
  const now = Date.parse('2026-11-07T00:00:00Z');
  let upstreamCalls = 0;
  const app = await createApp({ liveEnabled: true, quotaConfirmed: true, amapWebKey: 'fixture-key', mapSessionLimit: 2 }, {
    now: () => now,
    mapFetch: async (url) => { upstreamCalls++; const parsed = new URL(String(url)); return parsed.pathname === '/v3/place/text'
      ? Response.json({ status: '1', pois: [{ id: 'p-1', name: 'P', location: '120.1,30.2', adcode: '330100', citycode: '0571' }] })
      : Response.json({ status: '1', route: { paths: [{ distance: '200', duration: '300', steps: [{ road: '步行', distance: '200', duration: '300' }] }] } }); },
  });
  const headers = { host: 'localhost:4174', origin: 'http://localhost:4174', 'content-type': 'application/json' };
  const login = await app.inject({ method: 'POST', url: '/api/session', headers, payload: {} });
  const secured = { ...headers, cookie: login.headers['set-cookie'].split(';')[0], 'x-csrf-token': login.json().csrfToken };
  const found = await app.inject({ method: 'POST', url: '/api/places/search', headers: secured, payload: { city: '杭州', query: 'P' } });
  assert.equal(found.statusCode, 200);
  const place = found.json().places[0];
  const route = await app.inject({ method: 'POST', url: '/api/routes/estimate', headers: secured, payload: { from: place, to: place, mode: 'walk', date: '2027-05-01' } });
  assert.equal(route.statusCode, 200);
  const proxy = await app.inject({ method: 'GET', url: '/_AMapService/v3/geocode/geo?address=test', headers: { host: headers.host, cookie: secured.cookie } });
  assert.equal(proxy.statusCode, 429);
  assert.equal(proxy.json().error.code, 'MAP_SESSION_LIMIT');
  assert.equal(upstreamCalls, 2);
  await app.close();
});

test('only one active planning run is allowed per session', async () => {
  const doc = createSampleTrip('杭州', 1);
  let release;
  const app = await createApp({ liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-secret', modelApiKey: 'model-secret', modelBaseUrl: 'https://model.invalid/v1' }, {
    searchPlaces: async () => [{ id: 'p1', name: 'P', coordinate: null, address: null, adcode: null, provenance: 'AMAP', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: false }],
    runPlanner: async () => new Promise((resolve) => { release = () => resolve({ proposal: {}, validation: {} }); }),
  });
  const headers = { host: 'localhost:4174', origin: 'http://localhost:4174', 'content-type': 'application/json' };
  const login = await app.inject({ method: 'POST', url: '/api/session', headers, payload: {} });
  const secured = { ...headers, cookie: login.headers['set-cookie'].split(';')[0], 'x-csrf-token': login.json().csrfToken };
  await app.inject({ method: 'POST', url: '/api/places/search', headers: secured, payload: { city: '杭州', query: 'P' } });
  const request = { document: doc, prompt: 'plan', mode: 'generate' };
  const first = app.inject({ method: 'POST', url: '/api/plan-runs', headers: secured, payload: request });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const second = await app.inject({ method: 'POST', url: '/api/plan-runs', headers: secured, payload: request });
  assert.equal(second.statusCode, 429);
  assert.equal(second.json().error.code, 'RUN_LIMIT');
  release();
  await first;
  await app.close();
});
