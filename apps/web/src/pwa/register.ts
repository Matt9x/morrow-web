export type SwWorkerLike = {
  state?: string;
  postMessage: (data: unknown) => void;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
};

export type SwRegistrationLike = {
  waiting: SwWorkerLike | null;
  installing: SwWorkerLike | null;
  active: SwWorkerLike | null;
  update: () => Promise<unknown>;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
};

export type SwContainerLike = {
  controller: SwWorkerLike | null;
  register: (scriptUrl: string, options: { scope: string; updateViaCache: 'none' }) => Promise<SwRegistrationLike>;
  addEventListener: (type: string, listener: () => void) => void;
  removeEventListener: (type: string, listener: () => void) => void;
};

export type SwRegistrationPaths = { scriptUrl: string; scope: string };

/**
 * Derives `<scope>/sw.js` and `<scope>` from the manifest URL so `/` self-hosting,
 * `/morrow-web/` GitHub Pages and any custom subpath all resolve to their own scope.
 */
export function resolveSwRegistration(manifestHref: string | null | undefined, pageHref: string, fallbackBase = '/'): SwRegistrationPaths {
  if (manifestHref) {
    try {
      const manifestUrl = new URL(manifestHref, pageHref);
      const scope = new URL('./', manifestUrl).href;
      return { scriptUrl: new URL('./sw.js', manifestUrl).href, scope };
    } catch { /* fall back to explicit base */ }
  }
  const scope = new URL(fallbackBase || './', pageHref).href;
  return { scriptUrl: new URL('./sw.js', scope).href, scope };
}

export type PwaControllerOptions = {
  container: SwContainerLike;
  scriptUrl: string;
  scope: string;
  reload: () => void;
  onUpdateAvailable: (available: boolean) => void;
  /** Minimum interval between background `registration.update()` calls (ms). */
  updateIntervalMs?: number;
  /** Fallback reload delay after user-initiated SKIP_WAITING if `controllerchange` is slow (ms). */
  reloadTimeoutMs?: number;
  now?: () => number;
};

export type PwaController = {
  start: () => Promise<boolean>;
  applyUpdate: () => void;
  checkForUpdate: (force?: boolean) => void;
  stop: () => void;
};

/**
 * Dependency-injected SW lifecycle controller:
 * - Installs new SW versions silently in the background (no auto `skipWaiting`, no auto reload).
 * - Reports an available update only when an existing active worker/controller was already present
 *   (or an update is already waiting), never on the very first install.
 * - On explicit user action (`applyUpdate`), sends `{ type: 'SKIP_WAITING' }` to the waiting worker
 *   and reloads once on `controllerchange` (or a short fallback timeout).
 */
