import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPwaController, resolveSwRegistration, type SwRegistrationLike, type SwWorkerLike } from './register.ts';

afterEach(() => { vi.useRealTimers(); });

function makeEmitter<T extends object>(obj: T) {
  const listeners = new Map<string, Set<() => void>>();
  return Object.assign(obj, {
    addEventListener(type: string, fn: () => void) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type)!.add(fn); },
    removeEventListener(type: string, fn: () => void) { listeners.get(type)?.delete(fn); },
    emit(type: string) { for (const fn of [...(listeners.get(type) ?? [])]) fn(); },
    listenerCount() { return [...listeners.values()].reduce((n, s) => n + s.size, 0); },
  });
}

function makeWorker(state = 'installing') {
  const postSpy = vi.fn();
  const emitter = makeEmitter({ state: state as string | undefined, postMessage: postSpy });
  return Object.assign(emitter, {
    postSpy,
    setState(s: string) { emitter.state = s; emitter.emit('statechange'); },
  });
}

function setup(initial: { withController?: boolean; waiting?: SwWorkerLike | null } = {}) {
  const containerBase = { controller: initial.withController ? makeWorker('activated') : null };
  const container = makeEmitter({
    ...containerBase,
    register: vi.fn(),
    controller: containerBase.controller,
  });
  const reg = makeEmitter({
    waiting: initial.waiting ?? null,
    installing: null as SwWorkerLike | null,
    active: initial.withController ? makeWorker('activated') : null as SwWorkerLike | null,
    update: vi.fn().mockResolvedValue(undefined),
  });
  container.register.mockResolvedValue(reg);
  const reload = vi.fn();
  const onUpdateAvailable = vi.fn();
  const controller = createPwaController({
    container: container as never,
    scriptUrl: 'https://example.com/sw.js',
    scope: 'https://example.com/',
    reload,
    onUpdateAvailable,
    reloadTimeoutMs: 2000,
    updateIntervalMs: 60_000,
  });
  return { container, reg, reload, onUpdateAvailable, controller };
}

describe('PWA registration path resolution', () => {
  it('resolves SW script and scope from manifest href under /, /morrow-web/ and custom subpaths', () => {
    expect(resolveSwRegistration('https://example.com/manifest.webmanifest', 'https://example.com/?view=rail'))
      .toEqual({ scriptUrl: 'https://example.com/sw.js', scope: 'https://example.com/' });
    expect(resolveSwRegistration('https://matt9x.github.io/morrow-web/manifest.webmanifest', 'https://matt9x.github.io/morrow-web/?view=island'))
      .toEqual({ scriptUrl: 'https://matt9x.github.io/morrow-web/sw.js', scope: 'https://matt9x.github.io/morrow-web/' });
    expect(resolveSwRegistration(null, 'https://example.com/trips/mine/page.html', './'))
      .toEqual({ scriptUrl: 'https://example.com/trips/mine/sw.js', scope: 'https://example.com/trips/mine/' });
  });
});

