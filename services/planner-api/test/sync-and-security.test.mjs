import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { evaluateCommand } from '@morrow/domain';
import { AmapError } from '@morrow/amap';
import { applyChanges, createSampleTrip, createTripDocument, restoreDocument } from '@morrow/web-core';
import { createApp, mergePrivateFields, projectForActor } from '../src/app.ts';
import { defaultHostAllowed, isPrivateAddress, isPrivateLanHost } from '../src/security.ts';
import { PlannerStorage, CLEANUP_INTERVAL_MS, RUN_RETENTION_MS } from '../src/storage.ts';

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

test('SQLite retention removes expired sessions and old traces on open and hourly, not current data', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const path = join(tempDir(t), 'retention.sqlite');
  let time = Date.parse('2030-05-01T12:00:00Z');
  const db = new PlannerStorage(path, () => time);
  const ownerScope = 'test-scope';
  for (const [id, delta] of [['old', -1], ['edge', 0], ['fresh', CLEANUP_INTERVAL_MS * 2]]) {
    db.saveSession({ id, ownerScope, csrf: 'test', actorId: 'member', createdAt: time - 100,
      expiresAt: time + delta, places: [], routes: [], mapCalls: 0 });
    db.saveAgentRun({ runId: id, ownerScope, tripId: null, trace: {}, outcome: 'ok', durationMs: 1,
      startedAt: new Date(time - RUN_RETENTION_MS + delta).toISOString() });
  }
  db.putConversation(ownerScope, 'keep', [{ role: 'user', content: '保留' }], time);
  db.close();
  const reopened = new PlannerStorage(path, () => time);
  try {
    assert.equal(reopened.loadSession('old'), undefined);
    assert.equal(reopened.loadSession('edge'), undefined);
    assert.deepEqual(reopened.listAgentRuns(ownerScope).map(run => run.runId), ['fresh', 'edge']);
    reopened.saveSession({ ...reopened.loadSession('fresh'), id: 'due', expiresAt: time + 10 });
    time += CLEANUP_INTERVAL_MS;
    t.mock.timers.tick(CLEANUP_INTERVAL_MS);
    assert.equal(reopened.loadSession('due'), undefined);
    assert.ok(reopened.loadSession('fresh'));
    assert.deepEqual(reopened.listAgentRuns(ownerScope).map(run => run.runId), ['fresh']);
    assert.equal(reopened.getConversation(ownerScope, 'keep').version, 1);
  } finally { reopened.close(); }
});

test('logout requires CSRF and revokes the cookie in memory and SQLite, even with a late map write', async t => {
  const storagePath = join(tempDir(t), 'logout.sqlite');
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const app = await createApp({ storagePath, logger: false, liveEnabled: true, quotaConfirmed: true, production: true, amapWebKey: 'map-test' }, {
    searchPlaces: async () => { entered.resolve(); await release.promise; return []; },
  });
  const { login, headers } = await sessionFor(app);
  const { ['content-type']: ignored, ...withoutBody } = headers;
  const probe = () => app.inject({ method: 'GET', url: '/api/session', headers: withoutBody });
  const inflight = app.inject({ method: 'POST', url: '/api/places/search', headers,
    payload: { city: '杭州', query: '西湖' } }).then(response => response);
  try {
    await Promise.race([entered.promise, inflight.then(res => assert.fail(`map call ended early: ${res.statusCode}`))]);
    assert.equal(login.json().defaultActor, true);
    const bad = await app.inject({ method: 'DELETE', url: '/api/session', headers: { ...withoutBody, 'x-csrf-token': 'invalid' } });
    assert.equal(bad.statusCode, 403);
    assert.equal((await probe()).json().authenticated, true);
    const logout = await app.inject({ method: 'DELETE', url: '/api/session', headers: withoutBody });
    assert.equal(logout.statusCode, 200, logout.body);
    assert.deepEqual(logout.json(), { authenticated: false });
    assert.match(logout.headers['set-cookie'], /^morrow_session=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0; Secure/);
    release.resolve();
    await inflight;
    const after = await probe();
    assert.equal(after.json().authenticated, false);
    assert.equal(after.headers['set-cookie'], undefined, 'GET must not log the browser back in');
    assert.equal((await app.inject({ method: 'GET', url: '/api/sync/trips', headers })).statusCode, 401);
  } finally { release.resolve(); await inflight; await app.close(); }
  const db = new DatabaseSync(storagePath);
  try { assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0); }
  finally { db.close(); }
});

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

