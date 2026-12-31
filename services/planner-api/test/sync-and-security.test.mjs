import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { evaluateCommand } from '@morrow/domain';
import { AmapError } from '@morrow/amap';
import { applyChanges, createSampleTrip, createTripDocument, restoreDocument } from '@morrow/web-core';
import { createApp, mergePrivateFields, projectForActor } from '../src/app.ts';
import { isPrivateLanHost } from '../src/security.ts';

function sseEvents(body) {
  return body.trim().split(/\r?\n\r?\n/).flatMap(entry => {
    const data = entry.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
    return data ? [JSON.parse(data)] : [];
  });
}

async function sessionFor(app, host = 'localhost:4174', payload = {}, extraHeaders = {}) {
  const headers = { host, origin: `http://${host}`, 'content-type': 'application/json', ...extraHeaders };
  const login = await app.inject({ method: 'POST', url: '/api/session', headers, payload });
  return { login, headers: { host, origin: `http://${host}`, 'content-type': 'application/json', cookie: login.headers['set-cookie'].split(';')[0], 'x-csrf-token': login.json().csrfToken } };
}

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'morrow-api-test-'));
  t.after(() => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } });
  return dir;
}

test('SQLite persists sessions, conversation turns and agent run traces across process restarts', async t => {
  const dir = tempDir(t); const storagePath = join(dir, 'morrow.sqlite');
  const cfg = { logger: false, storagePath, liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-k', modelApiKey: 'model-k', modelBaseUrl: 'https://model.invalid/v1' };
  const doc = createSampleTrip('杭州', 1);
  const runIdRef = { id: '' };
  const app1 = await createApp(cfg, {
    runPlanner: async (input, stream) => {
      stream?.onText('请先确认预算范围。');
      return {
        proposal: { id: 'p-empty', changes: [] },
        validation: { status: 'DRAFT', findings: [{ code: 'USER_CHOICE_REQUIRED', severity: 'UNKNOWN', message: '预算范围？', entityId: input.document.id }] },
        clarifications: [{ question: '预算范围？', choices: ['1000元', '2000元'], multi: false }],
        usage: { inputTokens: 12, outputTokens: 8 },
        trace: [{ step: 0, tool: 'ask_clarification', args: { question: '预算范围？' }, durationMs: 5 }],
      };
    },
  });
  const s1 = await sessionFor(app1);
  const res = await app1.inject({ method: 'POST', url: '/api/plan-runs', headers: s1.headers, payload: { document: doc, prompt: '帮我做预算', mode: 'adjust' } });
  assert.equal(res.statusCode, 200);
  runIdRef.id = sseEvents(res.body).find(e => e.runId)?.runId;
  const conv1 = await app1.inject({ method: 'GET', url: `/api/sync/conversations/${doc.id}`, headers: s1.headers });
  assert.equal(conv1.json().messages.length, 2);
  assert.match(conv1.json().messages[1].content, /预算范围/);
  await app1.close();

  // Simulate a fresh process with an empty in-memory Map and the SAME cookie on disk SQLite.
  const app2 = await createApp(cfg, { runPlanner: async () => ({ proposal: {}, validation: {} }) });
  const list = await app2.inject({ method: 'GET', url: '/api/agent-runs', headers: s1.headers });
  assert.equal(list.statusCode, 200);
  assert.equal(list.json().runs.length, 1);
  const trace = await app2.inject({ method: 'GET', url: `/api/plan-runs/${runIdRef.id}/trace`, headers: s1.headers });
  assert.equal(trace.statusCode, 200);
  assert.equal(trace.json().trace.prompt, '帮我做预算');
  assert.deepEqual(trace.json().trace.tokenUsage, { promptTokens: 12, completionTokens: 8, totalTokens: 20 });
  assert.equal(trace.json().trace.toolCalls[0].tool, 'ask_clarification');
  const conv2 = await app2.inject({ method: 'GET', url: `/api/sync/conversations/${doc.id}`, headers: s1.headers });
  assert.equal(conv2.json().messages.length, 2, 'conversation history survives server restart');
  await app2.close();
});

test('cross-device sync uses domain CAS, idempotent replay, and isolates private notes and bookings', async t => {
  const app = await createApp({ logger: false, instanceCode: 'house-code', allowLan: true, allowedHosts: ['192.168.1.5:4174'] });
  t.after(() => app.close());
  const lanHeaders = { host: '192.168.1.5:4174', origin: 'http://192.168.1.5:4174' };
  // Two independent LAN devices (different session cookies) logging in with the shared instance code.
  const device1 = await sessionFor(app, '192.168.1.5:4174', { code: 'house-code' }, { 'x-test-device': '1' });
  const device2 = await sessionFor(app, '192.168.1.5:4174', { code: 'house-code' });
  assert.notEqual(device1.headers.cookie, device2.headers.cookie);

  const doc = createTripDocument({ city: '苏州', startDate: '2030-05-01', dayCount: 1, people: 2, hotel: null, hotelCostMinor: 0,
    totalBudgetMinor: 100000, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: 5000, maxTransfers: 4, mustVisit: [], preferences: [], naturalLanguage: '' }, '2030-01-01T00:00:00.000Z');
  const creator = doc.core.trip.creatorId;
  doc.core.trip.members.push({ actorId: 'member-b', role: 'editor', active: true });

  const put1 = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: device1.headers, payload: { document: doc, expectedRevision: null } });
  assert.equal(put1.statusCode, 200, put1.body);
  assert.equal(put1.json().revision, 1);

  // Device 2 sees device 1's trip without sharing cookies.
  const gotByDevice2 = await app.inject({ method: 'GET', url: `/api/sync/trips/${doc.id}`, headers: device2.headers });
  assert.equal(gotByDevice2.statusCode, 200);
  assert.equal(gotByDevice2.json().document.core.trip.id, doc.core.trip.id);

  // Stale CAS push rejected.
  const stale = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: device2.headers, payload: { document: doc, expectedRevision: null } });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error.code, 'STALE_REVISION');

  // Domain command with CAS + ledger idempotency.
  const tripNow = gotByDevice2.json().document;
  const command = { kind: 'upsertTripPreference', opId: 'op-pref-1', tripId: doc.core.trip.id, expectedMembershipVersion: tripNow.core.trip.membershipVersion,
    expectedPlanningVersion: tripNow.core.trip.planningVersion, preferenceId: 'pref-pace', expectedEntityVersion: 0, dimension: 'pace', values: ['relaxed'] };
  const cmd1 = await app.inject({ method: 'POST', url: `/api/sync/trips/${doc.id}/commands`, headers: device1.headers, payload: { command } });
  assert.equal(cmd1.statusCode, 200, cmd1.body);
  assert.equal(cmd1.json().planningVersion, tripNow.core.trip.planningVersion + 1);
  assert.deepEqual(cmd1.json().document.core.tripPreferences[0].values, ['relaxed']);

  const replay = await app.inject({ method: 'POST', url: `/api/sync/trips/${doc.id}/commands`, headers: device1.headers, payload: { command } });
  assert.equal(replay.statusCode, 200);
  assert.equal(replay.json().replayed, true);
  assert.equal(replay.json().planningVersion, cmd1.json().planningVersion);

  const conflict = await app.inject({ method: 'POST', url: `/api/sync/trips/${doc.id}/commands`, headers: device1.headers, payload: { command: { ...command, values: ['intensive'] } } });
  assert.equal(conflict.statusCode, 409);
  assert.equal(conflict.json().error.code, 'OP_ID_CONFLICT');

  // Private projection & merge invariants across creator and editor member-b.
  const seededPlace = { id: 'poi-sync-1', name: '测试展馆', coordinate: null, address: null, adcode: null, provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: false };
  const seededVisit = applyChanges(tripNow, [{ kind: 'addVisit', dayId: tripNow.core.days[0].id, place: seededPlace, title: '测试展馆', timing: null, minimumStayMinutes: null, costMinor: 1000 }]);
  assert.equal(seededVisit.ok, true, JSON.stringify(seededVisit.findings));
  const baseDoc = seededVisit.document;
  const realVisitId = baseDoc.core.visits.at(-1).id;
  let core = baseDoc.core; const ledger = [];
  for (const [actorId, opId, body] of [[creator, 'n-a', 'A的私密备注'], ['member-b', 'n-b', 'B的私密备注']]) {
    const ev = evaluateCommand(core, { kind: 'upsertPrivateNote', opId, tripId: core.trip.id, expectedMembershipVersion: core.trip.membershipVersion,
      noteId: `note-${opId}`, expectedEntityVersion: 0, visitId: null, body }, { actorId, operationLedger: ledger, currencyDefinitions: [{ code: core.trip.currency, minorUnitExponent: 2 }] });
    assert.equal(ev.status, 'TRANSITION', JSON.stringify(ev));
    core = ev.next; ledger.push(ev.pendingOperation);
  }
  const withBooking = { ...baseDoc, core, visitDetails: { ...baseDoc.visitDetails, [realVisitId]: { ...baseDoc.visitDetails[realVisitId], booking: { category: 'other', confirmedAt: null, trainCode: null, remark: '私有票据' } } } };
  const stored = { tripId: baseDoc.id, ownerScope: 's', actorId: creator, document: withBooking, ledger, revision: 1, planningVersion: core.trip.planningVersion, updatedAt: Date.now() };
  const viewA = projectForActor(stored, creator);
  const viewB = projectForActor(stored, 'member-b');
  assert.equal(viewA.core.privateNotes.some(n => n.body === 'A的私密备注'), true);
  assert.equal(viewA.core.privateNotes.some(n => n.body === 'B的私密备注'), false);
  assert.equal(viewB.core.privateNotes.some(n => n.body === 'B的私密备注'), true);
  assert.equal(viewB.core.privateNotes.some(n => n.body === 'A的私密备注'), false);
  for (const details of Object.values(viewB.visitDetails)) assert.equal(details.booking, undefined);
  // Editor B pushes its peer projection: creator A's private note must survive the merge.
  const merged = mergePrivateFields(withBooking, viewB, 'member-b');
  assert.equal(merged.core.privateNotes.some(n => n.body === 'A的私密备注'), true);
  assert.equal(merged.core.privateNotes.some(n => n.body === 'B的私密备注'), true);
  assert.equal(Object.values(merged.visitDetails).some(d => d.booking?.remark === '私有票据'), true);
});

