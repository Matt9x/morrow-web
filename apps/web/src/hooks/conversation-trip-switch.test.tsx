import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSampleTrip, exportBackup, type PlanProposal, type TripDocument } from '@morrow/web-core';
import { readConnections, type Connections } from '../connections/config';
import { conversationMessagesHash, readConversationSyncMeta, turnsToSyncMessages } from '../providers/sync';
import { planInBrowser } from '../providers/browser';
import { saveLocalTurns } from '../workbench/shared';
import type { Turn } from '../conversation/Conversation';
import { useAssistantRunner } from './useAssistantRunner';
import { useTripWorkspace } from './useTripWorkspace';
import { IDBFactory } from 'fake-indexeddb';
import { useLanSync } from './useLanSync';

type HookMethods = {
  useState: (...args: any[]) => any;
  useRef: (...args: any[]) => any;
  useEffect: (...args: any[]) => any;
  useLayoutEffect: (...args: any[]) => any;
  useMemo: (...args: any[]) => any;
  useCallback: (...args: any[]) => any;
};

vi.mock('../providers/browser', () => ({ planInBrowser: vi.fn() }));

const reactHooks = vi.hoisted(() => ({ current: null as HookMethods | null }));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: (...args: any[]) => reactHooks.current!.useState(...args),
    useRef: (...args: any[]) => reactHooks.current!.useRef(...args),
    useEffect: (...args: any[]) => reactHooks.current!.useEffect(...args),
    useLayoutEffect: (...args: any[]) => reactHooks.current!.useLayoutEffect(...args),
    useMemo: (...args: any[]) => reactHooks.current!.useMemo(...args),
    useCallback: (...args: any[]) => reactHooks.current!.useCallback(...args),
  };
});

type StateSlot = { kind: 'state'; value: unknown };
type RefSlot = { kind: 'ref'; ref: { current: unknown } };
type MemoSlot = { kind: 'memo'; deps: unknown[] | undefined; value: unknown };
type EffectSlot = { kind: 'effect'; deps: unknown[] | undefined; cleanup?: () => void };
type Slot = StateSlot | RefSlot | MemoSlot | EffectSlot;