test('only owners can delete with server CAS; a durable, scoped tombstone blocks stale re-uploads', async t => {
  const storagePath = join(tempDir(t), 'deleted-trip.sqlite');
  const cfg = { logger: false, storagePath, instanceCode: undefined };
  const app = await createApp(cfg);
  const owner = await sessionFor(app);
  const editor = await sessionFor(app, 'localhost:4174', { actorId: 'editor' }, { cookie: owner.headers.cookie });
  const otherScope = await sessionFor(app);
  const document = createSampleTrip('杭州', 1);
  document.core.trip.members.push({ actorId: 'editor', role: 'editor', active: true });
  const url = `/api/sync/trips/${document.id}`;
  const remove = (headers, expectedRevision) => app.inject({ method: 'DELETE', url, headers, payload: { expectedRevision } });
  try {
    for (const { headers } of [owner, otherScope]) {
      const upload = await app.inject({ method: 'PUT', url, headers, payload: { document, expectedRevision: null } });
      assert.equal(upload.statusCode, 200, upload.body);
      const put = await app.inject({ method: 'PUT', url: `/api/sync/conversations/${document.id}`, headers,
        payload: { messages: [{ role: 'user', content: '只属于这个作用域' }] } });
      assert.equal(put.statusCode, 200, put.body);
    }
    assert.equal((await remove(editor.headers, 1)).statusCode, 403);
    assert.equal((await remove({ ...owner.headers, 'x-csrf-token': 'bad' }, 1)).statusCode, 403);
    assert.equal((await remove(owner.headers, null)).statusCode, 400);
    const stale = await remove(owner.headers, 0);
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().currentRevision, 1);
    const removed = await remove(owner.headers, 1);
    assert.equal(removed.statusCode, 200, removed.body);
    assert.deepEqual(removed.json(), { deleted: true });
    assert.equal((await app.inject({ method: 'GET', url, headers: owner.headers })).statusCode, 404);
    assert.equal((await remove(owner.headers, 1)).statusCode, 404);
    assert.deepEqual((await app.inject({ method: 'GET', url: '/api/sync/trips', headers: owner.headers })).json().trips, []);
  } finally { await app.close(); }
  const restarted = await createApp(cfg);
  try {
    for (const expectedRevision of [1, 0, null]) {
      const retry = await restarted.inject({ method: 'PUT', url, headers: owner.headers, payload: { document, expectedRevision } });
      assert.equal(retry.statusCode, 409);
      assert.equal(retry.json().error.code, 'STALE_REVISION');
      assert.equal(retry.json().currentRevision, null);
    }
    assert.equal((await restarted.inject({ method: 'GET', url, headers: otherScope.headers })).statusCode, 200);
    const conversation = `/api/sync/conversations/${document.id}`;
    assert.equal((await restarted.inject({ method: 'PUT', url: conversation, headers: owner.headers, payload: { messages: [] } })).statusCode, 403);
    assert.equal((await restarted.inject({ method: 'GET', url: conversation, headers: otherScope.headers })).json().messages.length, 1);
  } finally { await restarted.close(); }
  const db = new DatabaseSync(storagePath);
  try { assert.equal(db.prepare('SELECT COUNT(*) AS n FROM conversations').get().n, 1); }
  finally { db.close(); }
});

test('deletion drops messages and traces in both trip namespaces and blocks late planner writes', () => {
  const db = new PlannerStorage();
  try {
    const ownerScope = 'home', document = createSampleTrip('杭州', 1), tripId = document.id;
    const uploaded = db.saveTrip({ tripId, ownerScope, document, ledger: [], actorId: document.core.trip.creatorId,
      revision: 0, planningVersion: document.core.trip.planningVersion, updatedAt: Date.now() }, null);
    const ids = [tripId, document.core.trip.id];
    const saveRun = id => db.saveAgentRun({ ownerScope, tripId: id, runId: id, startedAt: new Date().toISOString(),
      trace: {}, outcome: 'ok', durationMs: 1 });
    for (const id of ids) {
      db.putConversation(ownerScope, id, [], Date.now());
      saveRun(id);
    }
    assert.equal(db.listAgentRuns(ownerScope).length, 2);
    assert.equal(db.deleteTrip(ownerScope, tripId, uploaded.trip.revision).ok, true);
    for (const id of ids) {
      assert.equal(db.getConversation(ownerScope, id), undefined);
      assert.equal(db.putConversation(ownerScope, id, [], Date.now()), null);
      saveRun(id);
    }
    assert.deepEqual(db.listAgentRuns(ownerScope), []);
  } finally { db.close(); }
});

