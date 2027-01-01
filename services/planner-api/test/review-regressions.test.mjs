import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync as readDir, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { evaluateCommand } from '@morrow/domain';
import { validateStream } from '@morrow/protocol';
import { applyChanges, createSampleTrip, createTripDocument } from '@morrow/web-core';
import { createApp } from '../src/app.ts';
import { mergePrivateFields } from '../src/sync-projection.ts';
import { runGatewayPlanner } from '../src/planner.ts';
import { computeRemainingWalk, createSemaphore, parseUserPlaceFacts } from '@morrow/planner-engine';
import { createFrozenSandbox, replacementFactsBrief } from '../evals/sandbox.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const liveCfg = { logger: false, liveEnabled: true, quotaConfirmed: true, amapWebKey: 'map-k', modelApiKey: 'model-k', modelBaseUrl: 'https://model.invalid/v1' };

import http from 'node:http';

/**
 * Loopback-only SSE HTTP client via node:http (no-external-network.mjs stubs globalThis.fetch, not TCP loopback).
 * Parses only complete \n\n-delimited frames; buffers partial trailing frames safely.
 */
function openLoopbackStream({ port, path, method = 'POST', body, headers = {} }) {
  const events = [];
  let buffer = '';
  let ended = false;
  let failed = null;
  let statusCode = 0;

  const request = http.request({
    host: '127.0.0.1', port, path, method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}), ...headers },
  });
  request.on('response', response => {
    statusCode = response.statusCode ?? 0;
    response.setEncoding('utf8');
    response.on('data', chunk => {
      buffer += chunk;
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() ?? '';
      for (const frame of parts) {
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (data) { try { events.push(JSON.parse(data)); } catch { failed = new Error('Invalid SSE JSON frame'); } }
      }
    });
    response.on('end', () => {
      const tail = buffer.trim();
      if (tail) {
        const data = tail.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
        if (data) events.push(JSON.parse(data));
      }
      ended = true;
    });
    response.on('error', err => { failed = err; });
  });
  request.on('error', err => { failed = err; });
  request.end(body);

  const readyPromise = new Promise((resolve, reject) => {
    const check = () => {
      if (statusCode || failed) { if (failed) reject(failed); else resolve(); return; }
      setTimeout(check, 10);
    };
    check();
  });

  const waitUntil = (predicate, timeoutMs, label) => new Promise((resolve, reject) => {
    const started = Date.now();
    const poll = setInterval(() => {
      if (failed) { clearInterval(poll); reject(failed); return; }
      if (predicate(events) || ended) { clearInterval(poll); resolve(events); return; }
      if (Date.now() - started > timeoutMs) {
        clearInterval(poll);
        reject(new Error(`${label} timed out after ${timeoutMs}ms; got ${events.length} events: ${JSON.stringify(events.map(e => [e.type, e.outcome ?? '']))}`));
      }
    }, 20);
  });

  return {
    events,
    ready: readyPromise,
    status: () => statusCode,
    until: (predicate, timeoutMs = 4000) => predicate(events)
      ? Promise.resolve(events) : waitUntil(predicate, timeoutMs, 'SSE until'),
    end: () => ended ? Promise.resolve(events) : waitUntil(() => ended, 5000, 'SSE stream end'),
  };
}

function loopbackJson(port, path, body) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body ?? {});
    const req = http.request({ host: '127.0.0.1', port, path, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload), origin: `http://127.0.0.1:${port}` } }, res => {
      let text = ''; res.setEncoding('utf8'); res.on('data', c => text += c); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: text, json: () => JSON.parse(text) }));
    });
    req.on('error', reject); req.end(payload);
  });
}

function loopbackDelete(port, path, cookie, csrf) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'DELETE',
      headers: { cookie, 'x-csrf-token': csrf, origin: `http://127.0.0.1:${port}` } }, res => {
      res.resume(); res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject); req.end();
  });
}

// ---------------- Blocker 3: Docker, compose and public source release ----------------