export function createPwaController(options: PwaControllerOptions): PwaController {
  const intervalMs = options.updateIntervalMs ?? 60_000;
  const fallbackReloadMs = options.reloadTimeoutMs ?? 2_500;
  const now = options.now ?? (() => Date.now());

  let registration: SwRegistrationLike | null = null;
  let stopped = false;
  let started = false;
  let updateRequested = false;
  let reloadDone = false;
  let lastUpdateCheck = now();
  let waitingWorker: SwWorkerLike | null = null;
  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  const cleanups: Array<() => void> = [];

  const clearReloadTimer = () => {
    if (reloadTimer !== null) { clearTimeout(reloadTimer); reloadTimer = null; }
  };

  const doReloadOnce = () => {
    if (reloadDone || stopped) return;
    reloadDone = true;
    clearReloadTimer();
    options.reload();
  };

  const onControllerChange = () => {
    if (updateRequested) doReloadOnce();
  };

  const watchInstalling = (worker: SwWorkerLike | null) => {
    if (!worker || !registration) return;
    const hadActiveWorker = Boolean(options.container.controller || registration.active);
    const cleanupListener = () => {
      worker.removeEventListener('statechange', onStateChange);
      const idx = cleanups.indexOf(cleanupListener);
      if (idx !== -1) cleanups.splice(idx, 1);
    };
    const onStateChange = () => {
      if (worker.state === 'installed') {
        cleanupListener(); // detach once installed (terminal pre-activation state); avoid leaking listeners
        if (stopped || !hadActiveWorker) return;
        waitingWorker = registration?.waiting || worker;
        options.onUpdateAvailable(true);
        return;
      }
      if (worker.state === 'redundant' || worker.state === 'activated') cleanupListener();
    };
    worker.addEventListener('statechange', onStateChange);
    cleanups.push(cleanupListener);
  };

  const onUpdateFound = () => watchInstalling(registration?.installing ?? null);

  return {
    async start() {
      if (started) return Boolean(registration);
      started = true;
      let reg: SwRegistrationLike;
      try {
        reg = await options.container.register(options.scriptUrl, { scope: options.scope, updateViaCache: 'none' });
      } catch {
        return false; // offline first load or unsupported browser: app remains fully usable without SW
      }
      if (stopped) return false;
      registration = reg;

      options.container.addEventListener('controllerchange', onControllerChange);
      cleanups.push(() => options.container.removeEventListener('controllerchange', onControllerChange));
      reg.addEventListener('updatefound', onUpdateFound);
      cleanups.push(() => reg.removeEventListener('updatefound', onUpdateFound));

      if (reg.waiting && (options.container.controller || reg.active)) {
        waitingWorker = reg.waiting;
        options.onUpdateAvailable(true);
      } else if (reg.installing) {
        watchInstalling(reg.installing);
      }
      lastUpdateCheck = now();
      return true;
    },

    applyUpdate() {
      if (reloadDone) return;
      const reg = registration;
      // Another tab may have already activated this worker (state -> 'activated' and reg.waiting cleared):
      // never post SKIP_WAITING to an activated worker or wait on the 2.5s fallback timer in that case.
      const target = reg?.waiting || (waitingWorker && waitingWorker.state === 'installed' ? waitingWorker : null);
      if (!target) {
        updateRequested = true;
        doReloadOnce();
        return;
      }
      updateRequested = true;
      try {
        target.postMessage({ type: 'SKIP_WAITING' });
        clearReloadTimer();
        reloadTimer = setTimeout(doReloadOnce, fallbackReloadMs);
      } catch {
        doReloadOnce();
      }
    },

    checkForUpdate(force = false) {
      if (!registration || stopped) return;
      const current = now();
      if (!force && current - lastUpdateCheck < intervalMs) return;
      lastUpdateCheck = current;
      try {
        Promise.resolve(registration.update()).catch(() => { /* offline update checks fail quietly */ });
      } catch { /* ignore synchronous errors */ }
    },

    stop() {
      stopped = true;
      clearReloadTimer();
      for (const dispose of cleanups.splice(0)) dispose();
      options.onUpdateAvailable(false);
    },
  };
}

/**
 * Browser entry called from `PwaStatus`: registers `sw.js` only in production builds.
 * Re-checks for updates when the tab becomes visible or connectivity returns (throttled).
 */
export function registerPwaUpdates(onUpdateAvailable: (available: boolean, applyUpdate: () => void) => void): () => void {
  if (typeof window === 'undefined' || typeof navigator === 'undefined' || import.meta.env.DEV) return () => {};
  if (!('serviceWorker' in navigator)) return () => {};

  const manifestHref = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')?.href ?? null;
  const { scriptUrl, scope } = resolveSwRegistration(manifestHref, window.location.href, import.meta.env.BASE_URL || '/');
  const controller = createPwaController({
    container: navigator.serviceWorker as unknown as SwContainerLike,
    scriptUrl,
    scope,
    reload: () => window.location.reload(),
    onUpdateAvailable: (available) => onUpdateAvailable(available, () => controller.applyUpdate()),
  });

  void controller.start();
  const onVisibility = () => {
    if (document.visibilityState === 'visible') controller.checkForUpdate();
  };
  const onOnline = () => controller.checkForUpdate();
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('online', onOnline);

  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('online', onOnline);
    controller.stop();
  };
}