test('member changes are owner-only, advance membership CAS and isolate viewer notes and checklists', async t => {
  const app = await createApp({ logger: false, instanceCode: 'members-test' });
  t.after(() => app.close());
  const owner = await sessionFor(app);
  const guest = await sessionFor(app, 'localhost:4174', { actorId: 'guest' });
  const document = createSampleTrip('苏州', 1);
  const url = `/api/sync/trips/${document.id}`;
  const read = headers => app.inject({ method: 'GET', url, headers });
  const change = (headers, role, expectedRevision, actorId = 'guest') => app.inject({ method: 'PATCH',
    url: `${url}/members/${actorId}`, headers, payload: { role, expectedRevision } });
  const send = command => app.inject({ method: 'POST', url: `${url}/commands`, headers: guest.headers, payload: { command } });
  assert.equal(guest.login.json().defaultActor, false);
  assert.equal((await app.inject({ method: 'GET', url: '/api/session', headers: guest.headers })).json().defaultActor, false);
  const created = await app.inject({ method: 'PUT', url, headers: owner.headers, payload: { document, expectedRevision: null } });
  assert.equal(created.statusCode, 200, created.body);
  assert.equal((await change(owner.headers, 'owner', 1)).statusCode, 400);
  assert.equal((await change(owner.headers, null, 1, document.core.trip.ownerId)).statusCode, 403);
  assert.equal((await change(owner.headers, 'viewer', 0)).statusCode, 409);
  const added = await change(owner.headers, 'viewer', 1);
  assert.equal(added.statusCode, 200, added.body);
  const trip = added.json().document.core.trip;
  assert.equal(trip.membershipVersion, document.core.trip.membershipVersion + 1);
  assert.equal(added.json().planningVersion, created.json().planningVersion);
  assert.equal((await change(guest.headers, 'editor', 2)).statusCode, 403);
  const base = { tripId: trip.id, expectedMembershipVersion: trip.membershipVersion, expectedEntityVersion: 0 };
  const note = { ...base, kind: 'upsertPrivateNote', opId: 'note', noteId: 'note', visitId: null, body: '个人备注' };
  const item = { ...base, kind: 'upsertPrivateChecklistItem', opId: 'item', itemId: 'item', category: '个人', label: '个人清单', checked: false };
  assert.equal((await send(note)).statusCode, 200);
  const saved = await send(item);
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().planningVersion, trip.planningVersion);
  assert.equal(saved.json().receipt.actorId, 'guest');
  assert.equal((await send(item)).json().replayed, true);
  assert.equal((await send({ ...item, opId: 'stale', checked: true })).statusCode, 409);
  const view = (await read(guest.headers)).json().document.core;
  assert.equal(view.privateNotes[0].body, note.body);
  assert.equal(view.privateChecklistItems[0].label, item.label);
  assert.doesNotMatch((await read(owner.headers)).body, /个人备注|个人清单/);
  const editor = await change(owner.headers, 'editor', saved.json().revision);
  assert.equal(editor.statusCode, 200, editor.body);
  assert.doesNotMatch(editor.body, /个人备注|个人清单/);
  assert.equal((await send({ ...note, opId: 'old-member', expectedEntityVersion: 1 })).statusCode, 409);
  assert.equal((await change(guest.headers, null, editor.json().revision)).statusCode, 403);
  const removed = await change(owner.headers, null, editor.json().revision);
  assert.equal(removed.statusCode, 200, removed.body);
  assert.equal(removed.json().document.core.trip.members.find(m => m.actorId === 'guest').active, false);
  assert.equal((await read(guest.headers)).statusCode, 403);
  assert.equal((await send(item)).statusCode, 403);
  const stale = await app.inject({ method: 'PUT', url, headers: owner.headers,
    payload: { document: editor.json().document, expectedRevision: removed.json().revision } });
  assert.equal(stale.statusCode, 409, 'a stale member list cannot resurrect a removed member');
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
  writeFileSync(join(dir, 'third-party-licenses.txt'), 'third-party notices\n');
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
  // PWA metadata cache headers follow the resolved static file (dot segments, duplicate slashes, encoded chars).
  for (const url of [
    '/./pwa-manifest.json', '/assets/../pwa-manifest.json', '//pwa-manifest.json', '//sw.js',
    '/%2E/pwa-manifest%2Ejson', '/%73w.js', '/sw%2Ejs',
  ]) {
    const normalized = await app.inject({ method: 'GET', url, headers: { host: 'localhost:4174' } });
    assert.equal(normalized.statusCode, 200, `${url} should resolve to static metadata`);
    assert.equal(normalized.headers['cache-control'], 'no-cache', `${url} must keep PWA metadata uncached`);
  }
  // Paths that escape the static root must stay rejected (404), never clamped back onto an in-root file.
  // app.inject normalizes dot segments client-side, so send raw request-targets over loopback TCP instead.
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const port = Number(new URL(address).port);
  const rawGet = (path) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET', headers: { host: 'localhost:4174' } }, res => {
      res.resume(); res.on('end', () => resolve({ statusCode: res.statusCode }));
    });
    req.on('error', reject); req.end();
  });
  for (const path of ['/../../index.html', '/assets/../../sw.js', '/%2e%2e/%2e%2e/index.html', '/assets/..%2f..%2fsw.js', '/..\\..\\index.html']) {
    const escaped = await rawGet(path);
    assert.equal(escaped.statusCode, 404, `${path} must be rejected as out-of-root traversal`);
  }
  if (process.platform === 'win32' || process.platform === 'darwin') {
    // Case-insensitive filesystems still hit the files; cache policy must come from the canonical relative path.
    for (const [url, expected] of [['/SW.JS', 'no-cache'], ['/PWA-MANIFEST.JSON', 'no-cache'], ['/ASSETS/APP.JS', /immutable/]]) {
      const cased = await app.inject({ method: 'GET', url, headers: { host: 'localhost:4174' } });
      assert.equal(cased.statusCode, 200, `${url} should resolve on a case-insensitive filesystem`);
      if (expected instanceof RegExp) assert.match(cased.headers['cache-control'], expected, `${url} must keep canonical cache policy`);
      else assert.equal(cased.headers['cache-control'], expected, `${url} must keep canonical cache policy`);
    }
  }
  const licensesRes = await app.inject({ method: 'GET', url: '/third-party-licenses.txt', headers: { host: 'localhost:4174' } });
  assert.equal(licensesRes.statusCode, 200);
  assert.equal(licensesRes.headers['content-type'], 'text/plain; charset=utf-8');
  assert.match(licensesRes.headers['cache-control'], /public, max-age=86400/);
  assert.equal(licensesRes.body, 'third-party notices\n');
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
    assert.deepEqual(reloadProbe.json(), { authenticated: true, csrfToken: csrf, actorId: login.json().actorId, defaultActor: true, localRequest: false });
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