test('LAN instance-code brute force is rate-limited and spoofing localhost Host from a LAN IP cannot bypass code', async () => {
  const app = await createApp({ logger: false, instanceCode: 'real-code', allowLan: true, sessionAttemptLimit: 3 });
  const headers = { host: 'localhost:4174', origin: 'http://localhost:4174', 'content-type': 'application/json' };
  // Same loopback-looking Host header, but non-loopback client IP: must still require the instance code.
  for (let i = 1; i <= 3; i++) {
    const attempt = await app.inject({ method: 'POST', url: '/api/session', headers, remoteAddress: '192.168.1.99', payload: { code: 'wrong' } });
    assert.equal(attempt.statusCode, i < 3 ? 401 : 429);
  }
  const locked = await app.inject({ method: 'POST', url: '/api/session', headers, remoteAddress: '192.168.1.99', payload: { code: 'real-code' } });
  assert.equal(locked.statusCode, 429);
  assert.equal(locked.json().error.code, 'SESSION_CODE_RATE_LIMIT');
  // Different LAN client IP not blocked by another client's failures.
  const other = await app.inject({ method: 'POST', url: '/api/session', headers, remoteAddress: '192.168.1.20', payload: { code: 'real-code' } });
  assert.equal(other.statusCode, 200);
  await app.close();
});