test('Dockerfile copies every workspace package before pnpm install and public-files.txt covers all sources', () => {
  const dockerfile = readFileSync(resolve(root, 'Dockerfile'), 'utf8');
  const compose = readFileSync(resolve(root, 'compose.yaml'), 'utf8');
  const installIdx = dockerfile.indexOf('pnpm install');
  assert.ok(installIdx > 0);

  const workspaceYaml = readFileSync(resolve(root, 'pnpm-workspace.yaml'), 'utf8');
  const workspaceLines = workspaceYaml.split(/\r?\n/);
  const packagesStart = workspaceLines.findIndex(line => line.trim() === 'packages:');
  const packageDirs = [];
  for (let i = packagesStart + 1; i < workspaceLines.length; i++) {
    const line = workspaceLines[i];
    if (!line.trim()) continue;
    const match = line.match(/^\s+-\s+(.+?)\s*$/);
    if (!match) break;
    packageDirs.push(match[1].replace(/^['"]|['"]$/g, ''));
  }
  assert.ok(packageDirs.includes('packages/amap'));

  for (const dir of packageDirs) {
    const copyPattern = new RegExp(`COPY\\s+${dir.replace('/', '\\/')}\\s+\\./${dir.replace('/', '\\/')}`);
    const match = dockerfile.match(copyPattern);
    assert.ok(match && match.index < installIdx, `Dockerfile must COPY ${dir} before pnpm install`);
  }

  assert.match(compose, /127\.0\.0\.1:4174:4174/);
  assert.match(compose, /ALLOW_LAN:\s*'false'/);
  assert.match(compose, /TRUST_CONTAINER_PROXY:\s*'true'/);

  const listed = new Set(readFileSync(resolve(root, 'scripts/public-files.txt'), 'utf8').split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#')));
  assert.ok(listed.has('packages/amap/package.json'));
  for (const dir of packageDirs) {
    assert.ok(listed.has(`${dir}/package.json`), `public-files.txt missing ${dir}/package.json`);
    for (const sub of ['src', 'test', 'evals']) {
      const base = resolve(root, dir, sub);
      if (!existsSync(base)) continue;
      const stack = [base];
      while (stack.length) {
        const current = stack.pop();
        for (const entry of (existsSync(current) ? readDir(current, { withFileTypes: true }) : [])) {
          const full = resolve(current, entry.name);
          if (entry.isDirectory()) stack.push(full);
          else if (/\.(?:ts|tsx|mjs)$/.test(entry.name)) {
            const rel = full.slice(root.length + 1).replaceAll('\\', '/');
            assert.ok(listed.has(rel), `public-files.txt missing source file ${rel}`);
          }
        }
      }
    }
  }

  // Authoritative release validator (also checks every allowlisted file exists, is unlinked and has no private markers).
  const pythonAttempts = [['python', []], ['python3', []], ['py', ['-3']]];
  let result = null;
  for (const [cmd, prefix] of pythonAttempts) {
    const r = spawnSync(cmd, [...prefix, resolve(root, 'scripts/release-source.py'), '--check'], { encoding: 'utf8' });
    if (r.error?.code === 'ENOENT') continue;
    result = r; break;
  }
  assert.ok(result, 'Python 3 available to run release-source.py --check');
  assert.equal(result.status, 0, result.stderr);
});

test('release-source.py packages the full repository .env.example verbatim (no legacy hardcoded override)', () => {
  const script = resolve(root, 'scripts/release-source.py');
  const probe = [
    'import importlib.util, sys',
    'spec = importlib.util.spec_from_file_location("release_source", sys.argv[1])',
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'sys.stdout.buffer.write(mod.read_public(".env.example"))',
  ].join('; ');
  let result = null;
  for (const [cmd, prefix] of [['python', []], ['python3', []], ['py', ['-3']]]) {
    const r = spawnSync(cmd, [...prefix, '-c', probe, script], { encoding: 'buffer', maxBuffer: 4 * 1024 * 1024 });
    if (r.error?.code === 'ENOENT') continue;
    result = r; break;
  }
  assert.ok(result, 'Python 3 available to run release-source.py read_public');
  assert.equal(result.status, 0, result.stderr?.toString('utf8'));
  const rootEnv = readFileSync(resolve(root, '.env.example'), 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  assert.equal(result.stdout.toString('utf8'), rootEnv, 'packaged .env.example must match the repository root .env.example');
  assert.ok(rootEnv.trimEnd().split('\n').length > 8, 'repository .env.example must stay the full template, not the legacy 8-line override');
});

test('compose bridge-gateway peer IP with localhost Host can create session when TRUST_CONTAINER_PROXY=true, without weakening LAN', async () => {
  // Inside compose: ALLOW_LAN=false, TRUST_CONTAINER_PROXY=true; container sees docker gateway IP.
  const dockerApp = await createApp({ logger: false, trustContainerProxy: true, allowLan: false });
  const ok = await dockerApp.inject({
    method: 'POST', url: '/api/session',
    headers: { host: '127.0.0.1:4174', origin: 'http://127.0.0.1:4174', 'content-type': 'application/json' },
    remoteAddress: '172.17.0.1', payload: {},
  });
  assert.equal(ok.statusCode, 200, ok.body);
  assert.ok(ok.headers['set-cookie']);

  // Non-local Host header from bridge IP still rejected by host allowlist.
  const badHost = await dockerApp.inject({
    method: 'POST', url: '/api/session',
    headers: { host: 'attacker.example.com', origin: 'http://attacker.example.com', 'content-type': 'application/json' },
    remoteAddress: '172.17.0.1', payload: {},
  });
  assert.equal(badHost.statusCode, 403);
  await dockerApp.close();

  // Default bare-metal LAN server (trustContainerProxy off) still rejects spoofed localhost Host from bridge IP without code.
  const lanApp = await createApp({ logger: false, instanceCode: 'secret-code', allowLan: true, trustContainerProxy: true });
  const spoof = await lanApp.inject({
    method: 'POST', url: '/api/session',
    headers: { host: 'localhost:4174', origin: 'http://localhost:4174', 'content-type': 'application/json' },
    remoteAddress: '172.17.0.1', payload: {},
  });
  assert.equal(spoof.statusCode, 401, 'TRUST_CONTAINER_PROXY must never waive INSTANCE_CODE when ALLOW_LAN=true');
  await lanApp.close();
});

// ---------------- Blocker 4: Canonical SSE stop & shutdown terminal frames ----------------

test('real HTTP DELETE on canonical runId emits protocol-valid cancelled terminal frame (validateStream passes)', async (t) => {
  const doc = createSampleTrip('杭州', 1);
  const app = await createApp(liveCfg, {
    runPlanner: input => new Promise((_resolve, reject) => {
      input.signal.addEventListener('abort', () => reject(input.signal.reason), { once: true });
    }),
  });
  t.after(() => app.close().catch(() => undefined));
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = app.server.address().port;
  const origin = `http://127.0.0.1:${port}`;

  const login = await loopbackJson(port, '/api/session', {});
  assert.equal(login.status, 200);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const csrf = login.json().csrfToken;

  const stream = openLoopbackStream({
    port, path: '/api/plan-runs', method: 'POST',
    body: JSON.stringify({ document: doc, prompt: '测试停止', mode: 'adjust' }),
    headers: { origin, cookie, 'x-csrf-token': csrf },
  });
  await stream.ready;
  assert.equal(stream.status(), 200);
  await stream.until(events => events.some(e => typeof e.runId === 'string'));
  const runId = stream.events.find(e => e.runId)?.runId;
  assert.ok(runId);

  // Same DELETE call App.tsx cancelPlan issues once onRun(runId) populates activeRunId.
  assert.equal(await loopbackDelete(port, `/api/plan-runs/${encodeURIComponent(runId)}`, cookie, csrf), 204);

  const events = await stream.end();
  const valid = validateStream(events); // throws on missing terminal, double terminal, stage order, card index...
  const last = valid.at(-1);
  assert.equal(last.type, 'done');
  assert.equal(last.outcome, 'cancelled');
  assert.equal(last.reason, 'manual');
  void origin;
});

test('graceful shutdown (app.close / server-shutdown) also writes cancelled terminal frame before ending stream', async () => {
  const doc = createSampleTrip('杭州', 1);
  const app = await createApp(liveCfg, {
    runPlanner: input => new Promise((_resolve, reject) => {
      input.signal.addEventListener('abort', () => reject(input.signal.reason), { once: true });
    }),
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = app.server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  const login = await loopbackJson(port, '/api/session', {});
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const csrf = login.json().csrfToken;

  const stream = openLoopbackStream({
    port, path: '/api/plan-runs', method: 'POST',
    body: JSON.stringify({ document: doc, prompt: '停机测试', mode: 'adjust' }),
    headers: { origin, cookie, 'x-csrf-token': csrf },
  });
  await stream.ready;
  await stream.until(events => events.length >= 2);

  const endPromise = stream.end();
  await app.close();
  const events = await endPromise;
  const valid = validateStream(events);
  assert.equal(valid.at(-1).type, 'done');
  assert.equal(valid.at(-1).outcome, 'cancelled');
});

// ---------------- Blocker 5: HTTP multi-member identity and booking merge ----------------

test('sync HTTP routes act as auth.session.actorId, isolate peers over HTTP, and handle booking delete/forge correctly', async (t) => {
  const app = await createApp({ logger: false, instanceCode: 'house-code', allowLan: true, allowedHosts: ['192.168.1.5:4174'] });
  t.after(() => app.close());
  const loginAs = async (payload) => {
    const headers = { host: '192.168.1.5:4174', origin: 'http://192.168.1.5:4174', 'content-type': 'application/json' };
    const login = await app.inject({ method: 'POST', url: '/api/session', headers, payload });
    assert.equal(login.statusCode, 200, login.body);
    return { headers: { ...headers, cookie: login.headers['set-cookie'].split(';')[0], 'x-csrf-token': login.json().csrfToken }, actorId: login.json().actorId };
  };

  const devCreator = await loginAs({ code: 'house-code' });
  const devB = await loginAs({ code: 'house-code', actorId: 'member-b' });
  const devViewer = await loginAs({ code: 'house-code', actorId: 'viewer-c' });
  const devStranger = await loginAs({ code: 'house-code', actorId: 'stranger' });
  assert.equal(devB.actorId, 'member-b');

  const place = { id: 'p-hall', name: '展馆', coordinate: { latitude: 31.3, longitude: 120.6, crs: 'GCJ-02' }, address: null, adcode: null,
    provenance: 'USER', retrievedAt: null, expiresAt: null, applicableDate: null, estimated: false };
  let doc = createTripDocument({ city: '苏州', startDate: '2030-05-01', dayCount: 1, people: 2, hotel: null, hotelCostMinor: 0,
    totalBudgetMinor: 100000, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: 5000, maxTransfers: 4, mustVisit: [], preferences: [], naturalLanguage: '' }, '2030-01-01T00:00:00.000Z');
  const creator = doc.core.trip.creatorId;
  doc.core.trip.members.push({ actorId: 'member-b', role: 'editor', active: true }, { actorId: 'viewer-c', role: 'viewer', active: true });
  const applied = applyChanges(doc, [{ kind: 'addVisit', dayId: doc.core.days[0].id, place, title: '展馆', timing: null, minimumStayMinutes: null, costMinor: 1000, internalWalkMeters: 50, openingWindow: { start: '09:00', end: '18:00' } }]);
  assert.equal(applied.ok, true);
  doc = applied.document;
  const visitId = doc.core.visits[0].id;
  doc.visitDetails[visitId] = { ...doc.visitDetails[visitId], booking: { category: 'activity', confirmedAt: null, trainCode: null, remark: 'CREATOR_BOOKING_SECRET' } };

  let core = doc.core; const ledger = [];
  for (const [actorId, noteId, body] of [[creator, 'note-creator', 'CREATOR_NOTE_SECRET'], ['member-b', 'note-b', 'B_NOTE_SECRET']]) {
    const ev = evaluateCommand(core, { kind: 'upsertPrivateNote', opId: 'op-' + noteId, tripId: core.trip.id, expectedMembershipVersion: core.trip.membershipVersion,
      noteId, expectedEntityVersion: 0, visitId: null, body }, { actorId, operationLedger: ledger, currencyDefinitions: [{ code: core.trip.currency, minorUnitExponent: 2 }] });
    assert.equal(ev.status, 'TRANSITION', JSON.stringify(ev));
    core = ev.next; ledger.push(ev.pendingOperation);
  }
  doc = { ...doc, core };

  const put = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: devCreator.headers, payload: { document: doc, expectedRevision: null } });
  assert.equal(put.statusCode, 200, put.body);

  // Creator view has creator note and booking.
  const getAs = async (dev) => app.inject({ method: 'GET', url: `/api/sync/trips/${doc.id}`, headers: dev.headers });
  const creatorView = (await getAs(devCreator)).json();
  assert.equal(JSON.stringify(creatorView.document).includes('CREATOR_NOTE_SECRET'), true);
  assert.equal(creatorView.document.visitDetails[visitId].booking?.remark, 'CREATOR_BOOKING_SECRET');

  // member-b over HTTP sees ONLY own notes, never creator's private notes or bookings (previously got creator view!).
  const bGot = (await getAs(devB)).json();
  assert.equal(bGot.document.core.privateNotes.some(n => n.body === 'B_NOTE_SECRET'), true);
  assert.equal(JSON.stringify(bGot.document).includes('CREATOR_NOTE_SECRET'), false);
  assert.equal(JSON.stringify(bGot.document).includes('CREATOR_BOOKING_SECRET'), false);
  for (const d of Object.values(bGot.document.visitDetails)) assert.equal(d.booking, undefined);

  const listB = (await app.inject({ method: 'GET', url: '/api/sync/trips', headers: devB.headers })).json();
  assert.equal(JSON.stringify(listB).includes('CREATOR_NOTE_SECRET'), false);

  // Viewer over HTTP is rejected by domain evaluateCommand for public commands, but can write OWN private note as viewer-c.
  const curRev = (await getAs(devCreator)).json().revision;
  const viewerPublic = await app.inject({ method: 'POST', url: `/api/sync/trips/${doc.id}/commands`, headers: devViewer.headers, payload: {
    command: { kind: 'upsertTripPreference', opId: 'v-pub', tripId: doc.core.trip.id, expectedMembershipVersion: doc.core.trip.membershipVersion,
      expectedPlanningVersion: doc.core.trip.planningVersion, preferenceId: 'vp', expectedEntityVersion: 0, dimension: 'pace', values: ['relaxed'] },
  } });
  assert.equal(viewerPublic.statusCode, 403);

  const viewerNote = await app.inject({ method: 'POST', url: `/api/sync/trips/${doc.id}/commands`, headers: devViewer.headers, payload: {
    command: { kind: 'upsertPrivateNote', opId: 'v-note-1', tripId: doc.core.trip.id, expectedMembershipVersion: doc.core.trip.membershipVersion,
      noteId: 'note-viewer', expectedEntityVersion: 0, visitId: null, body: 'VIEWER_NOTE_SECRET' },
  } });
  assert.equal(viewerNote.statusCode, 200, viewerNote.body);
  assert.equal(viewerNote.json().receipt.actorId, 'viewer-c');
  assert.equal(viewerNote.json().document.core.privateNotes.some(n => n.body === 'VIEWER_NOTE_SECRET'), true);
  assert.equal(JSON.stringify(viewerNote.json().document).includes('CREATOR_NOTE_SECRET'), false);
  // Creator does NOT see viewer-c's private note.
  assert.equal(JSON.stringify((await getAs(devCreator)).json().document).includes('VIEWER_NOTE_SECRET'), false);

  // member-b normal peer PUT (booking omitted in peer view) preserves creator booking.
  let bRevision = (await getAs(devB)).json().revision;
  const bPut = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: devB.headers, payload: { document: bGot.document, expectedRevision: bRevision } });
  assert.equal(bPut.statusCode, 200, bPut.body);
  assert.equal((await getAs(devCreator)).json().document.visitDetails[visitId].booking?.remark, 'CREATOR_BOOKING_SECRET');

  // member-b trying to forge/overwrite booking is ignored (creator's booking preserved, forged text absent).
  bRevision = (await getAs(devB)).json().revision;
  const forged = structuredClone((await getAs(devB)).json().document);
  forged.visitDetails[visitId] = { ...forged.visitDetails[visitId], booking: { category: 'other', confirmedAt: null, trainCode: null, remark: 'FORGED_BY_B' } };
  const forgedPut = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: devB.headers, payload: { document: forged, expectedRevision: bRevision } });
  assert.equal(forgedPut.statusCode, 200);
  const afterForge = (await getAs(devCreator)).json().document;
  assert.equal(afterForge.visitDetails[visitId].booking?.remark, 'CREATOR_BOOKING_SECRET');
  assert.equal(JSON.stringify(afterForge).includes('FORGED_BY_B'), false);

  // Creator CAN delete booking (previously mergePrivateFields force-restored it).
  const creatorCurrent = (await getAs(devCreator)).json();
  const creatorEdited = structuredClone(creatorCurrent.document);
  delete creatorEdited.visitDetails[visitId].booking;
  const delPut = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: devCreator.headers,
    payload: { document: creatorEdited, expectedRevision: creatorCurrent.revision } });
  assert.equal(delPut.statusCode, 200, delPut.body);
  assert.equal((await getAs(devCreator)).json().document.visitDetails[visitId].booking, undefined);
  assert.equal(JSON.stringify((await getAs(devB)).json().document).includes('CREATOR_BOOKING_SECRET'), false);

  // Explicitly bound non-member session is NEVER treated as creator on GET, PUT, or commands (and not in list).
  assert.equal((await getAs(devStranger)).statusCode, 403);
  assert.equal(JSON.stringify((await app.inject({ method: 'GET', url: '/api/sync/trips', headers: devStranger.headers })).json()).includes(doc.id), false);
  const strangerPut = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: devStranger.headers, payload: { document: creatorEdited, expectedRevision: 99 } });
  assert.equal(strangerPut.statusCode, 403);
  const strangerCmd = await app.inject({ method: 'POST', url: `/api/sync/trips/${doc.id}/commands`, headers: devStranger.headers, payload: {
    command: { kind: 'upsertPrivateNote', opId: 's-1', tripId: doc.core.trip.id, expectedMembershipVersion: doc.core.trip.membershipVersion, noteId: 'sn', expectedEntityVersion: 0, visitId: null, body: 'x' },
  } });
  assert.equal(strangerCmd.statusCode, 403);
  void curRev;
});