test('LAN Host whitelist rejects public fc/fd-prefixed domains for DNS rebinding and allows bracketed IPv6 ULA', async t => {
  const cfg = { allowLan: true };
  for (const host of ['fc-example.com', 'fd00.example.com', 'fc-example.com:4174', 'fd00.example.com:4174', 'fe80-example.com', '[fc::1]']) {
    assert.equal(isPrivateLanHost(host), false, host);
    assert.equal(defaultHostAllowed(host, cfg), false, host);
  }
  for (const host of ['[fd00::1]', '[fd00::1]:4174', '[fc00::2]:4174', '[fd12::1]:4174', '[fe80::1]:4174']) {
    assert.equal(isPrivateLanHost(host), true, host);
    assert.equal(defaultHostAllowed(host, cfg), true, host);
  }
  // IPv6 ULA / fc00::/7 prefix match must require full hex hextets (fc::1 is 00fc::1, outside ULA).
  assert.equal(isPrivateAddress('fc::1'), false);
  assert.equal(isPrivateAddress('fd00::1'), true);
  assert.equal(isPrivateAddress('fc00::1'), true);
  assert.equal(isPrivateAddress('fd12::1'), true);
  // ALLOW_LAN=true and ALLOWED_HOSTS unset: public fc/fd domains must fail closed at Host gate, ULA must pass.
  const app = await createApp({ logger: false, allowLan: true, instanceCode: 'lan-rebind-code' });
  t.after(() => app.close());
  for (const host of ['fc-example.com', 'fd00.example.com', 'fc-example.com:4174']) {
    const res = await app.inject({ method: 'GET', url: '/api/health', headers: { host } });
    assert.equal(res.statusCode, 403, host);
    assert.equal(res.json().error.code, 'HOST_NOT_ALLOWED');
  }
  const ula = await app.inject({ method: 'GET', url: '/api/health', headers: { host: '[fd00::1]:4174' } });
  assert.equal(ula.statusCode, 200, ula.body);
});