test('SSE surfaces structured upstream error codes and never leaks keys or raw internal messages', async () => {
  const doc = createSampleTrip('杭州', 1);
  for (const [thrown, expectedCode] of [
    [new AmapError('MAP_AUTH_FAILED'), 'MAP_AUTH_FAILED'],
    [Object.assign(new Error('upstream 429 quota detail'), { statusCode: 429 }), 'MODEL_RATE_LIMITED'],
    [new Error('internal failure secret-model-key'), 'PLANNER_ERROR'],
  ]) {
    const app = await createApp({ logger: false, liveEnabled: true, quotaConfirmed: true, amapWebKey: 'secret-map-key', modelApiKey: 'secret-model-key', modelBaseUrl: 'https://model.invalid/v1' }, {
      runPlanner: async () => { throw thrown; },
    });
    const s = await sessionFor(app);
    const res = await app.inject({ method: 'POST', url: '/api/plan-runs', headers: s.headers, payload: { document: doc, prompt: 'x', mode: 'adjust' } });
    const events = sseEvents(res.body);
    const last = events.at(-1);
    assert.equal(last.type, 'error');
    assert.equal(last.errorCode, expectedCode);
    assert.doesNotMatch(res.body, /secret-model-key|secret-map-key|internal failure/);
    await app.close();
  }
});