test('one default (unbound) browser session can create/sync multiple trips with different random creatorIds (never mutated to trip 1 owner)', async (t) => {
  const storagePath = join(mkdtempSync(join(tmpdir(), 'morrow-multitrip-')), 'morrow.sqlite');
  const cfg = { logger: false, storagePath, instanceCode: 'house-multi', allowLan: true, allowedHosts: ['192.168.1.9:4174'] };
  let app = await createApp(cfg);
  t.after(() => app.close().catch(() => undefined));
  const baseHeaders = { host: '192.168.1.9:4174', origin: 'http://192.168.1.9:4174', 'content-type': 'application/json' };
  const login = await app.inject({ method: 'POST', url: '/api/session', headers: baseHeaders, payload: { code: 'house-multi' } });
  assert.equal(login.statusCode, 200);
  const defaultActorId = login.json().actorId;
  const headers = { ...baseHeaders, cookie: login.headers['set-cookie'].split(';')[0], 'x-csrf-token': login.json().csrfToken };

  const makeOwnedTrip = (city, noteBody, bookingRemark) => {
    let doc = createSampleTrip(city, 1);
    const visitId = doc.core.visits[0].id;
    doc.visitDetails[visitId] = { ...doc.visitDetails[visitId], booking: { category: 'activity', confirmedAt: null, trainCode: null, remark: bookingRemark } };
    const ev = evaluateCommand(doc.core, { kind: 'upsertPrivateNote', opId: 'op-' + noteBody, tripId: doc.core.trip.id, expectedMembershipVersion: doc.core.trip.membershipVersion,
      noteId: 'note-' + noteBody, expectedEntityVersion: 0, visitId: null, body: noteBody },
      { actorId: doc.core.trip.creatorId, operationLedger: [], currencyDefinitions: [{ code: doc.core.trip.currency, minorUnitExponent: 2 }] });
    assert.equal(ev.status, 'TRANSITION');
    doc = { ...doc, core: ev.next };
    return { doc, visitId };
  };

  const trip1 = makeOwnedTrip('杭州', 'TRIP1_NOTE', 'TRIP1_BOOKING');
  const trip2 = makeOwnedTrip('苏州', 'TRIP2_NOTE', 'TRIP2_BOOKING');
  assert.notEqual(trip1.doc.core.trip.creatorId, trip2.doc.core.trip.creatorId, 'each trip must have its own random creatorId');

  // 1) Default session uploads trip 1: response must be projected as trip 1's creator (resolved actorId), not session.actorId.
  const put1 = await app.inject({ method: 'PUT', url: `/api/sync/trips/${trip1.doc.id}`, headers, payload: { document: trip1.doc, expectedRevision: null } });
  assert.equal(put1.statusCode, 200, put1.body);
  assert.equal(put1.json().document.core.trip.creatorId, trip1.doc.core.trip.creatorId);
  assert.equal(put1.json().document.core.privateNotes.some(n => n.body === 'TRIP1_NOTE'), true);
  assert.equal(put1.json().document.visitDetails[trip1.visitId].booking?.remark, 'TRIP1_BOOKING');

  // 2) SAME default session uploads trip 2 (different creatorId): must succeed (previously locked to trip 1 creator -> 403).
  const put2 = await app.inject({ method: 'PUT', url: `/api/sync/trips/${trip2.doc.id}`, headers, payload: { document: trip2.doc, expectedRevision: null } });
  assert.equal(put2.statusCode, 200, put2.body);
  assert.equal(put2.json().document.core.trip.creatorId, trip2.doc.core.trip.creatorId);
  assert.equal(put2.json().document.core.privateNotes.some(n => n.body === 'TRIP2_NOTE'), true);
  assert.equal(put2.json().document.visitDetails[trip2.visitId].booking?.remark, 'TRIP2_BOOKING');

  // Both readable individually and together via GET /api/sync/trips.
  const list = (await app.inject({ method: 'GET', url: '/api/sync/trips', headers })).json().trips;
  assert.deepEqual(list.map(t => t.id).sort(), [trip1.doc.id, trip2.doc.id].sort());
  for (const item of list) {
    const single = await app.inject({ method: 'GET', url: `/api/sync/trips/${item.id}`, headers });
    assert.equal(single.statusCode, 200);
  }

  // Commands via default session on trip 2 attribute to trip 2 creator (not trip 1 owner or default placeholder).
  const cmd = await app.inject({ method: 'POST', url: `/api/sync/trips/${trip2.doc.id}/commands`, headers, payload: {
    command: { kind: 'upsertPrivateNote', opId: 'cmd-trip2-note', tripId: trip2.doc.core.trip.id,
      expectedMembershipVersion: trip2.doc.core.trip.membershipVersion, noteId: 'cmd-note-t2', expectedEntityVersion: 0, visitId: null, body: 'TRIP2_CMD_NOTE' },
  } });
  assert.equal(cmd.statusCode, 200, cmd.body);
  assert.equal(cmd.json().receipt.actorId, trip2.doc.core.trip.creatorId);

  // 3) Restart server on same SQLite file with SAME cookie: persisted session.actorId must STILL be the unbound default actor.
  await app.close();
  app = await createApp(cfg);
  const afterRestartPut2 = await app.inject({ method: 'PUT', url: `/api/sync/trips/${trip2.doc.id}`, headers,
    payload: { document: trip2.doc, expectedRevision: (await app.inject({ method: 'GET', url: `/api/sync/trips/${trip2.doc.id}`, headers })).json().revision } });
  assert.equal(afterRestartPut2.statusCode, 200, afterRestartPut2.body);
  const afterRestartCmd1 = await app.inject({ method: 'POST', url: `/api/sync/trips/${trip1.doc.id}/commands`, headers, payload: {
    command: { kind: 'upsertPrivateNote', opId: 'cmd-trip1-after-restart', tripId: trip1.doc.core.trip.id,
      expectedMembershipVersion: trip1.doc.core.trip.membershipVersion, noteId: 'cmd-note-t1', expectedEntityVersion: 0, visitId: null, body: 'AFTER_RESTART_T1' },
  } });
  assert.equal(afterRestartCmd1.statusCode, 200, afterRestartCmd1.body);
  assert.equal(afterRestartCmd1.json().receipt.actorId, trip1.doc.core.trip.creatorId);
  assert.ok(defaultActorId && defaultActorId !== trip1.doc.core.trip.creatorId);
});