/** Minimal hook-slot React runtime supporting useState/useRef/useMemo/useCallback/useEffect/useLayoutEffect. */
function createHookHarness(renderFn: () => unknown) {
  let slots: Slot[] = [];
  let cursor = 0;
  let dirty = false;
  let mounted = true;
  let flushing = false;
  let latest: unknown;
  let layoutEffects: Array<() => void> = [];
  let passiveEffects: Array<() => void> = [];

  const depsChanged = (prev: unknown[] | undefined, next: unknown[] | undefined) =>
    !prev || !next || prev.length !== next.length || next.some((d, i) => !Object.is(d, prev[i]));

  const scheduleEffect = (queueKind: 'layout' | 'passive', effect: () => void | (() => void), deps?: unknown[]) => {
    const index = cursor++;
    const prev = slots[index];
    const changed = !prev || prev.kind !== 'effect' || depsChanged(prev.deps, deps);
    const slot: EffectSlot = prev && prev.kind === 'effect' ? prev : { kind: 'effect', deps: undefined };
    slots[index] = slot;
    if (changed) {
      const pendingDeps = deps ? [...deps] : undefined;
      (queueKind === 'layout' ? layoutEffects : passiveEffects).push(() => {
        const prevCleanup = slot.cleanup;
        slot.cleanup = undefined;
        slot.deps = pendingDeps;
        if (prevCleanup) prevCleanup();
        if (!mounted) return;
        const nextCleanup = effect();
        if (typeof nextCleanup === 'function') slot.cleanup = nextCleanup;
      });
    }
  };

  const methods: HookMethods = {
    useState: (initial: unknown) => {
      const index = cursor++;
      if (!slots[index]) slots[index] = { kind: 'state', value: typeof initial === 'function' ? (initial as () => unknown)() : initial } satisfies StateSlot;
      const slot = slots[index] as StateSlot;
      const setState = (action: unknown) => {
        const next = typeof action === 'function' ? (action as (p: unknown) => unknown)(slot.value) : action;
        if (!Object.is(next, slot.value)) { slot.value = next; dirty = true; }
      };
      return [slot.value, setState];
    },
    useRef: (initial: unknown) => {
      const index = cursor++;
      if (!slots[index]) slots[index] = { kind: 'ref', ref: { current: initial } } satisfies RefSlot;
      return (slots[index] as RefSlot).ref;
    },
    useMemo: (factory: () => unknown, deps?: unknown[]) => {
      const index = cursor++;
      const prev = slots[index];
      if (prev && prev.kind === 'memo' && !depsChanged(prev.deps, deps)) return prev.value;
      const value = factory();
      slots[index] = { kind: 'memo', deps: deps ? [...deps] : undefined, value } satisfies MemoSlot;
      return value;
    },
    useCallback: (fn: unknown, deps: unknown[]) => methods.useMemo(() => fn, deps),
    useEffect: (effect: () => void | (() => void), deps?: unknown[]) => scheduleEffect('passive', effect, deps),
    useLayoutEffect: (effect: () => void | (() => void), deps?: unknown[]) => scheduleEffect('layout', effect, deps),
  };

  const renderOnce = () => {
    cursor = 0;
    dirty = false;
    layoutEffects = [];
    passiveEffects = [];
    reactHooks.current = methods;
    latest = renderFn();
  };

  const run = () => {
    if (!mounted || flushing) return;
    flushing = true;
    try {
      renderOnce();
      for (let guard = 0; guard < 60; guard++) {
        if (layoutEffects.length) {
          const batch = layoutEffects.splice(0);
          for (const effect of batch) effect();
          if (dirty) { renderOnce(); continue; }
        }
        if (passiveEffects.length) {
          const batch = passiveEffects.splice(0);
          for (const effect of batch) effect();
          if (dirty) { renderOnce(); continue; }
        }
        if (!dirty) break;
        renderOnce();
      }
    } finally { flushing = false; }
  };

  return {
    mount: run,
    flush: run,
    get latest() { return latest; },
    unmount() {
      if (!mounted) return;
      mounted = false;
      for (const slot of slots) if (slot.kind === 'effect' && slot.cleanup) slot.cleanup();
      slots = [];
      layoutEffects = [];
      passiveEffects = [];
    },
  };
}

const noop = () => undefined;

type RunnerReturn = ReturnType<typeof useAssistantRunner>;

function createRemoteConversationServer(options?: { deferGet?: boolean }) {
  const messagesByTrip = new Map<string, Array<{ role: 'user' | 'assistant'; content: string }>>();
  const versionByTrip = new Map<string, number>();
  const puts: Array<{ tripId: string; messages: Array<{ role: 'user' | 'assistant'; content: string }> }> = [];
  const pendingGets: Array<{ tripId: string; resolve: () => void }> = [];

  const respondGet = (tripId: string) => Response.json({
    conversationId: tripId,
    version: versionByTrip.get(tripId) ?? 0,
    messages: messagesByTrip.get(tripId) ?? [],
  });

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url, 'http://localhost');
    const path = url.pathname;
    if (path === '/api/health') {
      return Response.json({ ready: false, serverAvailable: true, modelConfigured: false, mapConfigured: false, liveEnabled: false, quotaConfirmed: false, model: '', reasons: [] });
    }
    if (path === '/api/client-config') return Response.json({ amapJsKey: null, amapServiceHost: null });
    if (path === '/api/session' && (init?.method ?? 'GET') === 'GET') {
      return Response.json({ authenticated: true, csrfToken: 'csrf-test-token', actorId: 'actor-test', localRequest: true });
    }
    if (path.startsWith('/api/sync/conversations/')) {
      const tripId = decodeURIComponent(path.slice('/api/sync/conversations/'.length));
      if ((init?.method ?? 'GET') === 'GET') {
        if (options?.deferGet) {
          return await new Promise<Response>((resolve, reject) => {
            const signal = init?.signal;
            const entry = { tripId, resolve: () => resolve(respondGet(tripId)) };
            pendingGets.push(entry);
            signal?.addEventListener('abort', () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError')), { once: true });
            if (signal?.aborted) reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
          });
        }
        return respondGet(tripId);
      }
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { messages: Array<{ role: 'user' | 'assistant'; content: string }>; expectedVersion?: number };
        puts.push({ tripId, messages: body.messages });
        const version = (versionByTrip.get(tripId) ?? body.expectedVersion ?? 0) + 1;
        versionByTrip.set(tripId, version);
        messagesByTrip.set(tripId, body.messages);
        return Response.json({ conversationId: tripId, version, messages: body.messages });
      }
    }
    return Response.json({ ok: true });
  }) as unknown as typeof fetch;

  const flushGetsFor = (tripId?: string) => {
    const matching = pendingGets.filter(entry => tripId === undefined || entry.tripId === tripId);
    for (const entry of matching) {
      const idx = pendingGets.indexOf(entry);
      if (idx >= 0) pendingGets.splice(idx, 1);
      entry.resolve();
    }
  };

  return { fetchMock, messagesByTrip, versionByTrip, puts, pendingGets, flushGetsFor };
}