test('cold REST route estimation prewarms from document and supports drive without weakening session ownership', async () => {
  const doc = createSampleTrip('杭州', 1);
  const now = Date.now();
  const routes = [];
  const app = await createApp({ logger: false, liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-k' }, {
    estimateRoutes: async (from, to, mode, date) => {
      routes.push([from.id, to.id, mode]);
      return [{ fromPlaceId: from.id, toPlaceId: to.id, mode, applicableDate: date, durationMinutes: 20, walkingMeters: 0, transfers: 0, fareMinor: 1500,
        distanceMeters: 3000, provenance: 'AMAP', estimated: false, retrievedAt: new Date(now).toISOString(), expiresAt: new Date(now + 600_000).toISOString() }];
    },
  });
  const s = await sessionFor(app);
  const anchor = Object.values(doc.placeDetails)[0];
  const otherId = doc.core.visits[0].placeId;
  const res = await app.inject({ method: 'POST', url: '/api/routes/estimate', headers: s.headers,
    payload: { document: doc, from: anchor, to: doc.placeDetails[otherId], mode: 'drive', date: doc.core.days[0].date } });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json().routes[0].mode, 'drive');
  assert.deepEqual(routes[0], [anchor.id, otherId, 'drive']);

  const forged = await app.inject({ method: 'POST', url: '/api/routes/estimate', headers: s.headers,
    payload: { document: doc, from: { id: 'never-seen-id' }, to: doc.placeDetails[otherId], mode: 'drive', date: doc.core.days[0].date } });
  assert.equal(forged.statusCode, 400);
  assert.equal(forged.json().error.code, 'UNKNOWN_PLACE');
  await app.close();
});