describe('createPwaController gentle update lifecycle', () => {
  it('registers with updateViaCache none and handles offline first-load registration failure gracefully', async () => {
    const { container, controller } = setup();
    const ok = await controller.start();
    expect(ok).toBe(true);
    expect(container.register).toHaveBeenCalledWith('https://example.com/sw.js', { scope: 'https://example.com/', updateViaCache: 'none' });

    const failing = createPwaController({
      container: { ...container, register: vi.fn().mockRejectedValue(new Error('offline')) } as never,
      scriptUrl: '/sw.js', scope: '/', reload: vi.fn(), onUpdateAvailable: vi.fn(),
    });
    await expect(failing.start()).resolves.toBe(false);
  });

  it('never prompts, auto-skips or reloads during the FIRST install even when clients.claim takes control', async () => {
    const { container, reg, reload, onUpdateAvailable } = setup({ withController: false });
    const controller = createPwaController({
      container: container as never, scriptUrl: '/sw.js', scope: '/', reload, onUpdateAvailable,
    });
    await controller.start();
    const worker = makeWorker('installing');
    reg.installing = worker;
    reg.emit('updatefound');
    // First SW installs -> becomes active and claims page (container.controller becomes non-null) -> activates.
    reg.active = worker;
    container.controller = worker;
    worker.setState('installed');

    expect(onUpdateAvailable).not.toHaveBeenCalledWith(true);
    expect(worker.postSpy).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('downloads updates silently in background, prompts once, sends SKIP_WAITING only on user action and reloads once on controllerchange', async () => {
    vi.useFakeTimers();
    const { container, reg, reload, onUpdateAvailable, controller } = setup({ withController: true });
    await controller.start();
    expect(onUpdateAvailable).not.toHaveBeenCalled();

    const newWorker = makeWorker('installing');
    reg.installing = newWorker;
    reg.emit('updatefound');
    reg.waiting = newWorker;
    newWorker.setState('installed');

    // Background downloaded + installed: prompt shown, NO auto SKIP_WAITING and NO reload while editing.
    expect(onUpdateAvailable).toHaveBeenCalledWith(true);
    expect(newWorker.postSpy).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30_000);
    expect(reload).not.toHaveBeenCalled();

    // User clicks prompt: SKIP_WAITING sent to waiting worker, reload waits for controllerchange.
    controller.applyUpdate();
    expect(newWorker.postSpy).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).not.toHaveBeenCalled();

    container.controller = newWorker;
    container.emit('controllerchange');
    expect(reload).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    container.emit('controllerchange');
    controller.applyUpdate();
    expect(reload).toHaveBeenCalledTimes(1); // exactly one reload
  });

  it('falls back to reload after timeout if controllerchange does not arrive, and offers already-waiting worker on start', async () => {
    vi.useFakeTimers();
    const waiting = makeWorker('installed');
    const s = setup({ withController: true, waiting });
    await s.controller.start();
    expect(s.onUpdateAvailable).toHaveBeenCalledWith(true);
    s.controller.applyUpdate();
    expect(waiting.postSpy).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    vi.advanceTimersByTime(2100);
    expect(s.reload).toHaveBeenCalledTimes(1);
    s.controller.stop();
  });

  it('throttles background update checks, swallows update errors, and cleans up listeners on stop', async () => {
    let clock = 100_000;
    const s = setup({ withController: true });
    const c = createPwaController({
      container: s.container as never, scriptUrl: '/sw.js', scope: '/', reload: s.reload,
      onUpdateAvailable: s.onUpdateAvailable, updateIntervalMs: 60_000, now: () => clock,
    });
    await c.start();
    s.reg.update.mockRejectedValue(new Error('offline check'));
    clock += 61_000;
    c.checkForUpdate();
    c.checkForUpdate(); // throttled
    expect(s.reg.update).toHaveBeenCalledTimes(1);
    clock += 61_000;
    c.checkForUpdate();
    expect(s.reg.update).toHaveBeenCalledTimes(2);
    await new Promise(r => setTimeout(r, 0)); // allow rejection catch microtask
    expect(s.container.listenerCount()).toBeGreaterThan(0);
    c.stop();
    expect(s.container.listenerCount()).toBe(0);
  });

  it('does not treat reg.waiting during a first install (no controller and no active worker) as an update', async () => {
    const waiting = makeWorker('installed');
    const s = setup({ withController: false, waiting });
    await s.controller.start();
    expect(s.onUpdateAvailable).not.toHaveBeenCalled();
    s.controller.stop();
  });

  it('reloads immediately without SKIP_WAITING or 2.5s stall when another tab already activated the update', async () => {
    vi.useFakeTimers();
    const sharedWorker = makeWorker('installed');
    const s = setup({ withController: true, waiting: sharedWorker });
    await s.controller.start();
    expect(s.onUpdateAvailable).toHaveBeenCalledWith(true);

    // Simulate tab A clicking refresh: the worker activates (state -> 'activated') and reg.waiting clears in tab B.
    sharedWorker.setState('activated');
    s.reg.waiting = null;

    s.controller.applyUpdate();
    expect(sharedWorker.postSpy).not.toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(s.reload).toHaveBeenCalledTimes(1); // immediate reload, NOT after 2.5s timer
    vi.advanceTimersByTime(10_000);
    expect(s.reload).toHaveBeenCalledTimes(1);
  });

  it('detaches worker statechange listeners once a worker reaches installed/redundant terminal states', async () => {
    const s = setup({ withController: true });
    await s.controller.start();
    const w1 = makeWorker('installing');
    s.reg.installing = w1;
    s.reg.emit('updatefound');
    expect(w1.listenerCount()).toBe(1);

    s.reg.waiting = w1;
    w1.setState('installed');
    expect(w1.listenerCount()).toBe(0); // cleaned up immediately after install completes
    expect(s.onUpdateAvailable).toHaveBeenCalledWith(true);

    const failed = makeWorker('installing');
    s.reg.installing = failed;
    s.reg.emit('updatefound');
    expect(failed.listenerCount()).toBe(1);
    failed.setState('redundant');
    expect(failed.listenerCount()).toBe(0);
    expect(s.onUpdateAvailable).toHaveBeenCalledTimes(1); // failed/redundant install never prompts
    s.controller.stop();
  });
});