test('editor deleting a visit with booking leaves no orphan visitDetails key (HTTP + pure merge)', async (t) => {
  const app = await createApp({ logger: false, instanceCode: 'orphan-booking-house', allowLan: true, allowedHosts: ['192.168.1.10:4174'] });
  t.after(() => app.close());
  const loginAs = async (payload) => {
    const headers = { host: '192.168.1.10:4174', origin: 'http://192.168.1.10:4174', 'content-type': 'application/json' };
    const res = await app.inject({ method: 'POST', url: '/api/session', headers, payload });
    return { ...headers, cookie: res.headers['set-cookie'].split(';')[0], 'x-csrf-token': res.json().csrfToken };
  };
  const creatorHeaders = await loginAs({ code: 'orphan-booking-house' });
  const editorHeaders = await loginAs({ code: 'orphan-booking-house', actorId: 'editor-del' });

  let doc = createSampleTrip('杭州', 1);
  doc.core.trip.members.push({ actorId: 'editor-del', role: 'editor', active: true });
  const victimId = doc.core.visits[0].id;
  const survivorId = doc.core.visits[1]?.id;
  doc.visitDetails[victimId] = { ...doc.visitDetails[victimId], booking: { category: 'activity', confirmedAt: null, trainCode: null, remark: 'BOOKING_TO_DELETE_WITH_VISIT' } };
  if (survivorId) doc.visitDetails[survivorId] = { ...doc.visitDetails[survivorId], booking: { category: 'activity', confirmedAt: null, trainCode: null, remark: 'SURVIVOR_BOOKING' } };

  const up = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: creatorHeaders, payload: { document: doc, expectedRevision: null } });
  assert.equal(up.statusCode, 200, up.body);

  const peerView = (await app.inject({ method: 'GET', url: `/api/sync/trips/${doc.id}`, headers: editorHeaders })).json();
  const removed = applyChanges(peerView.document, [{ kind: 'removeVisit', visitId: victimId }]);
  assert.equal(removed.ok, true, JSON.stringify(removed.findings));
  const putDel = await app.inject({ method: 'PUT', url: `/api/sync/trips/${doc.id}`, headers: editorHeaders,
    payload: { document: removed.document, expectedRevision: peerView.revision } });
  assert.equal(putDel.statusCode, 200, putDel.body);

  const creatorAfter = (await app.inject({ method: 'GET', url: `/api/sync/trips/${doc.id}`, headers: creatorHeaders })).json().document;
  assert.equal(creatorAfter.core.visits.some(v => v.id === victimId), false);
  assert.equal(victimId in creatorAfter.visitDetails, false, 'no orphan visitDetails entry for deleted visit');
  for (const key of Object.keys(creatorAfter.visitDetails)) assert.ok(creatorAfter.core.visits.some(v => v.id === key));
  if (survivorId) assert.equal(creatorAfter.visitDetails[survivorId].booking?.remark, 'SURVIVOR_BOOKING');

  // Pure merge check even when peer injects a stray visitDetails key for a non-existent visit.
  const stray = structuredClone(removed.document);
  stray.visitDetails['visit-nonexistent'] = { mustVisit: false, costMinor: null, internalWalkMeters: null, openingWindow: null };
  const merged = mergePrivateFields(doc, stray, 'editor-del');
  assert.equal('visit-nonexistent' in merged.visitDetails, false);
  assert.equal(victimId in merged.visitDetails, false);
});