test('production static hosting streams files with ETag/Cache-Control and supports 304', async t => {
  const dir = tempDir(t);
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(join(dir, 'index.html'), '<html>morrow</html>');
  writeFileSync(join(dir, 'assets', 'app.js'), 'console.log(1);');
  writeFileSync(join(dir, 'assets', 'model.glb'), Buffer.alloc(1024 * 1024, 7));
  writeFileSync(join(dir, 'manifest.webmanifest'), JSON.stringify({ name: '向野', start_url: './', scope: './', display: 'standalone' }));
  writeFileSync(join(dir, 'pwa-manifest.json'), JSON.stringify({ base: '/', precache: ['index.html'] }));
  writeFileSync(join(dir, 'sw.js'), 'self.addEventListener("install", () => {});');
  const app = await createApp({ logger: false, production: true, staticRoot: dir });
  const pwaManifestRes = await app.inject({ method: 'GET', url: '/pwa-manifest.json?fresh=1', headers: { host: 'localhost:4174' } });
  assert.equal(pwaManifestRes.statusCode, 200);
  assert.match(pwaManifestRes.headers['content-type'], /application\/json/);
  assert.equal(pwaManifestRes.headers['cache-control'], 'no-cache');
  const encodedPwaManifestRes = await app.inject({ method: 'GET', url: '/pwa-manifest%2Ejson', headers: { host: 'localhost:4174' } });
  assert.equal(encodedPwaManifestRes.statusCode, 200);
  assert.equal(encodedPwaManifestRes.headers['cache-control'], 'no-cache');
  const manifestRes = await app.inject({ method: 'GET', url: '/manifest.webmanifest', headers: { host: 'localhost:4174' } });
  assert.equal(manifestRes.statusCode, 200);
  assert.match(manifestRes.headers['content-type'], /application\/manifest\+json/);
  assert.equal(manifestRes.json().start_url, './');
  assert.equal(manifestRes.json().scope, './');
  const swRes = await app.inject({ method: 'GET', url: '/sw.js', headers: { host: 'localhost:4174' } });
  assert.equal(swRes.statusCode, 200);
  assert.match(swRes.headers['content-type'], /javascript/);
  assert.match(swRes.headers['cache-control'], /no-cache/);
  const first = await app.inject({ method: 'GET', url: '/assets/app.js', headers: { host: 'localhost:4174' } });
  assert.equal(first.statusCode, 200);
  assert.match(first.headers['cache-control'], /immutable/);
  assert.ok(first.headers.etag);
  const second = await app.inject({ method: 'GET', url: '/assets/app.js', headers: { host: 'localhost:4174', 'if-none-match': first.headers.etag } });
  assert.equal(second.statusCode, 304);
  assert.equal(second.body.length, 0);
  const html = await app.inject({ method: 'GET', url: '/', headers: { host: 'localhost:4174' } });
  assert.equal(html.headers['cache-control'], 'no-cache');
  const htmlWithQuery = await app.inject({ method: 'GET', url: '/?view=rail', headers: { host: 'localhost:4174' } });
  assert.equal(htmlWithQuery.statusCode, 200);
  assert.match(htmlWithQuery.headers['content-type'], /text\/html/);
  assert.match(htmlWithQuery.body, /morrow/);
  const glb = await app.inject({ method: 'GET', url: '/assets/model.glb', headers: { host: 'localhost:4174' } });
  assert.equal(glb.statusCode, 200);
  assert.equal(glb.rawPayload.length, 1024 * 1024);
  await app.close();
});

test('app.close() aborts active planning runs and closes promptly', async () => {
  const app = await createApp({ logger: false, liveEnabled: true, quotaConfirmed: true, amapWebKey: 'm', modelApiKey: 'k', modelBaseUrl: 'https://model.invalid/v1' }, {
    runPlanner: (input) => new Promise((_resolve, reject) => {
      input.signal.addEventListener('abort', () => reject(input.signal.reason), { once: true });
    }),
  });
  const doc = createSampleTrip('杭州', 1);
  const s = await sessionFor(app);
  const inflight = app.inject({ method: 'POST', url: '/api/plan-runs', headers: s.headers, payload: { document: doc, prompt: 'x', mode: 'adjust' } });
  await new Promise(resolve => setTimeout(resolve, 30));
  await app.close();
  await inflight;
  assert.ok(true);
});