function turnText(turns: readonly Turn[]) {
  return turns.map(t => `${t.question}\n${t.reply}`).join('\n');
}

describe('P0 cross-trip conversation isolation during fast Trip A -> Trip B switches', () => {
  let storageMap: Map<string, string>;
  let localWrites: Array<{ key: string; value: string }>;

  beforeEach(() => {
    vi.useFakeTimers();
    storageMap = new Map<string, string>();
    localWrites = [];
    const storage: Storage = {
      get length() { return storageMap.size; },
      clear: () => storageMap.clear(),
      getItem: (key: string) => storageMap.get(key) ?? null,
      key: (index: number) => Array.from(storageMap.keys())[index] ?? null,
      removeItem: (key: string) => { storageMap.delete(key); },
      setItem: (key: string, value: string) => { storageMap.set(String(key), String(value)); localWrites.push({ key: String(key), value: String(value) }); },
    };
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', {
      setTimeout: (callback: () => void, ms?: number) => setTimeout(callback, ms),
      clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
      addEventListener: noop,
      removeEventListener: noop,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function settle(harness: ReturnType<typeof createHookHarness>, totalMs = 2200) {
    for (let elapsed = 0; elapsed < totalMs; elapsed += 50) {
      await vi.advanceTimersByTimeAsync(50);
      harness.flush();
    }
  }

  function mountPair(tripA: TripDocument, tripB: TripDocument, overrides: { store?: unknown; proposal?: unknown; gateway?: boolean; connections?: Connections } = {}) {
    let activeDoc: TripDocument | null = tripA;
    const currentTrip: { current: TripDocument | null } = { current: tripA };
    const sharedRefs = {
      abortRef: { current: null as AbortController | null },
      searchController: { current: null as AbortController | null },
      routeController: { current: null as AbortController | null },
      csrfTokenRef: { current: '' }, sessionReadyRef: { current: false }, sessionActorIdRef: { current: '' },
      gatewayModelRef: { current: overrides.gateway ?? false }, scheduleSyncPushRef: { current: noop as (doc: TripDocument) => void },
    };
    const connections = overrides.connections ?? readConnections();
    const harness = createHookHarness(() => {
      const runner = useAssistantRunner({
        doc: activeDoc, currentDay: activeDoc?.core.days[0], dayIndex: 0, loadState: 'ready', store: (overrides.store ?? null) as never,
        persist: async (next) => next, currentTrip, connections, routeBusy: false, view: 'classic',
        clearReview: noop, ...sharedRefs,
        busy: false, setBusy: noop, proposal: (overrides.proposal ?? null) as never, setProposal: noop, tempUnlocks: [], setTempUnlocks: noop,
        trace: [], setTrace: noop, setDoc: noop, setTrips: noop, setLastOp: noop, setDayId: noop,
        setRightView: noop, setMobilePane: noop, setError: noop, setFeedback: noop,
        setBookingId: noop, setPlaces: noop, setSearchText: noop, setManualPlace: noop, setFamilyPane: noop,
      }) as RunnerReturn;
      useLanSync({
        store: null, doc: activeDoc, currentTrip, turns: runner.turns, setTurns: runner.setTurns,
        turnsRef: runner.turnsRef, turnsDocId: runner.turnsDocId, busy: false,
        csrfTokenRef: sharedRefs.csrfTokenRef, sessionReadyRef: sharedRefs.sessionReadyRef, sessionActorIdRef: sharedRefs.sessionActorIdRef,
        setDoc: noop, setTrips: noop, setLastOp: noop, setDayId: noop, setProposal: noop,
        setSettingsOpen: noop, setMenuOpen: noop, setFeedback: noop,
      });
      sharedRefs.csrfTokenRef.current = 'csrf-test-token';
      sharedRefs.sessionReadyRef.current = true;
      return runner;
    });
    const switchTo = (doc: TripDocument | null) => {
      activeDoc = doc;
      currentTrip.current = doc;
      harness.flush();
    };
    return { harness, switchTo, runner: () => harness.latest as RunnerReturn };
  }

  it('reuses the exact gateway clarification as history and skips a stale duplicate conversation PUT after acknowledgement', async () => {
    const trip = createSampleTrip('杭州', 1);
    const server = createRemoteConversationServer();
    const questions: Array<{ prompt: string; dayIndex: number; history?: unknown[] }> = [];
    const reply = '选择节奏？\n1. 轻松；2. 紧凑';
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input !== '/api/plan-runs') return server.fetchMock(input, init);
      questions.push(JSON.parse(String(init?.body)));
      const events = [
        { type: 'card', index: 0, card: { kind: 'choices', prompt: '选择节奏？', options: ['轻松', '紧凑'], multi: false } },
        { type: 'done', reason: 'completed', outcome: 'needs_input', message: reply, conversationVersion: questions.length },
      ];
      return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''));
    });
    const { harness, runner } = mountPair(trip, createSampleTrip('上海', 1), { gateway: true });
    harness.mount();
    await settle(harness, 100);
    await runner().runPlan('调整行程');
    harness.flush();
    await settle(harness);
    const firstTurn = [{ role: 'user' as const, content: '调整行程' }, { role: 'assistant' as const, content: reply }];
    expect(questions[0]).toMatchObject({ prompt: '调整行程', dayIndex: 0 });
    expect(turnsToSyncMessages(runner().turns)).toEqual(firstTurn);
    expect(readConversationSyncMeta(trip.id)).toEqual({ version: 1, hash: conversationMessagesHash(firstTurn) });
    expect(server.puts).toEqual([]);
    await runner().runPlan('轻松');
    expect(questions[1]?.history).toEqual(firstTurn);
    harness.unmount();
  });

  it('bounds each history message and displays a tool-only direct reply immediately even without a gateway', async () => {
    const trip = createSampleTrip('杭州', 1);
    saveLocalTurns(trip.id, [{ question: '问'.repeat(5100), reply: '答'.repeat(5300), detail: '' }]);
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    vi.stubGlobal('fetch', createRemoteConversationServer().fetchMock);
    const validation = { status: 'DRAFT' as const, findings: [] };
    vi.mocked(planInBrowser).mockResolvedValueOnce({
      proposal: { id: 'sample', baseRevision: 0, createdAt: '2030-01-01T00:00:00Z', expiresAt: '2030-01-01T00:10:00Z',
        summary: '无变更', changes: [], sources: [], validation },
      validation, alternatives: [], reply: '', clarifications: [{ question: '去哪里？', choices: ['公园', '博物馆'], multi: false }],
      statusEvents: [{ status: 'repair_finished', message: '待确认', at: '2030-01-01T00:00:00Z' }],
    });
    const { harness, runner } = mountPair(trip, createSampleTrip('上海', 1), {
      connections: { baseURL: 'https://model.invalid/v1', model: 'test', apiKey: 'test', amapKey: '' },
    });
    harness.mount();
    await settle(harness, 100);
    const request = runner().runPlan('调整行程');
    await vi.advanceTimersByTimeAsync(0);
    harness.flush();
    expect(vi.mocked(planInBrowser).mock.calls.at(-1)?.[6]?.history).toEqual([
      { role: 'user', content: '问'.repeat(4000) }, { role: 'assistant', content: '答'.repeat(4000) },
    ]);
    expect(runner().turns.at(-1)?.reply).toBe('去哪里？\n1. 公园；2. 博物馆');
    expect(runner().localTraceRuns.at(-1)?.statusEvents?.[0]?.message).toBe('待确认');
    await request;
    harness.unmount();
  });

  it('keeps turns, turnsDocId and turnsRef on Trip B immediately on switch and never writes Trip A turns to Trip B locally or remotely', async () => {
    const tripA = createSampleTrip('杭州', 1);
    const tripB = createSampleTrip('上海', 1);
    const turnsA: Turn[] = [{ question: 'A专属问题：西湖怎么玩', reply: 'A专属回答：坐船游湖', detail: '' }];
    const turnsB: Turn[] = [{ question: 'B专属问题：外滩怎么玩', reply: 'B专属回答：江边散步', detail: '' }];
    saveLocalTurns(tripA.id, turnsA);
    saveLocalTurns(tripB.id, turnsB);

    const server = createRemoteConversationServer();
    server.messagesByTrip.set(tripA.id, [{ role: 'user', content: 'A专属问题：西湖怎么玩' }, { role: 'assistant', content: 'A专属回答：坐船游湖' }]);
    server.versionByTrip.set(tripA.id, 2);
    // Trip B remote is empty (version 0): a wrong Trip A baseline would trigger push-local of A's messages to B.
    server.versionByTrip.set(tripB.id, 0);
    vi.stubGlobal('fetch', server.fetchMock);

    const { harness, switchTo, runner } = mountPair(tripA, tripB);
    harness.mount();
    await settle(harness, 1500);

    expect(runner().turns.map(t => t.question)).toEqual(['A专属问题：西湖怎么玩']);
    expect(runner().turnsDocId.current).toBe(tripA.id);

    // Measure ONLY post-switch side effects.
    localWrites.length = 0;
    server.puts.length = 0;

    switchTo(tripB);
    // Synchronously right after switching (before timers or microtasks): strictly bound to B.
    expect(runner().turnsDocId.current).toBe(tripB.id);
    expect(turnText(runner().turns)).not.toContain('A专属');
    expect(runner().turnsRef.current).toBe(runner().turns);
    expect(turnText(runner().turnsRef.current)).toContain('B专属问题');

    await settle(harness, 2500);

    expect(runner().turnsDocId.current).toBe(tripB.id);
    expect(runner().turnsRef.current).toBe(runner().turns);
    expect(turnText(runner().turns)).not.toContain('A专属');

    // No Trip A turn ever written into Trip B's localStorage key (and Trip A's localStorage stays Trip A's).
    const writesToB = localWrites.filter(w => w.key === `morrow.turns.${tripB.id}`).map(w => w.value).join('\n');
    expect(writesToB).not.toContain('A专属');
    expect(writesToB).toContain('B专属');
    expect(turnText(JSON.parse(storageMap.get(`morrow.turns.${tripA.id}`) ?? '[]') as Turn[])).toContain('A专属');

    // No Trip A message ever pushed to Trip B's remote conversation (neither via restore push-local nor debounce).
    const putsToB = server.puts.filter(p => p.tripId === tripB.id);
    for (const put of putsToB) expect(JSON.stringify(put.messages)).not.toContain('A专属');
    expect(JSON.stringify(putsToB.map(p => p.messages))).toContain('B专属');

    // Subsequent external setTurns also stays bound to B and never touches A's storage.
    runner().setTurns(prev => [...prev, { question: 'B追加问题', reply: 'B追加回答', detail: '' }]);
    harness.flush();
    await settle(harness, 1500);
    expect(turnText(JSON.parse(storageMap.get(`morrow.turns.${tripB.id}`)!) as Turn[])).toContain('B追加问题');
    expect(turnText(JSON.parse(storageMap.get(`morrow.turns.${tripB.id}`)!) as Turn[])).not.toContain('A专属');
    expect(turnText(JSON.parse(storageMap.get(`morrow.turns.${tripA.id}`)!) as Turn[])).not.toContain('B追加问题');
    expect(turnText(JSON.parse(storageMap.get(`morrow.turns.${tripA.id}`)!) as Turn[])).not.toContain('B专属');

    harness.unmount();
  });

  it('survives rapid A -> B -> A -> B switches with in-flight restores and pending debounce timers, plus clean unmount', async () => {
    const tripA = createSampleTrip('苏州', 1);
    const tripB = createSampleTrip('成都', 1);
    saveLocalTurns(tripA.id, [{ question: 'A苏州提问', reply: 'A苏州回答', detail: '' }]);
    saveLocalTurns(tripB.id, [{ question: 'B成都提问', reply: 'B成都回答', detail: '' }]);

    const server = createRemoteConversationServer({ deferGet: true });
    server.messagesByTrip.set(tripA.id, [{ role: 'user', content: 'A苏州提问' }, { role: 'assistant', content: 'A苏州回答' }]);
    server.versionByTrip.set(tripA.id, 1);
    server.messagesByTrip.set(tripB.id, []);
    server.versionByTrip.set(tripB.id, 0);
    vi.stubGlobal('fetch', server.fetchMock);

    const { harness, switchTo, runner } = mountPair(tripA, tripB);
    harness.mount();
    // Let session bootstrap complete (non-deferred fetches resolve), then release initial Trip A GET.
    for (let i = 0; i < 6; i++) { await vi.advanceTimersByTimeAsync(10); harness.flush(); }
    server.flushGetsFor(tripA.id);
    await settle(harness, 1500);

    // Reset measurement right before rapid switching; Trip A debounce timers may be pending.
    localWrites.length = 0;
    server.puts.length = 0;

    switchTo(tripB);
    await vi.advanceTimersByTimeAsync(250); harness.flush();
    switchTo(tripA);
    await vi.advanceTimersByTimeAsync(250); harness.flush();
    switchTo(tripB);
    expect(runner().turnsDocId.current).toBe(tripB.id);
    expect(turnText(runner().turns)).not.toContain('A苏州');

    // Now let all previously scheduled/in-flight GET responses try to arrive (non-aborted ones).
    server.flushGetsFor();
    await settle(harness, 2500);

    expect(runner().turnsDocId.current).toBe(tripB.id);
    expect(runner().turnsRef.current).toBe(runner().turns);
    expect(turnText(runner().turns)).not.toContain('A苏州');
    expect(turnText(runner().turns)).toContain('B成都');

    const writesToB = localWrites.filter(w => w.key === `morrow.turns.${tripB.id}`).map(w => w.value).join('\n');
    expect(writesToB).not.toContain('A苏州');
    const writesToA = localWrites.filter(w => w.key === `morrow.turns.${tripA.id}`).map(w => w.value).join('\n');
    expect(writesToA).not.toContain('B成都');

    for (const put of server.puts.filter(p => p.tripId === tripB.id)) expect(JSON.stringify(put.messages)).not.toContain('A苏州');
    for (const put of server.puts.filter(p => p.tripId === tripA.id)) expect(JSON.stringify(put.messages)).not.toContain('B成都');

    // Switching to null (no open trip) also clears binding without writing stale turns anywhere.
    localWrites.length = 0;
    switchTo(null);
    expect(runner().turnsDocId.current).toBeUndefined();
    expect(runner().turns).toEqual([]);
    expect(runner().turnsRef.current).toEqual([]);
    expect(localWrites).toHaveLength(0);

    // Unmount with pending in-flight GET and active timers must be clean and never write afterwards.
    switchTo(tripB);
    harness.unmount();
    server.flushGetsFor();
    localWrites.length = 0;
    await settle(harness, 3000);
    expect(localWrites).toEqual([]);
  });

  it('does not apply a pending applyPlanProposal status update to the newly selected trip', async () => {
    const tripA = createSampleTrip('杭州', 1);
    tripA.revision = 3;
    const tripB = createSampleTrip('上海', 1);
    saveLocalTurns(tripA.id, [{ question: 'A待应用提问', reply: 'A已有回复', detail: '' }]);
    saveLocalTurns(tripB.id, [{ question: 'B独立提问', reply: 'B独立回复', detail: '' }]);
    let resolveApply!: (doc: TripDocument) => void;
    const applyPromise = new Promise<TripDocument>(resolve => { resolveApply = resolve; });
    const storeMock = { applyProposal: vi.fn(() => applyPromise) };
    const nowIso = new Date().toISOString();
    const proposal = {
      id: 'proposal-trip-a', baseRevision: tripA.revision, createdAt: nowIso, expiresAt: new Date(Date.parse(nowIso) + 900_000).toISOString(),
      summary: '调整首站标题', changes: [{ kind: 'updateVisit', visitId: tripA.core.visits[0]!.id, title: '调整后的首站标题' }],
      sources: [], validation: { status: 'FEASIBLE', findings: [] },
    };
    vi.stubGlobal('fetch', createRemoteConversationServer().fetchMock);

    const { harness, switchTo, runner } = mountPair(tripA, tripB, { store: storeMock, proposal });
    harness.mount();
    await settle(harness, 100);
    const pending = runner().applyPlanProposal();
    await vi.advanceTimersByTimeAsync(0);
    switchTo(tripB);
    resolveApply({ ...tripA, revision: 4 });
    await pending;
    await settle(harness, 1500);

    expect(storeMock.applyProposal).toHaveBeenCalledTimes(1);
    expect(runner().turnsDocId.current).toBe(tripB.id);
    expect(turnText(runner().turns)).toContain('B独立提问');
    expect(runner().turns.some(t => t.status === '已应用')).toBe(false);
    const storedB = JSON.parse(storageMap.get(`morrow.turns.${tripB.id}`) ?? '[]') as Turn[];
    expect(storedB.some(t => t.status === '已应用')).toBe(false);
    harness.unmount();
  });
});