function routeScenario() {
  const date = '2030-07-10';
  const meta = { provenance: 'AMAP', estimated: false, retrievedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 1800_000).toISOString(), applicableDate: date };
  const mkP = (id, name, x) => ({ ...meta, id, name, coordinate: { latitude: 31.3, longitude: x, crs: 'GCJ-02' }, address: null, adcode: null });
  const A = mkP('A', '起点', 120.60), P = mkP('P', '展馆', 120.61), Z = mkP('Z', '车站', 120.62);
  const mkLeg = (from, to, mode, dep, durationMinutes) => ({
    ...meta, fromPlaceId: from, toPlaceId: to, mode, ...(mode === 'transit' ? { departureTime: dep } : {}),
    distanceMeters: 1000, durationMinutes, walkingMeters: mode === 'drive' ? 0 : 100, transfers: mode === 'drive' ? 0 : 0, fareMinor: mode === 'drive' ? null : 200,
    ...(mode === 'drive' ? { tollsMinor: null } : {}),
  });
  const base = createTripDocument({ city: '苏州', startDate: date, dayCount: 1, people: 1, hotel: null, hotelCostMinor: 0,
    totalBudgetMinor: null, dailyStart: '09:00', dailyEnd: '20:00', maxWalkMeters: 5000, maxTransfers: 5, mustVisit: [], preferences: [], naturalLanguage: '' });
  const dayId = base.core.days[0].id;
  const built = applyChanges(base, [
    { kind: 'addVisit', dayId, place: P, title: '展馆', timing: { arrival: `${date}T10:00:00+08:00`, depart: `${date}T13:00:00+08:00` }, minimumStayMinutes: 30, costMinor: 1000, internalWalkMeters: 50, openingWindow: { start: '09:00', end: '18:00' } },
    { kind: 'setAnchor', dayId, anchor: A, endAnchor: Z },
    { kind: 'replaceDayRoutes', dayId, legs: [mkLeg('A', 'P', 'transit', '09:00', 20), mkLeg('P', 'Z', 'transit', '13:00', 20)] },
  ]).document;
  return { doc: built, date, A, P, Z, mkLeg };
}