test('GET /api/session reuses valid LAN cookies and never increments loginFailures or returns 401/429', async t => {
  const app = await createApp({ logger: false, instanceCode: 'real-lan-code', allowLan: true, sessionAttemptLimit: 3, allowedHosts: ['192.168.1.5:4174'] });
  t.after(() => app.close());
  const lanHost = '192.168.1.5:4174';
  const lanHeaders = { host: lanHost, origin: `http://${lanHost}` };
  const lanIp = '192.168.1.77';

  // 20 consecutive unauthenticated GET probes: all 200 authenticated:false requiresCode:true, never 401, never counted as login failures.
  for (let i = 0; i < 20; i++) {
    const probe = await app.inject({ method: 'GET', url: '/api/session', headers: lanHeaders, remoteAddress: lanIp });
    assert.equal(probe.statusCode, 200);
    assert.match(probe.headers['cache-control'] ?? '', /no-store/);
    assert.deepEqual(probe.json(), { authenticated: false, requiresCode: true, localRequest: false });
  }

  // Prove loginFailures was never incremented by GET: with sessionAttemptLimit=3, a valid POST still succeeds immediately.
  const login = await app.inject({ method: 'POST', url: '/api/session', headers: { ...lanHeaders, 'content-type': 'application/json' },
    remoteAddress: lanIp, payload: { code: 'real-lan-code' } });
  assert.equal(login.statusCode, 200, 'GET probes must not count toward loginFailures');
  const cookie = login.headers['set-cookie'].split(';')[0];
  const csrf = login.json().csrfToken;

  // Subsequent page reloads with the cookie reuse the exact session without issuing a new session or touching failure counters.
  for (let i = 0; i < 12; i++) {
    const reloadProbe = await app.inject({ method: 'GET', url: '/api/session', headers: { ...lanHeaders, cookie }, remoteAddress: lanIp });
    assert.equal(reloadProbe.statusCode, 200);
    assert.match(reloadProbe.headers['cache-control'] ?? '', /no-store/);
    assert.deepEqual(reloadProbe.json(), { authenticated: true, csrfToken: csrf, actorId: login.json().actorId, localRequest: false });
    assert.equal(reloadProbe.headers['set-cookie'], undefined, 'GET session must not rotate cookies');
  }

  // Invalid/expired cookie probe also returns 200 unauthenticated without touching failure counters.
  const badCookie = await app.inject({ method: 'GET', url: '/api/session', headers: { ...lanHeaders, cookie: 'morrow_session=expired-or-forged-token' }, remoteAddress: lanIp });
  assert.equal(badCookie.statusCode, 200);
  assert.deepEqual(badCookie.json(), { authenticated: false, requiresCode: true, localRequest: false });
  const stillOk = await app.inject({ method: 'POST', url: '/api/session', headers: { ...lanHeaders, 'content-type': 'application/json' },
    remoteAddress: lanIp, payload: { code: 'real-lan-code' } });
  assert.equal(stillOk.statusCode, 200);
});

test('LAN host whitelist only treats real IPv6 ULA addresses as private, not fc/fd-prefixed domains', async t => {
  assert.equal(isPrivateLanHost('fc-example.com'), false);
  assert.equal(isPrivateLanHost('fd00.example.com'), false);
  assert.equal(isPrivateLanHost('fc00.example.com'), false);
  assert.equal(isPrivateLanHost('[fd00::1]'), true);
  assert.equal(isPrivateLanHost('[fc00::1]'), true);
  const app = await createApp({ logger: false, instanceCode: 'lan-code', allowLan: true });
  t.after(() => app.close());
  for (const host of ['fc-example.com:4174', 'fd00.example.com:4174']) {
    const denied = await app.inject({ method: 'GET', url: '/api/session', headers: { host, origin: `http://${host}` }, remoteAddress: '192.168.1.9' });
    assert.equal(denied.statusCode, 403, host);
    assert.equal(denied.json().error.code, 'HOST_NOT_ALLOWED');
  }
  const ipv6Host = '[fd00::1]:4174';
  const allowed = await app.inject({ method: 'GET', url: '/api/session', headers: { host: ipv6Host, origin: `http://${ipv6Host}` }, remoteAddress: '192.168.1.9' });
  assert.equal(allowed.statusCode, 200);
  assert.equal(allowed.json().requiresCode, true);
});