test('sync + Undo restore of public visit survives merge without resurrecting public tombstones (and preserves peer private tombstones)', async t => {
  const app = await createApp({ logger: false, instanceCode: 'undo-tomb-house', allowLan: true, allowedHosts: ['192.168.1.5:4174'] });
  t.after(() => app.close());
  const creatorSession = await sessionFor(app, '192.168.1.5:4174', { code: 'undo-tomb-house' });
  const editorSession = await sessionFor(app, '192.168.1.5:4174', { code: 'undo-tomb-house', actorId: 'member-b' });

  const base = createSampleTrip('杭州', 1);
  const creatorId = base.core.trip.creatorId;
  base.core.trip.members.push({ actorId: 'member-b', role: 'editor', active: true });
  const up1 = await app.inject({ method: 'PUT', url: `/api/sync/trips/${base.id}`, headers: creatorSession.headers, payload: { document: base, expectedRevision: null } });
  assert.equal(up1.statusCode, 200, up1.body);

  // Delete a public visit locally (creates public visit tombstone), push, then Undo via restoreDocument and push again.
  const victimId = base.core.visits[0].id;
  const removed = applyChanges(base, [{ kind: 'removeVisit', visitId: victimId }], new Date().toISOString());
  assert.equal(removed.ok, true);
  assert.equal(removed.document.core.tombstones.some(t => t.kind === 'visit' && t.id === victimId), true);
  const up2 = await app.inject({ method: 'PUT', url: `/api/sync/trips/${base.id}`, headers: creatorSession.headers,
    payload: { document: removed.document, expectedRevision: up1.json().revision } });
  assert.equal(up2.statusCode, 200, up2.body);

  const undone = restoreDocument(removed.document, base, new Date().toISOString(), creatorId);
  assert.equal(undone.core.visits.some(v => v.id === victimId), true);
  assert.equal(undone.core.tombstones.some(t => t.kind === 'visit' && t.id === victimId), false);
  const up3 = await app.inject({ method: 'PUT', url: `/api/sync/trips/${base.id}`, headers: creatorSession.headers,
    payload: { document: undone, expectedRevision: up2.json().revision } });
  assert.equal(up3.statusCode, 200, `Undo push must not fail with INVALID_DOCUMENT: ${up3.body}`);
  assert.equal(up3.json().document.core.visits.some(v => v.id === victimId), true);
  assert.equal(up3.json().document.core.tombstones.some(t => t.kind === 'visit' && t.id === victimId), false);
  const gotAfter = await app.inject({ method: 'GET', url: `/api/sync/trips/${base.id}`, headers: editorSession.headers });
  assert.equal(gotAfter.statusCode, 200);
  assert.equal(gotAfter.json().document.core.visits.some(v => v.id === victimId), true);

  // Public tombstones are taken from incoming; only OTHER members' private tombstones come from stored.
  const storedDoc = structuredClone(removed.document);
  storedDoc.core.tombstones.push(
    { kind: 'private-note', id: 'peer-deleted-note', version: 1, creatorId: 'member-b' },
    { kind: 'private-note', id: 'own-deleted-note', version: 1, creatorId },
  );
  const incomingDoc = structuredClone(undone);
  const merged = mergePrivateFields(storedDoc, incomingDoc, creatorId);
  assert.equal(merged.core.tombstones.some(t => t.kind === 'visit' && t.id === victimId), false, 'stored public tombstone must not overwrite incoming Undo');
  assert.equal(merged.core.tombstones.some(t => t.kind === 'private-note' && t.id === 'peer-deleted-note' && t.creatorId === 'member-b'), true);
  assert.equal(merged.core.tombstones.some(t => t.kind === 'private-note' && t.id === 'own-deleted-note'), false, 'caller private tombstone follows incoming');
});

test('PUT /api/sync/trips/:id rejects non-owner editor changes to ownerId, members, membershipVersion and core.trip.id with 403', async t => {
  const app = await createApp({ logger: false, instanceCode: 'editor-guard-house', allowLan: true, allowedHosts: ['192.168.1.5:4174'] });
  t.after(() => app.close());
  const creator = await sessionFor(app, '192.168.1.5:4174', { code: 'editor-guard-house' });
  const editor = await sessionFor(app, '192.168.1.5:4174', { code: 'editor-guard-house', actorId: 'editor-1' });

  const doc = createSampleTrip('苏州', 1);
  doc.core.trip.members.push({ actorId: 'editor-1', role: 'editor', active: true });
  const up = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: creator.headers, payload: { document: doc, expectedRevision: null } });
  assert.equal(up.statusCode, 200, up.body);

  const got = await app.inject({ method: 'GET', url: `/api/sync/trips/${doc.id}`, headers: editor.headers });
  assert.equal(got.statusCode, 200);
  const peerView = got.json().document;
  const revision = got.json().revision;

  const mutations = [
    d => { d.core.trip.ownerId = 'editor-1'; },
    d => { d.core.trip.ownerId = 'non-member-owner'; },
    d => { d.core.trip.members = d.core.trip.members.map(m => m.actorId === 'editor-1' ? { ...m, role: 'owner' } : m); },
    d => { d.core.trip.members.push({ actorId: 'newcomer', role: 'viewer', active: true }); },
    d => { d.core.trip.membershipVersion += 1; },
    d => { d.core.trip.id = 'trip-forged-core-id'; },
    d => {
      const oldId = d.core.trip.id;
      d.core.trip.id = 'trip-forged-consistent';
      for (const day of d.core.days) if (day.tripId === oldId) day.tripId = d.core.trip.id;
      for (const visit of d.core.visits) if (visit.tripId === oldId) visit.tripId = d.core.trip.id;
    },
    d => { d.core.trip.creatorId = 'editor-1'; },
  ];
  for (const [index, mutate] of mutations.entries()) {
    const forged = structuredClone(peerView);
    mutate(forged);
    const res = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: editor.headers,
      payload: { document: forged, expectedRevision: revision } });
    assert.equal(res.statusCode, 403, `mutation #${index} expected 403, got ${res.statusCode}: ${res.body}`);
    assert.equal(res.json().error.code, 'NOT_AUTHORIZED');
  }

  // Ordinary non-membership field edits by an editor still succeed.
  const allowedEdit = structuredClone(peerView);
  allowedEdit.core.trip.title = 'Editor 正常调整标题';
  const okPut = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: editor.headers,
    payload: { document: allowedEdit, expectedRevision: revision } });
  assert.equal(okPut.statusCode, 200, okPut.body);
  assert.equal(okPut.json().document.core.trip.title, 'Editor 正常调整标题');
});