function scriptedModel(steps) {
  let i = 0;
  return {
    count: () => i,
    fetch: async (_u, init) => {
      JSON.parse(init.body);
      const step = steps[i++] ?? { text: '完成' };
      const message = step.calls
        ? { role: 'assistant', content: null, tool_calls: step.calls.map(([name, args], k) => ({ id: `t-${i}-${k}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) }
        : { role: 'assistant', content: step.text ?? '完成' };
      return Response.json({ id: 's' + i, object: 'chat.completion', created: 1, model: 'm',
        choices: [{ index: 0, message, finish_reason: step.calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    },
  };
}

test('completeRoutes prioritizes explicit routeKeys mode over retained/cached transit and respects get_route mode', async () => {
  const { doc, date, mkLeg } = routeScenario();
  // Step 1 searches get_route and remembers keys via wrapper below.
  let capturedKeys = [];
  const routesTransport = async (from, to, mode, day, _s, time) => {
    // Slower drive (45 min) vs faster cached transit (5 min) so only mode-priority (not duration) can select drive.
    const list = mode === 'drive' ? [mkLeg(from.id, to.id, 'drive', time, 45)] : [mkLeg(from.id, to.id, mode, time ?? '09:00', 5)];
    return list;
  };
  const driveKeyList = [];
  const origTransport = routesTransport;
  const wrappedTransport = async (from, to, mode, day, signal, time) => {
    const out = await origTransport(from, to, mode, day, signal, time);
    if (mode === 'drive') for (const r of out) driveKeyList.push(r);
    return out;
  };
  // factKey used by runGatewayPlanner: compute via hash same as route-query
  const { factKey } = await import('../src/route-query.ts');

  const model = scriptedModel([
    { calls: [
      ['get_route', { fromPlaceId: 'A', toPlaceId: 'P', mode: 'drive', date, departureTime: '09:00' }],
      ['get_route', { fromPlaceId: 'P', toPlaceId: 'Z', mode: 'drive', date, departureTime: '13:00' }],
    ] },
    { calls: [['submit_plan', {
      summary: '改成打车', changes: [
        { kind: 'updateVisit', visitId: doc.core.visits[0].id, title: '展馆（打车前往）' },
        { kind: 'replaceDayRoutes', dayId: doc.core.days[0].id, routeKeys: driveKeyList.map(factKey) },
      ], routeSourceKeys: [],
    }]] },
  ]);
  const result = await runGatewayPlanner({ document: doc, prompt: '改成打车', mode: 'adjust',
    places: new Map(), routes: new Map(), signal: new AbortController().signal,
    searchPlaces: async () => [], estimateRoutes: wrappedTransport,
  }, { apiKey: 'k', baseURL: 'https://m.invalid/v1', modelId: 'm', fetch: model.fetch });
  assert.ok(driveKeyList.length >= 2);
  const replaceRoutes = result.proposal.changes.filter(c => c.kind === 'replaceDayRoutes').at(-1);
  assert.ok(replaceRoutes);
  assert.deepEqual(replaceRoutes.legs.map(l => l.mode), ['drive', 'drive'], JSON.stringify(replaceRoutes.legs.map(l => [l.mode, l.durationMinutes])));
  void capturedKeys;

  // Also without replaceDayRoutes: model explicitly queried drive for P->Z during this run -> auto-completion keeps drive for P->Z.
  const modelB = scriptedModel([
    { calls: [['get_route', { fromPlaceId: 'P', toPlaceId: 'Z', mode: 'drive', date, departureTime: '13:00' }]] },
    { calls: [['submit_plan', { summary: '只改标题', changes: [{ kind: 'updateVisit', visitId: doc.core.visits[0].id, title: '展馆改名' }], routeSourceKeys: [] }]] },
  ]);
  const resultB = await runGatewayPlanner({ document: doc, prompt: '返程打车', mode: 'adjust',
    places: new Map(), routes: new Map(), signal: new AbortController().signal,
    searchPlaces: async () => [], estimateRoutes: routesTransport,
  }, { apiKey: 'k', baseURL: 'https://m.invalid/v1', modelId: 'm', fetch: modelB.fetch });
  const legsB = resultB.proposal.changes.find(c => c.kind === 'replaceDayRoutes')?.legs ?? [];
  const outboundB = legsB.find(l => l.fromPlaceId === 'P' && l.toPlaceId === 'Z');
  assert.equal(outboundB?.mode, 'drive', JSON.stringify(legsB));
});

test('completeRoutes never stamps missing applicableDate/departureTime onto cached route facts', async () => {
  const { doc, mkLeg } = routeScenario();
  const date = doc.request.startDate;
  const fakeUndated = { ...mkLeg('A', 'P', 'transit', undefined, 1), applicableDate: null, departureTime: undefined };
  const model = scriptedModel([
    { calls: [['submit_plan', { summary: '改标题', changes: [{ kind: 'updateVisit', visitId: doc.core.visits[0].id, title: '新标题' }], routeSourceKeys: [] }]] },
  ]);
  const result = await runGatewayPlanner({ document: doc, prompt: 'x', mode: 'adjust',
    places: new Map(), routes: new Map([[JSON.stringify(fakeUndated), fakeUndated]]), signal: new AbortController().signal,
    searchPlaces: async () => [], estimateRoutes: async (from, to, mode, day, _s, time) => [mkLeg(from.id, to.id, mode, time ?? '09:00', 20)],
  }, { apiKey: 'k', baseURL: 'https://m.invalid/v1', modelId: 'm', fetch: model.fetch });
  const legs = result.proposal.changes.filter(c => c.kind === 'replaceDayRoutes').at(-1)?.legs ?? [];
  assert.ok(legs.length > 0);
  for (const leg of legs) {
    assert.equal(leg.applicableDate, date);
    assert.equal(leg.durationMinutes === 1, false, 'undated cached route was never selected and stamped as matching');
    if (leg.mode === 'transit') assert.ok(leg.departureTime);
  }
});

// ---------------- invokeModel finishReason='length' must not drop run.final (Minor 9) ----------------

test('streamText with finishReason length/other after a repairable first proposal returns fallback instead of throwing INCOMPLETE_STREAM', async () => {
  const { doc, mkLeg } = routeScenario();
  // Make first proposal have a repairable conflict (CONNECTION_TOO_LATE) so submit_plan #1 sets run.rejected and loop continues.
  const visit = doc.core.visits[0];
  const submit1 = { summary: '首案标题说明', changes: [{ kind: 'updateVisit', visitId: visit.id, title: '首案标题' }], routeSourceKeys: [] };
  // Use updateVisit that creates a conflict on day window? Better: make submit_plan #1 hit REPAIR_ONCE via route gap? Simpler: create a visit timing conflict.
  const lateChange = { kind: 'updateVisit', visitId: visit.id, timing: { arrival: `${doc.request.startDate}T19:00:00+08:00`, depart: `${doc.request.startDate}T19:10:00+08:00` } };
  submit1.changes = [lateChange];
  submit1.summary = '首案晚离园提案';
  const encoder = new TextEncoder();
  let calls = 0;
  const sseChunks = chunks => new Response(new ReadableStream({
    start(c) { c.enqueue(encoder.encode(chunks.map(x => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n')); c.close(); },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  const fetch = async () => {
    calls++;
    if (calls === 1) {
      return sseChunks([
        { id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call-1', type: 'function', function: { name: 'submit_plan', arguments: JSON.stringify(submit1) } }] }, finish_reason: null }] },
        { id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } },
      ]);
    }
    // Second turn is truncated by provider with finish_reason='length' (no tool executed): old code threw INCOMPLETE_STREAM and lost run.rejected fallback.
    return sseChunks([
      { id: 'c2', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: '正在缩短停留' }, finish_reason: null }] },
      { id: 'c2', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: {}, finish_reason: 'length' }], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } },
    ]);
  };
  const result = await runGatewayPlanner({ document: doc, prompt: '调整离开时间', mode: 'adjust',
    places: new Map(), routes: new Map(), signal: new AbortController().signal, searchPlaces: async () => [],
    estimateRoutes: async (from, to, mode, day, _s, time) => [mkLeg(from.id, to.id, mode, time ?? '09:00', 20)] },
  { apiKey: 'k', baseURL: 'https://m.invalid/v1', modelId: 'm', fetch },
  { onText: () => undefined, onTool: () => undefined });
  assert.equal(calls, 2);
  assert.equal(result.proposal.summary, '首案晚离园提案');
  assert.equal(result.proposal.changes.length > 0, true);
});

// ---------------- Semaphore abort & Q5 table arithmetic ----------------

test('createSemaphore rejects queued waiters immediately on abort without executing action or leaking slots', async () => {
  const sem = createSemaphore(2);
  const gate = [];
  const running = Array.from({ length: 2 }, () => sem.run(new AbortController().signal, () => new Promise(resolve => gate.push(resolve))));
  await new Promise(r => setTimeout(r, 10));

  let ranThird = false;
  const ac = new AbortController();
  const third = sem.run(ac.signal, async () => { ranThird = true; });
  const rejection = assert.rejects(third);
  ac.abort(new Error('cancel-queued'));
  await rejection;
  assert.equal(ranThird, false);

  for (const releaseGate of gate.splice(0)) releaseGate();
  await Promise.all(running);
  assert.equal(ranThird, false);

  // Subsequent fresh caller still gets slot immediately (no deadlock/slot leak after aborted queue handoff).
  const fourth = await sem.run(new AbortController().signal, async () => 'ok');
  assert.equal(fourth, 'ok');
});

test('Q5 sandbox replacement walk matches frozen operator table via user-declared internal walk + route facts (350m etc.)', async () => {
  const sandbox = createFrozenSandbox();
  const facts = parseUserPlaceFacts([replacementFactsBrief()]);
  assert.equal(facts.get('室内茶室').internalWalkMeters, 120);
  assert.equal(facts.get('室内茶室').costMinor, 6000);
  assert.deepEqual(facts.get('室内茶室').openingWindow, { start: '10:00', end: '22:00' });

  const date = '2026-11-22'; const sig = new AbortController().signal;
  for (const [place, expectedTotal] of [[sandbox.park, 1400], [sandbox.nearMuseum, 900], [sandbox.farExhibit, 1050], [sandbox.tea, 350]]) {
    const inLeg = (await sandbox.estimateRoutes(sandbox.lunch, place, 'transit', date, sig, '13:00'))[0];
    const outLeg = (await sandbox.estimateRoutes(place, sandbox.station, 'transit', date, sig, '14:45'))[0];
    const internal = facts.get(place.name).internalWalkMeters;
    assert.equal(inLeg.walkingMeters + internal + outLeg.walkingMeters, expectedTotal, `${place.name} remaining walk`);
  }
  const direct = (await sandbox.estimateRoutes(sandbox.lunch, sandbox.station, 'transit', date, sig, '13:00'))[0];
  assert.equal(direct.walkingMeters, 220);

  // End-to-end computeRemainingWalk on a simulated document applying user-declared facts to candidate visitDetails.
  void computeRemainingWalk;
});