test('sync merge accepts client Undo/restoreDocument resurrecting deleted public visits and places', async t => {
  const app = await createApp({ logger: false });
  t.after(() => app.close());
  const s = await sessionFor(app);
  const now = '2030-01-01T00:00:00.000Z';
  const base = createSampleTrip('杭州', 1);
  const added = applyChanges(base, [{
    kind: 'addVisit', dayId: base.core.days[0].id, title: '新展馆', timing: null, minimumStayMinutes: null, costMinor: 1000,
    place: { id: 'poi-undo-1', name: '新展馆', coordinate: null, address: null, adcode: null, provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: false },
  }], now, base.revision);
  assert.equal(added.ok, true, JSON.stringify(added.findings));
  const addedDoc = added.document;
  const addedVisit = addedDoc.core.visits.at(-1);
  assert.equal(addedDoc.core.visits.some(v => v.id === addedVisit.id), true);
  const put1 = await app.inject({ method: 'PUT', url: `/api/sync/trips/${base.id}`, headers: s.headers, payload: { document: addedDoc, expectedRevision: null } });
  assert.equal(put1.statusCode, 200, put1.body);

  const undone = restoreDocument(addedDoc, base, now);
  assert.equal(undone.core.visits.some(v => v.id === addedVisit.id), false);
  assert.equal(undone.core.tombstones.some(t => t.kind === 'visit' && t.id === addedVisit.id), true);
  assert.equal(undone.core.tombstones.some(t => t.kind === 'place' && t.id === addedVisit.placeId), true);
  const put2 = await app.inject({ method: 'PUT', url: `/api/sync/trips/${base.id}`, headers: s.headers, payload: { document: undone, expectedRevision: 1 } });
  assert.equal(put2.statusCode, 200, put2.body);

  const redone = restoreDocument(undone, addedDoc, now);
  assert.equal(redone.core.visits.some(v => v.id === addedVisit.id), true);
  assert.equal(redone.core.tombstones.some(t => t.kind === 'visit' && t.id === addedVisit.id), false);
  assert.equal(redone.core.tombstones.some(t => t.kind === 'place' && t.id === addedVisit.placeId), false);
  const put3 = await app.inject({ method: 'PUT', url: `/api/sync/trips/${base.id}`, headers: s.headers, payload: { document: redone, expectedRevision: 2 } });
  assert.equal(put3.statusCode, 200, put3.body);
  assert.equal(put3.json().document.core.visits.some(v => v.id === addedVisit.id), true);
  assert.equal(put3.json().document.core.tombstones.some(t => (t.kind === 'visit' && t.id === addedVisit.id) || (t.kind === 'place' && t.id === addedVisit.placeId)), false);
});

test('member permissions protect trip ownership fields, conversations and agent traces', async t => {
  const lanHost = '192.168.1.5:4174';
  const app = await createApp({
    logger: false, instanceCode: 'house-code', allowLan: true, allowedHosts: [lanHost],
    liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-k', modelApiKey: 'model-k', modelBaseUrl: 'https://model.invalid/v1',
  }, {
    runPlanner: async () => ({ proposal: { id: 'p-empty', changes: [] }, validation: { status: 'DRAFT', findings: [] }, reply: '已完成' }),
  });
  t.after(() => app.close());
  const device1 = await sessionFor(app, lanHost, { code: 'house-code' });
  const memberB = await sessionFor(app, lanHost, { code: 'house-code', actorId: 'member-b' });
  const outsider = await sessionFor(app, lanHost, { code: 'house-code', actorId: 'outsider' });

  const doc = createTripDocument({ city: '苏州', startDate: '2030-05-01', dayCount: 1, people: 2, hotel: null, hotelCostMinor: 0,
    totalBudgetMinor: 100000, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: 5000, maxTransfers: 4, mustVisit: [], preferences: [], naturalLanguage: '' }, '2030-01-01T00:00:00.000Z');
  doc.core.trip.members.push({ actorId: 'member-b', role: 'editor', active: true });
  const put = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: device1.headers, payload: { document: doc, expectedRevision: null } });
  assert.equal(put.statusCode, 200, put.body);

  const forbiddenEdits = [
    candidate => { candidate.core.trip.ownerId = 'member-b'; },
    candidate => { candidate.core.trip.membershipVersion += 1; },
    candidate => { candidate.core.trip.members.push({ actorId: 'member-c', role: 'viewer', active: true }); },
    candidate => {
      const oldTripId = candidate.core.trip.id;
      candidate.core.trip.id = 'trip-renamed-by-editor';
      const lists = [candidate.core.days, candidate.core.places, candidate.core.visits, candidate.core.privateNotes,
        candidate.core.unscheduledPlaces, candidate.core.tripPreferences, candidate.core.actorPreferences,
        candidate.core.sharedChecklistItems, candidate.core.privateChecklistItems];
      for (const list of lists) for (const item of list) if (item.tripId === oldTripId) item.tripId = 'trip-renamed-by-editor';
    },
  ];
  for (const mutate of forbiddenEdits) {
    const candidate = structuredClone(doc);
    mutate(candidate);
    const denied = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: memberB.headers, payload: { document: candidate, expectedRevision: 1 } });
    assert.equal(denied.statusCode, 403, denied.body);
    assert.equal(denied.json().error.code, 'NOT_AUTHORIZED');
  }
  // Non-owner editor may still make ordinary trip edits.
  const edited = structuredClone(doc); edited.core.trip.title = '编辑后的标题';
  const allowed = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: memberB.headers, payload: { document: edited, expectedRevision: 1 } });
  assert.equal(allowed.statusCode, 200, allowed.body);

  const conversationPath = `/api/sync/conversations/${doc.id}`;
  const convPut = await app.inject({ method: 'PUT', url: conversationPath, headers: device1.headers, payload: { messages: [{ role: 'user', content: '私密对话' }] } });
  assert.equal(convPut.statusCode, 200, convPut.body);
  assert.equal((await app.inject({ method: 'GET', url: conversationPath, headers: outsider.headers })).statusCode, 403);
  assert.equal((await app.inject({ method: 'PUT', url: conversationPath, headers: outsider.headers, payload: { messages: [{ role: 'user', content: '越权写入' }] } })).statusCode, 403);
  assert.equal((await app.inject({ method: 'GET', url: conversationPath, headers: memberB.headers })).statusCode, 200);
  assert.equal((await app.inject({ method: 'PUT', url: conversationPath, headers: memberB.headers, payload: { messages: [{ role: 'user', content: '成员更新' }] } })).statusCode, 200);

  const runRes = await app.inject({ method: 'POST', url: '/api/plan-runs', headers: device1.headers, payload: { document: doc, prompt: '帮我做预算', mode: 'adjust' } });
  assert.equal(runRes.statusCode, 200, runRes.body);
  const runId = sseEvents(runRes.body).find(event => event.runId)?.runId;
  assert.ok(runId);
  const tracePath = `/api/plan-runs/${runId}/trace`;
  assert.equal((await app.inject({ method: 'GET', url: tracePath, headers: device1.headers })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: tracePath, headers: outsider.headers })).statusCode, 403);
  assert.equal((await app.inject({ method: 'GET', url: tracePath, headers: memberB.headers })).statusCode, 200);
  const outsiderRuns = await app.inject({ method: 'GET', url: '/api/agent-runs', headers: outsider.headers });
  assert.equal(outsiderRuns.statusCode, 200);
  assert.equal(outsiderRuns.json().runs.length, 0);
  const memberRuns = await app.inject({ method: 'GET', url: '/api/agent-runs', headers: memberB.headers });
  assert.equal(memberRuns.statusCode, 200);
  assert.equal(memberRuns.json().runs.some(run => run.runId === runId), true);
});