test('conversations, agent-runs and run traces enforce trip membership and actorId beyond ownerScope on LAN', async t => {
  const app = await createApp({
    logger: false, instanceCode: 'resource-authz-house', allowLan: true, allowedHosts: ['192.168.1.5:4174'],
    liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-k', modelApiKey: 'model-k', modelBaseUrl: 'https://model.invalid/v1',
  }, {
    runPlanner: async () => ({
      proposal: { id: 'p-none', changes: [] },
      validation: { status: 'DRAFT', findings: [] },
      reply: '这是属于原行程拥有者的回复', trace: [{ step: 0, tool: 'private_lookup', args: { q: 'secret' }, durationMs: 2 }],
    }),
  });
  t.after(() => app.close());
  const creator = await sessionFor(app, '192.168.1.5:4174', { code: 'resource-authz-house' });
  const memberB = await sessionFor(app, '192.168.1.5:4174', { code: 'resource-authz-house', actorId: 'member-b' });
  const viewer = await sessionFor(app, '192.168.1.5:4174', { code: 'resource-authz-house', actorId: 'viewer-c' });
  const stranger = await sessionFor(app, '192.168.1.5:4174', { code: 'resource-authz-house', actorId: 'stranger-lan' });

  const solo = createSampleTrip('杭州', 1); // creator-only trip: member-b and stranger are NOT members
  const shared = createSampleTrip('苏州', 1);
  shared.core.trip.members.push({ actorId: 'member-b', role: 'editor', active: true }, { actorId: 'viewer-c', role: 'viewer', active: true });
  for (const d of [solo, shared]) {
    const up = await app.inject({ method: 'PUT', url: `/api/sync/trips/${d.id}`, headers: creator.headers, payload: { document: d, expectedRevision: null } });
    assert.equal(up.statusCode, 200, up.body);
  }

  const planRes = await app.inject({ method: 'POST', url: '/api/plan-runs', headers: creator.headers,
    payload: { document: solo, prompt: '属于拥有者行程的私密提问', mode: 'adjust', conversationId: solo.id } });
  assert.equal(planRes.statusCode, 200, planRes.body);
  const runId = sseEvents(planRes.body).find(e => e.runId)?.runId;
  assert.ok(runId);

  for (const outsider of [memberB, stranger]) {
    const getConv = await app.inject({ method: 'GET', url: `/api/sync/conversations/${solo.id}`, headers: outsider.headers });
    assert.equal(getConv.statusCode, 403, getConv.body);
    const putConv = await app.inject({ method: 'PUT', url: `/api/sync/conversations/${solo.id}`, headers: outsider.headers,
      payload: { messages: [{ role: 'user', content: '越权写入' }], expectedVersion: 1 } });
    assert.equal(putConv.statusCode, 403, putConv.body);
    const trace = await app.inject({ method: 'GET', url: `/api/plan-runs/${runId}/trace`, headers: outsider.headers });
    assert.equal(trace.statusCode, 403, trace.body);
    const list = await app.inject({ method: 'GET', url: '/api/agent-runs', headers: outsider.headers });
    assert.equal(list.statusCode, 200);
    assert.equal(list.json().runs.some(r => r.runId === runId || r.tripId === solo.id), false);
  }

  // Owner can read own conversation, trace, and run list.
  const ownerConv = await app.inject({ method: 'GET', url: `/api/sync/conversations/${solo.id}`, headers: creator.headers });
  assert.equal(ownerConv.statusCode, 200);
  assert.equal(ownerConv.json().messages.some(m => m.content.includes('属于拥有者行程')), true);
  const ownerTrace = await app.inject({ method: 'GET', url: `/api/plan-runs/${runId}/trace`, headers: creator.headers });
  assert.equal(ownerTrace.statusCode, 200);
  assert.equal(ownerTrace.json().trace.prompt, '属于拥有者行程的私密提问');
  const ownerList = await app.inject({ method: 'GET', url: '/api/agent-runs', headers: creator.headers });
  assert.equal(ownerList.json().runs.some(r => r.runId === runId), true);
  assert.equal('actorId' in ownerList.json().runs[0], false, 'run list response shape unchanged');

  // Shared trip conversation: active member-b can read/write, non-member stranger is rejected.
  const putShared = await app.inject({ method: 'PUT', url: `/api/sync/conversations/${shared.id}`, headers: creator.headers,
    payload: { messages: [{ role: 'user', content: '共享行程讨论' }], expectedVersion: 0 } });
  assert.equal(putShared.statusCode, 200, putShared.body);
  const bGet = await app.inject({ method: 'GET', url: `/api/sync/conversations/${shared.id}`, headers: memberB.headers });
  assert.equal(bGet.statusCode, 200);
  const bPut = await app.inject({ method: 'PUT', url: `/api/sync/conversations/${shared.id}`, headers: memberB.headers,
    payload: { messages: [...bGet.json().messages, { role: 'assistant', content: 'member-b 回复' }], expectedVersion: bGet.json().version } });
  assert.equal(bPut.statusCode, 200, bPut.body);
  assert.equal((await app.inject({ method: 'GET', url: `/api/sync/conversations/${shared.id}`, headers: stranger.headers })).statusCode, 403);
  assert.equal((await app.inject({ method: 'PUT', url: `/api/sync/conversations/${shared.id}`, headers: stranger.headers,
    payload: { messages: [], expectedVersion: 2 } })).statusCode, 403);

  // Read-only viewer can read the shared conversation but cannot overwrite or clear it (PUT requires canEdit).
  const viewerGet = await app.inject({ method: 'GET', url: `/api/sync/conversations/${shared.id}`, headers: viewer.headers });
  assert.equal(viewerGet.statusCode, 200, viewerGet.body);
  assert.equal(viewerGet.json().messages.length, 2);
  const viewerClear = await app.inject({ method: 'PUT', url: `/api/sync/conversations/${shared.id}`, headers: viewer.headers,
    payload: { messages: [], expectedVersion: viewerGet.json().version } });
  assert.equal(viewerClear.statusCode, 403, viewerClear.body);
  assert.equal(viewerClear.json().error.code, 'NOT_AUTHORIZED');
  const afterViewerClear = await app.inject({ method: 'GET', url: `/api/sync/conversations/${shared.id}`, headers: creator.headers });
  assert.equal(afterViewerClear.json().messages.length, 2, 'viewer clear attempt must not alter conversation');

  // POST /api/plan-runs must reject non-members and viewers before streaming: no history leak, no turn injection, no run attached to others' trip.
  const soloConvBefore = await app.inject({ method: 'GET', url: `/api/sync/conversations/${solo.id}`, headers: creator.headers });
  const soloMessageCount = soloConvBefore.json().messages.length;
  const outsiderDoc = createSampleTrip('成都', 1);
  for (const attempt of [
    { headers: memberB.headers, payload: { document: solo, prompt: '越权读取私密历史', mode: 'adjust', conversationId: solo.id } },
    { headers: stranger.headers, payload: { document: solo, prompt: '越权读取私密历史', mode: 'adjust', conversationId: solo.id } },
    { headers: stranger.headers, payload: { document: solo, prompt: '伪造挂载到他人行程', mode: 'adjust', conversationId: 'fresh-stranger-conv' } },
    { headers: stranger.headers, payload: { document: outsiderDoc, prompt: '注入他人会话', mode: 'adjust', conversationId: solo.id } },
    { headers: viewer.headers, payload: { document: shared, prompt: '只读成员不能写回共享对话', mode: 'adjust', conversationId: shared.id } },
    { headers: viewer.headers, payload: { document: shared, prompt: '只读成员也不能挂载运行记录', mode: 'adjust', conversationId: 'fresh-viewer-conv' } },
  ]) {
    const denied = await app.inject({ method: 'POST', url: '/api/plan-runs', headers: attempt.headers, payload: attempt.payload });
    assert.equal(denied.statusCode, 403, denied.body);
    assert.equal(denied.json().error.code, 'NOT_AUTHORIZED');
  }
  const soloConvAfter = await app.inject({ method: 'GET', url: `/api/sync/conversations/${solo.id}`, headers: creator.headers });
  assert.equal(soloConvAfter.json().messages.length, soloMessageCount, 'denied plan runs must not append to victim conversation');
  const strangerRuns = await app.inject({ method: 'GET', url: '/api/agent-runs', headers: stranger.headers });
  assert.equal(strangerRuns.json().runs.some(r => r.tripId === solo.id || r.tripId === shared.id), false);

  // Editor member-b can still run the planner on the shared trip and persist its conversation.
  const editorRun = await app.inject({ method: 'POST', url: '/api/plan-runs', headers: memberB.headers,
    payload: { document: shared, prompt: 'editor 对共享行程提问', mode: 'adjust', conversationId: shared.id } });
  assert.equal(editorRun.statusCode, 200, editorRun.body);
  const afterEditorRun = await app.inject({ method: 'GET', url: `/api/sync/conversations/${shared.id}`, headers: creator.headers });
  assert.equal(afterEditorRun.json().messages.some(m => m.content.includes('editor 对共享行程提问')), true);

  // Non-trip conversation id: protected by recorded creator session actorId.
  const customId = 'custom-conversation-actor-scope';
  assert.equal((await app.inject({ method: 'PUT', url: `/api/sync/conversations/${customId}`, headers: creator.headers,
    payload: { messages: [{ role: 'user', content: '自定义会话' }], expectedVersion: 0 } })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: `/api/sync/conversations/${customId}`, headers: creator.headers })).statusCode, 200);
  assert.equal((await app.inject({ method: 'GET', url: `/api/sync/conversations/${customId}`, headers: memberB.headers })).statusCode, 403);
  assert.equal((await app.inject({ method: 'PUT', url: `/api/sync/conversations/${customId}`, headers: memberB.headers,
    payload: { messages: [{ role: 'user', content: '覆盖他人自定义会话' }], expectedVersion: 1 } })).statusCode, 403);
});