describe('workspace lifecycle and sync queue', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('reads the CSRF token at dispatch, refreshes on rotation and requests login after expiry', async () => {
    const events = new EventTarget();
    vi.stubGlobal('window', events);
    const currentTrip = { current: createSampleTrip('上海', 1) };
    currentTrip.current.core.trip.members.push({ actorId: 'alice', role: 'editor', active: true });
    const csrfTokenRef = { current: 'old' }, sessionReadyRef = { current: true }, sessionActorIdRef = { current: 'alice' };
    let token = 'old';
    const headers: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
      if (path === '/api/session') return Response.json(token ? { authenticated: true, actorId: 'alice', csrfToken: token }
        : { authenticated: false, requiresCode: true });
      if (init?.method === 'PUT') {
        headers.push(new Headers(init.headers).get('X-CSRF-Token')!);
        return Response.json({ document: currentTrip.current, revision: 1 });
      }
      return Response.json({});
    }));
    const opts: Parameters<typeof useLanSync>[0] = {
      store: null, doc: currentTrip.current, currentTrip, turns: [], setTurns: noop, turnsRef: { current: [] },
      turnsDocId: { current: undefined }, busy: false, csrfTokenRef, sessionReadyRef, sessionActorIdRef,
      setDoc: noop, setTrips: noop, setLastOp: noop, setDayId: noop, setProposal: noop,
      setSettingsOpen: noop, setMenuOpen: noop, setFeedback: noop,
    };
    const harness = createHookHarness(() => useLanSync(opts));
    const sync = () => harness.latest as ReturnType<typeof useLanSync>;
    harness.mount();
    try {
      await vi.waitFor(() => { harness.flush(); expect(sync().sessionReady).toBe(true); });
      const queued = sync().scheduleSyncPush(currentTrip.current);
      csrfTokenRef.current = 'new';
      await queued;
      expect(headers).toEqual(['new']);
      token = 'rotated'; events.dispatchEvent(new Event('morrow:session-invalid'));
      await vi.waitFor(() => { harness.flush(); expect(sync().csrfToken).toBe('rotated'); });
      expect(csrfTokenRef.current).toBe('rotated');
      token = ''; events.dispatchEvent(new Event('morrow:session-invalid'));
      await vi.waitFor(() => { harness.flush(); expect(sync().sessionDialogOpen).toBe(true); });
      expect(sessionReadyRef.current).toBe(false); expect(csrfTokenRef.current).toBe('');
    } finally { harness.unmount(); }
  });

  it('serializes protection, form and collection writes and restores the latest undo after reopening', async () => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('location', { href: 'http://localhost/' });
    vi.stubGlobal('window', Object.assign(new EventTarget(), { setTimeout, clearTimeout }));
    const pushes: TripDocument[] = [];
    const feedback = vi.fn();
    const currentTrip: { current: TripDocument | null } = { current: null };
    const opts: Parameters<typeof useTripWorkspace>[0] = {
      view: 'classic', dayId: '', setDayId: noop, setCreateTab: noop, setFamilyPane: noop, setMenuOpen: noop,
      setFocusedStop: noop, setError: noop, setFeedback: feedback, setImportError: noop, abortRef: { current: null },
      currentTrip, sessionReadyRef: { current: true }, sessionActorIdRef: { current: 'alice' }, boundActorRef: { current: 'alice' },
      busy: false, setProposal: noop, setTrace: noop, setTempUnlocks: noop, scheduleSyncPushRef: { current: doc => { pushes.push(doc); } },
    };
    const harness = createHookHarness(() => useTripWorkspace(opts));
    const workspace = () => harness.latest as ReturnType<typeof useTripWorkspace>;
    harness.mount();
    try {
      await vi.waitFor(() => { harness.flush(); expect(workspace().loadState).toBe('ready'); });
      const first = await workspace().persist(createSampleTrip('杭州', 1), null);
      harness.flush();
      expect(first.core.trip.creatorId).toBe('alice'); expect(pushes).toHaveLength(1);
      const visitId = first.core.visits[0]!.id;
      opts.boundActorRef.current = 'not-a-member';
      await expect(workspace().saveEdits([{ kind: 'upsertPrivateNote', body: 'wrong identity' }])).rejects.toThrow('不是行程成员');
      opts.boundActorRef.current = 'alice';
      const writes = await Promise.all([
        workspace().setProtection(visitId, true, 'manual'),
        workspace().saveEdits([{ kind: 'upsertPrivateNote', body: 'only mine' }]),
        workspace().edit([{ kind: 'upsertChecklistItem', scope: 'private', category: '物品', label: '帽子' }]),
      ]);
      harness.flush();
      expect(writes).toEqual([true, undefined, true]);
      expect(pushes.map(d => d.revision)).toEqual([0, 1, 2, 3]);
      expect(workspace().doc!.core.privateNotes[0]?.body).toBe('only mine');
      expect(workspace().doc!.visitDetails[visitId]?.protection?.locked).toBe(true);
      const last = workspace().lastOp;
      expect(last).toBeTruthy();
      harness.unmount();
      const reopened = createHookHarness(() => useTripWorkspace(opts));
      try {
        reopened.mount();
        await vi.waitFor(() => { reopened.flush(); expect((reopened.latest as ReturnType<typeof useTripWorkspace>).lastOp).toBe(last); });
        const restored = reopened.latest as ReturnType<typeof useTripWorkspace>;
        vi.spyOn(restored.store!, 'applyProposal').mockResolvedValueOnce(restored.doc!);
        await restored.confirmRepair({} as PlanProposal);
        expect(feedback).toHaveBeenLastCalledWith('改程成功');
        const backup = new File([exportBackup(restored.doc!)], 'trip.json', { type: 'application/json' });
        await restored.importJson(backup);
        expect(pushes.at(-1)?.id).not.toBe(first.id);
        expect(pushes.at(-1)?.core.trip.creatorId).toBe('alice');
        expect(pushes).toHaveLength(6);
      } finally { reopened.unmount(); }
    } finally { harness.unmount(); }
  });
});