test('GET /api/session on loopback returns requiresCode:false and empty-code POST can switch actorId', async t => {
  const app = await createApp({ logger: false, allowLan: false, sessionAttemptLimit: 2 });
  t.after(() => app.close());
  const headers = { host: 'localhost:4174', origin: 'http://localhost:4174' };

  const initial = await app.inject({ method: 'GET', url: '/api/session', headers, remoteAddress: '127.0.0.1' });
  assert.equal(initial.statusCode, 200);
  assert.deepEqual(initial.json(), { authenticated: false, requiresCode: false, localRequest: true });
  assert.match(initial.headers['cache-control'] ?? '', /no-store/);

  // Switch actorId using empty password on loopback.
  const bind = await app.inject({ method: 'POST', url: '/api/session', headers: { ...headers, 'content-type': 'application/json' },
    remoteAddress: '127.0.0.1', payload: { code: '', actorId: 'bob-editor' } });
  assert.equal(bind.statusCode, 200, bind.body);
  assert.equal(bind.json().actorId, 'bob-editor');
  const cookie = bind.headers['set-cookie'].split(';')[0];

  const confirmed = await app.inject({ method: 'GET', url: '/api/session', headers: { ...headers, cookie }, remoteAddress: '127.0.0.1' });
  assert.equal(confirmed.statusCode, 200);
  assert.equal(confirmed.json().authenticated, true);
  assert.equal(confirmed.json().actorId, 'bob-editor');
  assert.equal(confirmed.json().localRequest, true);
  assert.equal(confirmed.json().csrfToken, bind.json().csrfToken);
});