test('GET /api/agent-runs pages past hidden runs and filters with a single trip index', async t => {
  const dir = tempDir(t); const storagePath = join(dir, 'runs-page.sqlite');
  const app = await createApp({
    logger: false, storagePath, instanceCode: 'runs-page-house', allowLan: true, allowedHosts: ['192.168.1.5:4174'],
    liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-k', modelApiKey: 'model-k', modelBaseUrl: 'https://model.invalid/v1',
  }, {
    runPlanner: async () => ({ proposal: { id: 'p-none', changes: [] }, validation: { status: 'DRAFT', findings: [] }, reply: '已完成本轮处理。' }),
  });
  t.after(() => app.close());
  const host = '192.168.1.5:4174';
  const creator = await sessionFor(app, host, { code: 'runs-page-house' });
  const doc = createSampleTrip('杭州', 1);
  const up = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: creator.headers, payload: { document: doc, expectedRevision: null } });
  assert.equal(up.statusCode, 200, up.body);
  const runRes = await app.inject({ method: 'POST', url: '/api/plan-runs', headers: creator.headers,
    payload: { document: doc, prompt: '分页可见性检查', mode: 'adjust', conversationId: doc.id } });
  assert.equal(runRes.statusCode, 200, runRes.body);
  const runId = sseEvents(runRes.body).find(e => e.runId)?.runId;
  assert.ok(runId);

  const db = new DatabaseSync(storagePath);
  t.after(() => { try { db.close(); } catch { /* already closed */ } });
  const ownerScope = String(db.prepare('SELECT owner_scope FROM sessions LIMIT 1').get().owner_scope);
  // Put the creator's run at the oldest timestamp, then add 205 newer runs owned by another actor with no stored trip (so hidden).
  db.prepare('UPDATE agent_runs SET started_at = ? WHERE run_id = ?').run('2020-01-01T00:00:00.000Z', runId);
  for (let i = 0; i < 205; i++) {
    const stamp = `2099-01-01T${String(1 + Math.floor(i / 3600)).padStart(2, '0')}:${String(Math.floor((i % 3600) / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`;
    db.prepare(`INSERT INTO agent_runs (run_id, owner_scope, trip_id, started_at, duration_ms, outcome, trace_json, actor_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(`other-run-${i}`, ownerScope, null, stamp, 1, 'proposal_ready', '{}', 'other-actor');
  }

  const list = await app.inject({ method: 'GET', url: '/api/agent-runs', headers: creator.headers });
  assert.equal(list.statusCode, 200, list.body);
  assert.equal(list.json().runs.some(r => r.runId === runId), true, 'older visible run must survive 205 newer hidden runs');
  assert.equal(list.json().runs.some(r => r.runId.startsWith('other-run-')), false);
  assert.equal(list.json().runs.every(r => !('actorId' in r)), true);
});
